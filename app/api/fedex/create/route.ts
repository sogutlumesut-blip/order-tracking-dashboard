import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/prisma";
import { createFedExShipmentAndLabel } from "@/lib/fedex";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
    try {
        const session = await getSession();
        if (!session) {
            return NextResponse.json({ error: "Oturum kapalı" }, { status: 401 });
        }

        const body = await req.json();
        const {
            orderId,
            destination,
            box,
            weightKg,
            incoterms,
            items,
            serviceType,
            serviceName,
            selectedChargeText,
            labelStock,
            syncToShopify,
            markAsShipped,
        } = body || {};

        const numericOrderId = Number(orderId);
        if (!numericOrderId || Number.isNaN(numericOrderId)) {
            return NextResponse.json({ error: "Geçersiz sipariş ID" }, { status: 400 });
        }

        if (!serviceType) {
            return NextResponse.json({ error: "Lütfen önce bir FedEx servisi seçiniz." }, { status: 400 });
        }

        const order = await db.order.findUnique({
            where: { id: numericOrderId },
            select: {
                id: true,
                source: true,
                externalId: true,
                barcode: true,
                status: true,
            },
        });

        if (!order) {
            return NextResponse.json({ error: "Sipariş bulunamadı" }, { status: 404 });
        }

        const isWallpapermarkt = order.source === "shopify" || Boolean(order.barcode?.startsWith("SHOP-"));
        if (!isWallpapermarkt) {
            return NextResponse.json(
                { error: "FedEx entegrasyonu yalnızca Wallpapermarkt (Shopify) siparişleri için aktiftir." },
                { status: 400 }
            );
        }

        const actorName = session.user?.name || "Sistem";
        const orderReference = order.externalId ? `#${order.externalId}` : `#${order.id}`;

        await db.orderActivity.create({
            data: {
                orderId: order.id,
                author: actorName,
                action: "CARGO_START",
                details: `FedEx üzerinden kargo etiketi oluşturuluyor... (${serviceName || serviceType}${selectedChargeText ? ` — ${selectedChargeText}` : ""})`,
            },
        }).catch(() => {});

        const createRes = await createFedExShipmentAndLabel({
            orderReference,
            destination,
            box: {
                length: Number(box?.length) || 112,
                width: Number(box?.width) || 9,
                height: Number(box?.height) || 9,
            },
            weightKg: Number(weightKg) || 1.5,
            incoterms: incoterms === "DDP" ? "DDP" : "DAP",
            items: Array.isArray(items) ? items : [],
            serviceType: String(serviceType),
            labelStock: labelStock === "PAPER_85X11_TOP_HALF_LABEL" ? "PAPER_85X11_TOP_HALF_LABEL" : "PAPER_4X6",
        });

        if (createRes.error || !createRes.success || !createRes.trackingNumber || !createRes.labelPdfDataUri) {
            await db.orderActivity.create({
                data: {
                    orderId: order.id,
                    author: actorName,
                    action: "CARGO_ERROR",
                    details: `FedEx etiketi oluşturulamadı: ${createRes.error || "Bilinmeyen hata"}`,
                },
            }).catch(() => {});
            return NextResponse.json({ error: createRes.error || "FedEx etiketi oluşturulamadı." }, { status: 400 });
        }

        const trackingNo = createRes.trackingNumber;

        const updateData: any = {
            cargoTrackingNumber: trackingNo,
            cargoBarcode: trackingNo,
            trackingNumber: trackingNo,
            cargoLabelPdf: createRes.labelPdfDataUri,
            hasCargoPdf: true,
            customWeight: Number(weightKg) || undefined,
            updatedAt: new Date(),
        };

        if (markAsShipped) {
            updateData.status = "shipped";
        }

        await db.order.update({
            where: { id: order.id },
            data: updateData,
        });

        await db.orderActivity.create({
            data: {
                orderId: order.id,
                author: actorName,
                action: "CARGO_SUCCESS",
                details: `FedEx kargo etiketi oluşturuldu. (Servis: ${serviceName || serviceType}, Takip: ${trackingNo}${selectedChargeText ? `, Ücret: ${selectedChargeText}` : ""})`,
            },
        }).catch(() => {});

        let shopifyFulfill: { success?: boolean; message?: string; error?: string } | null = null;
        if (syncToShopify !== false && process.env.DKM_DEMO_MODE !== "1" && trackingNo) {
            try {
                const { fulfillShopifyOrder } = await import("@/lib/shopify");
                shopifyFulfill = await fulfillShopifyOrder(order.id, {
                    trackingNumber: trackingNo,
                    company: "FedEx",
                    trackingUrl: createRes.trackingUrl,
                });
            } catch (e: any) {
                shopifyFulfill = { error: e.message };
            }
        }

        return NextResponse.json({
            success: true,
            message: "FedEx kargo etiketi başarıyla oluşturuldu!",
            trackingNumber: trackingNo,
            cargoBarcode: trackingNo,
            cargoTrackingNumber: trackingNo,
            serviceType: createRes.serviceType,
            labelUrl: `/api/cargo-label/${order.id}`,
            shopifyFulfill,
        });
    } catch (e: any) {
        return NextResponse.json({ error: e.message || "FedEx gönderi oluşturma hatası" }, { status: 500 });
    }
}
