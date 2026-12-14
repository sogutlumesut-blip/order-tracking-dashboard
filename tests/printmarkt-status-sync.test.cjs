const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');const ts=require('typescript');
function load(file,requireFn){const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:1,target:9}}).outputText,{module,exports:module.exports,require:requireFn,process,URL,AbortSignal,Date,console,fetch:async()=>{throw Error('No real requests in tests')}});return module.exports;}
const permissions=load('lib/permissions.ts',require);
const sync=load('lib/printmarkt-status-sync.ts',name=>name==='./permissions'?permissions:require(name));
const clone=value=>structuredClone(value);
function fixture(rows=[{id:10643,externalId:'pm_7907',source:'PrintMarkt',status:'new',items:[]}]){
 let orders=new Map(rows.map(row=>[row.id,clone(row)])),settings=new Map([['pm_url','https://printmarkt.co'],['pm_key','fixture-admin-key']]),activities=[];
 const sqlQueries=[];
 const db={order:{
  async findMany(q={}){return [...orders.values()].filter(row=>(!q.where?.id?.in||q.where.id.in.includes(row.id))&&(!q.where?.source||row.source===q.where.source||q.where.source.in?.includes(row.source))).map(clone)},
  async findUnique(q){return clone(orders.get(q.where.id)||null)},
  async update(q){const row=orders.get(q.where.id);if(!row)throw Error('missing');Object.assign(row,q.data);return clone(row)},
  async updateMany(q){for(const row of orders.values())if(q.where.id.in.includes(row.id))Object.assign(row,q.data);return{count:q.where.id.in.length}}
 },statusColumn:{async findMany(){return[{id:'new',title:'Bekliyor (PrintMarkt)'},{id:'draft',title:'Taslak'},{id:'approved',title:'Onaylandı'},{id:'production',title:'Baskı Havuzu'},{id:'cancelled',title:'İptal Edildi'}]}},
 user:{async findUnique(){return{role:'admin',allowedStatuses:null}}},
 systemSetting:{
  async findMany(q){return [...settings].filter(([key])=>q.where.key.in?q.where.key.in.includes(key):key.startsWith(q.where.key.startsWith)).map(([key,value])=>({key,value})).slice(0,q.take||1000)},
  async findUnique(q){return settings.has(q.where.key)?{key:q.where.key,value:settings.get(q.where.key)}:null},
  async upsert(q){settings.set(q.where.key,q.update.value);return{key:q.where.key,value:q.update.value}},
  async deleteMany(q){if(q.where.key.in){let count=0;for(const key of q.where.key.in)if(settings.delete(key))count++;return{count}}const matches=settings.has(q.where.key)&&(q.where.value===undefined||settings.get(q.where.key)===q.where.value);if(matches)settings.delete(q.where.key);return{count:matches?1:0}},
  async updateMany(q){if(settings.get(q.where.key)===q.where.value){settings.set(q.where.key,q.data.value);return{count:1}}return{count:0}}
 },orderActivity:{async create(q){activities.push(clone(q.data));return q.data},async createMany(q){activities.push(...clone(q.data));return{count:q.data.length}}},
 async $queryRaw(strings,encoded){sqlQueries.push({strings:[...strings],encoded});return JSON.parse(encoded).map(key=>{const value=String(Number(settings.get(key)||0)+1);settings.set(key,value);return{key,value}})},
 async $executeRaw(strings,encoded){sqlQueries.push({strings:[...strings],encoded});for(const row of JSON.parse(encoded))settings.set(row.key,row.value);return JSON.parse(encoded).length},
 async $transaction(fn){const oldOrders=clone(orders),oldSettings=clone(settings),oldActivities=clone(activities);try{return await fn(db)}catch(error){orders=oldOrders;settings=oldSettings;activities=oldActivities;throw error}}
 };
 return{db,sqlQueries,get orders(){return orders},get settings(){return settings},get activities(){return activities},pending(){return [...settings].filter(([key])=>key.startsWith('pm.workflow.pending.'))}};
}
async function move(f,status,actor='admin-id',ids=[10643]){return sync.withPrintMarktStatusSync(f.db,ids,actor,tx=>tx.order.updateMany({where:{id:{in:ids}},data:{status}}));}
const success=async()=>Response.json({success:true});

test('Turkish columns map to the approved stages and financial columns stay excluded',()=>{
 for(const [title,status] of [['Taslak','awaiting_approval'],['Onay Beklemede','awaiting_approval'],['Onaylandı','approved'],['Baskı Havuzu','production'],['Paketlendi','packed'],['Kargolandı','shipped'],['Tamamlandı','completed']])assert.equal(sync.mappedPrintMarktStatus('custom-id',title),status);
 for(const title of ['İptal Edildi','Silinen','Ödeme Bekliyor','Unknown'])assert.equal(sync.mappedPrintMarktStatus('custom-id',title),null);
});
test('only explicit PrintMarkt ID bindings are used',()=>{
 assert.equal(sync.printMarktOrderId({source:'PrintMarkt',externalId:'pm_7907'}),7907);
 for(const order of [{source:'woo',externalId:'pm_7907'},{source:'PrintMarkt',externalId:'pm_proof_7907'},{source:'PrintMarkt',externalId:'7907'},{source:'PrintMarkt',externalId:'pm_7907oops'}])assert.equal(sync.printMarktOrderId(order),null);
});
test('status and durable intent commit together with increasing revisions',async()=>{
 const f=fixture();await move(f,'draft');let item=JSON.parse(f.pending()[0][1]);assert.equal(item.status,'awaiting_approval');assert.equal(item.order_id,7907);assert.equal(item.source_order_id,10643);assert.equal(item.revision,1);
 await move(f,'approved');item=JSON.parse(f.pending()[0][1]);assert.equal(item.revision,2);assert.equal(item.status,'approved');
});
test('unauthenticated or unauthorized changes roll back local status and queue',async()=>{
 const f=fixture();await assert.rejects(move(f,'draft',''),/oturum/);assert.equal(f.orders.get(10643).status,'new');assert.equal(f.pending().length,0);
 f.db.user.findUnique=async()=>({role:'staff',allowedStatuses:JSON.stringify({move:['new']})});await assert.rejects(move(f,'approved'),/yetkiniz/);assert.equal(f.orders.get(10643).status,'new');
});
test('unchanged status creates no event',async()=>{const f=fixture();await move(f,'new');assert.equal(f.pending().length,0)});
test('outage retries exactly the same event without replaying a carrier or refund request',async()=>{
 const f=fixture();await move(f,'draft');const calls=[];
 await sync.flushPrintMarktStatuses(f.db,{request:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});throw Error('timeout')}});
 const [key,value]=f.pending()[0];const item=JSON.parse(value);assert.equal(item.attempts,1);item.next_attempt_at=0;f.settings.set(key,JSON.stringify(item));
 await sync.flushPrintMarktStatuses(f.db,{request:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return Response.json({success:true})}});
 assert.deepEqual(calls[0].body,calls[1].body);assert.equal(calls[0].url,'https://printmarkt.co/api/admin/integrations/dkm/orders/7907/status');
 assert.deepEqual(Object.keys(calls[0].body).sort(),['event_id','revision','source_order_id','status']);assert.equal(f.pending().length,0);
});
test('delayed acknowledgement never deletes a newer queued change',async()=>{
 const f=fixture();await move(f,'draft');
 await sync.flushPrintMarktStatuses(f.db,{request:async()=>{await move(f,'approved');return Response.json({success:true})}});
 assert.equal(JSON.parse(f.pending()[0][1]).status,'approved');assert.equal(JSON.parse(f.pending()[0][1]).revision,2);
});
test('cancelling locally clears unsent status without sending cancellation',async()=>{
 const f=fixture();await move(f,'draft');await move(f,'cancelled');assert.equal(f.pending().length,0);
 let calls=0;await sync.flushPrintMarktStatuses(f.db,{request:async()=>{calls++;return success()}});assert.equal(calls,0);
});
test('demo mode cannot touch live credentials or send a request',async()=>{
 const f=fixture();const previous=process.env.DKM_DEMO_MODE;process.env.DKM_DEMO_MODE='1';
 try{await move(f,'draft');assert.equal(f.pending().length,0);const result=await sync.flushPrintMarktStatuses(f.db,{request:async()=>assert.fail('network')});assert.equal(result.skipped,true)}finally{if(previous===undefined)delete process.env.DKM_DEMO_MODE;else process.env.DKM_DEMO_MODE=previous}
});
test('redirect destinations and other hosts cannot receive the API key',async()=>{
 const f=fixture();await move(f,'draft');f.settings.set('pm_url','https://not-printmarkt.invalid');await assert.rejects(sync.flushPrintMarktStatuses(f.db,{request:async()=>assert.fail('network')}),/adresini/);
});
test('mixed bulk move queues only real PrintMarkt orders',async()=>{
 const f=fixture([{id:1,source:'PrintMarkt',externalId:'pm_42',status:'new'},{id:2,source:'woo',externalId:'42',status:'new'},{id:3,source:'PrintMarkt',externalId:'pm_proof_42',status:'new'}]);
 await move(f,'approved','admin',[1,2,3]);assert.equal(f.pending().length,1);assert.equal(JSON.parse(f.pending()[0][1]).order_id,42);
});

test('permanent mapping conflicts leave a review record without blocking newer queue entries',async()=>{
 const f=fixture();await move(f,'draft');await sync.flushPrintMarktStatuses(f.db,{request:async()=>Response.json({detail:'conflict'},{status:409})});
 assert.equal(f.pending().length,0);assert.ok(f.settings.has('pm.workflow.review.10643'));
});
function api(f){
 const calls=[];const module={exports:{}};
 const code=ts.transpileModule(fs.readFileSync('app/api/update-status/route.ts','utf8'),{compilerOptions:{module:1,target:9}}).outputText;
 vm.runInNewContext(code,{module,exports:module.exports,process,console:{log(){},warn(){},error(){}},require:name=>{
  if(name==='@/lib/prisma')return{db:f.db};
  if(name==='@/lib/auth')return{getSession:async()=>({user:{id:'admin-id',role:'admin',name:'Test Admin'}})};
  if(name==='@/lib/permissions')return permissions;
  if(name==='next/server')return{NextResponse:{json:(data,options)=>Response.json(data,options)}};
  if(name==='next/cache')return{revalidatePath(){}};
  if(name==='fs')return{default:{appendFileSync(){}}};
  if(name==='@/lib/printmarkt-status-sync')return{...sync,flushPrintMarktStatuses:(db,options)=>sync.flushPrintMarktStatuses(db,{...options,request:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return Response.json({success:true})}})};
  return require(name);
 }});
 return{calls,post:body=>module.exports.POST(new Request('https://dkm.example.invalid/api/update-status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}))};
}
test('actual single-status API commits and sends the PM mapping',async()=>{
 const f=fixture(),route=api(f);
 const response=await route.post({mode:'single_status',orderId:10643,status:'draft'});
 assert.equal(response.status,200);assert.equal(route.calls.length,1);assert.equal(route.calls[0].body.status,'awaiting_approval');assert.equal(f.pending().length,0);
});
test('actual bulk-status API preserves non-PM orders and persists the rest of the bulk queue',async()=>{
 const f=fixture([{id:1,source:'PrintMarkt',externalId:'pm_42',status:'new',items:[]},{id:2,source:'PrintMarkt',externalId:'pm_43',status:'new',items:[]},{id:3,source:'woo',externalId:'42',status:'new',items:[]}]),route=api(f);
 const response=await route.post({mode:'bulk_status',orderIds:[1,2,3],status:'approved'});
 assert.equal(response.status,200);assert.equal(route.calls.length,1);assert.equal(f.pending().length,1);assert.equal(f.orders.get(3).status,'approved');
});
test('actual detail-save API also queues and sends a changed workflow stage',async()=>{
 const f=fixture(),route=api(f);
 const response=await route.post({mode:'full_update',orderData:{...f.orders.get(10643),status:'approved',labels:[],items:[]}});
 assert.equal(response.status,200);assert.equal(route.calls.length,1);assert.equal(route.calls[0].body.status,'approved');
});

test('outbox bulk SQL uses parameters and a monotonically increasing counter',async()=>{
 const f=fixture();await move(f,'draft');await move(f,'approved');
 assert.equal(f.sqlQueries.length,4);assert.ok(f.sqlQueries.every(q=>!q.strings.join('').includes('pm.workflow.')));
 if(process.env.PM_DKM_SQL_OUT){
  const sql=f.sqlQueries.map(q=>q.strings.join("'"+q.encoded.replaceAll("'","''")+"'")+";").join('\n');
  const check=`DO $$ BEGIN IF (SELECT "value" FROM "SystemSetting" WHERE "key"='pm.workflow.revision.10643') <> '2' THEN RAISE EXCEPTION 'counter'; END IF; IF (SELECT "value"::jsonb->>'status' FROM "SystemSetting" WHERE "key"='pm.workflow.pending.10643') <> 'approved' THEN RAISE EXCEPTION 'pending'; END IF; END $$;`;
  fs.writeFileSync(process.env.PM_DKM_SQL_OUT,'CREATE TABLE "SystemSetting" ("key" TEXT PRIMARY KEY,"value" TEXT NOT NULL);\nBEGIN;\n'+sql+'\n'+check+'\nROLLBACK;\nDO $$ BEGIN IF EXISTS(SELECT 1 FROM "SystemSetting") THEN RAISE EXCEPTION $msg$rollback$msg$; END IF; END $$;');
 }
});
test('actual DKM changes export the receiver contract in source revision order',async()=>{
 const f=fixture(),route=api(f);
 for(const status of ['draft','approved','shipped'])assert.equal((await route.post({mode:'single_status',orderId:10643,status})).status,200);
 assert.deepEqual(route.calls.map(call=>call.body.status),['awaiting_approval','approved','shipped']);
 assert.deepEqual(route.calls.map(call=>call.body.revision),[1,2,3]);
 if(process.env.PM_DKM_CONTRACT_OUT)fs.writeFileSync(process.env.PM_DKM_CONTRACT_OUT,JSON.stringify(route.calls));
});

test('actual Ready/Packaged column queues and delivers the packed workflow',async()=>{
 assert.equal(sync.mappedPrintMarktStatus('Ready/Packaged','Hazır/Paketlendi'),'packed');
 const f=fixture([{id:10643,externalId:'pm_7907',source:'PrintMarkt',status:'Ready/Packaged'}]);
 f.db.statusColumn.findMany=async()=>[{id:'Ready/Packaged',title:'Hazır/Paketlendi'}];
 await sync.queuePrintMarktStatuses(f.db,[10643],'admin-fixture');
 const calls=[];const result=await sync.flushPrintMarktStatuses(f.db,{request:async(url,init)=>{calls.push(JSON.parse(init.body));return{ok:true,json:async()=>({success:true})}}});
 assert.equal(result.sent,1);assert.equal(calls[0].status,'packed');
});
