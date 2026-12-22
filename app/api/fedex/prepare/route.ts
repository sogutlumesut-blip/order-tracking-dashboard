import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/prisma";
import { getFedExConfig } from "@/lib/fedex";
import { fetchShopifyOrderShippingInfo } from "@/lib/shopify";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
    try {
        const session = await getSession();
        if (!session) {
            return NextResponse.json({ error: "Oturum kapalı" }, { status: 401 });
        }

        const body = await req.json();
        const orderId = Number(body?.orderId);
        if (!orderId || Number.isNaN(orderId)) {
            return NextResponse.json({ error: "Geçersiz sipariş ID" }, { status: 400 });
        }

        const order = await db.order.findUnique({
            where: { id: orderId },
            include: { items: true },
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

        const config = await getFedExConfig();
        const isConfigured = Boolean(config.clientId && config.clientSecret && config.accountNumber);

        const shopifyInfo = await fetchShopifyOrderShippingInfo(orderId);

        const parseNumericTotal = (raw?: string | null) => {
            if (!raw) return 0;
            const n = parseFloat(String(raw).replace(/[^0-9.,]/g, "").replace(",", "."));
            return Number.isFinite(n) ? n : 0;
        };

        const currency =
            shopifyInfo.data?.currency ||
            (order.total?.includes("€") ? "EUR" : order.total?.includes("£") ? "GBP" : "USD");
        const totalPrice = shopifyInfo.data?.total_price || parseNumericTotal(order.total) || 50;

        const lines = (order.address || "").split("\n").map((l) => l.trim()).filter(Boolean);
        const isoMatch = (order.city || "").match(/\(([A-Z]{2})\)\s*$/);

        const destination = shopifyInfo.data
            ? {
                  contact_name: shopifyInfo.data.contact_name,
                  company_name: shopifyInfo.data.company_name || "",
                  contact_phone: shopifyInfo.data.contact_phone,
                  contact_email: shopifyInfo.data.contact_email,
                  line_1: shopifyInfo.data.line_1,
                  line_2: shopifyInfo.data.line_2 || "",
                  city: shopifyInfo.data.city,
                  state: shopifyInfo.data.state || "",
                  postal_code: shopifyInfo.data.postal_code,
                  country_alpha2: shopifyInfo.data.country_alpha2,
                  country_name: shopifyInfo.data.country_name || "",
                  residential: !shopifyInfo.data.company_name,
              }
            : {
                  contact_name: order.customer || "Customer",
                  company_name: "",
                  contact_phone: order.phone || "",
                  contact_email: order.email || "",
                  line_1: lines[0] || "",
                  line_2: "",
                  city: (order.city || "").split(",")[0]?.trim() || "",
                  state: "",
                  postal_code: "",
                  country_alpha2: isoMatch ? isoMatch[1] : "",
                  country_name: "",
                  residential: true,
              };

        const items =
            shopifyInfo.data?.items && shopifyInfo.data.items.length > 0
                ? shopifyInfo.data.items.map((it) => ({
                      description: it.title || "Wallpaper Mural",
                      sku: it.sku || "",
                      quantity: it.quantity || 1,
                      declared_customs_value: it.price > 0 ? it.price : Math.max(10, totalPrice),
                      declared_currency: currency,
                      hs_code: config.defaults.hs_code || "48142000",
                      origin_country_alpha2: config.defaults.origin_country_alpha2 || "TR",
                  }))
                : (order.items.length > 0 ? order.items : [{ name: "Wallpaper Mural", sku: "", quantity: 1 }]).map(
                      (it: any, _idx: number, arr: any[]) => ({
                          description: it.name || "Wallpaper Mural",
                          sku: it.sku || "",
                          quantity: Number(it.quantity) || 1,
                          declared_customs_value: Math.max(10, Number((totalPrice / Math.max(1, arr.length)).toFixed(2))),
                          declared_currency: currency,
                          hs_code: config.defaults.hs_code || "48142000",
                          origin_country_alpha2: config.defaults.origin_country_alpha2 || "TR",
                      })
                  );

        const defaultWeight =
            order.customWeight && order.customWeight > 0 ? order.customWeight : config.defaults.weight_kg;

        return NextResponse.json({
            success: true,
            isConfigured,
            mode: config.mode,
            origin: config.origin,
            defaults: {
                ...config.defaults,
                weight_kg: defaultWeight,
            },
            destination,
            items,
            currency,
            totalPrice,
            formattedAddress: shopifyInfo.data?.formattedAddress || order.address || "",
            formattedCity: shopifyInfo.data?.formattedCity || order.city || "",
            shopifyFetchWarning: shopifyInfo.error || null,
        });
    } catch (e: any) {
        return NextResponse.json({ error: e.message || "FedEx hazırlık hatası" }, { status: 500 });
    }
}
