import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/prisma";
import { createEasyshipShipmentAndLabel, getEasyshipConfig } from "@/lib/easyship";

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
            originId,
            destination,
            box,
            weightKg,
            incoterms,
            items,
            courierServiceId,
            courierName,
            selectedChargeText,
            labelSize,
            syncToShopify,
            markAsShipped,
        } = body || {};

        const numericOrderId = Number(orderId);
        if (!numericOrderId || Number.isNaN(numericOrderId)) {
            return NextResponse.json({ error: "Geçersiz sipariş ID" }, { status: 400 });
        }

        if (!courierServiceId) {
            return NextResponse.json({ error: "Lütfen önce bir kargo servisi seçiniz." }, { status: 400 });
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
                { error: "Easyship entegrasyonu yalnızca Wallpapermarkt (Shopify) siparişleri için aktiftir." },
                { status: 400 }
            );
        }

        const config = await getEasyshipConfig();
        if (!config.apiToken) {
            return NextResponse.json(
                { error: "Easyship API Token tanımlı değil. Lütfen Ayarlar > Easyship bölümünden API Token giriniz." },
                { status: 400 }
            );
        }

        const selectedOrigin =
            config.origins.find((o) => o.id === originId) ||
            config.origins.find((o) => o.id === config.defaults.default_origin_id) ||
            config.origins[0];

        if (!selectedOrigin || !selectedOrigin.line_1 || !selectedOrigin.city || !selectedOrigin.country_alpha2) {
            return NextResponse.json(
                { error: "Gönderici (çıkış) adresi eksik. Lütfen Ayarlar > Easyship bölümünden çıkış adresini tamamlayınız." },
                { status: 400 }
            );
        }

        const actorName = session.user?.name || "Sistem";
        const platformOrderNumber = order.externalId ? `#${order.externalId}` : `#${order.id}`;

        await db.orderActivity.create({
            data: {
                orderId: order.id,
                author: actorName,
                action: "CARGO_START",
                details: `Easyship üzerinden kargo etiketi oluşturuluyor... (${courierName || courierServiceId}${selectedChargeText ? ` — ${selectedChargeText}` : ""})`,
            },
        }).catch(() => {});

        const createRes = await createEasyshipShipmentAndLabel({
            orderId: order.id,
            platformOrderNumber,
            origin_address: selectedOrigin,
            destination_address: destination,
            box: {
                length: Number(box?.length) || config.defaults.length_cm,
                width: Number(box?.width) || config.defaults.width_cm,
                height: Number(box?.height) || config.defaults.height_cm,
            },
            total_actual_weight: Number(weightKg) || config.defaults.weight_kg,
            items: Array.isArray(items) && items.length > 0 ? items : [],
            incoterms: incoterms === "DDP" ? "DDP" : "DDU",
            courier_service_id: String(courierServiceId),
            courier_name_hint: courierName ? String(courierName) : undefined,
            label_size: labelSize === "A4" ? "A4" : "4x6",
            buy_label: true,
        });

        if (createRes.error || !createRes.success || !createRes.easyshipShipmentId) {
            await db.orderActivity.create({
                data: {
                    orderId: order.id,
                    author: actorName,
                    action: "CARGO_ERROR",
                    details: `Easyship etiketi oluşturulamadı: ${createRes.error || "Bilinmeyen hata"}`,
                },
            }).catch(() => {});
            return NextResponse.json({ error: createRes.error || "Easyship etiketi oluşturulamadı." }, { status: 400 });
        }

        const trackingNo = createRes.trackingNumber || createRes.easyshipShipmentId;
        const resolvedCourier = createRes.courierName || courierName || "Easyship";
        const storedPdf = createRes.labelPdfDataUri || `easyship_api:${createRes.easyshipShipmentId}`;

        const updateData: any = {
            cargoTrackingNumber: trackingNo,
            cargoBarcode: trackingNo,
            trackingNumber: trackingNo,
            cargoLabelPdf: storedPdf,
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
                details: `Easyship kargo etiketi oluşturuldu. (ID: ${createRes.easyshipShipmentId}, Kargo: ${resolvedCourier}, Takip: ${trackingNo}${selectedChargeText ? `, Ücret: ${selectedChargeText}` : ""})`,
            },
        }).catch(() => {});

        let shopifyFulfill: { success?: boolean; message?: string; error?: string } | null = null;
        if (syncToShopify !== false && process.env.DKM_DEMO_MODE !== "1" && trackingNo) {
            try {
                const { fulfillShopifyOrder } = await import("@/lib/shopify");
                shopifyFulfill = await fulfillShopifyOrder(order.id, {
                    trackingNumber: trackingNo,
                    company: resolvedCourier,
                    trackingUrl: createRes.trackingUrl,
                });
            } catch (e: any) {
                shopifyFulfill = { error: e.message };
            }
        }

        return NextResponse.json({
            success: true,
            message: "Easyship kargo etiketi başarıyla oluşturuldu!",
            easyshipShipmentId: createRes.easyshipShipmentId,
            trackingNumber: trackingNo,
            cargoBarcode: trackingNo,
            cargoTrackingNumber: trackingNo,
            courierName: resolvedCourier,
            labelState: createRes.labelState,
            labelUrl: `/api/cargo-label/${order.id}`,
            shopifyFulfill,
        });
    } catch (e: any) {
        return NextResponse.json({ error: e.message || "Easyship gönderi oluşturma hatası" }, { status: 500 });
    }
}
