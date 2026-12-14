import { randomUUID } from 'node:crypto';
import { parseUserPermissions } from './permissions';

const QUEUE = 'pm.workflow.pending.';
const COUNTER = 'pm.workflow.revision.';
const REVIEW = 'pm.workflow.review.';
const PENDING_ACTION = 'PRINTMARKT_SYNC';
type Db = any;
type Intent = { event_id:string; source_order_id:number; order_id:number; revision:number; status:string; source_status:string; attempts:number; next_attempt_at?:number; blocked?:boolean };
const normalize = (text:string) => text.toLocaleLowerCase('tr-TR').replaceAll('ı','i').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().replace(/\s+/g,' ');
export function mappedPrintMarktStatus(id:string, title=''):string|null {
    const map:Record<string,string> = {
        'pending_pm':'new', 'bekliyor (printmarkt)':'new',
        'draft':'awaiting_approval', 'taslak':'awaiting_approval',
        'awaiting_approval':'awaiting_approval','onay beklemede':'awaiting_approval',
        'approved':'approved','onaylandi':'approved',
        'production':'production','in_production':'production','baski havuzu':'production','uretimde':'production','printing':'production','processing':'production','hazirlaniyor':'production',
        'baskiya hazir':'production','baskida':'production','makinada':'production',
        'ready/packaged':'packed','hazir/paketlendi':'packed','packed':'packed','paketlendi':'packed','shipped':'shipped','kargolandi':'shipped',
        'completed':'completed','tamamlandi':'completed'
    };
    // Reject financial/cancellation/deletion columns even if their IDs resemble a mapped stage.
    if (/iptal|silin|cancel|delet|odeme/.test(normalize(title || id))) return null;
    return map[normalize(title)] || map[normalize(id)] || null;
}
export function printMarktOrderId(order:{source?:string|null;externalId?:string|null}):number|null {
    if (order.source?.toLowerCase() !== 'printmarkt') return null;
    const match = /^pm_([1-9]\d*)$/.exec(order.externalId || '');
    if (!match) return null; // Proof requests and other platforms must never match by local order ID.
    const id=Number(match[1]);return Number.isSafeInteger(id)?id:null;
}
const demo = () => process.env.DKM_DEMO_MODE==='1' || process.env.NEXT_PUBLIC_DKM_DEMO_MODE==='1';

/** Called within the same DB transaction as the local status change. */
export async function queuePrintMarktStatuses(tx:Db, ids:number[], actorId?:string) {
    if (demo() || !ids.length) return;
    const orders=await tx.order.findMany({where:{id:{in:ids}},select:{id:true,source:true,externalId:true,status:true}});
    const eligible=orders.filter((order:any)=>printMarktOrderId(order)!==null);
    if (!eligible.length) return;
    if (!actorId) throw new Error('PrintMarkt siparişini taşımak için oturum açın.');
    const columns=await tx.statusColumn.findMany({select:{id:true,title:true}});
    const titles=new Map(columns.map((column:any)=>[column.id,column.title]));
    const actor=await tx.user.findUnique({where:{id:actorId},select:{role:true,allowedStatuses:true}});
    if (!actor) throw new Error('PrintMarkt eşitlemesi için geçerli kullanıcı oturumu gerekli.');
    const allowed=parseUserPermissions(actor.allowedStatuses,columns.map((column:any)=>column.id));
    if (actor.role!=='admin' && eligible.some((order:any)=>!allowed.move.includes(order.status))) throw new Error('Bu aşamaya sipariş taşıma yetkiniz yok.');
    const mapped=eligible.sort((a:any,b:any)=>a.id-b.id).map((order:any)=>({order,status:mappedPrintMarktStatus(order.status,String(titles.get(order.status)||''))}));
    const unsupported=mapped.filter((entry:any)=>!entry.status).map((entry:any)=>QUEUE+entry.order.id);
    if (unsupported.length) await tx.systemSetting.deleteMany({where:{key:{in:unsupported}}});
    const supported=mapped.filter((entry:any)=>entry.status);
    if (!supported.length) return;
    // Batch counters and outbox writes keep a bulk move at a fixed number of DB round trips.
    const counterKeys=JSON.stringify(supported.map((entry:any)=>COUNTER+entry.order.id));
    const sequence=await tx.$queryRaw`INSERT INTO "SystemSetting" ("key","value") SELECT value, '1' FROM jsonb_array_elements_text(${counterKeys}::jsonb) ORDER BY value ON CONFLICT ("key") DO UPDATE SET "value" = (("SystemSetting"."value")::bigint + 1)::text RETURNING "key","value"`;
    const revisions=new Map(sequence.map((row:any)=>[row.key,Number(row.value)]));
    const rows=supported.map(({order,status}:any)=>{
        const revision=Number(revisions.get(COUNTER+order.id));
        if (!Number.isSafeInteger(revision) || revision<1) throw new Error('PrintMarkt eşitleme sürümü geçersiz.');
        const intent:Intent={event_id:randomUUID(),source_order_id:order.id,order_id:printMarktOrderId(order)!,revision,status,source_status:order.status,attempts:0};
        return {key:QUEUE+order.id,value:JSON.stringify(intent)};
    });
    const encoded=JSON.stringify(rows);
    await tx.$executeRaw`INSERT INTO "SystemSetting" ("key","value") SELECT item->>'key',item->>'value' FROM jsonb_array_elements(${encoded}::jsonb) AS item WHERE TRUE ON CONFLICT ("key") DO UPDATE SET "value"=EXCLUDED."value"`;
    await tx.systemSetting.deleteMany({where:{key:{in:supported.map((entry:any)=>REVIEW+entry.order.id)}}});

}
export async function withPrintMarktStatusSync<T>(db:Db, ids:number[], actorId:string|undefined, work:(tx:Db)=>Promise<T>):Promise<T> {
    return db.$transaction(async(tx:Db)=>{
        const before=await tx.order.findMany({where:{id:{in:ids}},select:{id:true,status:true}});
        const result=await work(tx);
        const after=await tx.order.findMany({where:{id:{in:ids}},select:{id:true,status:true}});
        const changed=after.filter((row:any)=>before.some((old:any)=>old.id===row.id && old.status!==row.status)).map((row:any)=>row.id);
        await queuePrintMarktStatuses(tx,changed,actorId);
        return result;
    }, {timeout:30000,maxWait:5000});
}

let flushing=false;
/** Persisted retries survive restarts. No labels, refunds, email or tracking numbers are submitted. */
export async function flushPrintMarktStatuses(db:Db, options:{limit?:number;timeoutMs?:number;request?:typeof fetch}={}) {
    if (demo() || flushing) return {sent:0,pending:0,skipped:true};
    flushing=true;
    let sent=0,pending=0;
    try {
        const settings=await db.systemSetting.findMany({where:{key:{in:['pm_url','pm_key']}},select:{key:true,value:true}});
        const config=Object.fromEntries(settings.map((row:any)=>[row.key,row.value]));
        if (!config.pm_url || !config.pm_key) return {sent:0,pending:0,skipped:true};
        const url=new URL(config.pm_url);
        if (url.protocol!=='https:' || !['printmarkt.co','www.printmarkt.co'].includes(url.hostname) || url.username || url.password || url.port) throw new Error('PrintMarkt bağlantı adresini kontrol edin.');
        const rows=await db.systemSetting.findMany({where:{key:{startsWith:QUEUE}},orderBy:{key:'asc'},take:100});
        let attempted=0;
        for (const row of rows) {
            let item:Intent;
            try {item=JSON.parse(row.value);} catch {pending++;continue;}
            if (item.blocked || (item.next_attempt_at||0)>Date.now() || attempted>=(options.limit||10)) {pending++;continue;}
            const order=await db.order.findUnique({where:{id:item.source_order_id},select:{id:true,status:true,source:true,externalId:true}});
            if (!order || printMarktOrderId(order)!==item.order_id || order.status!==item.source_status) {
                await db.systemSetting.deleteMany({where:{key:row.key,value:row.value}});
                continue;
            }
            attempted++;
            let code=0,ok=false,blocked=false;
            try {
                const response=await (options.request||fetch)(`${url.origin}/api/admin/integrations/dkm/orders/${item.order_id}/status`,{
                    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(options.timeoutMs||5000),
                    headers:{'Content-Type':'application/json','X-API-Key':config.pm_key},
                    body:JSON.stringify({source_order_id:item.source_order_id,revision:item.revision,event_id:item.event_id,status:item.status})
                });
                code=response.status;
                if (response.ok) {const data=await response.json();ok=data.success===true;}
                blocked=[400,404,409,422].includes(code);
            } catch { /* Ambiguous request is retried with exactly the same event ID and revision. */ }
            if (ok) {
                await db.systemSetting.deleteMany({where:{key:row.key,value:row.value}});
                await db.orderActivity.create({data:{orderId:item.source_order_id,author:'Sistem',action:PENDING_ACTION,details:`PrintMarkt durumu eşitlendi: ${item.status} (sürüm ${item.revision}).`}});
                sent++;
            } else {
                const updated={...item,attempts:item.attempts+1,blocked,next_attempt_at:Date.now()+Math.min(900000,30000*2**Math.min(item.attempts,5))};
                // Compare-and-swap: a delayed response must never overwrite a newer pending status.
                await db.systemSetting.updateMany({where:{key:row.key,value:row.value},data:{value:JSON.stringify(updated)}});
                if (blocked) {
                    // Keep review records outside the retry queue so they cannot starve newer orders.
                    await db.$transaction(async(tx:Db)=>{
                        const current=await tx.systemSetting.findUnique({where:{key:row.key}});
                        if (current?.value!==JSON.stringify(updated)) return;
                        const key=REVIEW+item.source_order_id;
                        await tx.systemSetting.upsert({where:{key},create:{key,value:JSON.stringify(updated)},update:{value:JSON.stringify(updated)}});
                        await tx.systemSetting.deleteMany({where:{key:row.key,value:JSON.stringify(updated)}});
                    });
                }
                if (item.attempts===0) await db.orderActivity.create({data:{orderId:item.source_order_id,author:'Sistem',action:PENDING_ACTION,details:blocked?'PrintMarkt eşitlemesi için sipariş eşleştirmesi/durumu kontrol edilmeli.':`PrintMarkt eşitlemesi bekliyor; otomatik tekrar denenecek (HTTP ${code||'bağlantı'}).`}});
                pending++;
                if (!blocked) break; // Back off the whole provider on outage, rate limit or invalid credentials.
            }
        }
        return {sent,pending};
    } finally {flushing=false;}
}
