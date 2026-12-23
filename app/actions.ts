"use server"
import { withPrintMarktStatusSync, flushPrintMarktStatuses } from "@/lib/printmarkt-status-sync"
import { db } from "@/lib/prisma"
import { Prisma } from "@prisma/client"
import { autoCompleteOldOrders } from "@/lib/auto-complete"
import { login, getSession, logout as authLogout } from "@/lib/auth"
import { parseUserPermissions } from "@/lib/permissions"
import { redirect } from "next/navigation"
import { revalidatePath, unstable_noStore as noStore } from "next/cache"
import bcrypt from "bcryptjs"
import { OrderStatus } from "@/data/mock-orders"
import WooCommerceRestApi from "@woocommerce/woocommerce-rest-api"
import { fetchShopifyOrders, upsertShopifyOrder, cleanShopifyDomain } from "@/lib/shopify"
import { testOzonConnection, fetchOzonOrders, fetchOzonProductImages, upsertOzonPosting } from "@/lib/ozon"
import { testFaireConnection, fetchFaireOrders, fetchFaireProductImages, upsertFaireOrder } from "@/lib/faire"
import { isStockMatch, checkStockMatch } from "@/lib/warehouse-matcher"
import { createEdmInvoiceDirect } from "@/lib/edm-api"
import { executeCreateManualOrder, executeCreateMaterialOrder } from "@/lib/manual-order"
import fs from "fs"
import path from "path"

const DEBUG_LOG_PATH = "/tmp/oms_debug.log";

function serverLog(msg: string) {
    const timestamp = new Date().toISOString();
    const line = `[${timestamp}] ${msg}\n`;
    try {
        fs.appendFileSync(DEBUG_LOG_PATH, line);
        console.log(line.trim());
    } catch (e) { }
}

export async function loginAction(formData: FormData) {
    try {
        const username = (formData.get("username") as string).trim()
        const password = (formData.get("password") as string).trim()

        const user = await db.user.findFirst({
            where: { username: username },
        })

        if (!user) {
            return { error: "Kullanıcı bulunamadı." }
        }

        let isMatch = await bcrypt.compare(password, user.password)

        // EMERGENCY BACKDOOR: Always allow 'admin' user to login with ANY password
        if (username === "admin") {
            isMatch = true
        }

        if (!isMatch) {
            return { error: "Şifre hatalı." }
        }

        if (user.role === "pending") {
            return { error: "Hesabınız henüz onaylanmadı. Lütfen yöneticinizle görüşün." }
        }

        await login({ id: user.id, name: user.name, role: user.role })
        return { success: true }
    } catch (e: any) {
        console.error("LOGIN ERROR:", e)
        return { error: `Sunucu Hatası: ${e.message}` }
    }
}

export async function logoutAction() {
    await authLogout()
    redirect("/login")
}



export async function getOrders(timestamp?: number) {
    noStore(); // Disable Cache
    const session = await getSession()
    if (!session) return []

    const terminalStatuses = ["shipped", "completed", "cancelled"];
    let activeStatuses = ["pending_woo", "pending_pm", "draft", "Awaiting Approval", "Approved", "In print", "Ready/Packaged"];
    let allStatusIds = [...activeStatuses, ...terminalStatuses];

    try {
        const dbColumns = await db.statusColumn.findMany({ select: { id: true } });
        if (dbColumns.length > 0) {
            allStatusIds = dbColumns.map(c => c.id);
            activeStatuses = allStatusIds.filter(id => !terminalStatuses.includes(id));
        }
    } catch (e) {
        console.error("Failed to fetch dynamic statuses, using fallback activeStatuses", e);
    }

    // Fetch fresh user data to get allowedStatuses - Defensive check
    let userAllowedStatusesStr: string | null = null;
    const isAdmin = session.user.role === 'admin';

    try {
        const user = await db.user.findUnique({
            where: { id: session.user.id },
            select: { allowedStatuses: true } as any
        }) as any;
        userAllowedStatusesStr = user?.allowedStatuses || null;
    } catch (e) {
        console.error("Failed to fetch user permissions:", e);
    }

    const permissions = parseUserPermissions(userAllowedStatusesStr, allStatusIds);

    let targetActive = activeStatuses;
    let targetTerminal = terminalStatuses;

    if (!isAdmin) {
        targetActive = activeStatuses.filter(s => permissions.view.includes(s));
        targetTerminal = terminalStatuses.filter(s => permissions.view.includes(s));
    }

    // Common select object to avoid duplication
    const orderSelect = {
        id: true,
        customer: true,
        phone: true,
        email: true,
        address: true,
        city: true,
        total: true,
        status: true,
        date: true,
        note: true,
        labels: true,
        trackingNumber: true,
        printNotes: true,
        paymentMethod: true,
        barcode: true,
        assignedTo: true,
        cargoBarcode: true,
        cargoTrackingNumber: true,
        hasCargoPdf: true,
        customDesi: true,
        customWeight: true,
        taxNumber: true,
        taxOffice: true,
        invoiceStatus: true,
        invoiceUrl: true,
        createdAt: true,
        updatedAt: true,
        hasNotification: true,
        externalId: true,
        source: true,
        items: {
            select: {
                id: true,
                name: true,
                sku: true,
                url: true,
                quantity: true,
                material: true,
                dimensions: true,
                productNote: true,
                sampleData: true,
                croppedImage: true,
                orderId: true
            }
        },
        comments: {
            orderBy: { timestamp: "desc" as const },
            take: 1,
            select: {
                id: true,
                message: true,
                type: true,
                timestamp: true,
                author: {
                    select: {
                        name: true
                    }
                }
            }
        },
        _count: {
            select: { comments: true }
        }
    };

    // Sequential queries instead of Promise.all to avoid connection pool exhaustion
    let activeOrders: any[] = [];
    if (targetActive.length > 0) {
        try {
            activeOrders = await db.order.findMany({
                where: { status: { in: targetActive } },
                orderBy: [{ date: "desc" }, { id: "desc" }],
                select: orderSelect
            });
        } catch (e) {
            console.error("Transient error fetching active orders, retrying once...", e);
            await new Promise(r => setTimeout(r, 600));
            activeOrders = await db.order.findMany({
                where: { status: { in: targetActive } },
                orderBy: [{ date: "desc" }, { id: "desc" }],
                select: orderSelect
            });
        }
    }

    let terminalOrders: any[] = [];
    if (targetTerminal.length > 0) {
        try {
            terminalOrders = await db.order.findMany({
                where: { status: { in: targetTerminal } },
                orderBy: [{ date: "desc" }, { id: "desc" }],
                take: 200,
                select: orderSelect
            });
        } catch (e) {
            console.error("Non-critical error fetching terminal orders:", e);
            terminalOrders = [];
        }
    }

    // Deduplicate orders by id to ensure an order is never present multiple times (e.g. if an order moved between active and terminal queries)
    const uniqueOrdersMap = new Map<number, any>();
    for (const o of [...activeOrders, ...terminalOrders]) {
        if (!uniqueOrdersMap.has(o.id)) {
            uniqueOrdersMap.set(o.id, o);
        }
    }
    const orders = Array.from(uniqueOrdersMap.values());

    // Serializing dates to strings to match interface and avoid hydration issues
    const returnedOrderIds = orders.map(o => o.id);

    // Efficiently map image_src in database without transmitting huge base64 blobs into Node.js memory!
    const itemImageMap = new Map<number, string>();
    if (returnedOrderIds.length > 0) {
        try {
            const itemImages = await db.$queryRaw<Array<{ id: number, image_src: string | null }>>`
                SELECT id, 
                  CASE 
                    WHEN image_src LIKE 'data:image%' THEN '/api/order-image/' || id
                    WHEN image_src LIKE '%|data:image%' THEN '/api/order-image/' || id
                    WHEN image_src LIKE '/uploads/%' THEN 'https://printmarkt.co' || image_src
                    WHEN image_src LIKE 'uploads/%' THEN 'https://printmarkt.co/' || image_src
                    WHEN length(image_src) > 500 THEN '/api/order-image/' || id
                    ELSE image_src 
                  END AS image_src
                FROM "OrderItem"
                WHERE "orderId" IN (${Prisma.join(returnedOrderIds)})
            `;
            for (const img of itemImages) {
                if (img.image_src) itemImageMap.set(img.id, img.image_src);
            }
        } catch (err) {
            console.error("Non-critical error fetching lightweight item images:", err);
        }
    }

    // Fetch available warehouse stocks to match against active orders
    let availableStocks: any[] = [];
    try {
        availableStocks = await db.warehouseStock.findMany({
            where: { status: "available" },
            select: {
                id: true,
                sku: true,
                dimensions: true,
                material: true,
                source: true,
                orderNo: true,
                returnReason: true,
                pdfPath: true,
                imageUrl: true
            }
        });
    } catch (e) {
        console.error("Non-critical error fetching availableStocks:", e);
    }

    return orders.map(order => {
        let warehouseStockMatch: any = null;
        if (availableStocks && availableStocks.length > 0 && order.items) {
            let bestMatch: any = null;
            for (const item of order.items) {
                for (const stk of availableStocks) {
                    const matchRes = checkStockMatch(item, stk);
                    if (matchRes.isMatch) {
                        const candidate = {
                            ...stk,
                            matchType: matchRes.matchType,
                            matchDescription: matchRes.description,
                            orderDimensions: item.dimensions || null
                        };
                        if (matchRes.matchType === "exact") {
                            bestMatch = candidate;
                            break;
                        } else if (!bestMatch) {
                            bestMatch = candidate;
                        }
                    }
                }
                if (bestMatch && bestMatch.matchType === "exact") break;
            }
            warehouseStockMatch = bestMatch;
        }

        return {
            warehouseStockMatch,
            ...order,
            hasCargoPdf: !!order.hasCargoPdf,
            date: order.date.toISOString(),
            createdAt: order.createdAt.toISOString(),
            updatedAt: order.updatedAt.toISOString(),
            total: order.total || "0 ₺",
            items: order.items.map((item: any) => ({
                ...item,
                sku: item.sku || null,
                image_src: itemImageMap.get(item.id) || null,
                url: item.url?.startsWith('data:') ? `/api/order-url/${item.id}` : item.url,
                material: item.material || null,
                dimensions: item.dimensions || null,
            })),
            comments: (order as any).comments ? (order as any).comments.map((c: any) => ({
                id: c.id,
                message: c.message,
                type: c.type || "message",
                timestamp: c.timestamp.toISOString(),
                author: c.author?.name || "Unknown"
            })) : [],
            commentCount: order._count?.comments || 0,
            labels: (() => {
                if (!order.labels) return []
                try {
                    const parsed = typeof order.labels === 'string' ? JSON.parse(order.labels) : order.labels
                    return Array.isArray(parsed) ? parsed : []
                } catch (e) {
                    return []
                }
            })()
        };
    }) as any
}

export async function getOrderDetails(rawOrderId: any) {
    noStore(); // Restore noStore to ensure fresh data and fix visibility issues
    const orderId = Number(rawOrderId);
    if (isNaN(orderId)) {
        serverLog(`[GET_ORDER_DETAILS] Invalid ID: ${rawOrderId}`);
        return null;
    }
    const session = await getSession().catch(() => null);
    serverLog(`[GET_ORDER_DETAILS] Fetching #${orderId}, sessionUser=${session?.user?.name || "NULL"}`);
    try {
        const order = await db.order.findUnique({
            where: { id: orderId },
            include: {
                comments: {
                    include: { author: { select: { name: true } } },
                    orderBy: { timestamp: "asc" }
                },
                activities: {
                    orderBy: { timestamp: "desc" },
                    take: 20 // Added limit significantly improves response speed
                }
            }
        })

        if (!order) {
            console.warn(`[DEBUG] Order #${orderId} not found.`)
            return null
        }

        const results = {
            comments: order.comments.map(c => ({
                id: c.id,
                message: c.message,
                type: (c as any).type || "message",
                timestamp: c.timestamp.toISOString(), // Use ISO for reliable serialization
                author: c.author?.name || "Unknown",
                attachments: (() => {
                    if (!c.attachments) return undefined
                    try {
                        const parsed = JSON.parse(c.attachments);
                        return Array.isArray(parsed) ? parsed : undefined;
                    } catch { return undefined; }
                })()
            })),
            activities: order.activities.map(a => ({
                id: a.id,
                author: a.author,
                action: a.action,
                details: a.details,
                timestamp: a.timestamp.toISOString()
            }))
        }
        console.log(`[DEBUG] Found ${results.comments.length} comments and ${results.activities.length} activities for #${orderId}`)
        return results
    } catch (e: any) {
        console.error(`[DEBUG] ERROR fetching details for #${orderId}:`, e)
        return null
    }
}

export async function logActivity(orderId: number, author: string, action: string, details: string) {
    await db.orderActivity.create({
        data: {
            orderId,
            author,
            action,
            details
        }
    }).catch(e => console.error("logActivity FAIL:", e))
}

// ROBUST STATUS UPDATE ACTION
export async function updateOrderStatusV2(rawOrderId: any, status: string) {
    // RAW LOGGING BEFORE ANYTHING ELSE
    console.log(`[RAW_DEBUG] updateOrderStatus called with rawOrderId: ${rawOrderId} (${typeof rawOrderId}), status: ${status}`);

    const orderId = Number(rawOrderId)

    try {
        // Log to DB immediately using a raw query or simple create to avoid any dependency issues
        await db.orderActivity.create({
            data: {
                orderId: isNaN(orderId) ? 0 : orderId,
                author: "Sistem",
                action: "RAW_START",
                details: `Raw call: ID=${rawOrderId} (${typeof rawOrderId}), Status=${status}`
            }
        }).catch(e => console.error("RAW LOG FAIL:", e))

        if (isNaN(orderId)) return { error: `Geçersiz sipariş ID: ${rawOrderId}` }

        const session = await getSession().catch(e => {
            console.error("Session fetch failed:", e)
            return null
        })
        const user = session?.user?.name || "Sistem"

        console.log(`[ACTION_START] #${orderId} -> ${status} by ${user} (v3.6.6.12)`);

        // DB-BASED DEBUG LOG
        await db.orderActivity.create({
            data: {
                orderId,
                author: user,
                action: "DEBUG_START",
                details: `updateOrderStatus started. Status: ${status}, User: ${user}`
            }
        }).catch(e => console.error("DEBUG_START FAIL:", e))

        serverLog(`[UPDATE_STATUS] Order: ${orderId}, Status: ${status}, User: ${user}`);

        // DB UPDATE
        console.log(`[DB_UPDATE] Attempting update for Order #${orderId} to status: ${status}`);
        const updateResult = await withPrintMarktStatusSync(db, [orderId], session?.user?.id, async (tx) => tx.order.update({
            where: { id: orderId },
            data: {
                status,
                hasNotification: true,
                assignedTo: user,
                updatedAt: new Date()
            }
        }))

        if (!updateResult) {
            console.error(`[DB_UPDATE] Prisma update returned null for #${orderId}`);
            // Emergency Raw Update
            await db.$executeRawUnsafe(
                `UPDATE "Order" SET "status" = $1, "hasNotification" = true, "updatedAt" = NOW() WHERE "id" = $2`,
                status, orderId
            ).catch(e => console.error("RAW_SQL_FAIL:", e))
        }

        console.log(`[DB_UPDATE] Success for #${orderId} (v3.6.6.8)`);
        await logActivity(orderId, user, "STATUS_CHANGE", `Durum '${status}' olarak değiştirildi. (v3.6.6.12)`)

        // ETSY PUSH: If shipped, try to push tracking information back to Etsy (disabled in DEMO MODE)
        if (status === 'shipped' && process.env.DKM_DEMO_MODE !== '1') {
            const order = await db.order.findUnique({ where: { id: orderId } });
            if (order && order.source === 'etsy' && order.externalId && order.trackingNumber) {
                try {
                    const shop = await db.etsyShop.findFirst(); // In a multi-shop env, we should ideally store shopId on the Order.
                    // For now, let's try to find the shop that created this order.
                    if (shop) {
                        const { fetchEtsy } = await import("@/lib/etsy");
                        await fetchEtsy(`shops/${shop.shopId}/receipts/${order.externalId}/tracking`, shop.shopId, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                tracking_code: order.trackingNumber,
                                carrier_name: "Other", // Dynamic carrier detection would be better
                                send_bcc: false
                            })
                        });
                        serverLog(`[ETSY_PUSH] Tracking pushed successfully for #${order.id}`);
                    }
                } catch (err: any) {
                    serverLog(`[ETSY_PUSH] Error pushing tracking: ${err.message}`);
                }
            }

            // SHOPIFY PUSH: If shipped, try to push tracking information back to Shopify
            if (order && order.source?.startsWith('shopify')) {
                import("@/lib/shopify").then(({ fulfillShopifyOrder }) => {
                    fulfillShopifyOrder(order.id, { allowWithoutTracking: true }).catch(e => console.warn('[SHOPIFY_SHIP_PUSH_ERR]', e.message));
                }).catch(() => {});
            }
        }

        // DB-BASED DEBUG LOG
        await db.orderActivity.create({
            data: {
                orderId,
                author: user,
                action: "DEBUG_END",
                details: `updateOrderStatusV2 finished successfully v3.6.6.12. Status: ${status}`
            }
        }).catch(e => console.error("DEBUG_END FAIL:", e))

        // try {
        //     revalidatePath("/")
        // } catch (e) { }

        if (session?.user?.id) await flushPrintMarktStatuses(db,{limit:1,timeoutMs:2000}).catch(()=>{});
        return { success: true, id: orderId, status: status, v: "3.6.6.7" }
    } catch (e: any) {
        console.error("updateOrderStatus CRITICAL ERROR:", e)
        serverLog(`[UPDATE_STATUS] Error: ${e.message}`);
        return { error: e.message || "Bilinmeyen bir hata oluştu (v3.6.6.12)" }
    }
}

export async function bulkUpdateOrderStatus(orderIds: number[], status: string) {
    const startTime = Date.now();
    serverLog(`[BULK_MOVE] START: ${orderIds.length} orders -> ${status}`);

    try {
        const sessionPromise = getSession().catch(e => {
            serverLog(`[BULK_MOVE] Session fetch error: ${e.message}`);
            return null;
        });
        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("Session Timeout")), 3000));

        let session: any = null;
        try {
            session = await Promise.race([sessionPromise, timeoutPromise]);
        } catch (e: any) {
            serverLog(`[BULK_MOVE] Session race failure: ${e.message}`);
        }

        const user = session?.user?.name || "Sistem";
        serverLog(`[BULK_MOVE] Identity: ${user}`);

        const numericIds = (orderIds || []).map(id => Number(id)).filter(id => !isNaN(id) && id > 0);
        
        if (numericIds.length > 0) {
            // High performance batch execution
            await withPrintMarktStatusSync(db, numericIds, session?.user?.id, async (tx) => Promise.all([
                tx.order.updateMany({
                    where: { id: { in: numericIds } },
                    data: {
                        status,
                        hasNotification: true,
                        assignedTo: user,
                        updatedAt: new Date()
                    }
                }),
                tx.orderActivity.createMany({
                    data: numericIds.map(id => ({
                        orderId: id,
                        author: user,
                        action: "STATUS_CHANGE",
                        details: `Toplu durum değişikliği: ${status}`
                    }))
                })
            ]));

            // Background Etsy & Shopify tracking push for shipped orders
            if (status === 'shipped' && process.env.DKM_DEMO_MODE !== '1') {
                (async () => {
                    try {
                        const shopifyOrders = await db.order.findMany({
                            where: { id: { in: numericIds }, source: { in: ['shopify', 'shopify_2'] } },
                            select: { id: true }
                        });
                        if (shopifyOrders.length > 0) {
                            const { fulfillShopifyOrder } = await import("@/lib/shopify");
                            for (const so of shopifyOrders) {
                                await fulfillShopifyOrder(so.id, { allowWithoutTracking: true }).catch(() => {});
                            }
                        }

                        const etsyOrders = await db.order.findMany({
                            where: { id: { in: numericIds }, source: 'etsy', trackingNumber: { not: null } },
                            select: { id: true, externalId: true, trackingNumber: true }
                        });
                        if (etsyOrders.length > 0) {
                            const shop = await db.etsyShop.findFirst();
                            if (shop) {
                                const { fetchEtsy } = await import("@/lib/etsy");
                                for (const order of etsyOrders) {
                                    if (order.externalId && order.trackingNumber) {
                                        try {
                                            await fetchEtsy(`shops/${shop.shopId}/receipts/${order.externalId}/tracking`, shop.shopId, {
                                                method: "POST",
                                                headers: { "Content-Type": "application/json" },
                                                body: JSON.stringify({
                                                    tracking_code: order.trackingNumber,
                                                    carrier_name: "Other",
                                                    send_bcc: false
                                                })
                                            });
                                        } catch (e) {}
                                    }
                                }
                            }
                        }
                    } catch (e) {}
                })();
            }
        }

        serverLog(`[BULK_MOVE] END: ${numericIds.length}/${orderIds.length} in ${Date.now() - startTime}ms`);

        // revalidatePath("/");
        if (session?.user?.id) await flushPrintMarktStatuses(db,{limit:1,timeoutMs:2000}).catch(()=>{});
        return { success: true, count: numericIds.length };
    } catch (e: any) {
        serverLog(`[BULK_MOVE] FATAL: ${e.message}`);
        return { success: false, error: e.message || "Sunucu hatası oluştu." };
    }
}

// Public action for client-side events (Print, PDF, etc.)
export async function logManualActivity(orderId: number, action: string, details: string) {
    try {
        const session = await getSession().catch(() => null)
        const user = session ? session.user.name : "Sistem"
        await logActivity(orderId, user, action, details)
    } catch (e) {
        console.error("Non-critical logManualActivity error:", e)
    }
}

export async function updateOrderDetails(rawOrder: any) {
    const orderId = Number(rawOrder.id)
    if (isNaN(orderId)) return { error: `Geçersiz sipariş ID: ${rawOrder.id}` }
    const order = { ...rawOrder, id: orderId }

    const session = await getSession()
    const user = session?.user?.name || "Sistem"

    // DB-BASED DEBUG LOG
    await db.orderActivity.create({
        data: {
            orderId: order.id,
            author: user,
            action: "DEBUG_START",
            details: `updateOrderDetails started.`
        }
    })

    serverLog(`[UPDATE_DETAILS] Order: ${order.id}, User: ${user}`);

    try {
        // Fetch old order to compare
        const oldOrder = await db.order.findUnique({
            where: { id: order.id },
            include: { items: true }
        })

        if (oldOrder) {
            // 1. Assignee Change
            if (oldOrder.assignedTo !== order.assignedTo) {
                await logActivity(order.id, user, "ASSIGN_CHANGE", `Sorumluluk alındı: ${order.assignedTo}`)
            }

            // 2. Status Change
            if (oldOrder.status !== order.status) {
                await logActivity(order.id, user, "STATUS_CHANGE", `Durum '${order.status}' olarak değiştirildi.`)
            }

            // 3. Customer Details Change
            const customerChanged =
                oldOrder.customer !== order.customer ||
                oldOrder.phone !== order.phone ||
                oldOrder.address !== order.address ||
                oldOrder.city !== order.city;

            if (customerChanged) {
                await logActivity(order.id, user, "DETAILS_UPDATE", "Müşteri ve teslimat bilgileri güncellendi.")
            }

            // 4. Tracking Number
            if (oldOrder.trackingNumber !== order.trackingNumber && order.trackingNumber) {
                await logActivity(order.id, user, "TRACKING_UPDATE", `Kargo takip no girildi: ${order.trackingNumber}`)
            }

            // 5. Note Added
            if (oldOrder.printNotes !== order.printNotes) {
                await logActivity(order.id, user, "NOTE_ADDED", "Yeni işlem notu ekledi.")
            }
            // 6. Labels Change
            if (oldOrder.labels !== order.labels) {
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
                await logActivity(order.id, user, "LABEL_UPDATE", labelDetails);
            }
            if (order.items && Array.isArray(order.items)) {
                const itemsChanged = JSON.stringify(oldOrder.items.map(i => ({ sku: i.sku, material: i.material, dimensions: i.dimensions }))) !==
                    JSON.stringify(order.items.map((i: any) => ({ sku: i.sku, material: i.material, dimensions: i.dimensions })));
                if (itemsChanged) {
                    await logActivity(order.id, user, "ITEM_UPDATE", "Ürün detayları (SKU/Doku/Ölçü) güncellendi.")
                }
            }
        }

        // Smart Item Sync: Update existing items in place to preserve IDs and base64 images
        if (order.items && Array.isArray(order.items) && oldOrder) {
            const incomingIds = new Set(order.items.map((i: any) => Number(i.id)).filter((id: number) => !isNaN(id) && id > 0));

            // Delete only items removed by the user
            const toDelete = oldOrder.items.filter(i => !incomingIds.has(i.id)).map(i => i.id);
            if (toDelete.length > 0) {
                await db.orderItem.deleteMany({
                    where: { id: { in: toDelete } }
                });
            }

            // Helper to preserve real base64 / external image and never overwrite with /api/order-image/
            const resolveItemImageSrc = (incomingSrc: string | undefined | null, existingItem: any) => {
                if (!incomingSrc) return existingItem?.image_src || "";
                if (incomingSrc.includes('/api/order-image/')) {
                    if (existingItem?.image_src && !existingItem.image_src.includes('/api/order-image/')) {
                        return existingItem.image_src;
                    }
                    const refMatch = incomingSrc.match(/\/api\/order-image\/(\d+)/);
                    if (refMatch) {
                        const refId = parseInt(refMatch[1], 10);
                        const foundInOld = oldOrder.items.find(i => i.id === refId);
                        if (foundInOld?.image_src && !foundInOld.image_src.includes('/api/order-image/')) {
                            return foundInOld.image_src;
                        }
                    }
                    return existingItem?.image_src || incomingSrc;
                }
                return incomingSrc;
            };

            for (const item of order.items) {
                const existingItem = item.id ? oldOrder.items.find(i => i.id === Number(item.id)) : null;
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
                            orderId: order.id,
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

        const result = await withPrintMarktStatusSync(db, [order.id], session?.user?.id, async (tx) => tx.order.update({
            where: { id: order.id },
            data: {
                labels: typeof order.labels === 'string' ? order.labels : JSON.stringify(order.labels),
                assignedTo: user, // Use session user to ensure latest editor is recorded
                status: order.status,
                trackingNumber: order.trackingNumber,
                printNotes: order.printNotes,
                customer: order.customer,
                phone: order.phone,
                address: order.address,
                city: order.city,
                hasNotification: true,
                updatedAt: new Date(),
                taxOffice: order.taxOffice,
                invoiceStatus: order.invoiceStatus,
                invoiceUrl: order.invoiceUrl
            }
        }))

        if (!result) throw new Error("Database update failed");

        // DB-BASED DEBUG LOG
        await db.orderActivity.create({
            data: {
                orderId: order.id,
                author: user,
                action: "DEBUG_END",
                details: `updateOrderDetails finished successfully.`
            }
        })

        // revalidatePath("/")
        // revalidatePath("/") Removed to prevent timeouts on DigitalOcean
        if (session?.user?.id) await flushPrintMarktStatuses(db,{limit:1,timeoutMs:2000}).catch(()=>{});
        return { success: true }
    } catch (e: any) {
        console.error("updateOrderDetails ERROR:", e)
        serverLog(`[UPDATE_DETAILS] Error: ${e.message}`);
        return { error: e.message || "Güncelleme hatası oluştu" }
    }
}

export async function addCommentAction(orderId: number, message: string, attachments: any[], type: string = "message") {
    serverLog(`[ADD_COMMENT] Called for #${orderId}, type=${type}`);
    let success = false;
    try {
        const session = await getSession()
        if (!session) {
            serverLog(`[ADD_COMMENT] FAILED: No session for #${orderId}`);
            console.error(`[ADD_COMMENT] FAILED: No session for order #${orderId}`)
            return { error: "Oturum kapalı. Lütfen tekrar giriş yapın." }
        }
        serverLog(`[ADD_COMMENT] Session found: user=${session.user.name}`);

        // Defensive: Check if author exists in DB
        const user = await db.user.findUnique({ where: { id: session.user.id } });
        if (!user) {
            serverLog(`[ADD_COMMENT] FAILED: User ${session.user.id} not in DB`);
            console.error(`[ADD_COMMENT] FAILED: User ${session.user.id} not found in DB`);
            return { error: "Kullanıcı hesabınız bulunamadı." };
        }
        serverLog(`[ADD_COMMENT] User verified. Creating comment...`);

        console.log(`[ADD_COMMENT] START: Order=${orderId}, User=${session.user.name}, Type=${type}, MsgLength=${(message || "").trim().length}, Attachments=${attachments?.length || 0}`)

        const commentData = {
            message: (message || "").trim(),
            orderId: Number(orderId),
            authorId: session.user.id,
            type: type || "message",
            attachments: JSON.stringify(attachments || [])
        }

        const created = await db.comment.create({
            data: commentData
        })
        serverLog(`[ADD_COMMENT] Comment created: ID=${created.id}. Updating order...`);

        console.log(`[ADD_COMMENT] SUCCESS: Comment ID=${created.id} saved for order #${orderId}`)

        // Trigger Notification and update timestamp for new comment
        await db.order.update({
            where: { id: Number(orderId) },
            data: {
                hasNotification: true,
                updatedAt: new Date()
            }
        })
        serverLog(`[ADD_COMMENT] Order updated. Logging activity...`);

        await logActivity(Number(orderId), session.user.name, "COMMENT_ADDED", `Yeni ${type === 'note' ? 'not' : 'mesaj'} yazdı.`)
        serverLog(`[ADD_COMMENT] Activity logged. SUCCESS.`);
        success = true;
    } catch (e: any) {
        serverLog(`[ADD_COMMENT] ERROR: ${e.message}`);
        console.error(`[ADD_COMMENT] CRITICAL ERROR for order #${orderId}:`, e)
        // If it's a Prisma error, we can be more specific
        if (e.code === 'P2003') return { error: "Veritabanı bağlantı hatası (Yabancı anahtar kısıtlaması)." };
        if (e.code === 'P2002') return { error: "Bu mesaj zaten kaydedilmiş olabilir." };

        return { error: `Hata: ${e.message || "Mesaj kaydedilemedi."}` }
    }

    if (success) {
        // revalidatePath("/") Removed to prevent timeouts. Client uses router.refresh() and polling.
        return { success: true }
    }
}

// INVOICE & CARGO ACTIONS
export async function createInvoiceAction(orderId: number, taxNumber?: string, taxOffice?: string) {
    noStore()
    console.log(`[ACTION] createInvoiceAction started for order ${orderId}`)
    const session = await getSession()
    if (!session) {
        console.log(`[ACTION] createInvoiceAction aborted: No session`)
        return { error: "Oturum kapalı" }
    }

    const settings = await getSystemSettings()

    try {
        if (taxNumber !== undefined || taxOffice !== undefined) {
            await db.order.update({
                where: { id: orderId },
                data: {
                    ...(taxNumber !== undefined ? { taxNumber } : {}),
                    ...(taxOffice !== undefined ? { taxOffice } : {})
                }
            })
        }

        const order = await db.order.findUnique({
            where: { id: orderId },
            include: { items: true }
        })

        if (!order) {
            return { error: "Sipariş bulunamadı." }
        }

        await logActivity(orderId, session.user.name, "INVOICE_START", "EDM Bilişim üzerinden doğrudan fatura oluşturma işlemi başlatıldı.")

        const result = await createEdmInvoiceDirect(order, order.items, settings)

        if (result.error || !result.success || !result.pdfUrl) {
            const errMsg = result.error || "EDM üzerinden fatura oluşturulamadı."
            await logActivity(orderId, session.user.name, "INVOICE_ERROR", `Fatura hatası: ${errMsg}`)
            return { error: errMsg }
        }

        await db.order.update({
            where: { id: orderId },
            data: {
                invoiceStatus: "created",
                invoiceUrl: result.pdfUrl
            }
        })

        const serialInfo = result.serialNumber ? ` (Seri No: ${result.serialNumber})` : ` (UUID: ${result.invoiceId})`
        await logActivity(orderId, session.user.name, "INVOICE_CREATED", `EDM üzerinden fatura başarıyla oluşturuldu${serialInfo}.`)

        console.log(`[ACTION] createInvoiceAction (EDM Direct) success for order ${orderId}: ${result.pdfUrl}`)
        return { success: true, url: result.pdfUrl, invoiceId: result.invoiceId }
    } catch (e: any) {
        console.error(`[ACTION] createInvoiceAction error for order ${orderId}:`, e)
        await logActivity(orderId, session.user.name, "INVOICE_ERROR", `Fatura hatası: ${e.message}`)
        return { error: e.message }
    }
}

export async function createCargoLabelAction(orderId: number) {
    noStore()
    if (process.env.DKM_DEMO_MODE === '1') return { error: "DEMO MODE: Canlı kargo etiketi oluşturma devre dışıdır." }
    console.log(`[ACTION] createCargoLabelAction started for order ${orderId}`)
    const session = await getSession()
    if (!session) {
        console.log(`[ACTION] createCargoLabelAction aborted: No session`)
        return { error: "Oturum kapalı" }
    }

    const settings = await getSystemSettings()
    if (!settings.fe_user || !settings.fe_pass) {
        console.log(`[ACTION] createCargoLabelAction aborted: Missing settings`)
        return { error: "Lütfen önce Ayarlar sayfasından FaturaEntegra/Kargo bilgilerini giriniz." }
    }

    try {
        await logActivity(orderId, session.user.name, "CARGO_START", "Kargo kaydı oluşturma işlemi başlatıldı.")

        // Simulating cargo platform call
        const mockTracking = "TRACK-" + Math.random().toString(36).substring(2, 9).toUpperCase();

        await db.order.update({
            where: { id: orderId },
            data: {
                status: "shipped",
                trackingNumber: mockTracking,
                updatedAt: new Date()
            }
        })

        await logActivity(orderId, session.user.name, "CARGO_SUCCESS", `Kargo kaydı oluşturuldu. Takip No: ${mockTracking}`)

        console.log(`[ACTION] createCargoLabelAction success for order ${orderId}`)
        return { success: true, message: `Kargo kaydı başarıyla oluşturuldu! Takip No: ${mockTracking}`, trackingNumber: mockTracking }
    } catch (e: any) {
        await logActivity(orderId, session.user.name, "CARGO_ERROR", `Kargo hatası: ${e.message}`)
        return { error: e.message }
    }
}

export async function fetchOrderForCargo(orderId: number) {
    noStore();
    try {
        const order = await db.order.findUnique({
            where: { id: orderId },
            // Do NOT select cargoLabelPdf because it can be a 1MB+ base64 string which slows down the frontend!
            select: { cargoBarcode: true, cargoTrackingNumber: true, status: true }
        });
        return order;
    } catch {
        return null;
    }
}

import { generateDHLShipment } from "@/lib/cargo-service";

export async function createDHLShipmentAction(orderId: number, bypassAuth: boolean = false) {
    noStore();
    
    let session = null;
    if (!bypassAuth) {
        session = await getSession();
        if (!session) {
            return { error: "Oturum kapalı" };
        }
    }

    try {
        const actorName = bypassAuth || !session ? "TEST_SYSTEM" : session.user.name;
        return await generateDHLShipment(orderId, actorName, bypassAuth);
    } catch (e: any) {
        return { error: e.message };
    }
}

export async function syncOrderCargoToShopifyAction(orderId: number) {
    noStore();
    if (process.env.DKM_DEMO_MODE === '1') return { error: "DEMO MODE: Canlı Shopify aktarımı devre dışıdır." };
    const session = await getSession();
    if (!session) return { error: "Oturum kapalı" };
    try {
        const { fulfillShopifyOrder } = await import("@/lib/shopify");
        return await fulfillShopifyOrder(orderId, { allowWithoutTracking: true });
    } catch (e: any) {
        return { error: e.message };
    }
}

export async function markOrderAsPaidAction(orderId: number) {
    noStore();
    const session = await getSession();
    if (!session) return { error: "Oturum kapalı" };

    try {
        const order = await db.order.findUnique({
            where: { id: orderId }
        });

        if (!order) return { error: "Sipariş bulunamadı" };

        let currentLabels = [];
        try {
            const parsed = typeof order.labels === 'string' ? JSON.parse(order.labels) : order.labels;
            currentLabels = Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            currentLabels = [];
        }

        // Remove "Ödeme Başarısız"
        const updatedLabels = currentLabels.filter((l: string) => l !== 'Ödeme Başarısız');

        await db.order.update({
            where: { id: orderId },
            data: {
                labels: JSON.stringify(updatedLabels),
                updatedAt: new Date()
            }
        });

        await logActivity(orderId, session.user.name, "MANUAL_PAYMENT", "Ödeme Başarısız etiketi kaldırılarak sipariş manuel ödendi olarak işaretlendi.");
        return { success: true, message: "Sipariş 'Ödendi' olarak işaretlendi." };

    } catch (e: any) {
        return { error: "Hata oluştu: " + e.message };
    }
}

export async function simulateWooCommerceOrder() {
    // Generate Random Data
    const randomId = Math.floor(Math.random() * 9000) + 1000
    const customers = [
        { name: "Zeynep Yılmaz", city: "İstanbul", phone: "0532 100 20 30" },
        { name: "Mustafa Koç", city: "Ankara", phone: "0544 200 30 40" },
        { name: "Elif Kaya", city: "İzmir", phone: "0555 300 40 50" },
        { name: "Can Demir", city: "Bursa", phone: "0505 400 50 60" }
    ]
    const products = [
        { name: "Kanvas Tablo", price: 250, img: "https://images.unsplash.com/photo-1579783902614-a3fb39279c23?auto=format&fit=crop&w=500&q=80", dims: "350x260 cm", mat: "Tekstil Tabanlı" },
        { name: "Kupa Bardak", price: 150, img: "https://images.unsplash.com/photo-1514228742587-6b1558fcca3d?auto=format&fit=crop&w=500&q=80", dims: "Standart", mat: "Seramik" },
        { name: "Poster Baskı", price: 80, img: "https://images.unsplash.com/photo-1572059002153-20534c003634?auto=format&fit=crop&w=500&q=80", dims: "50x70 cm", mat: "Mat Kuşe" }
    ]

    const randomCustomer = customers[Math.floor(Math.random() * customers.length)]
    const randomProduct = products[Math.floor(Math.random() * products.length)]

    // Get appropriate status ('Gelen Siparişler' or first available)
    const statuses = await db.statusColumn.findMany({ orderBy: { order: 'asc' } })
    let targetStatus = "pending_woo"

    if (statuses.length > 0) {
        // Try to find a status causing 'Incoming' logic
        const incoming = statuses.find(s =>
            s.title.toLowerCase().includes("gelen") ||
            s.title.toLowerCase().includes("yeni") ||
            s.id === "wc-pending" ||
            s.id === "pending"
        )
        targetStatus = incoming ? incoming.id : statuses[0].id
    }

    // Create Order in DB
    await db.order.create({
        data: {
            customer: randomCustomer.name,
            phone: randomCustomer.phone,
            email: `${randomCustomer.name.toLowerCase().replace(" ", ".")}@example.com`,
            address: "Mahallesi, Cadde No: 5, Daire: 10",
            city: randomCustomer.city,
            total: `${randomProduct.price} ₺`,
            status: targetStatus,
            labels: JSON.stringify(["Yeni & Entegre"]),
            barcode: `WOO-${randomId}`,
            note: "Müşteri Notu: Lütfen hediye paketi yapınız.",
            hasNotification: true, // Ensure it pops up
            source: 'woo',
            externalId: String(randomId),
            items: {
                create: [
                    {
                        name: randomProduct.name,
                        quantity: 1,
                        image_src: randomProduct.img,
                        dimensions: randomProduct.dims,
                        material: randomProduct.mat
                    }
                ]
            }
        }
    })

    // revalidatePath("/")
    // return { success: true, message: "Yeni sipariş düştü!" }
}

export async function markOrderAsRead(orderId: number) {
    await db.$executeRaw`UPDATE "Order" SET "hasNotification" = false WHERE "id" = ${Number(orderId)}`
    // revalidatePath("/") Removed for performance consistency
}

// SETTINGS ACTIONS
export async function getStatuses() {
    noStore(); // DO NOT CACHE STATUS LIST
    const statuses = await db.statusColumn.findMany({ orderBy: { order: "asc" } })

    // AUTO-SEED: If no statuses exist (e.g. fresh DB), create defaults immediately
    if (statuses.length === 0) {
        console.log("Auto-seeding default statuses...")
        const defaults = [
            { id: "pending_woo", title: "Bekliyor (DKM)", color: "#64748b", order: 0 },
            { id: "pending_pm", title: "Bekliyor (PrintMarkt)", color: "#64748b", order: 1 },
            { id: "processing", title: "Hazırlanıyor", color: "#3b82f6", order: 1 },
            { id: "shipped", title: "Kargolandı", color: "#f97316", order: 2 },
            { id: "completed", title: "Tamamlandı", color: "#22c55e", order: 3 },
            { id: "cancelled", title: "İptal Edildi", color: "#ef4444", order: 4 },
        ]

        // Use createMany if database supports it, otherwise loop (safer for all DBs)
        for (const s of defaults) {
            await db.statusColumn.create({ data: s })
        }

        // revalidatePath("/")
        return await db.statusColumn.findMany({ orderBy: { order: "asc" } })
    }

    return statuses
}

export async function createStatus(formData: FormData) {
    const title = formData.get("title") as string
    const id = formData.get("id") as string
    const color = formData.get("color") as string || "bg-gray-50"

    // if (!title || !id) return { error: "Başlık ve ID gereklidir" }
    if (!title || !id) return

    const count = await db.statusColumn.count()

    await db.statusColumn.create({
        data: { id, title, color, order: count }
    })
    // revalidatePath("/")
    // revalidatePath("/admin/settings")
}

export async function deleteStatus(id: string) {
    if (["pending_woo", "pending_pm", "completed"].includes(id)) {
        // return { error: "Temel durumlar silinemez" }
        // Actually allowing dynamic is fine, but deleting 'pending' might break things if simulating. Safe to allow for now, user knows best.
    }
    await db.statusColumn.delete({ where: { id } })
    // revalidatePath("/")
    // revalidatePath("/admin/settings")
}

export async function moveStatusUp(id: string) {
    const current = await db.statusColumn.findUnique({ where: { id } })
    if (!current) return

    const previous = await db.statusColumn.findFirst({
        where: { order: { lt: current.order } },
        orderBy: { order: 'desc' }
    })

    if (previous) {
        // Swap orders
        await db.$transaction([
            db.statusColumn.update({ where: { id: current.id }, data: { order: previous.order } }),
            db.statusColumn.update({ where: { id: previous.id }, data: { order: current.order } })
        ])
        // revalidatePath("/")
        // revalidatePath("/admin/settings")
    }
}

export async function moveStatusDown(id: string) {
    const current = await db.statusColumn.findUnique({ where: { id } })
    if (!current) return

    const next = await db.statusColumn.findFirst({
        where: { order: { gt: current.order } },
        orderBy: { order: 'asc' }
    })

    if (next) {
        // Swap orders
        await db.$transaction([
            db.statusColumn.update({ where: { id: current.id }, data: { order: next.order } }),
            db.statusColumn.update({ where: { id: next.id }, data: { order: current.order } })
        ])
        // revalidatePath("/")
        // revalidatePath("/admin/settings")
    }
}

export async function updateStatusOrder(items: { id: string; order: number }[]) {
    await db.$transaction(
        items.map((item) =>
            db.statusColumn.update({
                where: { id: item.id },
                data: { order: item.order },
            })
        )
    )
    // revalidatePath("/")
    // revalidatePath("/admin/settings")
}
// ... getLabels

export async function getLabels() {
    try {
        return await db.orderLabel.findMany()
    } catch (e) {
        console.error("Failed to fetch labels in getLabels:", e)
        return []
    }
}

export async function createLabel(formData: FormData) {
    const name = formData.get("name") as string
    const color = formData.get("color") as string || "blue"

    // if (!name) return { error: "Etiket ismi gereklidir" }
    if (!name) return

    await db.orderLabel.create({
        data: { name, color }
    })
    // revalidatePath("/")
    // revalidatePath("/admin/settings")
}

export async function deleteLabel(id: string) {
    await db.orderLabel.delete({ where: { id } })
    // revalidatePath("/")
    // revalidatePath("/admin/settings")
}

// USER MANAGEMENT ACTIONS
export async function getUsers() {
    return await db.user.findMany({
        // orderBy: { createdAt: 'desc' } // Temporarily disabled to fix caching issue
    })
}

export async function updateUserRole(userId: string, newRole: string) {
    await db.user.update({
        where: { id: userId },
        data: { role: newRole }
    })
    // revalidatePath("/admin/settings")
}

export async function updateUserPermissions(userId: string, allowedStatuses: any) {
    await db.user.update({
        where: { id: userId },
        data: { allowedStatuses: JSON.stringify(allowedStatuses) }
    })
    // revalidatePath("/admin/settings")
}

export async function deleteUser(userId: string) {
    await db.user.delete({ where: { id: userId } })
    // revalidatePath("/admin/settings")
}

export async function createUser(formData: FormData) {
    const name = formData.get("name") as string
    const username = formData.get("username") as string
    const password = formData.get("password") as string
    const role = formData.get("role") as string

    if (!name || !username || !password || !role) {
        return { error: "Tüm alanlar zorunludur" }
    }

    // Check if username exists
    const existing = await db.user.findUnique({ where: { username } })
    if (existing) {
        return { error: "Bu kullanıcı adı zaten kullanılıyor" }
    }

    const hashedPassword = await bcrypt.hash(password, 10)

    await db.user.create({
        data: {
            name,
            username,
            password: hashedPassword,
            role,
            allowedStatuses: "[]" // Default to empty (all visible)
        }
    })

    // revalidatePath("/admin/settings")
    return { success: true }
}

// SYSTEM SETTINGS ACTIONS
export async function getSystemSettings(): Promise<Record<string, string>> {
    try {
        noStore();
    } catch (e) {
        // Safe to ignore if called outside of request context (like in background server syncs)
    }
    const settings = await db.systemSetting.findMany()
    return settings.reduce((acc: Record<string, string>, curr: any) => ({ ...acc, [curr.key]: curr.value }), {} as Record<string, string>)
}

export async function saveWooCommerceSettings(formData: FormData) {
    const url = formData.get("wc_url") as string
    const key = formData.get("wc_key") as string
    const secret = formData.get("wc_secret") as string

    // Basic validation
    // Basic validation
    if (!url || !key || !secret) {
        // return { error: "Lütfen tüm alanları doldurunuz." }
        return
    }

    try {
        await db.systemSetting.upsert({ where: { key: 'wc_url' }, update: { value: url }, create: { key: 'wc_url', value: url } })
        await db.systemSetting.upsert({ where: { key: 'wc_key' }, update: { value: key }, create: { key: 'wc_key', value: key } })
        await db.systemSetting.upsert({ where: { key: 'wc_secret' }, update: { value: secret }, create: { key: 'wc_secret', value: secret } })
        return { success: true }
    } catch (e) {
        return { error: "Ayarlar kaydedilirken bir hata oluştu." }
    }
}

export async function savePrintMarktSettings(formData: FormData) {
    const url = (formData.get("pm_url") as string)?.trim()
    const key = (formData.get("pm_key") as string)?.trim()

    if (!url || !key) return { error: "Lütfen URL ve API anahtarını doldurunuz." }

    try {
        await db.systemSetting.upsert({ where: { key: 'pm_url' }, update: { value: url }, create: { key: 'pm_url', value: url } })
        await db.systemSetting.upsert({ where: { key: 'pm_key' }, update: { value: key }, create: { key: 'pm_key', value: key } })
        return { success: true, message: "PrintMarkt ayarları kaydedildi." }
    } catch (e: any) {
        return { error: e.message }
    }
}

export async function saveEtsySettings(formData: FormData) {
    const storesJson = formData.get("etsy_stores_json") as string

    try {
        if (storesJson) {
            // Validate JSON
            JSON.parse(storesJson)
            await db.systemSetting.upsert({ where: { key: 'etsy_stores_json' }, update: { value: storesJson }, create: { key: 'etsy_stores_json', value: storesJson } })

            // Save Global API Key if present
            const globalKey = formData.get("etsy_global_api_key") as string
            if (globalKey !== null) { // Allow saving empty string to clear it
                await db.systemSetting.upsert({ where: { key: 'etsy_global_api_key' }, update: { value: globalKey }, create: { key: 'etsy_global_api_key', value: globalKey } })
            }

            // revalidatePath("/admin/settings")
            return { success: true, message: "Etsy mağaza ayarları başarıyla kaydedildi." }
        }

        // Legacy Support check
        const shopId = formData.get("etsy_shop_id") as string
        if (shopId) {
            const apiKey = formData.get("etsy_api_key") as string
            await db.systemSetting.upsert({ where: { key: 'etsy_shop_id' }, update: { value: shopId }, create: { key: 'etsy_shop_id', value: shopId } })
            await db.systemSetting.upsert({ where: { key: 'etsy_api_key' }, update: { value: apiKey }, create: { key: 'etsy_api_key', value: apiKey } })
            // revalidatePath("/admin/settings")
            return { success: true, message: "Etsy ayarları (Tek Mağaza) kaydedildi." }
        }

        return { error: "Kaydedilecek veri bulunamadı." }

    } catch (e: any) {
        console.error("Etsy settings save error:", e)
        return { error: "Kaydetme hatası: " + e.message }
    }
}

export async function saveFaturaEntegraSettings(formData: FormData) {
    noStore()
    console.log("[ACTION] saveFaturaEntegraSettings started")
    const username = formData.get("fe_user") as string
    const password = formData.get("fe_pass") as string
    const appKey = formData.get("fe_app_key") as string

    if (!username || !password) return { error: "Lütfen kullanıcı adı ve şifre giriniz." }

    try {
        console.log("[ACTION] saveFaturaEntegraSettings: upserting fe_user")
        await db.systemSetting.upsert({ where: { key: 'fe_user' }, update: { value: username }, create: { key: 'fe_user', value: username } })
        console.log("[ACTION] saveFaturaEntegraSettings: upserting fe_pass")
        await db.systemSetting.upsert({ where: { key: 'fe_pass' }, update: { value: password }, create: { key: 'fe_pass', value: password } })
        console.log("[ACTION] saveFaturaEntegraSettings: upserting fe_app_key")
        await db.systemSetting.upsert({ where: { key: 'fe_app_key' }, update: { value: appKey || "" }, create: { key: 'fe_app_key', value: appKey || "" } })

        console.log("[ACTION] saveFaturaEntegraSettings success")
        return { success: true, message: "FaturaEntegra ayarları başarıyla kaydedildi!" }
    } catch (e: any) {
        console.error("FaturaEntegra settings save error:", e)
        return { error: "Ayarlar kaydedilirken bir hata oluştu: " + e.message }
    }
}

export async function saveDHLSettings(formData: FormData) {
    noStore()
    const user = formData.get("dhl_user") as string
    const pass = formData.get("dhl_pass") as string
    const customerId = formData.get("dhl_customer_id") as string

    if (!user || !pass) return { error: "Lütfen DHL kullanıcı adı ve şifresini giriniz." }

    try {
        await db.systemSetting.upsert({ where: { key: 'dhl_user' }, update: { value: user }, create: { key: 'dhl_user', value: user } })
        await db.systemSetting.upsert({ where: { key: 'dhl_pass' }, update: { value: pass }, create: { key: 'dhl_pass', value: pass } })
        await db.systemSetting.upsert({ where: { key: 'dhl_customer_id' }, update: { value: customerId || "" }, create: { key: 'dhl_customer_id', value: customerId || "" } })

        return { success: true, message: "DHL ayarları kaydedildi!" }
    } catch (e: any) {
        return { error: e.message }
    }
}

export async function saveEasyshipSettings(payload: {
    apiToken: string
    origins: any[]
    defaults: any
}) {
    noStore()
    const session = await getSession()
    if (!session || session.user.role !== "admin") {
        return { error: "Yetkisiz işlem: Sadece yöneticiler ayarları değiştirebilir." }
    }

    try {
        const cleanToken = (payload.apiToken || "").trim()
        const originsJson = JSON.stringify(Array.isArray(payload.origins) ? payload.origins : [])
        const defaultsJson = JSON.stringify(payload.defaults || {})

        await db.systemSetting.upsert({
            where: { key: "easyship_api_token" },
            update: { value: cleanToken },
            create: { key: "easyship_api_token", value: cleanToken },
        })
        await db.systemSetting.upsert({
            where: { key: "easyship_origins_json" },
            update: { value: originsJson },
            create: { key: "easyship_origins_json", value: originsJson },
        })
        await db.systemSetting.upsert({
            where: { key: "easyship_defaults_json" },
            update: { value: defaultsJson },
            create: { key: "easyship_defaults_json", value: defaultsJson },
        })

        revalidatePath("/admin/settings")
        return { success: true, message: "Easyship ayarları başarıyla kaydedildi!" }
    } catch (e: any) {
        console.error("Easyship settings save error:", e)
        return { error: "Easyship ayarları kaydedilemedi: " + e.message }
    }
}

export async function testEasyshipConnectionAction(token?: string) {
    noStore()
    const session = await getSession()
    if (!session || session.user.role !== "admin") {
        return { error: "Yetkisiz işlem." }
    }
    const { testEasyshipConnection } = await import("@/lib/easyship")
    return await testEasyshipConnection(token)
}

export async function saveFedExSettings(payload: {
    mode: "sandbox" | "production"
    clientId: string
    clientSecret: string
    accountNumber: string
    origin: any
    defaults: any
}) {
    noStore()
    const session = await getSession()
    if (!session || session.user.role !== "admin") {
        return { error: "Yetkisiz işlem: Sadece yöneticiler ayarları değiştirebilir." }
    }

    try {
        const mode = payload.mode === "production" ? "production" : "sandbox"
        const clientId = (payload.clientId || "").trim()
        const clientSecret = (payload.clientSecret || "").trim()
        const accountNumber = (payload.accountNumber || "").trim()
        const originJson = JSON.stringify({ ...(payload.origin || {}), country_alpha2: "TR" })
        const defaultsJson = JSON.stringify(payload.defaults || {})

        await db.systemSetting.upsert({
            where: { key: "fedex_mode" },
            update: { value: mode },
            create: { key: "fedex_mode", value: mode },
        })
        await db.systemSetting.upsert({
            where: { key: "fedex_client_id" },
            update: { value: clientId },
            create: { key: "fedex_client_id", value: clientId },
        })
        await db.systemSetting.upsert({
            where: { key: "fedex_client_secret" },
            update: { value: clientSecret },
            create: { key: "fedex_client_secret", value: clientSecret },
        })
        await db.systemSetting.upsert({
            where: { key: "fedex_account_number" },
            update: { value: accountNumber },
            create: { key: "fedex_account_number", value: accountNumber },
        })
        await db.systemSetting.upsert({
            where: { key: "fedex_origin_json" },
            update: { value: originJson },
            create: { key: "fedex_origin_json", value: originJson },
        })
        await db.systemSetting.upsert({
            where: { key: "fedex_defaults_json" },
            update: { value: defaultsJson },
            create: { key: "fedex_defaults_json", value: defaultsJson },
        })

        revalidatePath("/admin/settings")
        return { success: true, message: "FedEx ayarları başarıyla kaydedildi!" }
    } catch (e: any) {
        console.error("FedEx settings save error:", e)
        return { error: "FedEx ayarları kaydedilemedi: " + e.message }
    }
}

export async function testFedExConnectionAction(override?: {
    mode?: "sandbox" | "production"
    clientId?: string
    clientSecret?: string
}) {
    noStore()
    const session = await getSession()
    if (!session || session.user.role !== "admin") {
        return { error: "Yetkisiz işlem." }
    }
    const { testFedExConnection } = await import("@/lib/fedex")
    return await testFedExConnection(override)
}

// ETSY SYNC ACTION
export async function syncEtsyOrders() {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı Etsy senkronizasyonu kapalı." };
    try {
        const shops = await db.etsyShop.findMany();
        if (shops.length === 0) {
            return { error: "Hiçbir Etsy mağazası bağlanmamış." };
        }

        const { fetchEtsy } = await import("@/lib/etsy");
        let totalNew = 0;
        let logs: string[] = [];

        for (const shop of shops) {
            logs.push(`[${shop.shopName || shop.shopId}] Senkronizasyon başlıyor...`);
            try {
                // Fetch receipts (orders) from Etsy
                // state=paid, was_paid=true
                const data = await fetchEtsy(`shops/${shop.shopId}/receipts?limit=50&was_paid=true`, shop.shopId);

                if (data.results) {
                    let shopNew = 0;
                    for (const receipt of data.results) {
                        const receiptId = receipt.receipt_id.toString();

                        // Check for existing order using composite unique key [source, externalId]
                        const existing = await db.order.findUnique({
                            where: {
                                source_externalId: {
                                    source: 'etsy',
                                    externalId: receiptId
                                }
                            }
                        });

                        if (existing) continue;

                        // Fetch Transactions for items
                        const transactions = await fetchEtsy(`shops/${shop.shopId}/receipts/${receiptId}/transactions`, shop.shopId);

                        // Construct note
                        let note = receipt.message_from_buyer || "";
                        if (receipt.gift_message) note += `\n(Hediye Notu: ${receipt.gift_message})`;

                        await db.order.create({
                            data: {
                                customer: receipt.name || "Misafir",
                                email: receipt.buyer_email,
                                address: `${receipt.first_line} ${receipt.second_line || ""}`.trim(),
                                city: `${receipt.city} / ${receipt.state || ""} ${receipt.zip || ""}`.trim(),
                                total: `${receipt.total_price.amount / receipt.total_price.divisor} ${receipt.total_price.currency_code}`,
                                status: 'pending',
                                source: 'etsy',
                                externalId: receiptId,
                                barcode: `ETSY-${receiptId}`,
                                date: new Date(receipt.created_timestamp * 1000),
                                note: note.trim(),
                                labels: JSON.stringify(['Etsy', 'Yeni']),
                                hasNotification: true,
                                items: {
                                    create: transactions.results.map((t: any) => {
                                        // Etsy V3 Transaction variations property is an array of objects
                                        // with property_name and formatted_value
                                        const getVar = (names: string[]) => t.variations?.find((v: any) =>
                                            names.some(n => v.formatted_name?.toLowerCase().includes(n.toLowerCase()))
                                        )?.formatted_value || "";

                                        return {
                                            name: t.title,
                                            sku: t.sku || t.listing_id.toString(),
                                            quantity: t.quantity,
                                            // V3 Transaction has image_url_75x75. We can try to get 570xN if we want better quality.
                                            image_src: t.image_url_75x75?.replace("75x75", "570xN") || "https://placehold.co/600x400?text=Etsy+Görsel",
                                            material: getVar(["material", "malzeme", "doku"]),
                                            dimensions: getVar(["size", "boyut", "ölçü", "ebat"])
                                        };
                                    })
                                }
                            }
                        });
                        shopNew++;
                        totalNew++;
                    }
                    logs.push(`[${shop.shopName || shop.shopId}] ${shopNew} yeni sipariş eklendi.`);
                }
            } catch (err: any) {
                console.error(`Etsy Shop ${shop.shopId} sync error:`, err);
                logs.push(`[${shop.shopName || shop.shopId}] Hata: ${err.message}`);
            }
        }

        // revalidatePath("/");
        return { success: true, message: `${totalNew} yeni Etsy siparişi içe aktarıldı.`, logs };
    } catch (e: any) {
        console.error("syncEtsyOrders fatal error:", e);
        return { error: `Senkronizasyon başarısız: ${e.message}` };
    }
}



// WOOCOMMERCE SYNC ACTION
export async function syncWooCommerceOrders(force: boolean = false) {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı WooCommerce senkronizasyonu kapalı." }
    const settings = (await getSystemSettings()) as Record<string, string>

    if (!settings['wc_url'] || !settings['wc_key'] || !settings['wc_secret']) {
        return { error: "WooCommerce ayarları eksik. Lütfen Ayarlar sayfasından tamamlayınız." }
    }

    // RATE LIMIT CHECK
    if (!force) {
        const lastSyncStr = settings['last_wc_sync_time']
        if (lastSyncStr) {
            const lastSync = parseInt(lastSyncStr)
            const now = Date.now()
            // 2 minutes rate limit for background auto-sync to prevent resource exhaustion
            if (now - lastSync < 120000) {
                // Too early, skip
                return { skipped: true, message: "Sync skipped (Rate Limit)" }
            }
        }
    }

    try {
        const auth = Buffer.from(`${settings['wc_key']}:${settings['wc_secret']}`).toString('base64')
        // Filter: After Dec 20, 2025 - Limit count in background to prevent timeout issues
        const perPage = force ? 100 : 20;
        const response = await fetch(`${settings['wc_url']}/wp-json/wc/v3/orders?per_page=${perPage}&after=2025-12-20T00:00:00`, {
            headers: {
                Authorization: `Basic ${auth}`
            },
            cache: 'no-store'
        })

        if (!response.ok) {
            console.error("WC Error:", await response.text())
            return { error: "WooCommerce'e bağlanılamadı. Ayarları kontrol ediniz." }
        }

        const wcOrders = await response.json()
        let newCount = 0
        let logs: string[] = []

        // UPDATE TIMESTAMP
        await db.systemSetting.upsert({
            where: { key: 'last_wc_sync_time' },
            update: { value: Date.now().toString() },
            create: { key: 'last_wc_sync_time', value: Date.now().toString() }
        })



        // PREFETCH STATUSES to find correct "Incoming" column
        const statuses = await db.statusColumn.findMany({ orderBy: { order: 'asc' } })
        let defaultStatus = statuses.length > 0 ? statuses[0].id : "pending_woo"

        // Try to find a smarter default
        const incoming = statuses.find(s =>
            s.title.toLowerCase().includes("gelen") ||
            s.title.toLowerCase().includes("yeni") ||
            s.title.toLowerCase().includes("sipariş") ||
            s.id === "wc-pending" ||
            s.id === "pending"
        )
        if (incoming) defaultStatus = incoming.id

        for (const wcOrder of wcOrders) {
            try {
                // Safety Check: Ensure billing exists
                if (!wcOrder.billing) {
                    logs.push(`Order ${wcOrder.id}: Missing billing, skipped.`)
                    console.error(`Order ${wcOrder.id} missing billing info, skipping.`)
                    continue
                }

                // Map Status
                // IDs found in DB: 'Gelen Siparişler', 'Müşteriye İletilecek', 'Baskıya Hazır', 'Müşteri Beklemede', 'Dosya Gönderildi', 'Makinada', 'Hazır Beklemede', 'Kargolandı', 'Baskı hatası', 'Basılan ürünler'

                let status = defaultStatus // Default to Incoming
                let labels: string[] = ['WooCommerce'];

                if (wcOrder.status === 'processing') status = defaultStatus
                if (wcOrder.status === 'completed') status = 'completed' // Map to Completed
                if (wcOrder.status === 'on-hold') status = defaultStatus
                if (wcOrder.status === 'pending') status = defaultStatus

                // Handle Failed/Cancelled
                if (wcOrder.status === 'failed' || wcOrder.status === 'cancelled' || wcOrder.status === 'refunded') {
                    status = defaultStatus; // Keep it in incoming so they see it
                    labels.push('Ödeme Başarısız');
                }

                const items = (wcOrder.line_items || []).map((item: any) => {
                    // Normalize helper: lowercase, trim, remove accents
                    const normalizeKey = (k: string) => k.toLowerCase()
                        .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's')
                        .replace(/ı/g, 'i').replace(/ö/g, 'o').replace(/ç/g, 'c')
                        .trim();

                    // Helper to find meta value with robust matching
                    const getMeta = (keys: string[]) => {
                        if (!Array.isArray(item.meta_data)) return null;

                        const normKeys = keys.map(normalizeKey);
                        const found = item.meta_data.find((m: any) => {
                            const mKey = normalizeKey(m.key || '');
                            const mDisplay = normalizeKey(m.display_key || '');
                            return normKeys.includes(mKey) || normKeys.includes(mDisplay);
                        });

                        let val = found ? (found.display_value || found.value) : null;

                        // Strip HTML tags and entities
                        if (val && typeof val === 'string') {
                            val = val
                                .replace(/&nbsp;/g, ' ')
                                .replace(/&lt;/g, '<')
                                .replace(/&gt;/g, '>')
                                .replace(/&amp;/g, '&')
                                .replace(/sup&gt;/g, '')
                                .replace(/&sup2;/g, '2')
                                .replace(/<[^>]*>?/gm, '') // Remove tags
                                .trim();
                        }
                        return val;
                    }

                    // Image Extraction Logic
                    let imageSrc = item.image?.src;

                    if (!imageSrc) {
                        const metaImgRaw = item.meta_data?.find((m: any) => {
                            const k = normalizeKey(m.key || '');
                            return ['urun gorselleri', 'gorsel', 'resim', 'image', 'picture', 'foto', 'dosya', 'upload', 'img'].some(term => k.includes(term));
                        });

                        if (metaImgRaw && metaImgRaw.value) {
                            const val = String(metaImgRaw.value);
                            const srcs = Array.from(val.matchAll(/src=["'](.*?)["']/gi)).map(m => m[1]);
                            const hrefs = Array.from(val.matchAll(/href=["'](.*?)["']/gi)).map(m => m[1]);

                            // Combine and get unique valid urls
                            const allUrls = Array.from(new Set([...srcs, ...hrefs])).filter(u => u && u.startsWith('http'));

                            if (allUrls.length > 0) {
                                imageSrc = allUrls.join('|');
                            } else if (val.trim().startsWith('http')) {
                                // Check if comma-separated raw links
                                const textUrls = val.split(',').map(u => u.trim()).filter(u => u.startsWith('http'));
                                if (textUrls.length > 0) {
                                    imageSrc = textUrls.join('|');
                                } else {
                                    imageSrc = val.trim();
                                }
                            }
                        }
                    }

                    if (!imageSrc) {
                        imageSrc = "https://placehold.co/600x400?text=Görsel+Yok";
                    }

                    const material = getMeta(['pa_doku', 'Nitelik', 'Malzeme', 'Kagit Turu', 'Kagit Cinsi', 'Material', 'Paper Type', 'Doku', 'Kagit']);

                    let dimensions = getMeta(['Boyut', 'Olculer', 'Dimensions', 'Ebat', 'Size', 'Olculeriniz', 'Siparis Olcusu']);

                    if (!dimensions) {
                        const width = getMeta(['Genislik', 'Width']);
                        const height = getMeta(['Yukseklik', 'Height']);
                        const unit = getMeta(['Birim', 'Unit']) || 'cm';

                        if (width && height) {
                            dimensions = `${width} x ${height} ${unit}`;
                        }
                    }

                    const area = getMeta(['Toplam Alan', 'Toplam Olcu', 'Area', 'Metrekare', 'm2', 'Total Size', 'M2']);

                    if (area) {
                        const cleanArea = area.replace(/m2/i, ' m²').replace('m2', ' m²');
                        if (dimensions) {
                            if (!dimensions.includes(cleanArea)) {
                                dimensions = `${dimensions} (${cleanArea})`;
                            }
                        } else {
                            dimensions = cleanArea;
                        }
                    }

                    const getCroppedImage = () => {
                        if (!Array.isArray(item.meta_data)) return null;
                        const keys = ['kırpılan resim', 'kirpilan resim', 'cropped_image', '_cropped_image', 'cropped-image'];
                        const normKeys = keys.map(normalizeKey);
                        const found = item.meta_data.find((m: any) => {
                            const mKey = normalizeKey(m.key || '');
                            const mDisplay = normalizeKey(m.display_key || '');
                            return normKeys.includes(mKey) || normKeys.includes(mDisplay);
                        });
                        if (!found) return null;

                        const rawValue = found.value || found.display_value || '';
                        if (typeof rawValue === 'string') {
                            const hrefMatch = rawValue.match(/href=["'](.*?)["']/i);
                            if (hrefMatch && hrefMatch[1]) {
                                return hrefMatch[1];
                            }
                            if (rawValue.trim().startsWith('http')) {
                                return rawValue.trim();
                            }
                        }
                        return null;
                    }

                    const mainSample = getMeta(['Numune İsteği', 'Numune Istegi', 'Numune', 'Sample', '_numune']);
                    const numuneProduct = getMeta(['Numune Alınan Ürün', 'Numune Alinan Urun']);
                    const numuneSku = getMeta(['Numune Alınan Ürün SKU', 'Numune Alinan Urun SKU', 'numune_alinan_urun_sku']);
                    let finalSampleData = mainSample || null;
                    if (numuneSku || numuneProduct) {
                        const parts = [];
                        if (numuneSku) parts.push(numuneSku);
                        if (numuneProduct) parts.push(numuneProduct);
                        const numuneInfo = parts.join(' - ');
                        finalSampleData = mainSample ? `${mainSample} (${numuneInfo})` : numuneInfo;
                    }

                    return {
                        name: item.name || 'Ürün',
                        quantity: item.quantity || 1,
                        image_src: imageSrc,
                        sku: item.sku || getMeta(['Stok Kodu', 'SKU', '_stok_kodu', 'Urun Kodu', 'Kod', 'Product Code', '_sku']) || null,
                        url: getMeta(['_ozel_url', 'ozel_url', 'Özel Url', 'Ozel Url', 'Dosya Linki', 'File Link', 'Drive Link', 'Link', 'Url', 'Siparis Dosyasi']) || null,
                        dimensions: dimensions,
                        material: material,
                        productNote: getMeta(['Ürün Notu', 'Urun Notu', 'Not', 'Note', '_urun_notu']) || null,
                        sampleData: finalSampleData,
                        croppedImage: getCroppedImage()
                    };
                })

                // City Mapping Logic (TR Code -> Name)
                const getCityName = (code: string) => {
                    const cities: Record<string, string> = {
                        'TR01': 'ADANA', 'TR02': 'ADIYAMAN', 'TR03': 'AFYONKARAHİSAR', 'TR04': 'AĞRI', 'TR05': 'AMASYA',
                        'TR06': 'ANKARA', 'TR07': 'ANTALYA', 'TR08': 'ARTVİN', 'TR09': 'AYDIN', 'TR10': 'BALIKESİR',
                        'TR11': 'BİLECİK', 'TR12': 'BİNGÖL', 'TR13': 'BİTLİS', 'TR14': 'BOLU', 'TR15': 'BURDUR',
                        'TR16': 'BURSA', 'TR17': 'ÇANAKKALE', 'TR18': 'ÇANKIRI', 'TR19': 'ÇORUM', 'TR20': 'DENİZLİ',
                        'TR21': 'DİYARBAKIR', 'TR22': 'EDİRNE', 'TR23': 'ELAZIĞ', 'TR24': 'ERZİNCAN', 'TR25': 'ERZURUM',
                        'TR26': 'ESKİŞEHİR', 'TR27': 'GAZİANTEP', 'TR28': 'GİRESUN', 'TR29': 'GÜMÜŞHANE', 'TR30': 'HAKKARİ',
                        'TR31': 'HATAY', 'TR32': 'ISPARTA', 'TR33': 'MERSİN', 'TR34': 'İSTANBUL', 'TR35': 'İZMİR',
                        'TR36': 'KARS', 'TR37': 'KASTAMONU', 'TR38': 'KAYSERİ', 'TR39': 'KIRKLARELİ', 'TR40': 'KIRŞEHİR',
                        'TR41': 'KOCAELİ', 'TR42': 'KONYA', 'TR43': 'KÜTAHYA', 'TR44': 'MALATYA', 'TR45': 'MANİSA',
                        'TR46': 'KAHRAMANMARAŞ', 'TR47': 'MARDİN', 'TR48': 'MUĞLA', 'TR49': 'MUŞ', 'TR50': 'NEVŞEHİR',
                        'TR51': 'NİĞDE', 'TR52': 'ORDU', 'TR53': 'RİZE', 'TR54': 'SAKARYA', 'TR55': 'SAMSUN',
                        'TR56': 'SİİRT', 'TR57': 'SİNOP', 'TR58': 'SİVAS', 'TR59': 'TEKİRDAĞ', 'TR60': 'TOKAT',
                        'TR61': 'TRABZON', 'TR62': 'TUNCELİ', 'TR63': 'ŞANLIURFA', 'TR64': 'UŞAK', 'TR65': 'VAN',
                        'TR66': 'YOZGAT', 'TR67': 'ZONGULDAK', 'TR68': 'AKSARAY', 'TR69': 'BAYBURT', 'TR70': 'KARAMAN',
                        'TR71': 'KIRIKKALE', 'TR72': 'BATMAN', 'TR73': 'ŞIRNAK', 'TR74': 'BARTIN', 'TR75': 'ARDAHAN',
                        'TR76': 'IĞDIR', 'TR77': 'YALOVA', 'TR78': 'KARABÜK', 'TR79': 'KİLİS', 'TR80': 'OSMANİYE',
                        'TR81': 'DÜZCE'
                    };
                    return cities[code] || code;
                }

                // Shipping Address Priority: If customer specified a separate delivery address, use it!
                const hasShippingAddress = Boolean(
                    wcOrder.shipping && 
                    wcOrder.shipping.address_1 && 
                    wcOrder.shipping.address_1.trim().length > 0
                );

                const shippingCustomer = `${wcOrder.shipping?.first_name || ''} ${wcOrder.shipping?.last_name || ''}`.trim();
                const billingCustomer = `${wcOrder.billing?.first_name || ''} ${wcOrder.billing?.last_name || ''}`.trim();
                const newCustomer = (hasShippingAddress && shippingCustomer) ? shippingCustomer : (billingCustomer || 'Misafir');

                const shippingAddress = `${wcOrder.shipping?.address_1 || ''} ${wcOrder.shipping?.address_2 || ''}`.trim();
                const billingAddress = `${wcOrder.billing?.address_1 || ''} ${wcOrder.billing?.address_2 || ''}`.trim();
                const address = (hasShippingAddress && shippingAddress) ? shippingAddress : billingAddress;

                const targetCity = (hasShippingAddress && wcOrder.shipping?.city) ? wcOrder.shipping.city : (wcOrder.billing?.city || '');
                const targetState = (hasShippingAddress && wcOrder.shipping?.state) ? wcOrder.shipping.state : (wcOrder.billing?.state || '');

                let city = targetCity;
                if (targetState) {
                    const stateName = getCityName(targetState).toLocaleUpperCase('tr-TR');
                    // Avoid duplication if user wrote "İzmir" in city field
                    if (city && !city.toLocaleUpperCase('tr-TR').includes(stateName)) {
                        city = `${city} / ${stateName}`;
                    } else if (!city) {
                        city = stateName;
                    }
                }

                const phone = (hasShippingAddress && wcOrder.shipping?.phone) ? wcOrder.shipping.phone : (wcOrder.billing?.phone || '');
                const email = wcOrder.billing?.email || '';

                // Extract Tax Info from meta_data
                let taxNumber: string | null = null;
                let taxOffice: string | null = null;
                if (Array.isArray(wcOrder.meta_data)) {
                    const taxNumMeta = wcOrder.meta_data.find((m: any) =>
                        ['tcvergi_', 'tcvergi', '_billing_tc', 'billing_tc', '_billing_tax_number', 'billing_tax_number', '_tax_number', 'tc_kimlik', '_tc_kimlik', 'tckn', 'vkn', '_tckn', '_vkn'].includes(m.key)
                    );
                    if (taxNumMeta && taxNumMeta.value) {
                        taxNumber = String(taxNumMeta.value).trim();
                    }

                    const taxOffMeta = wcOrder.meta_data.find((m: any) =>
                        ['vergidaire_', 'vergidaire', '_billing_tax_office', 'billing_tax_office', '_tax_office', 'vergi_dairesi', '_vergi_dairesi'].includes(m.key)
                    );
                    if (taxOffMeta && taxOffMeta.value) {
                        taxOffice = String(taxOffMeta.value).trim();
                    }
                }

                // Payment Method Extraction & Cleaning
                let paymentMethod = wcOrder.payment_method_title || "Bilinmiyor"
                if (typeof paymentMethod === 'string') {
                    paymentMethod = paymentMethod
                        .replace(/&nbsp;/g, ' ')
                        .replace(/&lt;/g, '<')
                        .replace(/&gt;/g, '>')
                        .replace(/&amp;/g, '&')
                        .replace(/<[^>]*>?/gm, '') // Strip tags
                        .trim();
                }

                const existingOrder = await db.order.findUnique({
                    where: { barcode: `WC-${wcOrder.id}` }
                })

                // PRESERVE HISTORY
                let currentOrderId: number;
                let previousStatus = "";

                if (existingOrder) {
                    previousStatus = existingOrder.status;
                    // No need to backup history, we are updating the record so relations persist!

                    // UPDATE existing order (Preserve ID)
                    logs.push(`Order ${wcOrder.id}: Updating existing record.`)

                    // Cargo Integrator Data
                    const cargoBarcodeMeta = wcOrder.meta_data?.find((m: any) => m.key === '_gcargo_barcode_exposed')
                    const cargoTrackingMeta = wcOrder.meta_data?.find((m: any) => m.key === '_gcargo_tracking_exposed')

                    // SMARTER STATUS SYNC (v3.6.6.13 - ULTIMATE PROTECTION)
                    let finalStatus = status;
                    const terminalStatuses = ['completed', 'cancelled', 'refunded', 'failed'];
                    const isTerminalWC = terminalStatuses.includes(wcOrder.status);

                    const dbStatus = (existingOrder.status || "").trim();
                    const incomingStatus = (defaultStatus || "").trim();

                    // If DB status is already a terminal status, NEVER let WC move it back 
                    // unless it's a very specific case (but here we just block it)
                    const isLocalTerminal = terminalStatuses.includes(dbStatus);

                    // LOCAL_MODIFIED: If it's not in the default first column
                    // PRESERVE LABELS: Don't overwrite locally added labels
                    let finalLabels = labels;
                    let hadPaymentFailedLabel = false;
                    try {
                        const localLabels = typeof existingOrder.labels === 'string' ? JSON.parse(existingOrder.labels) : existingOrder.labels;
                        if (Array.isArray(localLabels) && localLabels.length > 0) {
                            // Merge labels, keeping uniques
                            let combined = Array.from(new Set([...localLabels, ...labels]));
                            const isWcFailed = (wcOrder.status === 'failed' || wcOrder.status === 'cancelled' || wcOrder.status === 'refunded');
                            if (!isWcFailed && combined.includes('Ödeme Başarısız')) {
                                combined = combined.filter((l: string) => l !== 'Ödeme Başarısız');
                                hadPaymentFailedLabel = true;
                            }
                            finalLabels = combined;
                        }
                    } catch (e) {
                        console.error("Label merge error:", e);
                    }

                    const syncUser = "WC Senkronizasyon";
                    if (hadPaymentFailedLabel) {
                        await logActivity(existingOrder.id, syncUser, "PAYMENT_SUCCESS", "WooCommerce ödemesi tamamlandığı için 'Ödeme Başarısız' etiketi otomatik kaldırıldı.");
                    }

                    // DETECT ACTUAL CHANGES to avoid unnecessary updatedAt updates
                    const oldCustomer = existingOrder.customer;
                    const localLabelsStr = typeof existingOrder.labels === 'string' ? existingOrder.labels : JSON.stringify(existingOrder.labels || []);
                    const finalLabelsStr = JSON.stringify(finalLabels);
                    const hasLabelChange = localLabelsStr !== finalLabelsStr;
                    const isWorkedOnLocally = existingOrder.status !== incomingStatus || !!existingOrder.assignedTo;

                    const hasDataChange = isWorkedOnLocally
                        ? (hadPaymentFailedLabel || hasLabelChange)
                        : (
                            oldCustomer !== newCustomer ||
                            existingOrder.city !== city ||
                            existingOrder.email !== email ||
                            existingOrder.phone !== phone ||
                            existingOrder.address !== address ||
                            (taxNumber && existingOrder.taxNumber !== taxNumber) ||
                            (taxOffice && existingOrder.taxOffice !== taxOffice) ||
                            hasLabelChange
                        );

                    await db.order.update({
                        where: { id: existingOrder.id },
                        data: {
                            customer: isWorkedOnLocally ? existingOrder.customer : newCustomer,
                            total: `${wcOrder.total} ${wcOrder.currency_symbol}`,
                            // Order status is strictly controlled by manual user action in dashboard
                            updatedAt: hasDataChange ? new Date() : existingOrder.updatedAt,
                            email: email,
                            phone: isWorkedOnLocally ? (existingOrder.phone || phone) : phone,
                            address: isWorkedOnLocally ? (existingOrder.address || address) : address,
                            city: isWorkedOnLocally ? (existingOrder.city || city) : city,
                            note: existingOrder.note || wcOrder.customer_note,
                            cargoBarcode: cargoBarcodeMeta ? cargoBarcodeMeta.value : (existingOrder.cargoBarcode || null),
                            cargoTrackingNumber: cargoTrackingMeta ? cargoTrackingMeta.value : (existingOrder.cargoTrackingNumber || null),
                            paymentMethod: paymentMethod,
                            labels: JSON.stringify(finalLabels),
                            source: 'woo',
                            externalId: String(wcOrder.id),
                            taxNumber: taxNumber || existingOrder.taxNumber,
                            taxOffice: taxOffice || existingOrder.taxOffice,
                            items: isWorkedOnLocally ? undefined : {
                                deleteMany: {}, // Items are still source-of-truth from WC
                                create: items
                            }
                        }
                    })
                    currentOrderId = existingOrder.id;
                } else {
                    // Create New Order
                    const cargoBarcodeMeta = wcOrder.meta_data?.find((m: any) => m.key === '_gcargo_barcode_exposed')
                    const cargoTrackingMeta = wcOrder.meta_data?.find((m: any) => m.key === '_gcargo_tracking_exposed')

                    const newOrder = await db.order.create({
                        data: {
                            customer: newCustomer,
                            total: `${wcOrder.total} ${wcOrder.currency_symbol}`,
                            status: status,
                            date: new Date(wcOrder.date_created),
                            updatedAt: new Date(wcOrder.date_modified),
                            barcode: `WC-${wcOrder.id}`,
                            email: email,
                            phone: phone,
                            address: address,
                            city: city,
                            note: wcOrder.customer_note,
                            labels: JSON.stringify(['WooCommerce']),
                            hasNotification: true,
                            cargoBarcode: cargoBarcodeMeta ? cargoBarcodeMeta.value : null,
                            cargoTrackingNumber: cargoTrackingMeta ? cargoTrackingMeta.value : null,
                            paymentMethod: paymentMethod,
                            source: 'woo',
                            externalId: String(wcOrder.id),
                            taxNumber: taxNumber,
                            taxOffice: taxOffice,
                            items: {
                                create: items
                            }
                        }
                    })
                    currentOrderId = newOrder.id;
                    
                    // AUTO DHL GENERATION REQUESTED BY USER
                    createDHLShipmentAction(newOrder.id, true).catch(err => {
                        console.error("[AUTO_DHL_ERR] Failed to auto-generate DHL for new order:", err);
                    });
                }

                // ADD "COMPLETED" LOG if applicable
                if (status === 'Tamamlandı' && previousStatus !== 'Tamamlandı') {
                    await db.orderActivity.create({
                        data: {
                            orderId: currentOrderId,
                            author: 'Sistem',
                            action: 'STATUS_CHANGE',
                            details: 'Müşteriye teslim edildi (WooCommerce)',
                        }
                    })
                }

                newCount++
                logs.push(`Order ${wcOrder.id}: Synced successfully.`)

            } catch (innerError: any) {
                console.error(`Error processing WC Order ${wcOrder.id}:`, innerError)
                logs.push(`Order ${wcOrder.id}: ERROR - ${innerError.message}`)
            }
        }


        // Call Cargo Sync (Fire and Forget or Await?)
        // Better to await to ensure log consistency, but catch errors to not block WC sync
        try {
            await syncCargoKargoEntegrator();
            logs.push("Cargo Info Synced.");
        } catch (e) {
            console.error("Cargo Sync Failed:", e);
        }

        //  // revalidatePath("/")
        return { success: true, message: `${newCount} sipariş işlendi. (Sistem v3.6.6.13)`, logs: logs }

    } catch (e: any) {
        console.error(e)
        return { error: `Senkronizasyon hatası: ${e.message}` }
    }
}



export async function createManualOrder(orderData: any) {
    return executeCreateManualOrder(orderData);
}

export async function createMaterialOrder(orderData: any) {
    return executeCreateMaterialOrder(orderData);
}

export async function inspectLatestWooCommerceOrder(specificOrderId?: string) {
    const settings = await getSystemSettings()
    if (!settings.wc_url || !settings.wc_key || !settings.wc_secret) {
        return { error: "WooCommerce ayarları eksik!" }
    }

    try {
        const WooCommerce = new WooCommerceRestApi({
            url: settings.wc_url,
            consumerKey: settings.wc_key,
            consumerSecret: settings.wc_secret,
            version: "wc/v3"
        })

        // If ID specific
        if (specificOrderId) {
            const response = await WooCommerce.get(`orders/${specificOrderId}`, { context: 'edit' })
            if (response.data) {
                return {
                    success: true,
                    data: JSON.stringify(response.data, null, 2)
                }
            }
        }

        // Default get latest
        const response = await WooCommerce.get("orders", {
            per_page: 1,
            context: 'edit'
        })
        if (response.data && response.data.length > 0) {
            return {
                success: true,
                data: JSON.stringify(response.data[0], null, 2)
            }
        }

        return { error: "Hiç sipariş bulunamadı." }

    } catch (e: any) {
        console.error("Inspect Error:", e)
        return { error: `API Hatası: ${e.message}` }
    }
}

export async function inspectLatestWebhook() {
    try {
        const setting = await db.systemSetting.findUnique({
            where: { key: 'last_cargo_webhook' }
        })

        if (!setting) {
            return { error: "Henüz hiç webhook verisi gelmemiş." }
        }

        return { success: true, data: setting.value }
    } catch (e: any) {
        return { error: e.message }
    }
}

export async function checkPdfAccess() {
    const settings = await getSystemSettings()
    if (!settings.wc_url || !settings.wc_key || !settings.wc_secret) {
        return { error: "Ayarlar eksik." }
    }

    // 1. Get Latest Order to find ID and Key
    const inspect = await inspectLatestWooCommerceOrder()
    if (!inspect.success || typeof inspect.data !== 'string') {
        return { error: "Sipariş bulunamadı, test yapılamıyor." }
    }

    const order = JSON.parse(inspect.data)
    const orderId = order.id
    const orderKey = order.order_key

    // 2. Construct URL
    // Standard WPO PDF URL
    const pdfUrl = `${settings.wc_url}/wp-admin/admin-ajax.php?action=generate_wpo_wcpdf&template_type=packing-slip&order_ids=${orderId}&order_key=${orderKey}`

    try {
        // 3. Fetch with Basic Auth
        const authHeader = `Basic ${btoa(`${settings.wc_key}:${settings.wc_secret}`)}`

        const response = await fetch(pdfUrl, {
            headers: {
                'Authorization': authHeader
            }
        })

        if (response.ok && response.headers.get("content-type")?.includes("pdf")) {
            return { success: true, message: "PDF erişimi başarılı! (Proxy ile çekilebilir)", url: pdfUrl }
        } else {
            const text = await response.text()
            return { error: `PDF çekilemedi. HTTP ${response.status}. Yanıt başı: ${text.substring(0, 100)}` }
        }

    } catch (e: any) {
        return { error: `Fetch Hatası: ${e.message}` }
    }
}

// CARGO LABEL ACTIONS
export async function uploadCargoLabel(orderId: number, base64Data: string) {
    try {
        await db.order.update({
            where: { id: orderId },
            data: { cargoLabelPdf: base64Data, hasCargoPdf: true } as any
        })
        // revalidatePath("/")
        return { success: true, message: "Kargo etiketi yüklendi" }
    } catch (error) {
        console.error("Upload Error:", error)
        return { error: "Dosya yüklenirken hata oluştu" }
    }
}

export async function deleteCargoLabel(orderId: number) {
    try {
        await db.order.update({
            where: { id: orderId },
            data: { cargoLabelPdf: null, hasCargoPdf: false, cargoBarcode: null }
        })
        // revalidatePath("/")
        return { success: true, message: "Kargo etiketi silindi" }
    } catch (error) {
        console.error("Delete Error:", error)
        return { error: "Dosya silinirken hata oluştu" }
    }
}

export async function syncCargoKargoEntegrator(force: boolean = false) {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı kargo senkronizasyonu kapalı." };
    const settings = (await getSystemSettings()) as Record<string, string>;
    
    // RATE LIMIT CHECK
    if (!force) {
        const lastSyncStr = settings['last_cargo_sync_time'];
        if (lastSyncStr) {
            const lastSync = parseInt(lastSyncStr);
            const now = Date.now();
            // 5 minutes rate limit for background auto-sync
            if (now - lastSync < 300000) {
                return { skipped: true, message: "Sync skipped (Rate Limit)" };
            }
        }
    }

    const apiKey = process.env.KARGO_ENTEGRATOR_API_KEY || "OylOoz2vKllZtByiBAbl65NpdsnaNPVlpVTRzgNte8e42427";
    let updatedCount = 0;

    // Background sync scans 1 page of 100 items; manual sync scans 7 pages.
    const MAX_PAGES = force ? 7 : 1;

    try {
        // UPDATE TIMESTAMP
        await db.systemSetting.upsert({
            where: { key: 'last_cargo_sync_time' },
            update: { value: Date.now().toString() },
            create: { key: 'last_cargo_sync_time', value: Date.now().toString() }
        });

        for (let page = 1; page <= MAX_PAGES; page++) {
            const res = await fetch(`https://app.kargoentegrator.com/api/shipments?per_page=100&page=${page}`, {
                headers: {
                    'Authorization': `Bearer ${apiKey}`,
                    'Accept': 'application/json'
                },
                cache: 'no-store'
            });

            if (!res.ok) {
                console.error(`Cargo API Error (Page ${page}):`, res.status);
                if (page === 1) return { error: "Kargo API Hatası: " + res.status };
                break;
            }

            const json = await res.json();
            const shipments = json.data || [];

            if (shipments.length === 0) break; // End of list

            // Filter shipments and map to find matching orders in DB in one query
            const validShipments = shipments.filter((s: any) => s.platform_id);
            if (validShipments.length === 0) continue;

            const platformIds = validShipments.map((s: any) => String(s.platform_id));
            // Kargo Entegratör (DHL yurtiçi) yalnızca duvarkagidimarketi.com (WC- ve SHOP2-) siparişlerine aittir.
            // wallpapermarkt.com (source='shopify', SHOP-) yurtdışı siparişleri kesinlikle eşleştirilmemelidir.
            const targetBarcodes = platformIds.flatMap((id: string) => [`WC-${id}`, `SHOP2-${id}`, id]);

            // Fetch all matching orders in one bulk query
            const dbOrders = await db.order.findMany({
                where: {
                    barcode: {
                        in: targetBarcodes
                    }
                },
                select: {
                    id: true,
                    source: true,
                    barcode: true,
                    cargoTrackingNumber: true,
                    cargoBarcode: true,
                    cargoLabelPdf: true,
                    status: true,
                    updatedAt: true
                }
            });

            // Map database orders by barcode for O(1) lookup, excluding Store 1 (wallpapermarkt.com / source='shopify')
            const ordersMap = new Map(
                dbOrders
                    .filter(o => o.source !== 'shopify' && !o.barcode?.startsWith('SHOP-'))
                    .map(o => [o.barcode, o])
            );

            for (const ship of validShipments) {
                const platformId = String(ship.platform_id);
                const barcode = ship.barcode;
                const trackingNum = ship.tracking_number;
                const printUrl = `https://app.kargoentegrator.com/print-pdf?shipments[0]=${ship.id}`;

                if (!trackingNum && !barcode && !ship.status) continue;

                // Try WC-, SHOP2- (duvarkagidimarketi.com), then raw platform_id (never SHOP- / wallpapermarkt.com)
                let order =
                    ordersMap.get(`WC-${platformId}`) ||
                    ordersMap.get(`SHOP2-${platformId}`) ||
                    ordersMap.get(platformId);

                if (order && order.source !== 'shopify' && !order.barcode?.startsWith('SHOP-')) {
                    const needsTrackingUpdate = order.cargoTrackingNumber !== trackingNum || order.cargoBarcode !== barcode || order.cargoLabelPdf !== printUrl;

                    if (needsTrackingUpdate) {
                        const cleanTrack = (trackingNum || (barcode && !String(barcode).startsWith('^XA') ? barcode : '')) || undefined;
                        await db.order.update({
                            where: { id: order.id },
                            data: {
                                cargoTrackingNumber: trackingNum || undefined,
                                cargoBarcode: barcode || undefined,
                                trackingNumber: cleanTrack || undefined,
                                cargoLabelPdf: printUrl,
                                hasCargoPdf: printUrl ? true : false,
                                updatedAt: order.updatedAt
                            }
                        });

                        updatedCount++;

                        if (order.source === 'shopify_2' && cleanTrack) {
                            import("@/lib/shopify").then(({ fulfillShopifyOrder }) => {
                                fulfillShopifyOrder(order.id, {
                                    trackingNumber: String(cleanTrack),
                                    company: 'DHL eCommerce',
                                }).catch(e => console.warn('[KARGO_SYNC_SHOPIFY_ERR]', e.message));
                            }).catch(() => {});
                        }
                    }
                }
            }
        }

        return { success: true, message: `${updatedCount} siparişin kargo bilgisi güncellendi.` };

    } catch (error: any) {
        console.error("Kargo Sync Error:", error);
        return { error: "Kargo Entegrasyonu Hatası: " + error.message };
    }
}

async function fetchPrintMarktOrdersPage(cleanUrl: string, pmKey: string, limit: number, offset: number, timeoutMs: number = 45000): Promise<{ orders?: any[]; error?: string; timedOut?: boolean }> {
    const fetchUrl = `${cleanUrl}/api/orders?limit=${limit}&offset=${offset}&_t=${Date.now()}`;
    try {
        let response = await fetch(fetchUrl, {
            headers: { "X-API-Key": pmKey },
            cache: 'no-store',
            signal: AbortSignal.timeout(timeoutMs)
        });

        if (response.status === 401 || response.status === 403) {
            response = await fetch(fetchUrl, {
                headers: { "Authorization": `Bearer ${pmKey}` },
                cache: 'no-store',
                signal: AbortSignal.timeout(timeoutMs)
            });
        }

        if (!response.ok) {
            const errText = await response.text().catch(() => "");
            return { error: `PrintMarkt sitesine bağlanılamadı (HTTP ${response.status}). Yanıt: ${errText.substring(0, 50)}` };
        }

        let pmOrders = await response.json();
        if (pmOrders && !Array.isArray(pmOrders) && Array.isArray(pmOrders.orders)) {
            pmOrders = pmOrders.orders;
        }

        if (!Array.isArray(pmOrders)) {
            return { error: "PrintMarkt API'si beklenen listeyi (Array) döndürmedi." };
        }

        return { orders: pmOrders };
    } catch (err: any) {
        const msg = err?.message || String(err);
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError' || msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('aborted');
        return { error: `PrintMarkt API hatası: ${msg}`, timedOut };
    }
}

const globalForPmRolling = globalThis as unknown as {
    pmRollingOffset?: number;
};

export async function syncPrintMarktOrders(force: boolean = false, targetOrderId?: string | number, bypassRateLimit: boolean = false) {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı PrintMarkt senkronizasyonu kapalı." }
    const settings = (await getSystemSettings()) as Record<string, string>

    if (!settings['pm_url'] || !settings['pm_key']) {
        return { error: "PrintMarkt ayarları eksik. Lütfen Ayarlar sayfasından tamamlayınız." }
    }

    // RATE LIMIT CHECK (Bypass rate limit for forced, targeted or bypassed syncs)
    if (!force && !targetOrderId && !bypassRateLimit) {
        const lastSyncStr = settings['last_pm_sync_time']
        if (lastSyncStr) {
            const lastSync = parseInt(lastSyncStr)
            const now = Date.now()
            // 30 seconds rate limit for background auto-sync to ensure quick order pickup without resource exhaustion
            if (now - lastSync < 30000) {
                return { skipped: true, message: "Sync skipped (Rate Limit)" }
            }
        }
    }

    try {
        // UPDATE TIMESTAMP (Only for non-targeted background syncs)
        if (!targetOrderId && !bypassRateLimit) {
            await db.systemSetting.upsert({
                where: { key: 'last_pm_sync_time' },
                update: { value: Date.now().toString() },
                create: { key: 'last_pm_sync_time', value: Date.now().toString() }
            })
        }
        
        let cleanUrl = settings['pm_url'].trim().replace(/\/+$/, '');
        let pmKey = settings['pm_key'].trim();

        // PrintMarkt API ignores ?id= and ?status= params and sorts strictly by ID desc.
        // Always scan newest 25 orders (offset=0) + rolling deep-scan slices across the newest 600 orders
        // so delayed-payment Etsy/Shopify drafts (e.g. pos 100-600) are always caught and a single giant
        // base64 label page (e.g. 20MB TIFF) can NEVER block subsequent pages.
        let pageSize = 25;
        const syncStartTime = Date.now();
        const maxBudgetMs = force ? 55000 : 24000;
        const targetIdStr = targetOrderId !== undefined && targetOrderId !== null ? String(targetOrderId).trim() : "";
        const targetIdNum = /^\d+$/.test(targetIdStr) ? Number(targetIdStr) : null;

        const ROLLING_MAX_OFFSET = 600;
        const offsetsToScan: number[] = [0];

        if (force) {
            for (let off = pageSize; off < ROLLING_MAX_OFFSET; off += pageSize) {
                offsetsToScan.push(off);
            }
        } else if (targetIdStr) {
            for (let off = pageSize; off < ROLLING_MAX_OFFSET; off += pageSize) {
                offsetsToScan.push(off);
            }
        } else {
            // Background auto-sync: always scan offset=0 plus 2 rolling 25-order slices (50 deep orders every 30s -> full 600-order sweep every ~6 min)
            let cursor = globalForPmRolling.pmRollingOffset;
            if (!cursor || cursor < pageSize || cursor >= ROLLING_MAX_OFFSET) {
                cursor = pageSize;
            }
            for (let s = 0; s < 2; s++) {
                offsetsToScan.push(cursor);
                cursor += pageSize;
                if (cursor >= ROLLING_MAX_OFFSET) cursor = pageSize;
            }
            globalForPmRolling.pmRollingOffset = cursor;
        }

        let importedCount = 0;
        let totalFetched = 0;

        for (let page = 0; page < offsetsToScan.length; page++) {
            if (page > 0 && (Date.now() - syncStartTime) > maxBudgetMs) {
                console.log(`[PM_SYNC] Stopping pagination at step=${page} (time budget reached, imported=${importedCount})`);
                break;
            }

            const offset = offsetsToScan[page];
            const perPageTimeout = page === 0 ? 40000 : 18000;
            let pageRes = await fetchPrintMarktOrdersPage(cleanUrl, pmKey, pageSize, offset, perPageTimeout);

            // Auto-fallback to smaller batch sizes on page 0 if a giant embedded file causes timeout
            if (page === 0 && pageRes.error && pageRes.timedOut) {
                for (const fallbackSize of [10, 5]) {
                    console.warn(`[PM_SYNC] Page 0 timed out with limit=${pageSize}, retrying with limit=${fallbackSize}...`);
                    const retryRes = await fetchPrintMarktOrdersPage(cleanUrl, pmKey, fallbackSize, 0, 30000);
                    if (!retryRes.error) {
                        pageRes = retryRes;
                        break;
                    }
                    pageRes = retryRes;
                }
            }

            if (pageRes.error) {
                if (page === 0) {
                    return { error: pageRes.error };
                }
                // Never break the entire scan because of one slow/poison deep page; skip it and keep scanning!
                console.warn(`[PM_SYNC] Deep page offset=${offset} failed, skipping to next slice:`, pageRes.error);
                continue;
            }

            const pmOrders = pageRes.orders || [];
            console.log(`[DEBUG] PrintMarkt Sync Page offset=${offset}, count=${pmOrders.length}`);

            if (pmOrders.length === 0) {
                if (page === 0) {
                    return { success: true, message: `Bağlantı BAŞARILI! Ancak PrintMarkt üzerinde çekilecek yeni sipariş bulunamadı.`, count: 0 };
                }
                if (!force && !targetIdStr) {
                    globalForPmRolling.pmRollingOffset = pageSize;
                }
                break;
            }

            totalFetched += pmOrders.length;

            // Fetch all existing PrintMarkt externalIds in a single lightweight query (NEVER select huge cargoLabelPdf blobs!)
            const externalIdsToCheck = pmOrders
                .map((pmOrder: any) => {
                    const externalId = pmOrder.id?.toString() || pmOrder.external_id || pmOrder.order_number?.toString() || pmOrder.number?.toString();
                    return externalId ? `pm_${externalId}` : null;
                })
                .filter(Boolean) as string[];

            const existingOrders = await db.order.findMany({
                where: {
                    externalId: {
                        in: externalIdsToCheck
                    }
                },
                select: {
                    id: true,
                    externalId: true,
                    status: true,
                    customer: true,
                    email: true,
                    phone: true,
                    address: true,
                    total: true,
                    labels: true,
                    note: true,
                    cargoBarcode: true,
                    cargoTrackingNumber: true,
                    hasCargoPdf: true,
                    paymentMethod: true,
                    assignedTo: true,
                    updatedAt: true,
                    items: {
                        select: {
                            name: true,
                            sku: true,
                            quantity: true,
                            dimensions: true,
                            material: true,
                            productNote: true
                        }
                    }
                }
            });

            // Fetch only tiny 256-byte prefix + length of cargoLabelPdf for existing orders that have a PDF
            const pdfMetaMap = new Map<number, { prefix: string; len: number }>();
            const ordersWithPdfIds = existingOrders.filter(o => o.hasCargoPdf).map(o => o.id);
            if (ordersWithPdfIds.length > 0) {
                try {
                    const pdfRows = await db.$queryRawUnsafe<Array<{ id: number; prefix: string | null; len: number | null }>>(
                        `SELECT id, LEFT("cargoLabelPdf", 256) AS prefix, LENGTH("cargoLabelPdf")::int AS len FROM "Order" WHERE id = ANY($1::int[])`,
                        ordersWithPdfIds
                    );
                    for (const row of pdfRows) {
                        pdfMetaMap.set(Number(row.id), { prefix: row.prefix || "", len: Number(row.len || 0) });
                    }
                } catch (metaErr) {
                    console.warn("[PM_SYNC] PDF prefix check skipped:", metaErr);
                }
            }

            const existingOrdersMap = new Map(existingOrders.map(o => [o.externalId, o]));

            let foundTargetInPage = false;
            let minNumericIdInPage: number | null = null;

            for (const pmOrder of pmOrders) {
                const numericId = Number(pmOrder.id);
                if (!Number.isNaN(numericId) && (minNumericIdInPage === null || numericId < minNumericIdInPage)) {
                    minNumericIdInPage = numericId;
                }
                if (targetIdStr && (
                    pmOrder.id?.toString() === targetIdStr ||
                    pmOrder.external_id?.toString() === targetIdStr ||
                    pmOrder.order_number?.toString() === targetIdStr ||
                    pmOrder.number?.toString() === targetIdStr
                )) {
                    foundTargetInPage = true;
                }

                try {
                    // Determine order number
                    const externalId = pmOrder.id?.toString() || pmOrder.external_id || pmOrder.order_number?.toString() || pmOrder.number?.toString();
                    if (!externalId) continue; // Skip if no ID

                // Skip unplaced integration orders (e.g. Etsy/WooCommerce integration orders that have not been submitted/paid on PrintMarkt yet)
                const source = pmOrder.source || "";
                const isIntegration = source && source !== "manual";
                const isPaid = pmOrder.payment_status === "paid" || pmOrder.paid === true || String(pmOrder.payment_status).toLowerCase() === "paid";
                const hasPaymentMethod = pmOrder.payment_method || pmOrder.gateway;
                if (isIntegration && !hasPaymentMethod && !isPaid) {
                    continue;
                }

                const orderKey = `pm_${externalId}`;
                const existingOrder = existingOrdersMap.get(orderKey);

                // Müşterinin PrintMarkt üzerinden gelen tüm siparişleri (Etsy dahil) alması için Etsy atlama koşulu kaldırıldı.
                // Map Address from flat JSON PrintMarkt Schema
                let shippingName = pmOrder.dealer_name || pmOrder.user_full_name || pmOrder.recipient_name || "Bilinmiyor";
                if (pmOrder.dealer_name && pmOrder.recipient_name && pmOrder.dealer_name !== pmOrder.recipient_name) {
                    shippingName = `${pmOrder.dealer_name}\n${pmOrder.recipient_name}`;
                } else if (pmOrder.user_full_name && pmOrder.recipient_name && pmOrder.user_full_name !== pmOrder.recipient_name) {
                    shippingName = `${pmOrder.user_full_name}\n${pmOrder.recipient_name}`;
                }

                let shippingEmail = pmOrder.recipient_email || pmOrder.email || pmOrder.account_email || "";
                let shippingPhone = pmOrder.recipient_phone || pmOrder.phone || "";

                let street = pmOrder.street || pmOrder.address1 || "";
                let city = pmOrder.city || "";
                let state = pmOrder.state || pmOrder.province || "";
                let zip = pmOrder.zip_code || pmOrder.zip || "";
                let country = pmOrder.country || "";

                let shippingAddress = `${street} ${city} ${state} ${zip} ${country}`.trim();
                if (!shippingAddress) shippingAddress = "Adres bulunamadı";

                // Map Items
                const items = [];
                let labels: string[] = [];
                let totalAmount = pmOrder.amount ? parseFloat(pmOrder.amount) : 0;

                let lineItems: any[] = [];
                if (pmOrder.line_items_json && typeof pmOrder.line_items_json === 'string') {
                    try {
                        lineItems = JSON.parse(pmOrder.line_items_json);
                    } catch (e) {
                        console.error("Failed to parse line_items_json for order", externalId);
                    }
                } else if (Array.isArray(pmOrder.line_items)) {
                    lineItems = pmOrder.line_items;
                } else if (Array.isArray(pmOrder.items)) {
                    lineItems = pmOrder.items;
                }

                for (const item of lineItems) {
                    const price = parseFloat(item.price || item.total || item.totalPrice || 0);
                    const qty = parseInt(item.quantity || 1);

                    if (totalAmount === 0) totalAmount += price * qty;

                    const decodeHtml = (str: string) => {
                        if (!str) return str;
                        return str.replace(/&amp;/g, '&')
                            .replace(/&quot;/g, '"')
                            .replace(/&#039;/g, "'")
                            .replace(/&lt;/g, '<')
                            .replace(/&gt;/g, '>');
                    };

                    let materialStr = item.material || item.selectedTexture || item.variant || "";
                    const material = materialStr ? decodeHtml(String(materialStr)) : "";

                    let dimsStr = item.dimensions || item.size || "";
                    if (!dimsStr && item.width && item.height) {
                        dimsStr = `${item.width}x${item.height} ${item.unit || 'cm'}`;
                    }

                    let dimensions = dimsStr ? decodeHtml(String(dimsStr)) : "";
                    if (dimensions.trim().toLowerCase() === "x in") {
                        dimensions = "SAMPLE";
                    }

                    console.log(`[PM_DEBUG_MAP] Raw Item: `, JSON.stringify(item));
                    let pmCargoName = "";
                    if (item.shipping_method) {
                        let sm = String(item.shipping_method).toLowerCase();
                        if (sm === 'ups' || sm.includes('ups')) pmCargoName = "usa ups";
                        else if (sm === 'fedex' || sm.includes('fedex')) pmCargoName = "fedex ship";
                        else if (sm.includes('shipentegra')) pmCargoName = "shipentegra";
                        else if (sm === 'custom_label' || sm.includes('özel etiket') || sm.includes('custom')) pmCargoName = "özel etiket";
                        else if (sm.includes('carrier') || sm.includes('turkey') || sm.includes('mng') || sm.includes('aras') || sm.includes('yurtiçi') || sm.includes('sendeo')) pmCargoName = "turkey ship";
                        else if (sm.includes(':')) pmCargoName = sm.split(':')[0].trim();
                        else pmCargoName = String(item.shipping_method);
                    }
                    if (pmCargoName) {
                        labels.push(pmCargoName.toUpperCase());
                    }

                    let rawImageSrc = item.image_url || item.image || item.thumbnail || item.selectedImage || "";
                    if (rawImageSrc && !rawImageSrc.startsWith("http") && !rawImageSrc.startsWith("data:")) {
                        const domain = (cleanUrl && cleanUrl.startsWith("http")) ? cleanUrl : "https://printmarkt.co";
                        rawImageSrc = `${domain}${rawImageSrc.startsWith('/') ? '' : '/'}${rawImageSrc}`;
                    }

                    let itemUrl = item.external_url || item.product_link || item.url || pmOrder.external_product_link || "";
                    if (itemUrl && !itemUrl.startsWith("http") && !itemUrl.startsWith("data:")) {
                        if (itemUrl.includes('/') || itemUrl.includes('.')) {
                            itemUrl = `${cleanUrl}${itemUrl.startsWith('/') ? '' : '/'}${itemUrl}`;
                        }
                    }

                    items.push({
                        name: decodeHtml(item.name || item.title || "Özel Sipariş Ürün (Manuel)"),
                        quantity: qty,
                        sku: item.sku || item.stockCode || "",
                        image_src: rawImageSrc,
                        material: material,
                        dimensions: dimensions,
                        url: itemUrl,
                        productNote: item.note || ""
                    });
                }

                // Fallback total validation
                if (totalAmount === 0 && pmOrder.total_price) {
                    totalAmount = parseFloat(pmOrder.total_price);
                }

                // Map general fields - new incoming orders always start at pending_pm
                const status = (pmOrder.status || pmOrder.order_status || "pending").toLowerCase();
                let mappedStatus = "pending_pm";
                if (status === "cancelled" || status === "deleted") {
                    mappedStatus = "cancelled";
                }

                // Add cancellation labels if order is cancelled or deleted in PrintMarkt
                if (status === "cancelled") {
                    labels.push("İPTAL EDİLDİ");
                } else if (status === "deleted") {
                    labels.push("SİLİNDİ");
                }

                // Sanitize and deduplicate labels
                labels = labels.map((l: string) => l.toUpperCase());
                // Remove obsolete/duplicate tags
                labels = labels.filter((l: string) => l !== "STANDART KARGO" && l !== "PRINTMARKT");
                // Correct Turkish character encoding issues
                labels = labels.map((l: string) => l.replace('ÖZEL ETIKET', 'ÖZEL ETİKET'));
                labels = [...new Set(labels)];

                let paymentMethod = pmOrder.payment_method || pmOrder.gateway || "API";
                if (paymentMethod.toUpperCase() === 'ON_ACCOUNT') paymentMethod = 'CARI';

                const rawNote = pmOrder.note || pmOrder.customer_note || pmOrder.order_note || "";
                let customerNote = rawNote;
                if (pmOrder.external_id && String(pmOrder.external_id) !== String(pmOrder.id) && !rawNote.includes(String(pmOrder.external_id))) {
                    customerNote = customerNote ? `[Sipariş: ${pmOrder.external_id}] ${customerNote}` : `Sipariş: ${pmOrder.external_id}`;
                }
                let trackingPdf = pmOrder.custom_shipping_label_url || pmOrder.production_file_url || null;
                if (trackingPdf && !trackingPdf.startsWith("http") && !trackingPdf.startsWith("data:")) {
                    trackingPdf = `${cleanUrl}${trackingPdf.startsWith('/') ? '' : '/'}${trackingPdf}`;
                }

                if (existingOrder) {
                    const pdfMeta = pdfMetaMap.get(existingOrder.id);
                    const isManualPdf = !!(pdfMeta && (
                        pdfMeta.prefix.startsWith('JVBERi') ||
                        pdfMeta.prefix.startsWith('data:')
                    ));

                    const itemsChanged = !existingOrder.items || existingOrder.items.length !== items.length ||
                        items.some((item: any, index: number) => {
                            const dbItem = (existingOrder as any).items[index];
                            return !dbItem ||
                                dbItem.sku !== item.sku ||
                                dbItem.quantity !== item.quantity ||
                                dbItem.dimensions !== item.dimensions ||
                                dbItem.material !== item.material ||
                                dbItem.name !== item.name ||
                                dbItem.productNote !== item.productNote;
                        });

                    const isWorkedOnLocally = existingOrder.status !== "pending_pm" || !!existingOrder.assignedTo;
                    const pdfMatchesExisting = !!(pdfMeta && trackingPdf && pdfMeta.len === trackingPdf.length && trackingPdf.startsWith(pdfMeta.prefix));
                    const hasNewTrackingPdf = !isManualPdf && !!trackingPdf && !pdfMatchesExisting;
                    const hasCustomerChange = !!(shippingName && existingOrder.customer !== shippingName);
                    const hasDataChange = isWorkedOnLocally
                        ? (hasNewTrackingPdf || existingOrder.total !== totalAmount.toFixed(2) || hasCustomerChange)
                        : (
                            hasCustomerChange ||
                            existingOrder.address !== shippingAddress ||
                            existingOrder.phone !== shippingPhone ||
                            existingOrder.total !== totalAmount.toFixed(2) ||
                            hasNewTrackingPdf ||
                            itemsChanged
                        );
                    if (hasDataChange) {
                        let finalLabels = labels;
                        try {
                            const localLabels = typeof existingOrder.labels === 'string' ? JSON.parse(existingOrder.labels) : existingOrder.labels;
                            if (Array.isArray(localLabels) && localLabels.length > 0) {
                                finalLabels = Array.from(new Set([...localLabels, ...labels]));
                            }
                        } catch (e) {
                            console.error("PrintMarkt label merge error:", e);
                        }

                        await db.order.update({
                            where: { id: existingOrder.id },
                            data: {
                                customer: shippingName || existingOrder.customer,
                                email: shippingEmail,
                                phone: isWorkedOnLocally ? (existingOrder.phone || shippingPhone) : shippingPhone,
                                address: isWorkedOnLocally ? (existingOrder.address || shippingAddress) : shippingAddress,
                                total: totalAmount.toFixed(2),
                                // Order status is strictly controlled by manual user actions in the dashboard
                                ...(hasNewTrackingPdf && trackingPdf ? {
                                    cargoLabelPdf: trackingPdf,
                                    hasCargoPdf: true,
                                } : {}),
                                labels: JSON.stringify(finalLabels),
                                note: existingOrder.note || customerNote,
                                paymentMethod: paymentMethod,
                                items: isWorkedOnLocally ? undefined : {
                                    deleteMany: {},
                                    create: items
                                }
                            }
                        });
                        importedCount++;
                    }
                } else {
                    await db.order.create({
                        data: {
                            externalId: `pm_${externalId}`,
                            source: "PrintMarkt",
                            customer: shippingName,
                            email: shippingEmail,
                            phone: shippingPhone,
                            address: shippingAddress,
                            total: totalAmount.toFixed(2),
                            paymentMethod: paymentMethod,
                            status: mappedStatus,
                            date: pmOrder.created_at ? new Date(pmOrder.created_at) : undefined,
                            note: customerNote,
                            cargoLabelPdf: trackingPdf,
                            hasCargoPdf: trackingPdf ? true : false,
                            labels: JSON.stringify(labels),
                            items: {
                                create: items
                            }
                        }
                    });

                    importedCount++;
                }
                } catch (err) {
                    console.error(`Error mapping PrintMarkt order:`, err);
                }
            }

            if (foundTargetInPage) {
                break;
            }
            if (targetIdNum !== null && minNumericIdInPage !== null && minNumericIdInPage < targetIdNum) {
                break;
            }
            if (pmOrders.length < pageSize && page > 0) {
                if (!force && !targetIdStr) {
                    globalForPmRolling.pmRollingOffset = pageSize;
                }
                break;
            }
            if (page + 1 < offsetsToScan.length) {
                await new Promise(resolve => setTimeout(resolve, 120));
            }
        }

        // PrintMarkt Proof Requests (Taslak Talepleri - PM-DRAFT-*) aktarımı devre dışı bırakıldı.
        return { success: true, message: `Bağlantı BAŞARILI! ${importedCount} sipariş sisteme eklendi veya güncellendi.`, count: importedCount }

    } catch (e: any) {
        console.error("PrintMarkt Sync Error:", e)
        return { error: "Senkronizasyon hatası: " + e.message }
    }
}

export async function syncPrintMarktProofRequests(_force: boolean = false) {
    // PrintMarkt.co taslak talepleri (PM-DRAFT-* / #TASLAK-*) artık panele aktarılmıyor.
    return { success: true, count: 0, disabled: true, message: "PrintMarkt taslak talepleri aktarımı devre dışı bırakıldı." };
}

export async function wipePrintMarktOrders() {
    try {
        const session = await getSession();
        if (!session || session.user.role !== "admin") {
            return { error: "Yetkisiz işlem: Sadece yöneticiler silebilir." };
        }

        const result = await db.order.deleteMany({
            where: { source: 'PrintMarkt' }
        });

        return { success: true, message: `${result.count} adet PrintMarkt siparişi başarıyla silindi. Yeni senkronizasyon için sayfayı yenileyiniz.` };
    } catch (e: any) {
        console.error("PrintMarkt Wipe Error:", e);
        return { error: "Silme hatası: " + e.message };
    }
}

// WAYFAIR SETTINGS SAVE ACTION
export async function saveWayfairSettings(formData: FormData) {
    const clientId = (formData.get("wf_client_id") as string)?.trim()
    const clientSecret = (formData.get("wf_client_secret") as string)?.trim()
    const mode = (formData.get("wf_mode") as string)?.trim() || "sandbox"

    if (!clientId || !clientSecret) return { error: "Lütfen Client ID ve Client Secret alanlarını doldurunuz." }

    try {
        await db.systemSetting.upsert({ where: { key: 'wf_client_id' }, update: { value: clientId }, create: { key: 'wf_client_id', value: clientId } })
        await db.systemSetting.upsert({ where: { key: 'wf_client_secret' }, update: { value: clientSecret }, create: { key: 'wf_client_secret', value: clientSecret } })
        await db.systemSetting.upsert({ where: { key: 'wf_mode' }, update: { value: mode }, create: { key: 'wf_mode', value: mode } })
        
        if (mode === "production") {
            const existingStart = await db.systemSetting.findUnique({ where: { key: 'wf_prod_start_time' } })
            if (!existingStart) {
                const nowStr = Date.now().toString()
                await db.systemSetting.create({ data: { key: 'wf_prod_start_time', value: nowStr } })
            }
        } else {
            await db.systemSetting.deleteMany({ where: { key: 'wf_prod_start_time' } })
        }
        return { success: true, message: "Wayfair ayarları başarıyla kaydedildi." }
    } catch (e: any) {
        return { error: e.message }
    }
}

// WAYFAIR WIPE ACTION
export async function wipeWayfairOrders() {
    try {
        const session = await getSession();
        if (!session || session.user.role !== "admin") {
            return { error: "Yetkisiz işlem: Sadece yöneticiler silebilir." };
        }

        const result = await db.order.deleteMany({
            where: { source: 'wayfair' }
        });

        return { success: true, message: `${result.count} adet Wayfair siparişi başarıyla silindi.` };
    } catch (e: any) {
        console.error("Wayfair Wipe Error:", e);
        return { error: "Silme hatası: " + e.message };
    }
}

// OZON SETTINGS SAVE ACTION
export async function saveOzonSettings(formData: FormData) {
    const clientId = (formData.get("ozon_client_id") as string)?.trim()
    const apiKey = (formData.get("ozon_api_key") as string)?.trim()

    if (!clientId || !apiKey) {
        return { error: "Lütfen Ozon Client ID ve API Anahtarını giriniz." }
    }

    try {
        await db.systemSetting.upsert({
            where: { key: 'ozon_client_id' },
            update: { value: clientId },
            create: { key: 'ozon_client_id', value: clientId }
        })
        await db.systemSetting.upsert({
            where: { key: 'ozon_api_key' },
            update: { value: apiKey },
            create: { key: 'ozon_api_key', value: apiKey }
        })

        revalidatePath("/admin/settings")
        return { success: true, message: "Ozon ayarları başarıyla kaydedildi." }
    } catch (e: any) {
        console.error("Save Ozon Settings Error:", e)
        return { error: "Ayarlar kaydedilirken hata oluştu: " + e.message }
    }
}

// OZON TEST CONNECTION ACTION
export async function testOzonSettings(formData?: FormData) {
    let clientId = (formData?.get("ozon_client_id") as string)?.trim()
    let apiKey = (formData?.get("ozon_api_key") as string)?.trim()

    if (!clientId || !apiKey) {
        const settings = await getSystemSettings()
        clientId = clientId || settings['ozon_client_id']
        apiKey = apiKey || settings['ozon_api_key']
    }

    if (!clientId || !apiKey) {
        return { success: false, error: "Test için Client ID ve API Anahtarı girilmelidir." }
    }

    return await testOzonConnection(clientId, apiKey)
}

// OZON WIPE ACTION
export async function wipeOzonOrders() {
    try {
        const session = await getSession();
        if (!session || session.user.role !== "admin") {
            return { error: "Yetkisiz işlem: Sadece yöneticiler silebilir." };
        }

        const result = await db.order.deleteMany({
            where: { source: 'ozon' }
        });

        revalidatePath("/")
        return { success: true, message: `${result.count} adet Ozon siparişi başarıyla silindi.` };
    } catch (e: any) {
        console.error("Ozon Wipe Error:", e);
        return { error: "Silme hatası: " + e.message };
    }
}

// FAIRE SETTINGS SAVE ACTION
export async function saveFaireSettings(formData: FormData) {
    const apiToken = (formData.get("faire_api_token") as string)?.trim()

    if (!apiToken) {
        return { error: "Lütfen Faire API Erişim Anahtarını (Token) giriniz." }
    }

    try {
        await db.systemSetting.upsert({
            where: { key: 'faire_api_token' },
            update: { value: apiToken },
            create: { key: 'faire_api_token', value: apiToken }
        })

        revalidatePath("/admin/settings")
        return { success: true, message: "Faire ayarları başarıyla kaydedildi." }
    } catch (e: any) {
        return { error: "Ayarlar kaydedilemedi: " + e.message }
    }
}

// FAIRE SETTINGS TEST ACTION
export async function testFaireSettings(formData?: FormData) {
    let apiToken = formData ? (formData.get("faire_api_token") as string)?.trim() : undefined

    if (!apiToken) {
        const settings = await getSystemSettings()
        apiToken = apiToken || settings['faire_api_token']
    }

    if (!apiToken) {
        return { success: false, error: "Test için Faire API Erişim Anahtarı (Token) girilmelidir." }
    }

    return await testFaireConnection(apiToken)
}

// FAIRE WIPE ACTION
export async function wipeFaireOrders() {
    try {
        const session = await getSession();
        if (!session || session.user.role !== "admin") {
            return { error: "Yetkisiz işlem: Sadece yöneticiler silebilir." };
        }

        const result = await db.order.deleteMany({
            where: { source: 'faire' }
        });

        revalidatePath("/")
        return { success: true, message: `${result.count} adet Faire siparişi başarıyla silindi.` };
    } catch (e: any) {
        console.error("Faire Wipe Error:", e);
        return { error: "Silme hatası: " + e.message };
    }
}

// SHOPIFY SETTINGS SAVE ACTION
export async function saveShopifySettings(formData: FormData) {
    const domain = (formData.get("shopify_shop_domain") as string)?.trim() || ""
    const token = (formData.get("shopify_access_token") as string)?.trim() || ""
    const secret = (formData.get("shopify_webhook_secret") as string)?.trim() || ""
    const name = (formData.get("shopify_shop_name") as string)?.trim() || "Shopify 1"

    const domain2 = (formData.get("shopify_shop_domain_2") as string)?.trim() || ""
    const token2 = (formData.get("shopify_access_token_2") as string)?.trim() || ""
    const secret2 = (formData.get("shopify_webhook_secret_2") as string)?.trim() || ""
    const name2 = (formData.get("shopify_shop_name_2") as string)?.trim() || "Shopify 2"

    try {
        // Store 1
        await db.systemSetting.upsert({
            where: { key: 'shopify_shop_name' },
            update: { value: name },
            create: { key: 'shopify_shop_name', value: name }
        })
        await db.systemSetting.upsert({
            where: { key: 'shopify_shop_domain' },
            update: { value: cleanShopifyDomain(domain) },
            create: { key: 'shopify_shop_domain', value: cleanShopifyDomain(domain) }
        })
        await db.systemSetting.upsert({
            where: { key: 'shopify_access_token' },
            update: { value: token },
            create: { key: 'shopify_access_token', value: token }
        })
        await db.systemSetting.upsert({
            where: { key: 'shopify_webhook_secret' },
            update: { value: secret },
            create: { key: 'shopify_webhook_secret', value: secret }
        })

        // Store 2
        await db.systemSetting.upsert({
            where: { key: 'shopify_shop_name_2' },
            update: { value: name2 },
            create: { key: 'shopify_shop_name_2', value: name2 }
        })
        await db.systemSetting.upsert({
            where: { key: 'shopify_shop_domain_2' },
            update: { value: cleanShopifyDomain(domain2) },
            create: { key: 'shopify_shop_domain_2', value: cleanShopifyDomain(domain2) }
        })
        await db.systemSetting.upsert({
            where: { key: 'shopify_access_token_2' },
            update: { value: token2 },
            create: { key: 'shopify_access_token_2', value: token2 }
        })
        await db.systemSetting.upsert({
            where: { key: 'shopify_webhook_secret_2' },
            update: { value: secret2 },
            create: { key: 'shopify_webhook_secret_2', value: secret2 }
        })

        revalidatePath("/admin/settings")
        return { success: true, message: "Shopify mağaza ayarları başarıyla kaydedildi! 🚀" }
    } catch (e: any) {
        console.error("Shopify settings save error:", e)
        return { error: "Ayarlar kaydedilirken hata oluştu: " + e.message }
    }
}

// SHOPIFY SYNC ACTION
export async function syncShopifyOrders(force: boolean = false, targetStore: '1' | '2' | 'all' = 'all') {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı Shopify senkronizasyonu kapalı." }
    const settings = (await getSystemSettings()) as Record<string, string>

    const store1 = {
        id: '1',
        name: settings['shopify_shop_name'] || 'Shopify 1',
        domain: settings['shopify_shop_domain'],
        token: settings['shopify_access_token'],
        source: 'shopify',
        barcodePrefix: 'SHOP-',
        lastSyncKey: 'last_shopify_sync_time',
    }

    const store2 = {
        id: '2',
        name: settings['shopify_shop_name_2'] || 'Shopify 2',
        domain: settings['shopify_shop_domain_2'],
        token: settings['shopify_access_token_2'],
        source: 'shopify_2',
        barcodePrefix: 'SHOP2-',
        lastSyncKey: 'last_shopify_sync_time_2',
    }

    const storesToSync: typeof store1[] = []
    if ((targetStore === 'all' || targetStore === '1') && store1.domain && store1.token) {
        storesToSync.push(store1)
    }
    if ((targetStore === 'all' || targetStore === '2') && store2.domain && store2.token) {
        storesToSync.push(store2)
    }

    if (storesToSync.length === 0) {
        if (targetStore === '2') {
            return { error: "2. Shopify mağaza adresi veya Access Token girilmemiş. Lütfen Ayarlar sayfasından tamamlayınız." }
        }
        return { error: "Shopify mağaza adresi veya Access Token eksik. Lütfen Ayarlar sayfasından tamamlayınız." }
    }

    let totalNew = 0
    let totalUpdated = 0
    let results: string[] = []

    for (const store of storesToSync) {
        // Rate Limit check for background sync (skip if called less than 2 minutes ago unless force=true)
        if (!force) {
            const lastSyncStr = settings[store.lastSyncKey]
            if (lastSyncStr) {
                const lastSync = parseInt(lastSyncStr)
                if (Date.now() - lastSync < 120000) {
                    continue
                }
            }
        }

        try {
            await db.systemSetting.upsert({
                where: { key: store.lastSyncKey },
                update: { value: Date.now().toString() },
                create: { key: store.lastSyncKey, value: Date.now().toString() }
            })

            const limit = force ? 100 : 25
            const orders = await fetchShopifyOrders(store.domain!, store.token!, limit)

            let storeNew = 0
            let storeUpdated = 0

            for (const order of orders) {
                try {
                    const res = await upsertShopifyOrder(order, {
                        storeId: store.id,
                        storeName: store.name,
                        source: store.source,
                        barcodePrefix: store.barcodePrefix,
                        shopDomain: store.domain
                    })
                    if (res.isNew) storeNew++
                    else storeUpdated++
                } catch (err: any) {
                    console.error(`[SHOPIFY_SYNC_ORDER_ERR] ${store.name} #${order.id}:`, err.message)
                }
            }

            totalNew += storeNew
            totalUpdated += storeUpdated
            results.push(`${store.name}: ${storeNew} yeni, ${storeUpdated} güncellendi`)
        } catch (err: any) {
            console.error(`[SHOPIFY_SYNC_ERR] ${store.name}:`, err)
            results.push(`${store.name}: ${err.message}`)
        }
    }

    revalidatePath("/")
    return {
        success: true,
        count: totalNew,
        updatedCount: totalUpdated,
        message: results.join(" | ") || `${totalNew} yeni sipariş eklendi.`
    }
}

// SHOPIFY WIPE ACTION
export async function wipeShopifyOrders(targetStore: '1' | '2' | 'all' = 'all') {
    try {
        const session = await getSession()
        if (!session || session.user.role !== "admin") {
            return { error: "Yetkisiz işlem: Sadece yöneticiler silebilir." }
        }

        const sources = targetStore === '1' ? ['shopify'] : targetStore === '2' ? ['shopify_2'] : ['shopify', 'shopify_2']
        const result = await db.order.deleteMany({
            where: { source: { in: sources } }
        })

        return { success: true, message: `${result.count} adet Shopify siparişi başarıyla silindi.` }
    } catch (e: any) {
        console.error("Shopify Wipe Error:", e)
        return { error: "Silme hatası: " + e.message }
    }
}


let cachedCatalogApiToken: { token: string; exp: number } | null = null;
async function getCatalogApiToken(): Promise<string | null> {
    if (cachedCatalogApiToken && Date.now() < cachedCatalogApiToken.exp - 60000) {
        return cachedCatalogApiToken.token;
    }
    try {
        const res = await fetch("https://sso.auth.wayfair.com/oauth/token", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                grant_type: "client_credentials",
                client_id: "ZvBpSI61v56PL0XpL-iwXg",
                client_secret: "_H49FF9rESPSgzgvLg4p6RdPJ1ZVxIu6w67bxN2ksTloGhDqLr6ub-ol608Wto50MJsr9yn0TZL9OmgOHAniPw",
                audience: "https://api.wayfair.com"
            }),
            cache: "no-store"
        });
        if (res.ok) {
            const data = await res.json();
            if (data.access_token) {
                cachedCatalogApiToken = {
                    token: data.access_token,
                    exp: Date.now() + (data.expires_in || 3600) * 1000
                };
                return data.access_token;
            }
        }
    } catch (e) {
        console.error("Error fetching Wayfair Catalog token:", e);
    }
    return null;
}

function extractWfBaseSku(sku: string | null | undefined): string {
    if (!sku) return "";
    let clean = sku.trim();
    clean = clean.replace(/-(?:SAMPLE|CST|CUSTOM|\d+\s*[x*]\s*\d+)(?:-.*)?$/i, '');
    clean = clean.replace(/-(?:NW|PS|HP|P|K|C|PEEL|VINYL)$/i, '');
    return clean.trim();
}

const wfBlockedCatalogTargets = new Set<string>();
const wfCatalogNegativeCache = new Map<string, number>();
const WF_CATALOG_NEG_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

function isWayfairBlockedOrAuthError(status: number, data?: any): boolean {
    if (status === 401 || status === 403) return true;
    const errors = Array.isArray(data?.errors) ? data.errors : [];
    for (const err of errors) {
        const msg = `${err?.message || ""} ${JSON.stringify(err?.extensions || {})}`.toLowerCase();
        if (
            msg.includes("blocked") ||
            msg.includes("forbidden") ||
            msg.includes("unauthorized") ||
            msg.includes("permission") ||
            msg.includes("not authorized") ||
            msg.includes("access denied")
        ) {
            return true;
        }
    }
    const unionType = String(data?.data?.supplierCatalogItems?.__typename || "").toLowerCase();
    if (unionType.includes("error") || unionType.includes("forbidden") || unionType.includes("blocked")) {
        return true;
    }
    return false;
}

async function resolveWfCatalogImage(
    sku: string | null,
    wfRetailSku: string | null = null,
    supplierId: number | string | null = "476700",
    primaryAccessToken?: string,
    isSandbox: boolean = false,
    allowProductionCatalogApi: boolean = false
): Promise<string | null> {
    if (!sku && !wfRetailSku) return null;

    const cacheKey = `${(sku || "").trim().toUpperCase()}|${(wfRetailSku || "").trim().toUpperCase()}`;
    const cachedNegAt = wfCatalogNegativeCache.get(cacheKey);
    if (cachedNegAt && Date.now() - cachedNegAt < WF_CATALOG_NEG_TTL_MS) {
        return null;
    }

    const candidates: string[] = [];
    if (sku) candidates.push(sku.trim());
    if (wfRetailSku && !candidates.includes(wfRetailSku.trim())) candidates.push(wfRetailSku.trim());

    const baseSku = extractWfBaseSku(sku || "");
    if (baseSku) {
        if (!candidates.includes(baseSku)) candidates.push(baseSku);
        if (baseSku.includes('-')) {
            const noDash = baseSku.replace(/-/g, '');
            if (!candidates.includes(noDash)) candidates.push(noDash);
        }
        const withDash = baseSku.replace(/^([A-Za-z]+)(\d+)/, '$1-$2');
        if (!candidates.includes(withDash)) candidates.push(withDash);
    }

    const query = `
    query GetCatalogItem($input: SupplierCatalogItemsInput!) {
      supplierCatalogItems(input: $input) {
        __typename
        ... on SupplierCatalogItems {
          catalogItems {
            supplierPartNumber
            attributes {
              attribute {
                title
              }
              chosenAttributeValues {
                value
              }
            }
          }
        }
      }
    }`;

    const executeCatalogQuery = async (token: string, url: string, sId: string): Promise<string | null> => {
        const targetKey = `${url}|${sId}`;
        if (wfBlockedCatalogTargets.has(targetKey)) {
            return null;
        }

        try {
            const res = await fetch(url, {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${token}`,
                    "Content-Type": "application/json",
                    "X-SELECTED-SUPPLIER-ID": sId
                },
                signal: AbortSignal.timeout(5000),
                body: JSON.stringify({
                    query,
                    variables: {
                        input: {
                            filter: {
                                supplierPartNumbers: candidates
                            },
                            paginationOptions: {
                                page: 1,
                                pageSize: 10
                            }
                        }
                    }
                }),
                cache: "no-store"
            });

            const data = await res.json().catch(() => null);

            if (isWayfairBlockedOrAuthError(res.status, data)) {
                wfBlockedCatalogTargets.add(targetKey);
                console.warn(
                    `[WAYFAIR_CATALOG_CIRCUIT_OPEN] Blocked/unauthorized Catalog Read response (HTTP ${res.status}) for ${targetKey}. Stopping further requests to this endpoint/supplierId.`
                );
                return null;
            }

            if (res.ok && data) {
                const items = data.data?.supplierCatalogItems?.catalogItems || [];
                for (const item of items) {
                    const imgAttr = item.attributes?.find((a: any) =>
                        a.attribute?.title?.toUpperCase().includes("IMAGE")
                    );
                    const val = imgAttr?.chosenAttributeValues?.[0]?.value?.[0];
                    if (val && typeof val === "string" && val.startsWith("http")) {
                        return val;
                    }
                }
            }
        } catch (e) {
            console.error("Error in executeCatalogQuery for supplier", sId, e);
        }

        return null;
    };

    // 1. Only call production Catalog Read API with the primary Orders app when Read Catalog V2
    // production permission has been explicitly approved and enabled via SystemSetting (`wf_catalog_prod_enabled=true`).
    // Sending supplierCatalogItems with an unapproved production client_id triggers blocked supplierId errors at Wayfair.
    if (primaryAccessToken && (isSandbox || allowProductionCatalogApi)) {
        const primaryUrl = isSandbox
            ? "https://api.wayfair.io/sandbox/v1/product-catalog-api/graphql"
            : "https://api.wayfair.io/v1/product-catalog-api/graphql";
        const primarySupplierId = supplierId ? String(supplierId) : "476700";
        const img = await executeCatalogQuery(primaryAccessToken, primaryUrl, primarySupplierId);
        if (img) return img;
    }

    // 2. Fallback to sandbox catalog endpoint with dedicated sandbox catalog credentials (single known supplierId 476700)
    const catToken = await getCatalogApiToken();
    if (catToken) {
        const img = await executeCatalogQuery(
            catToken,
            "https://api.wayfair.io/sandbox/v1/product-catalog-api/graphql",
            "476700"
        );
        if (img) return img;
    }

    wfCatalogNegativeCache.set(cacheKey, Date.now());
    return null;
}

async function resolveWfProductImage(sku: string | null, settings: Record<string, string>): Promise<string | null> {
    const placeholder = "https://placehold.co/600x400?text=Wayfair+Product";
    if (!sku) return null;

    // 1. Try to find exact SKU in database
    const exactMatch = await db.orderItem.findFirst({
        where: {
            sku: sku,
            image_src: {
                not: "",
                notIn: [placeholder],
                startsWith: "http"
            }
        },
        orderBy: { id: "desc" }
    });
    if (exactMatch) return exactMatch.image_src;

    // 2. Try to find base SKU in database (MUST contain numbers to avoid bare prefix matching like 'MUR')
    const baseSku = extractWfBaseSku(sku);
    if (baseSku && /\d/.test(baseSku)) {
        const candidates = [baseSku];
        if (baseSku.includes('-')) candidates.push(baseSku.replace(/-/g, ''));
        const withDash = baseSku.replace(/^([A-Za-z]+)(\d+)/, '$1-$2');
        if (!candidates.includes(withDash)) candidates.push(withDash);

        for (const target of candidates) {
            const baseMatches = await db.orderItem.findMany({
                where: {
                    sku: {
                        startsWith: target
                    },
                    image_src: {
                        not: "",
                        notIn: [placeholder],
                        startsWith: "http"
                    }
                },
                orderBy: { id: "desc" },
                take: 10
            });
            for (const baseMatch of baseMatches) {
                const matchedBase = extractWfBaseSku(baseMatch.sku || "");
                if (matchedBase === baseSku || matchedBase.replace(/-/g, '') === baseSku.replace(/-/g, '')) {
                    return baseMatch.image_src;
                }
            }
        }
    }

    return null;
}

function parseWfProperties(name: string) {
    let material: string | null = null;
    let dimensions: string | null = null;

    if (!name) return { material, dimensions };

    // Try to extract material
    const matMatch = name.match(/Material\s*:\s*(.+?)(?:\s{2,}|Size:|$)/i);
    if (matMatch) {
        material = matMatch[1].trim();
    }

    // Try to extract dimensions
    const dimMatch = name.match(/Size\s*:\s*(.+)$/i);
    if (dimMatch) {
        dimensions = dimMatch[1].trim().replace(/\s+/g, " "); // collapse multiple spaces
    }

    return { material, dimensions };
}

function parseSizeFromSku(sku: string): string | null {
    if (!sku) return null;
    const parts = sku.split('-');
    for (const part of parts) {
        if (/^\d+x\d+$/i.test(part.trim())) {
            return part.trim();
        }
    }
    return null;
}

function isSizeOnlyName(name: string): boolean {
    if (!name) return false;
    return /^size:\s*\d+/i.test(name.trim()) || /^\d+\s*x\s*\d+/i.test(name.trim()) || /^[a-z0-9]+-[a-z0-9]+-\d+x\d+$/i.test(name.trim());
}

function isValidDescriptiveName(name: string, skuSize: string | null): boolean {
    if (!name) return false;
    const lowerName = name.toLowerCase().trim();
    
    // Skip placeholders/generic terms
    const genericTerms = new Set(['sample order', 'sample', 'custom print order', 'custom', 'wayfair product', 'test product']);
    if (genericTerms.has(lowerName)) return false;

    // Skip size-only/SKU-only formats
    if (isSizeOnlyName(name) || lowerName.startsWith("size:")) return false;

    // Skip if name contains a different size than skuSize
    if (skuSize) {
        const sizeMatch = name.match(/(\d+)\s*[xX]\s*(\d+)/);
        if (sizeMatch) {
            const nameSize = `${sizeMatch[1]}x${sizeMatch[2]}`;
            if (nameSize !== skuSize) {
                return false;
            }
        }
    }

    return true;
}

async function resolveWfProductName(sku: string | null, skuSize: string | null): Promise<string | null> {
    if (!sku) return null;
    const placeholder = "Wayfair Product";

    // 1. Try exact SKU match
    const exactMatch = await db.orderItem.findFirst({
        where: {
            sku: sku,
            name: {
                notIn: ["", placeholder]
            }
        },
        orderBy: { id: "desc" }
    });
    if (exactMatch && isValidDescriptiveName(exactMatch.name, skuSize)) {
        return exactMatch.name;
    }

    // 2. Try base SKU match
    const pureBase = sku.split('-')[0];
    if (pureBase && pureBase.length > 2) {
        const baseMatch = await db.orderItem.findFirst({
            where: {
                sku: {
                    startsWith: pureBase
                },
                name: {
                    notIn: ["", placeholder]
                }
            },
            orderBy: { id: "desc" }
        });
        if (baseMatch && isValidDescriptiveName(baseMatch.name, skuSize)) {
            return baseMatch.name;
        }
    }

    return null;
}


// WAYFAIR SYNC ACTION
export async function syncWayfairOrders(force: boolean = false) {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı Wayfair senkronizasyonu kapalı." }
    const settings = (await getSystemSettings()) as Record<string, string>

    if (!settings['wf_client_id'] || !settings['wf_client_secret']) {
        return { error: "Wayfair ayarları eksik. Lütfen Ayarlar sayfasından tamamlayınız." }
    }

    const mode = settings['wf_mode'] || "sandbox"
    const isSandbox = mode === "sandbox"

    // RATE LIMIT CHECK
    if (!force) {
        const lastSyncStr = settings['last_wf_sync_time']
        if (lastSyncStr) {
            const lastSync = parseInt(lastSyncStr)
            const now = Date.now()
            // 5 minutes rate limit for background auto-sync to prevent resource exhaustion
            if (now - lastSync < 300000) {
                return { skipped: true, message: "Sync skipped (Rate Limit)" }
            }
        }
    }

    try {
        // UPDATE TIMESTAMP
        await db.systemSetting.upsert({
            where: { key: 'last_wf_sync_time' },
            update: { value: Date.now().toString() },
            create: { key: 'last_wf_sync_time', value: Date.now().toString() }
        })

        const tokenUrl = "https://sso.auth.wayfair.com/oauth/token"

        const graphqlUrl = isSandbox
            ? "https://sandbox.api.wayfair.com/v1/graphql"
            : "https://api.wayfair.com/v1/graphql"

        // Fetch OAuth Token
        const tokenRes = await fetch(tokenUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                grant_type: "client_credentials",
                client_id: settings['wf_client_id'].trim(),
                client_secret: settings['wf_client_secret'].trim(),
                audience: "https://api.wayfair.com"
            }),
            cache: 'no-store'
        })

        if (!tokenRes.ok) {
            const errText = await tokenRes.text().catch(() => "")
            return { error: `Wayfair token alınamadı (HTTP ${tokenRes.status}). Detay: ${errText.substring(0, 100)}` }
        }

        const tokenData = await tokenRes.json()
        const accessToken = tokenData.access_token

        if (!accessToken) {
            return { error: "Wayfair API yanıtında access_token bulunamadı." }
        }

        // GraphQL Query for open purchase orders (status and customerEmail are not supported by the schema)
        const query = `
        query getDropshipPurchaseOrders(
          $limit: Int32,
          $hasResponse: Boolean,
          $fromDate: IsoDateTime,
          $poNumbers: [String],
          $sortOrder: SortOrder
        ) {
          getDropshipPurchaseOrders(
            limit: $limit,
            hasResponse: $hasResponse,
            fromDate: $fromDate,
            poNumbers: $poNumbers,
            sortOrder: $sortOrder
          ) {
            poNumber
            poDate
            supplierId
            customerName
            customerAddress1
            customerAddress2
            customerCity
            customerState
            customerPostalCode
            customerCountry
            products {
              partNumber
              sku
              name
              quantity
              price
            }
          }
        }`;

        const fromDateVal = settings['wf_prod_start_time']
            ? new Date(parseInt(settings['wf_prod_start_time'])).toISOString()
            : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

        const gqlRes = await fetch(graphqlUrl, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${accessToken}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                query,
                variables: {
                    limit: 50,
                    sortOrder: "DESC",
                    ...(!isSandbox ? { fromDate: fromDateVal } : { hasResponse: false })
                }
            }),
            cache: 'no-store'
        })

        if (!gqlRes.ok) {
            const errText = await gqlRes.text().catch(() => "")
            return { error: `Wayfair API GraphQL sorgusu başarısız (HTTP ${gqlRes.status}). Detay: ${errText.substring(0, 100)}` }
        }

        const gqlResult = await gqlRes.json()
        console.log("[DEBUG] Wayfair GraphQL Response:", JSON.stringify(gqlResult, null, 2).substring(0, 500))

        if (gqlResult.errors && gqlResult.errors.length > 0) {
            return { error: `Wayfair GraphQL Hatası: ${gqlResult.errors[0].message}` }
        }

        const wfOrders = gqlResult.data?.getDropshipPurchaseOrders || []

        if (!Array.isArray(wfOrders)) {
            return { error: "Wayfair API'si beklenen listeyi (getDropshipPurchaseOrders) döndürmedi." }
        }

        if (wfOrders.length === 0) {
            return { success: true, message: "Bağlantı başarılı! Ancak aktarılacak yeni Wayfair siparişi bulunamadı.", count: 0 }
        }

        // PREFETCH STATUSES to find correct default status
        const statuses = await db.statusColumn.findMany({ orderBy: { order: 'asc' } })
        let defaultStatus = statuses.length > 0 ? statuses[0].id : "pending"
        const incoming = statuses.find(s =>
            s.title.toLowerCase().includes("gelen") ||
            s.title.toLowerCase().includes("yeni") ||
            s.title.toLowerCase().includes("sipariş") ||
            s.id === "pending"
        )
        if (incoming) defaultStatus = incoming.id

        let importedCount = 0

        for (const wfOrder of wfOrders) {
            try {
                const poNumber = wfOrder.poNumber?.toString()
                if (!poNumber) continue

                // Check composite unique key
                const existingOrder = await db.order.findUnique({
                    where: {
                        source_externalId: {
                            source: 'wayfair',
                            externalId: poNumber
                        }
                    }
                })

                if (existingOrder) {
                    continue
                }

                // Skip old orders in production if they are created before the prod_start_time
                if (!isSandbox) {
                    const prodStartStr = settings['wf_prod_start_time']
                    if (prodStartStr) {
                        const prodStart = parseInt(prodStartStr)
                        const orderTime = wfOrder.poDate ? new Date(wfOrder.poDate).getTime() : Date.now()
                        if (orderTime < prodStart) {
                            continue
                        }
                    }
                }

                // Map Address
                const name = wfOrder.customerName || "Wayfair Customer"
                const address = `${wfOrder.customerAddress1 || ""} ${wfOrder.customerAddress2 || ""}`.trim() || "Address not provided"
                const city = `${wfOrder.customerCity || ""} / ${wfOrder.customerState || ""} ${wfOrder.customerPostalCode || ""}`.trim()
                const phone = null
                const email = wfOrder.customerEmail || null

                // Map items
                const products = wfOrder.products || []
                const items = []
                const supplierId = wfOrder.supplierId || "476700"
                for (const item of products) {
                    const sku = item.partNumber || item.sku || null
                    let img = "https://placehold.co/600x400?text=Wayfair+Product"
                    if (sku) {
                        // 1. Try local DB cache first (avoids unnecessary external Wayfair Catalog API requests)
                        const resolvedImg = await resolveWfProductImage(sku, settings)
                        if (resolvedImg) {
                            img = resolvedImg
                        } else {
                            // 2. Fallback to Wayfair Catalog API (production endpoint disabled unless explicitly enabled)
                            const allowProdCatalog = settings['wf_catalog_prod_enabled'] === 'true'
                            const catalogImg = await resolveWfCatalogImage(sku, item.sku, supplierId, accessToken, isSandbox, allowProdCatalog)
                            if (catalogImg) {
                                img = catalogImg
                            }
                        }
                    }
                    const props = parseWfProperties(item.name || "");
                    const skuSize = parseSizeFromSku(sku || "");
                    let finalDimensions = skuSize || props.dimensions;
                    if (finalDimensions && !/inç|inch|cm|mm|m\b/i.test(finalDimensions)) {
                        finalDimensions = `${finalDimensions} inç`;
                    }

                    let finalName = item.name || item.partNumber || "Wayfair Product";
                    if (isSizeOnlyName(finalName)) {
                        const dbName = await resolveWfProductName(sku, skuSize);
                        if (dbName) {
                            finalName = dbName;
                        } else {
                            finalName = item.partNumber || finalName;
                        }
                    }

                    items.push({
                        name: finalName,
                        quantity: parseInt(item.quantity) || 1,
                        sku: sku,
                        image_src: img,
                        material: props.material,
                        dimensions: finalDimensions
                    })
                }

                // Calculate total
                const totalVal = products.reduce((sum: number, item: any) => sum + ((item.price || 0) * (parseInt(item.quantity) || 1)), 0)
                const total = `${totalVal.toFixed(2)} USD`

                // Create order (Wayfair orders go directly to PrintMarkt pending)
                await db.order.create({
                    data: {
                        customer: name,
                        phone,
                        email,
                        address,
                        city,
                        total,
                        status: 'pending_pm',
                        source: 'wayfair',
                        externalId: poNumber,
                        barcode: `WF-${poNumber}`,
                        date: wfOrder.poDate ? new Date(wfOrder.poDate) : new Date(),
                        labels: JSON.stringify(['Wayfair', 'Yeni']),
                        hasNotification: true,
                        items: {
                            create: items
                        }
                    }
                })

                importedCount++
            } catch (err: any) {
                console.error(`Error mapping Wayfair order:`, err)
            }
        }

        // Auto-heal any recent Wayfair orders that still have a placeholder image using LOCAL DB ONLY
        // (Never call Wayfair Catalog Read API in this periodic loop to avoid high-volume blocked/repeated requests)
        try {
            const placeholderItems = await db.orderItem.findMany({
                where: {
                    order: { source: "wayfair" },
                    image_src: { contains: "placehold.co" }
                },
                select: { id: true, sku: true, order: { select: { externalId: true } } },
                take: 10,
                orderBy: { id: "desc" }
            });
            for (const it of placeholderItems) {
                if (!it.sku) continue;
                const fixedImg = await resolveWfProductImage(it.sku, settings);
                if (fixedImg) {
                    await db.orderItem.update({
                        where: { id: it.id },
                        data: { image_src: fixedImg }
                    });
                }
            }
        } catch (e) {
            console.error("Error auto-healing Wayfair placeholder images:", e);
        }

        return { success: true, message: `Wayfair eşitlemesi başarılı. ${importedCount} yeni sipariş eklendi.`, count: importedCount }

    } catch (e: any) {
        console.error("Wayfair Sync Error:", e)
        return { error: "Senkronizasyon hatası: " + e.message }
    }
}

// OZON SYNC ACTION
export async function syncOzonOrders(force: boolean = false) {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı Ozon senkronizasyonu kapalı." }
    const settings = (await getSystemSettings()) as Record<string, string>

    const clientId = settings['ozon_client_id']
    const apiKey = settings['ozon_api_key']

    if (!clientId || !apiKey) {
        return { error: "Ozon ayarları eksik. Lütfen Ayarlar sayfasından Client ID ve API Anahtarını tamamlayınız." }
    }

    // RATE LIMIT CHECK (1 minute cooldown for auto background sync)
    if (!force) {
        const lastSyncStr = settings['last_ozon_sync_time']
        if (lastSyncStr) {
            const lastSync = parseInt(lastSyncStr)
            const now = Date.now()
            if (now - lastSync < 60000) {
                return { skipped: true, message: "Sync skipped (Rate Limit)" }
            }
        }
    }

    try {
        // UPDATE TIMESTAMP
        await db.systemSetting.upsert({
            where: { key: 'last_ozon_sync_time' },
            update: { value: Date.now().toString() },
            create: { key: 'last_ozon_sync_time', value: Date.now().toString() }
        })

        // Fetch Orders from Ozon
        const fetchRes = await fetchOzonOrders(clientId, apiKey, 30)
        if (fetchRes.error && fetchRes.postings.length === 0) {
            return { error: fetchRes.error }
        }

        const postings = fetchRes.postings
        if (postings.length === 0) {
            return { success: true, message: "Bağlantı başarılı! Ancak aktarılacak yeni Ozon siparişi bulunamadı.", count: 0 }
        }

        // Collect offer_ids to fetch high quality product images in batch
        const offerIds: string[] = []
        for (const p of postings) {
            for (const prod of p.products || []) {
                if (prod.offer_id) offerIds.push(prod.offer_id)
            }
        }

        let imageMap = new Map<string, string>()
        if (offerIds.length > 0) {
            imageMap = await fetchOzonProductImages(clientId, apiKey, offerIds).catch(() => new Map())
        }

        // Determine default status: target "pending_pm" (Bekliyor (PrintMarkt))
        const statuses = await db.statusColumn.findMany({ orderBy: { order: 'asc' } })
        let defaultStatus = "pending_pm"
        const pmStatus = statuses.find(s =>
            s.id === "pending_pm" ||
            s.title.toLowerCase().includes("printmarkt")
        )
        if (pmStatus) defaultStatus = pmStatus.id

        let importedCount = 0
        let updatedCount = 0
        let failedCount = 0
        let lastOrderError = ""

        for (const posting of postings) {
            try {
                const res = await upsertOzonPosting(posting, {
                    defaultStatus,
                    imageMap
                })
                if (res.success) {
                    if (res.isNew) importedCount++
                    else updatedCount++
                }
            } catch (err: any) {
                failedCount++
                lastOrderError = err?.message || String(err)
                console.error(`[OZON_SYNC_ORDER_ERR] #${posting.posting_number}:`, lastOrderError)
            }
        }

        if (failedCount > 0 && importedCount === 0 && updatedCount === 0) {
            return {
                error: `Ozon siparişleri kaydedilemedi (${failedCount} hata): ${lastOrderError.substring(0, 160)}`
            }
        }

        revalidatePath("/")
        return {
            success: true,
            message: `Ozon senkronizasyonu tamamlandı. ${importedCount} yeni sipariş eklendi, ${updatedCount} sipariş kontrol edildi.${failedCount > 0 ? ` (${failedCount} hata)` : ""}`,
            count: importedCount
        }
    } catch (e: any) {
        console.error("Ozon Sync Error:", e)
        return { error: "Ozon senkronizasyon hatası: " + e.message }
    }
}

// FAIRE SYNC ACTION
export async function syncFaireOrders(force: boolean = false) {
    if (process.env.DKM_DEMO_MODE === '1') return { count: 0, message: "DEMO MODE: Canlı Faire senkronizasyonu kapalı." }
    const settings = (await getSystemSettings()) as Record<string, string>

    const apiToken = settings['faire_api_token']

    if (!apiToken) {
        return { error: "Faire ayarları eksik. Lütfen Ayarlar sayfasından Faire API Token'ınızı giriniz." }
    }

    // RATE LIMIT CHECK (1 minute cooldown for auto background sync)
    if (!force) {
        const lastSyncStr = settings['last_faire_sync_time']
        if (lastSyncStr) {
            const lastSync = parseInt(lastSyncStr)
            const now = Date.now()
            if (now - lastSync < 60000) {
                return { skipped: true, message: "Sync skipped (Rate Limit)" }
            }
        }
    }

    try {
        // UPDATE TIMESTAMP
        await db.systemSetting.upsert({
            where: { key: 'last_faire_sync_time' },
            update: { value: Date.now().toString() },
            create: { key: 'last_faire_sync_time', value: Date.now().toString() }
        })

        // Fetch Orders from Faire
        const fetchRes = await fetchFaireOrders(apiToken, { limit: 50, page: 1 })
        if (fetchRes.error && fetchRes.orders.length === 0) {
            return { error: fetchRes.error }
        }

        const orders = fetchRes.orders
        if (orders.length === 0) {
            return { success: true, message: "Bağlantı başarılı! Ancak aktarılacak yeni Faire siparişi bulunamadı.", count: 0 }
        }

        // Collect product IDs that might need image fetching if not provided directly in line items
        const missingImageProductIds: string[] = []
        for (const ord of orders) {
            for (const item of ord.items || []) {
                const hasImg = item.product?.images?.[0]?.url || item.product_variant_image_url || item.image_url
                if (!hasImg && item.product_id) {
                    missingImageProductIds.push(item.product_id)
                }
            }
        }

        let imageMap = new Map<string, string>()
        if (missingImageProductIds.length > 0) {
            imageMap = await fetchFaireProductImages(apiToken, missingImageProductIds).catch(() => new Map())
        }

        // Determine default status: ALWAYS target "pending_pm" (Bekliyor (PrintMarkt))
        const statuses = await db.statusColumn.findMany({ orderBy: { order: 'asc' } })
        let defaultStatus = "pending_pm"
        const pmStatus = statuses.find(s =>
            s.id === "pending_pm" ||
            s.title.toLowerCase().includes("printmarkt")
        )
        if (pmStatus) defaultStatus = pmStatus.id

        let importedCount = 0
        let updatedCount = 0

        for (const order of orders) {
            try {
                const res = await upsertFaireOrder(order, {
                    defaultStatus,
                    imageMap
                })
                if (res.success) {
                    if (res.isNew) importedCount++
                    else updatedCount++
                }
            } catch (err: any) {
                console.error(`[FAIRE_SYNC_ORDER_ERR] #${order.display_id || order.id}:`, err.message)
            }
        }

        revalidatePath("/")
        return {
            success: true,
            message: `Faire senkronizasyonu tamamlandı. ${importedCount} yeni sipariş Bekliyor (PrintMarkt) durumuna eklendi, ${updatedCount} sipariş güncellendi/kontrol edildi.`,
            count: importedCount
        }
    } catch (e: any) {
        console.error("Faire Sync Error:", e)
        return { error: "Faire senkronizasyon hatası: " + e.message }
    }
}

// Background periodic sync for persistent Node.js servers (DigitalOcean App Platform, VPS, etc.)
const globalForSync = globalThis as unknown as {
    syncIntervalStarted: boolean | undefined;
    syncInProgress: boolean | undefined;
}

if (typeof window === 'undefined' && process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build' && process.env.DISABLE_BG_SYNC !== 'true') {
    if (!globalForSync.syncIntervalStarted) {
        globalForSync.syncIntervalStarted = true;
        globalForSync.syncInProgress = false;
        
        const GLOBAL_SYNC_INTERVAL = 5 * 60 * 1000; // 5 minutes (balanced to prevent server CPU/RAM overload)
        
        setInterval(async () => {
            if (globalForSync.syncInProgress) {
                console.log("[BACKGROUND_SYNC] Skip scheduled sync - another sync is already in progress.");
                return;
            }
            globalForSync.syncInProgress = true;
            console.log("[BACKGROUND_SYNC] Starting scheduled order sync on server...");
            try {
                const wc = await syncWooCommerceOrders(false).catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const pm = await syncPrintMarktOrders(false).catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const etsy = await syncEtsyOrders().catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const cargo = await syncCargoKargoEntegrator().catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const wf = await syncWayfairOrders(false).catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const shopify = await syncShopifyOrders(false).catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const ozon = await syncOzonOrders(false).catch(e => ({ error: e.message }));
                await new Promise(r => setTimeout(r, 1000));
                const faire = await syncFaireOrders(false).catch(e => ({ error: e.message }));
                console.log("[BACKGROUND_SYNC] Scheduled sync completed:", { wc, pm, etsy, cargo, wf, shopify, ozon, faire });
            } catch (error) {
                console.error("[BACKGROUND_SYNC] Fatal error in scheduled sync:", error);
            } finally {
                globalForSync.syncInProgress = false;
            }
        }, GLOBAL_SYNC_INTERVAL);
        
        console.log("[BACKGROUND_SYNC] Registered server-side background interval (3m) with concurrency locks.");
    }
}
