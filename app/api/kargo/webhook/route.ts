
import { NextResponse } from "next/server"
import { db } from "@/lib/prisma"
import { revalidatePath } from "next/cache"

export async function POST(req: Request) {
    try {
        const body = await req.json()
        console.log("Kargo Webhook Payload:", JSON.stringify(body, null, 2))

        // Kargo Entegrator Payload Structure (Subject to verification, but based on typical patterns)
        // Usually sends 'status', 'shipment_id' or 'tracking_number'
        // If the user set "Durum: Yola Çıktı", then this webhook triggers on Shipped.

        const trackingNumber = body.tracking_number
        const shipmentId = body.shipment_id || body.id
        const barcode = body.barcode
        const status = body.status // 'shipped', 'delivered', etc.
        const platformId = body.platform_id ? String(body.platform_id) : null

        if (!platformId && !barcode) {
            return NextResponse.json({ message: "Missing platform_id or barcode", received: body }, { status: 200 }) // Return 200 to stop retry loops
        }

        // Logic to update DB
        // 1. Find Order (WC, SHOP2 for duvarkagidimarketi.com, or raw barcode — never SHOP- / wallpapermarkt.com)
        const candidateOrders = platformId
            ? await db.order.findMany({
                  where: {
                      barcode: {
                          in: [`WC-${platformId}`, `SHOP2-${platformId}`, platformId]
                      }
                  }
              })
            : []

        const eligibleOrders = candidateOrders.filter(
            o => o.source !== 'shopify' && !o.barcode?.startsWith('SHOP-')
        )

        const order =
            eligibleOrders.find(o => o.barcode === `WC-${platformId}`) ||
            eligibleOrders.find(o => o.barcode === `SHOP2-${platformId}`) ||
            eligibleOrders.find(o => o.barcode === platformId) ||
            null

        // If still not found and we have a barcode, try matching cargoBarcode? (Unlikely to be stored yet)

        if (order) {
            const updateData: any = {}
            if (trackingNumber) updateData.cargoTrackingNumber = trackingNumber
            
            // Do not overwrite a valid ZPL barcode with a simple numeric ID
            if (barcode) {
                if (!order.cargoBarcode || !order.cargoBarcode.startsWith('^XA')) {
                    updateData.cargoBarcode = barcode
                }
            }

            // Note: Order status is strictly controlled by manual user action in the dashboard.
            // Do NOT auto-update order status from cargo webhook.
            let activityDetails = `Kargo entegrasyon bilgileri güncellendi (Takip: ${trackingNumber || '-'}).`;

            // Generate print URL (Standardizing on what we think works or will work)
            if (shipmentId) {
                updateData.cargoLabelPdf = `kargoentegrator:${shipmentId}`;
                updateData.hasCargoPdf = true;
            }

            await db.order.update({
                where: { id: order.id },
                data: updateData
            });

            // Log Activity
            await db.orderActivity.create({
                data: {
                    orderId: order.id,
                    author: 'Kargo Entegrator',
                    action: 'WEBHOOK',
                    details: activityDetails
                }
            });

            // Auto-fulfill Shopify Store 2 (duvarkagidimarketi.com) order when Kargo Entegrator webhook delivers tracking/barcode
            const cleanTrack = (trackingNumber || (barcode && !String(barcode).startsWith('^XA') ? barcode : '')) || '';
            if (order.source === 'shopify_2' && cleanTrack && process.env.DKM_DEMO_MODE !== '1') {
                import('@/lib/shopify').then(({ fulfillShopifyOrder }) => {
                    fulfillShopifyOrder(order.id, {
                        trackingNumber: String(cleanTrack),
                        company: 'DHL eCommerce',
                    }).catch(e => console.warn('[KARGO_WEBHOOK_SHOPIFY_ERR]', e.message));
                }).catch(() => {});
            }

            // revalidatePath("/") // Commented out to prevent slow webhook responses
            return NextResponse.json({ success: true, message: "Order updated via Webhook" })
        } else {
            console.warn(`Kargo Webhook: Order not found for platform_id: ${platformId}`)
            return NextResponse.json({ message: "Order not found", platform_id: platformId }, { status: 200 })
        }

    } catch (error: any) {
        console.error("Kargo Webhook Error:", error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}
