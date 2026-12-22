import { db } from "@/lib/prisma";
import {
    DEFAULT_EASYSHIP_DEFAULTS,
    DEFAULT_EASYSHIP_ORIGINS,
    type EasyshipAddressInput,
    type EasyshipDefaults,
    type EasyshipOriginAddress,
    type EasyshipParcelItemInput,
    type EasyshipRateOption,
    type EasyshipStoredConfig,
} from "@/lib/easyship-types";

export {
    DEFAULT_EASYSHIP_DEFAULTS,
    DEFAULT_EASYSHIP_ORIGINS,
    type EasyshipAddressInput,
    type EasyshipDefaults,
    type EasyshipOriginAddress,
    type EasyshipParcelItemInput,
    type EasyshipRateOption,
    type EasyshipStoredConfig,
};

const EASYSHIP_API_BASE = "https://public-api.easyship.com/2024-09";

export async function getEasyshipConfig(): Promise<EasyshipStoredConfig> {
    const rows = await db.systemSetting.findMany({
        where: {
            key: {
                in: ["easyship_api_token", "easyship_origins_json", "easyship_defaults_json"],
            },
        },
    });
    const map = rows.reduce((acc, r) => ({ ...acc, [r.key]: r.value }), {} as Record<string, string>);

    let origins = DEFAULT_EASYSHIP_ORIGINS;
    if (map.easyship_origins_json) {
        try {
            const parsed = JSON.parse(map.easyship_origins_json);
            if (Array.isArray(parsed) && parsed.length > 0) {
                origins = parsed;
            }
        } catch {}
    }

    let defaults = DEFAULT_EASYSHIP_DEFAULTS;
    if (map.easyship_defaults_json) {
        try {
            const parsed = JSON.parse(map.easyship_defaults_json);
            if (parsed && typeof parsed === "object") {
                defaults = { ...DEFAULT_EASYSHIP_DEFAULTS, ...parsed };
            }
        } catch {}
    }

    return {
        apiToken: (map.easyship_api_token || process.env.EASYSHIP_API_TOKEN || "").trim(),
        origins,
        defaults,
    };
}

function buildEasyshipHeaders(token: string) {
    return {
        Authorization: `Bearer ${token.trim()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
    };
}

function extractEasyshipError(data: any, fallbackStatus: number): string {
    if (!data) return `Easyship API Hatası (HTTP ${fallbackStatus})`;
    if (typeof data === "string") return data.substring(0, 300);

    const errObj = data.error || data;
    const parts: string[] = [];
    if (errObj.message) parts.push(String(errObj.message));
    if (Array.isArray(errObj.details) && errObj.details.length > 0) {
        parts.push(errObj.details.map((d: any) => (typeof d === "string" ? d : JSON.stringify(d))).join(" | "));
    } else if (errObj.details && typeof errObj.details === "object") {
        parts.push(JSON.stringify(errObj.details));
    }
    if (Array.isArray(data.errors) && data.errors.length > 0) {
        parts.push(data.errors.map((e: any) => (typeof e === "string" ? e : e.message || JSON.stringify(e))).join(" | "));
    }
    if (parts.length > 0) return parts.join(" — ");
    return `Easyship API Hatası (HTTP ${fallbackStatus})`;
}

function sanitizeAddress(addr: EasyshipAddressInput) {
    const clean: Record<string, string> = {
        line_1: (addr.line_1 || "").trim(),
        city: (addr.city || "").trim(),
        postal_code: (addr.postal_code || "").trim(),
        country_alpha2: (addr.country_alpha2 || "").trim().toUpperCase(),
        contact_name: (addr.contact_name || "Customer").trim(),
        contact_phone: (addr.contact_phone || "+10000000000").trim(),
    };
    if (addr.line_2 && addr.line_2.trim()) clean.line_2 = addr.line_2.trim();
    if (addr.state && addr.state.trim()) clean.state = addr.state.trim();
    if (addr.company_name && addr.company_name.trim()) clean.company_name = addr.company_name.trim();
    if (addr.contact_email && addr.contact_email.trim()) clean.contact_email = addr.contact_email.trim();
    return clean;
}

export async function testEasyshipConnection(tokenOverride?: string): Promise<{
    success?: boolean;
    environment?: "sandbox" | "production";
    message?: string;
    error?: string;
}> {
    const config = await getEasyshipConfig();
    const token = (tokenOverride || config.apiToken || "").trim();
    if (!token) {
        return { error: "Easyship API Token girilmemiş." };
    }

    const environment: "sandbox" | "production" = token.startsWith("sand_") ? "sandbox" : "production";

    try {
        const res = await fetch(`${EASYSHIP_API_BASE}/shipments?per_page=1`, {
            method: "GET",
            headers: buildEasyshipHeaders(token),
            cache: "no-store",
            signal: AbortSignal.timeout(12000),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            return { error: extractEasyshipError(data, res.status) };
        }
        return {
            success: true,
            environment,
            message: `Easyship bağlantısı başarılı! (${environment === "sandbox" ? "Sandbox / Test" : "Production / Canlı"})`,
        };
    } catch (e: any) {
        return { error: `Easyship bağlantı hatası: ${e.message}` };
    }
}

export async function getEasyshipRates(params: {
    origin_address: EasyshipAddressInput;
    destination_address: EasyshipAddressInput;
    box: { length: number; width: number; height: number };
    total_actual_weight: number;
    items: EasyshipParcelItemInput[];
    incoterms: "DDU" | "DDP";
    output_currency?: string;
}): Promise<{ success?: boolean; rates?: EasyshipRateOption[]; error?: string }> {
    const config = await getEasyshipConfig();
    if (!config.apiToken) {
        return { error: "Easyship API Token eksik. Lütfen Ayarlar > Easyship bölümünden API Token giriniz." };
    }

    const originClean = sanitizeAddress(params.origin_address);
    const destClean = sanitizeAddress(params.destination_address);

    if (!originClean.line_1 || !originClean.city || !originClean.country_alpha2) {
        return { error: "Gönderici (Çıkış) adresi eksik. Lütfen Ayarlar > Easyship bölümünden çıkış adresini tamamlayınız." };
    }
    if (!destClean.line_1 || !destClean.city || !destClean.country_alpha2) {
        return { error: "Alıcı adresi (Adres Satırı 1, Şehir veya Ülke Kodu) eksik." };
    }

    const payload = {
        origin_address: originClean,
        destination_address: destClean,
        incoterms: params.incoterms || "DDU",
        insurance: { is_insured: false },
        courier_settings: {
            show_courier_logo_url: true,
            apply_shipping_rules: true,
        },
        shipping_settings: {
            units: {
                weight: "kg",
                dimensions: "cm",
            },
            ...(params.output_currency ? { output_currency: params.output_currency } : {}),
        },
        parcels: [
            {
                total_actual_weight: Math.max(0.1, Number(params.total_actual_weight) || 1),
                box: {
                    length: Math.max(1, Number(params.box.length) || 60),
                    width: Math.max(1, Number(params.box.width) || 12),
                    height: Math.max(1, Number(params.box.height) || 12),
                },
                items: params.items.map((it) => ({
                    description: (it.description || "Wallpaper Mural").substring(0, 120),
                    hs_code: (it.hs_code || "48142000").replace(/[^0-9]/g, "") || "48142000",
                    origin_country_alpha2: (it.origin_country_alpha2 || originClean.country_alpha2 || "TR").toUpperCase(),
                    quantity: Math.max(1, Number(it.quantity) || 1),
                    declared_currency: (it.declared_currency || "USD").toUpperCase(),
                    declared_customs_value: Math.max(1, Number(it.declared_customs_value) || 10),
                    ...(it.sku ? { sku: it.sku } : {}),
                    ...(it.category ? { category: it.category } : {}),
                })),
            },
        ],
    };

    try {
        const res = await fetch(`${EASYSHIP_API_BASE}/rates`, {
            method: "POST",
            headers: buildEasyshipHeaders(config.apiToken),
            body: JSON.stringify(payload),
            cache: "no-store",
            signal: AbortSignal.timeout(20000),
        });

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            return { error: extractEasyshipError(data, res.status) };
        }

        const rawRates = Array.isArray(data?.rates) ? data.rates : [];
        const rates: EasyshipRateOption[] = rawRates
            .map((r: any) => {
                const cs = r.courier_service || {};
                const courierId = String(cs.id || r.courier_service_id || "");
                const courierName = String(cs.umbrella_name || r.courier_name || cs.name || "Kargo");
                const serviceName = String(cs.name || r.courier_service_name || r.full_description || courierName);
                const fullDescription = String(r.full_description || `${courierName} - ${serviceName}`);
                const totalCharge = Number(r.total_charge ?? r.shipment_charge_total ?? r.shipment_charge ?? 0);
                return {
                    courier_service_id: courierId,
                    courier_name: courierName,
                    service_name: serviceName,
                    full_description: fullDescription,
                    total_charge: Number.isFinite(totalCharge) ? totalCharge : 0,
                    shipment_charge: Number(r.shipment_charge ?? 0) || 0,
                    import_tax_charge: Number(r.import_tax_charge ?? r.tax_amount ?? 0) || 0,
                    import_duty_charge: Number(r.import_duty_charge ?? 0) || 0,
                    currency: String(r.currency || "USD").toUpperCase(),
                    min_delivery_time: r.min_delivery_time != null ? Number(r.min_delivery_time) : null,
                    max_delivery_time: r.max_delivery_time != null ? Number(r.max_delivery_time) : null,
                    is_cheapest: Boolean(r.is_cheapest),
                    is_fastest: Boolean(r.is_fastest),
                    is_best_value: Boolean(r.is_best_value_for_money || r.is_best_value),
                    logo_url: cs.logo || r.courier_logo_url || null,
                    incoterms: String(r.incoterms || params.incoterms || "DDU"),
                };
            })
            .filter((r: EasyshipRateOption) => r.courier_service_id.length > 0)
            .sort((a: EasyshipRateOption, b: EasyshipRateOption) => a.total_charge - b.total_charge);

        return { success: true, rates };
    } catch (e: any) {
        if (e.name === "TimeoutError" || e.name === "AbortError") {
            return { error: "Easyship fiyat sorgulama zaman aşımına uğradı. Lütfen tekrar deneyin." };
        }
        return { error: `Easyship fiyat sorgulama hatası: ${e.message}` };
    }
}

async function resolveDocumentPdfBase64(shipmentObj: any): Promise<string | null> {
    const docs = Array.isArray(shipmentObj?.shipping_documents) ? shipmentObj.shipping_documents : [];
    const labelDoc =
        docs.find((d: any) => String(d.category || "").toLowerCase() === "label") ||
        docs.find((d: any) => d.base64_encoded_strings?.length || d.url);

    if (!labelDoc) return null;

    if (Array.isArray(labelDoc.base64_encoded_strings) && labelDoc.base64_encoded_strings[0]) {
        const b64 = String(labelDoc.base64_encoded_strings[0]).trim();
        if (b64.startsWith("data:")) return b64;
        return `data:application/pdf;base64,${b64}`;
    }

    if (labelDoc.url && typeof labelDoc.url === "string") {
        try {
            const pdfRes = await fetch(labelDoc.url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
            if (pdfRes.ok) {
                const buf = Buffer.from(await pdfRes.arrayBuffer());
                if (buf.length > 100) {
                    const mime = pdfRes.headers.get("content-type")?.split(";")[0]?.trim() || "application/pdf";
                    return `data:${mime};base64,${buf.toString("base64")}`;
                }
            }
        } catch (err) {
            console.warn("[EASYSHIP_PDF_DOWNLOAD_WARN]", err);
        }
    }

    return null;
}

export async function fetchEasyshipShipmentById(easyshipShipmentId: string, tokenOverride?: string): Promise<any | null> {
    const config = await getEasyshipConfig();
    const token = (tokenOverride || config.apiToken || "").trim();
    if (!token || !easyshipShipmentId) return null;

    try {
        const res = await fetch(`${EASYSHIP_API_BASE}/shipments/${encodeURIComponent(easyshipShipmentId)}?format=PDF`, {
            method: "GET",
            headers: buildEasyshipHeaders(token),
            cache: "no-store",
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        return data?.shipment || data || null;
    } catch {
        return null;
    }
}

export async function fetchEasyshipLabelPdfBuffer(easyshipShipmentId: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const shipment = await fetchEasyshipShipmentById(easyshipShipmentId);
    if (!shipment) return null;

    const dataUri = await resolveDocumentPdfBase64(shipment);
    if (!dataUri) return null;

    const marker = dataUri.indexOf(";base64,");
    if (marker === -1) return null;
    const mimeType = dataUri.slice(5, marker) || "application/pdf";
    const buffer = Buffer.from(dataUri.slice(marker + 8), "base64");
    return { buffer, mimeType };
}

export async function createEasyshipShipmentAndLabel(params: {
    orderId: number;
    platformOrderNumber: string;
    origin_address: EasyshipAddressInput;
    destination_address: EasyshipAddressInput;
    box: { length: number; width: number; height: number };
    total_actual_weight: number;
    items: EasyshipParcelItemInput[];
    incoterms: "DDU" | "DDP";
    courier_service_id: string;
    courier_name_hint?: string;
    label_size?: "4x6" | "A4";
    buy_label?: boolean;
}): Promise<{
    success?: boolean;
    easyshipShipmentId?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    courierName?: string;
    labelState?: string;
    labelPdfDataUri?: string | null;
    error?: string;
}> {
    const config = await getEasyshipConfig();
    if (!config.apiToken) {
        return { error: "Easyship API Token eksik. Lütfen Ayarlar > Easyship bölümünden API Token giriniz." };
    }

    const originClean = sanitizeAddress(params.origin_address);
    const destClean = sanitizeAddress(params.destination_address);
    const buyLabel = params.buy_label !== false;
    const labelSize = params.label_size || config.defaults.label_size || "4x6";

    const payload: any = {
        origin_address: originClean,
        destination_address: destClean,
        incoterms: params.incoterms || "DDU",
        insurance: { is_insured: false },
        order_data: {
            platform_name: "Shopify",
            platform_order_number: params.platformOrderNumber,
        },
        courier_settings: {
            courier_service_id: params.courier_service_id,
            allow_fallback: false,
            apply_shipping_rules: false,
        },
        shipping_settings: {
            units: {
                weight: "kg",
                dimensions: "cm",
            },
            buy_label: buyLabel,
            buy_label_synchronous: buyLabel,
            printing_options: {
                format: "pdf",
                label: labelSize,
                commercial_invoice: "A4",
                packing_slip: "none",
            },
        },
        parcels: [
            {
                total_actual_weight: Math.max(0.1, Number(params.total_actual_weight) || 1),
                box: {
                    length: Math.max(1, Number(params.box.length) || 60),
                    width: Math.max(1, Number(params.box.width) || 12),
                    height: Math.max(1, Number(params.box.height) || 12),
                },
                items: params.items.map((it) => ({
                    description: (it.description || "Wallpaper Mural").substring(0, 120),
                    hs_code: (it.hs_code || "48142000").replace(/[^0-9]/g, "") || "48142000",
                    origin_country_alpha2: (it.origin_country_alpha2 || originClean.country_alpha2 || "TR").toUpperCase(),
                    quantity: Math.max(1, Number(it.quantity) || 1),
                    declared_currency: (it.declared_currency || "USD").toUpperCase(),
                    declared_customs_value: Math.max(1, Number(it.declared_customs_value) || 10),
                    ...(it.sku ? { sku: it.sku } : {}),
                    ...(it.category ? { category: it.category } : {}),
                })),
            },
        ],
    };

    try {
        const res = await fetch(`${EASYSHIP_API_BASE}/shipments`, {
            method: "POST",
            headers: buildEasyshipHeaders(config.apiToken),
            body: JSON.stringify(payload),
            cache: "no-store",
            signal: AbortSignal.timeout(35000),
        });

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            return { error: extractEasyshipError(data, res.status) };
        }

        let shipment = data?.shipment || data;
        const easyshipShipmentId = String(shipment?.easyship_shipment_id || shipment?.id || "");
        if (!easyshipShipmentId) {
            return { error: "Easyship gönderi oluşturdu ancak Shipment ID alınamadı." };
        }

        let labelPdfDataUri = buyLabel ? await resolveDocumentPdfBase64(shipment) : null;

        // If Easyship generated the label asynchronously (label_state === 'pending'), poll briefly
        if (buyLabel && !labelPdfDataUri) {
            for (let attempt = 0; attempt < 3; attempt++) {
                await new Promise((r) => setTimeout(r, 1500));
                const refreshed = await fetchEasyshipShipmentById(easyshipShipmentId, config.apiToken);
                if (refreshed) {
                    shipment = refreshed;
                    labelPdfDataUri = await resolveDocumentPdfBase64(refreshed);
                    if (labelPdfDataUri) break;
                    if (String(refreshed.label_state || "").toLowerCase() === "failed") {
                        break;
                    }
                }
            }
        }

        const firstTracking = Array.isArray(shipment?.trackings) ? shipment.trackings[0] : null;
        const trackingNumber = String(
            firstTracking?.tracking_number ||
            shipment?.tracking_number ||
            easyshipShipmentId
        ).trim();

        const courierName = String(
            shipment?.courier_service?.umbrella_name ||
            firstTracking?.courier_name ||
            shipment?.courier_service?.name ||
            params.courier_name_hint ||
            "Easyship"
        ).trim();

        const trackingUrl =
            shipment?.tracking_page_url ||
            firstTracking?.tracking_url ||
            undefined;

        const labelState = String(shipment?.label_state || (labelPdfDataUri ? "generated" : "not_created"));

        if (buyLabel && labelState === "failed") {
            const failMsg =
                shipment?.label_response?.errors?.join(", ") ||
                "Easyship etiket oluşturma başarısız oldu (bakiye veya adres kontrolü gerekebilir).";
            return { error: `Easyship Etiket Hatası (${easyshipShipmentId}): ${failMsg}` };
        }

        return {
            success: true,
            easyshipShipmentId,
            trackingNumber,
            trackingUrl,
            courierName,
            labelState,
            labelPdfDataUri,
        };
    } catch (e: any) {
        if (e.name === "TimeoutError" || e.name === "AbortError") {
            return { error: "Easyship etiket oluşturma zaman aşımına uğradı. Lütfen Easyship panelini kontrol edin." };
        }
        return { error: `Easyship hatası: ${e.message}` };
    }
}
