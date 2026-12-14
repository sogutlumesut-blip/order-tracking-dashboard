import { withPrintMarktStatusSync, flushPrintMarktStatuses } from "@/lib/printmarkt-status-sync"

import { db } from "@/lib/prisma"
import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { revalidatePath } from "next/cache"
import fs from "fs"
import path from "path"
import { parseUserPermissions } from "@/lib/permissions"

const LOG_PATH = "/tmp/oms_debug.log";

function logToFile(msg: string) {
    const ts = new Date().toISOString();
    try {
        fs.appendFileSync(LOG_PATH, `[${ts}] [API_UNIFIED] ${msg}\n`);
    } catch (e) { }
}

export async function POST(request: Request) {
    logToFile("API Call Started");
    try {
        const body = await request.json();
        const { mode, orderId, status, orderData, orderIds, userName, version } = body;

        const session = await getSession();
        const user = userName || session?.user?.name || "Sistem (API)";

        logToFile(`Mode: ${mode} | User: ${user} | v: ${version}`);

        // Fetch all statuses to map status IDs to titles
        const statusesList = await db.statusColumn.findMany();
        const statusMap = new Map(statusesList.map(s => [s.id, s.title]));
        const allStatusIds = statusesList.map(s => s.id);

        // Fetch fresh user data to get allowedStatuses for security
        const isAdmin = session?.user?.role === 'admin';
        let userAllowedStatusesStr: string | null = null;
        if (!isAdmin && session?.user?.id) {
            try {
                const userDb = await db.user.findUnique({
                    where: { id: session.user.id },
                    select: { allowedStatuses: true }
                });
                userAllowedStatusesStr = userDb?.allowedStatuses || null;
            } catch (e) {
                console.error("Failed to fetch user permissions in update-status API:", e);
            }
        }

        const permissions = parseUserPermissions(userAllowedStatusesStr, allStatusIds);

        const hasMovePermission = (targetStatus: string) => {
            if (isAdmin) return true;
            if (!session?.user?.id) return true; // Allow system / webhooks API calls
            return permissions.move.includes(targetStatus);
        };

        const isShippedStatus = (st?: string | null) => {
            const raw = (st || "").toLowerCase();
            const title = (statusMap.get(st || "") || "").toLowerCase();
            return raw === "shipped" || title.includes("kargoland") || title.includes("shipped");
        };

        const triggerShopifyFulfill = (targetIds: number[], allowWithoutTracking: boolean) => {
            if (process.env.DKM_DEMO_MODE === '1' || targetIds.length === 0) return;
            (async () => {
                try {
                    const shopifyOrders = await db.order.findMany({
                        where: {
                            id: { in: targetIds },
                            source: { in: ['shopify', 'shopify_2'] },
                        },
                        select: { id: true },
                    });
                    if (shopifyOrders.length === 0) return;
                    const { fulfillShopifyOrder } = await import("@/lib/shopify");
                    for (const so of shopifyOrders) {
                        const res = await fulfillShopifyOrder(so.id, { allowWithoutTracking }).catch((err: any) => ({ error: err?.message }));
                        if (res?.error) {
                            console.warn(`[API_UPDATE_STATUS] Shopify fulfill warn #${so.id}:`, res.error);
                        }
                    }
                } catch (err: any) {
                    console.warn("[API_UPDATE_STATUS] Shopify fulfill batch error:", err?.message || err);
                }
            })();
        };

        if (mode === 'single_status') {
            if (!hasMovePermission(status)) {
                logToFile(`Blocked single_status: User lacks permission to move to ${status}`);
                return NextResponse.json({ error: "Bu kolona sipariş taşıma yetkiniz yok!" }, { status: 403 });
            }
            logToFile(`Updating #${orderId} to ${status}`);
            
            const numId = Number(orderId);
            const oldOrder = await db.order.findUnique({
                where: { id: numId },
                select: { status: true }
            });
            const oldStatusTitle = oldOrder ? (statusMap.get(oldOrder.status) || oldOrder.status) : "Bilinmeyen";
            const newStatusTitle = statusMap.get(status) || status;

            await withPrintMarktStatusSync(db, [numId], session?.user?.id, async (tx) => Promise.all([
                tx.order.update({
                    where: { id: numId },
                    data: { status, updatedAt: new Date(), hasNotification: true }
                }),
                tx.orderActivity.create({
                    data: { 
                        orderId: numId, 
                        author: user, 
                        action: "STATUS_CHANGE", 
                        details: `Sipariş durumu değiştirildi: '${oldStatusTitle}' -> '${newStatusTitle}'` 
                    }
                })
            ]));

            if (isShippedStatus(status)) {
                triggerShopifyFulfill([numId], true);
            }
        }
        else if (mode === 'bulk_status') {
            if (!hasMovePermission(status)) {
                logToFile(`Blocked bulk_status: User lacks permission to move to ${status}`);
                return NextResponse.json({ error: "Bu kolona sipariş taşıma yetkiniz yok!" }, { status: 403 });
            }
            logToFile(`Bulk Update [${orderIds?.join(',')}] to ${status}`);
            const newStatusTitle = statusMap.get(status) || status;
            
            const numericIds = (orderIds || []).map((id: any) => Number(id)).filter((id: number) => !isNaN(id) && id > 0);
            
            if (numericIds.length > 0) {
                // Batch fetch current status of all orders in 1 query
                const oldOrders = await db.order.findMany({
                    where: { id: { in: numericIds } },
                    select: { id: true, status: true }
                });
                
                const oldOrderMap = new Map(oldOrders.map(o => [o.id, o.status]));
                
                const activitiesData = numericIds.map((id: number) => {
                    const oldSt = oldOrderMap.get(id);
                    const oldStatusTitle = oldSt ? (statusMap.get(oldSt) || oldSt) : "Bilinmeyen";
                    return {
                        orderId: id,
                        author: user,
                        action: "STATUS_CHANGE",
                        details: `Toplu durum değişikliği: '${oldStatusTitle}' -> '${newStatusTitle}'`
                    };
                });

                // Batch update orders and batch insert activities in a single transaction
                await withPrintMarktStatusSync(db, numericIds, session?.user?.id, async (tx) => Promise.all([
                    tx.order.updateMany({
                        where: { id: { in: numericIds } },
                        data: {
                            status,
                            updatedAt: new Date(),
                            hasNotification: true
                        }
                    }),
                    tx.orderActivity.createMany({
                        data: activitiesData
                    })
                ]));

                if (isShippedStatus(status)) {
                    triggerShopifyFulfill(numericIds, true);
                }
            }
        }
        else if (mode === 'full_update') {
            const order = orderData;
            const id = Number(order.id);
            logToFile(`Full Update #${id}`);

            const oldOrder = await db.order.findUnique({
                where: { id },
                include: { items: true }
            });

            if (oldOrder && oldOrder.status !== order.status) {
                if (!hasMovePermission(order.status)) {
                    logToFile(`Blocked full_update: User lacks permission to move to ${order.status}`);
                    return NextResponse.json({ error: "Bu kolona sipariş taşıma yetkiniz yok!" }, { status: 403 });
                }
            }

            if (oldOrder) {
                // 1. Assignee Change
                if (oldOrder.assignedTo !== order.assignedTo && order.assignedTo) {
                    await db.orderActivity.create({
                        data: { orderId: id, author: user, action: "ASSIGN_CHANGE", details: `Sorumluluk atandı: ${order.assignedTo}` }
                    });
                }

                // 2. Status Change
                if (oldOrder.status !== order.status) {
                    const oldStatusTitle = statusMap.get(oldOrder.status) || oldOrder.status;
                    const newStatusTitle = statusMap.get(order.status) || order.status;
                    await db.orderActivity.create({
                        data: { orderId: id, author: user, action: "STATUS_CHANGE", details: `Sipariş durumu değiştirildi: '${oldStatusTitle}' -> '${newStatusTitle}'` }
                    });
                }

                // 3. Customer Details Change
                const customerChanged =
                    oldOrder.customer !== order.customer ||
                    oldOrder.phone !== order.phone ||
                    oldOrder.address !== order.address ||
                    oldOrder.city !== order.city;

                if (customerChanged) {
                    await db.orderActivity.create({
                        data: { orderId: id, author: user, action: "DETAILS_UPDATE", details: "Müşteri ve teslimat bilgileri güncellendi." }
                    });
                }

                // 4. Tracking Number
                if (oldOrder.trackingNumber !== order.trackingNumber && order.trackingNumber) {
                    await db.orderActivity.create({
                        data: { orderId: id, author: user, action: "TRACKING_UPDATE", details: `Kargo takip no girildi: ${order.trackingNumber}` }
                    });
                }

                // 5. Note Added
                if (oldOrder.printNotes !== order.printNotes) {
                    await db.orderActivity.create({
                        data: { orderId: id, author: user, action: "NOTE_ADDED", details: "İşlem notu güncellendi." }
                    });
                }
                // 6. Labels Change
                const oldLabels = oldOrder.labels;
                const newLabels = typeof order.labels === 'string' ? order.labels : JSON.stringify(order.labels);
                if (oldLabels !== newLabels) {
                    let labelList: string[] = [];
                    if (order.labels) {
                        try {
                            const parsed = typeof order.labels === 'string' ? JSON.parse(order.labels) : order.labels;
                            if (Array.isArray(parsed)) labelList = parsed.filter(Boolean);
                            else if (typeof order.labels === 'string' && order.labels.trim()) labelList = [order.labels.trim()];
                        } catch (e) {
                            if (typeof order.labels === 'string' && order.labels.trim()) labelList = [order.labels.trim()];
                        }
                    }
                    const labelDetails = labelList.length > 0 
                        ? `Etiketler güncellendi: [${labelList.join(', ')}]` 
                        : "Etiketler temizlendi.";
                    await db.orderActivity.create({
                        data: { orderId: id, author: user, action: "LABEL_UPDATE", details: labelDetails }
                    });
                }
                if (order.items && Array.isArray(order.items)) {
                    const itemsChanged = JSON.stringify(oldOrder.items.map(i => ({ sku: i.sku, material: i.material, dimensions: i.dimensions }))) !==
                        JSON.stringify(order.items.map((i: any) => ({ sku: i.sku, material: i.material, dimensions: i.dimensions })));
                    if (itemsChanged) {
                        await db.orderActivity.create({
                            data: { orderId: id, author: user, action: "ITEM_UPDATE", details: "Ürün detayları (SKU/Doku/Ölçü) güncellendi." }
                        });
                    }
                }
            } else {
                await db.orderActivity.create({
                    data: { orderId: id, author: user, action: "DETAILS_UPDATE_API", details: `Sipariş detayları güncellendi.` }
                });
            }

            await withPrintMarktStatusSync(db, [id], session?.user?.id, async (tx) => tx.order.update({
                where: { id },
                data: {
                    labels: typeof order.labels === 'string' ? order.labels : JSON.stringify(order.labels),
                    assignedTo: order.assignedTo || user,
                    status: order.status,
                    trackingNumber: order.trackingNumber,
                    printNotes: order.printNotes,
                    customer: order.customer,
                    phone: order.phone,
                    address: order.address,
                    city: order.city,
                    taxNumber: order.taxNumber,
                    taxOffice: order.taxOffice,
                    invoiceStatus: order.invoiceStatus,
                    invoiceUrl: order.invoiceUrl,
                    hasNotification: true,
                    updatedAt: new Date()
                }
            }));

            // Smart Item Preservation & Sync (Do not wipe images!)
            if (order.items && Array.isArray(order.items) && oldOrder) {
                const incomingIds = new Set(order.items.map((i: any) => Number(i.id)).filter((id: number) => !isNaN(id) && id > 0));

                // Delete only items removed by user
                const toDelete = oldOrder.items.filter((i: any) => !incomingIds.has(i.id)).map((i: any) => i.id);
                if (toDelete.length > 0) {
                    await db.orderItem.deleteMany({
                        where: { id: { in: toDelete } }
                    });
                }

                const resolveItemImageSrc = (incomingSrc: string | undefined | null, existingItem: any) => {
                    if (!incomingSrc) return existingItem?.image_src || "";
                    if (incomingSrc.includes('/api/order-image/')) {
                        if (existingItem?.image_src && !existingItem.image_src.includes('/api/order-image/')) {
                            return existingItem.image_src;
                        }
                        const refMatch = incomingSrc.match(/\/api\/order-image\/(\d+)/);
                        if (refMatch) {
                            const refId = parseInt(refMatch[1], 10);
                            const foundInOld = oldOrder.items.find((i: any) => i.id === refId);
                            if (foundInOld?.image_src && !foundInOld.image_src.includes('/api/order-image/')) {
                                return foundInOld.image_src;
                            }
                        }
                        return existingItem?.image_src || incomingSrc;
                    }
                    return incomingSrc;
                };

                for (const item of order.items) {
                    const existingItem = item.id ? oldOrder.items.find((i: any) => i.id === Number(item.id)) : null;
                    const finalImageSrc = resolveItemImageSrc(item.image_src, existingItem);

                    if (existingItem) {
                        await db.orderItem.update({
                            where: { id: existingItem.id },
                            data: {
                                name: item.name,
                                quantity: Number(item.quantity) || 1,
                                image_src: finalImageSrc,
                                sku: item.sku || null,
                                url: item.url || null,
                                material: item.material || null,
                                dimensions: item.dimensions || null,
                                productNote: item.productNote || null,
                                sampleData: item.sampleData || null,
                                croppedImage: item.croppedImage || null
                            }
                        });
                    } else {
                        await db.orderItem.create({
                            data: {
                                orderId: id,
                                name: item.name,
                                quantity: Number(item.quantity) || 1,
                                image_src: finalImageSrc,
                                sku: item.sku || null,
                                url: item.url || null,
                                material: item.material || null,
                                dimensions: item.dimensions || null,
                                productNote: item.productNote || null,
                                sampleData: item.sampleData || null,
                                croppedImage: item.croppedImage || null
                            }
                        });
                    }
                }
            }
            // Auto-sync Shopify fulfillment if status moved to shipped OR tracking number was added/updated on a shipped order
            const movedToShipped = isShippedStatus(order.status) && (!oldOrder || !isShippedStatus(oldOrder.status));
            const trackingChanged = Boolean(order.trackingNumber && order.trackingNumber.trim() && oldOrder?.trackingNumber !== order.trackingNumber);
            if (movedToShipped || (isShippedStatus(order.status) && trackingChanged)) {
                triggerShopifyFulfill([id], movedToShipped);
            }
        }

        logToFile("SUCCESS");
        // revalidatePath("/"); // Commented out to prevent database query bottleneck and team chat lag
        const printmarktSync = session?.user?.id
            ? await flushPrintMarktStatuses(db,{limit:1,timeoutMs:2000}).catch(()=>({sent:0,pending:1}))
            : undefined;
        return NextResponse.json({ success: true, printmarkt_sync: printmarktSync });

    } catch (e: any) {
        logToFile(`CRITICAL ERR: ${e.message}`);
        console.error("API update-order failure:", e);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}
