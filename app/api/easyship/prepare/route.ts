import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/prisma";
import { getEasyshipConfig } from "@/lib/easyship";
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
                { error: "Easyship entegrasyonu yalnızca Wallpapermarkt (Shopify) siparişleri için aktiftir." },
                { status: 400 }
            );
        }

        const config = await getEasyshipConfig();
        const hasToken = Boolean(config.apiToken);
        const environment = config.apiToken.startsWith("sand_") ? "sandbox" : "production";

        // Try fetching exact structured shipping address & item prices directly from Shopify Admin API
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

        const COUNTRY_NAME_TO_ISO2: Record<string, string> = {
            "united states": "US",
            "usa": "US",
            "united kingdom": "GB",
            "uk": "GB",
            "great britain": "GB",
            "england": "GB",
            "scotland": "GB",
            "wales": "GB",
            "canada": "CA",
            "australia": "AU",
            "germany": "DE",
            "france": "FR",
            "netherlands": "NL",
            "ireland": "IE",
            "spain": "ES",
            "italy": "IT",
            "switzerland": "CH",
            "sweden": "SE",
            "norway": "NO",
            "denmark": "DK",
            "belgium": "BE",
            "austria": "AT",
            "portugal": "PT",
            "poland": "PL",
            "new zealand": "NZ",
            "united arab emirates": "AE",
            "singapore": "SG",
            "japan": "JP",
            "turkey": "TR",
            "türkiye": "TR",
        };

        const parseFallbackAddress = (rawAddr?: string | null, rawCity?: string | null) => {
            const lines = (rawAddr || "").split("\n").map((l) => l.trim()).filter(Boolean);
            const line_1 = lines[0] || "";
            const regionSource = (rawCity || lines[1] || "").trim();

            let country_alpha2 = "";
            let country_name = "";
            let postal_code = "";
            let city = "";
            let state = "";

            // Extract trailing (XX) ISO2 code if present (e.g. "United Kingdom (GB)")
            const isoMatch = regionSource.match(/\(([A-Z]{2})\)\s*$/);
            if (isoMatch) {
                country_alpha2 = isoMatch[1];
            }

            if (regionSource.includes(",")) {
                const parts = regionSource
                    .replace(/\([A-Z]{2}\)\s*$/, "")
                    .split(",")
                    .map((p) => p.trim())
                    .filter(Boolean);

                if (parts.length > 0) {
                    const lastLower = parts[parts.length - 1].toLowerCase();
                    if (COUNTRY_NAME_TO_ISO2[lastLower]) {
                        country_alpha2 = country_alpha2 || COUNTRY_NAME_TO_ISO2[lastLower];
                        country_name = parts.pop() || "";
                    } else if (parts[parts.length - 1].length === 2 && /^[A-Z]{2}$/.test(parts[parts.length - 1])) {
                        country_alpha2 = country_alpha2 || parts.pop() || "";
                    }
                }
                if (parts.length >= 2 && /\d/.test(parts[parts.length - 1])) {
                    postal_code = parts.pop() || "";
                }
                city = parts[0] || "";
                state = parts.slice(1).join(", ");
            } else {
                city = regionSource;
                for (const [cName, code] of Object.entries(COUNTRY_NAME_TO_ISO2)) {
                    if (regionSource.toLowerCase().includes(cName)) {
                        country_alpha2 = country_alpha2 || code;
                        break;
                    }
                }
            }

            return {
                contact_name: order.customer || "Customer",
                company_name: "",
                contact_phone: order.phone || "",
                contact_email: order.email || "",
                line_1,
                line_2: "",
                city,
                state,
                postal_code,
                country_alpha2,
                country_name,
            };
        };

        const fallbackDestination = parseFallbackAddress(order.address, order.city);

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
              }
            : fallbackDestination;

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
                      category: config.defaults.category || "home_decor",
                  }))
                : (order.items.length > 0 ? order.items : [{ name: "Wallpaper Mural", sku: "", quantity: 1 }]).map(
                      (it: any, idx: number, arr: any[]) => ({
                          description: it.name || "Wallpaper Mural",
                          sku: it.sku || "",
                          quantity: Number(it.quantity) || 1,
                          declared_customs_value: Math.max(10, Number((totalPrice / Math.max(1, arr.length)).toFixed(2))),
                          declared_currency: currency,
                          hs_code: config.defaults.hs_code || "48142000",
                          origin_country_alpha2: config.defaults.origin_country_alpha2 || "TR",
                          category: config.defaults.category || "home_decor",
                      })
                  );

        // Estimate reasonable weight if customWeight is saved on order
        const defaultWeight =
            order.customWeight && order.customWeight > 0 ? order.customWeight : config.defaults.weight_kg;

        return NextResponse.json({
            success: true,
            hasToken,
            environment,
            origins: config.origins,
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
        return NextResponse.json({ error: e.message || "Easyship hazırlık hatası" }, { status: 500 });
    }
}
