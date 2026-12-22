import { db } from "@/lib/prisma";
import {
    DEFAULT_FEDEX_DEFAULTS,
    DEFAULT_FEDEX_ORIGIN,
    type FedExCommodityInput,
    type FedExDefaults,
    type FedExDestinationInput,
    type FedExOriginAddress,
    type FedExRateOption,
    type FedExStoredConfig,
} from "@/lib/fedex-types";

export {
    DEFAULT_FEDEX_DEFAULTS,
    DEFAULT_FEDEX_ORIGIN,
    type FedExCommodityInput,
    type FedExDefaults,
    type FedExDestinationInput,
    type FedExOriginAddress,
    type FedExRateOption,
    type FedExStoredConfig,
};

const FEDEX_SANDBOX_BASE = "https://apis-sandbox.fedex.com";
const FEDEX_PROD_BASE = "https://apis.fedex.com";

const cachedFedExTokens: Record<string, { token: string; expiresAt: number }> = {};

const US_STATE_CODES: Record<string, string> = {
    ALABAMA: "AL", ALASKA: "AK", ARIZONA: "AZ", ARKANSAS: "AR", CALIFORNIA: "CA",
    COLORADO: "CO", CONNECTICUT: "CT", DELAWARE: "DE", FLORIDA: "FL", GEORGIA: "GA",
    HAWAII: "HI", IDAHO: "ID", ILLINOIS: "IL", INDIANA: "IN", IOWA: "IA",
    KANSAS: "KS", KENTUCKY: "KY", LOUISIANA: "LA", MAINE: "ME", MARYLAND: "MD",
    MASSACHUSETTS: "MA", MICHIGAN: "MI", MINNESOTA: "MN", MISSISSIPPI: "MS", MISSOURI: "MO",
    MONTANA: "MT", NEBRASKA: "NE", NEVADA: "NV", "NEW HAMPSHIRE": "NH", "NEW JERSEY": "NJ",
    "NEW MEXICO": "NM", "NEW YORK": "NY", "NORTH CAROLINA": "NC", "NORTH DAKOTA": "ND", OHIO: "OH",
    OKLAHOMA: "OK", OREGON: "OR", PENNSYLVANIA: "PA", "RHODE ISLAND": "RI", "SOUTH CAROLINA": "SC",
    "SOUTH DAKOTA": "SD", TENNESSEE: "TN", TEXAS: "TX", UTAH: "UT", VERMONT: "VT",
    VIRGINIA: "VA", WASHINGTON: "WA", "WEST VIRGINIA": "WV", WISCONSIN: "WI", WYOMING: "WY",
    "DISTRICT OF COLUMBIA": "DC",
};

const CA_PROVINCE_CODES: Record<string, string> = {
    ALBERTA: "AB", "BRITISH COLUMBIA": "BC", MANITOBA: "MB", "NEW BRUNSWICK": "NB",
    "NEWFOUNDLAND AND LABRADOR": "NL", "NOVA SCOTIA": "NS", ONTARIO: "ON",
    "PRINCE EDWARD ISLAND": "PE", QUEBEC: "QC", SASKATCHEWAN: "SK",
    "NORTHWEST TERRITORIES": "NT", NUNAVUT: "NU", YUKON: "YT",
};

const COUNTRIES_REQUIRING_STATE = new Set(["US", "CA", "PR", "MX", "IN", "BR"]);

function toAsciiSafe(text: string): string {
    if (!text) return "";
    return text
        .replace(/Ğ/g, "G").replace(/ğ/g, "g")
        .replace(/Ü/g, "U").replace(/ü/g, "u")
        .replace(/Ş/g, "S").replace(/ş/g, "s")
        .replace(/İ/g, "I").replace(/ı/g, "i")
        .replace(/Ö/g, "O").replace(/ö/g, "o")
        .replace(/Ç/g, "C").replace(/ç/g, "c")
        .trim();
}

function splitStreetLines(line1?: string, line2?: string): string[] {
    const out: string[] = [];
    const pushChunked = (raw?: string) => {
        const clean = toAsciiSafe(raw || "").replace(/\s+/g, " ").trim();
        if (!clean) return;
        if (clean.length <= 35) {
            out.push(clean);
            return;
        }
        // FedEx allows max 35 chars per streetLine (up to 3 lines)
        let rem = clean;
        while (rem.length > 35 && out.length < 2) {
            let cut = rem.lastIndexOf(" ", 35);
            if (cut < 15) cut = 35;
            out.push(rem.slice(0, cut).trim());
            rem = rem.slice(cut).trim();
        }
        if (rem && out.length < 3) {
            out.push(rem.slice(0, 35));
        }
    };
    pushChunked(line1);
    pushChunked(line2);
    return out.slice(0, 3);
}

function resolveStateCode(countryCode: string, state?: string): string | undefined {
    const cc = (countryCode || "").trim().toUpperCase();
    if (!COUNTRIES_REQUIRING_STATE.has(cc)) return undefined;
    const raw = (state || "").trim().toUpperCase();
    if (!raw) return undefined;
    if (raw.length === 2 && /^[A-Z]{2}$/.test(raw)) return raw;
    if (cc === "US" && US_STATE_CODES[raw]) return US_STATE_CODES[raw];
    if (cc === "CA" && CA_PROVINCE_CODES[raw]) return CA_PROVINCE_CODES[raw];
    return undefined;
}

function sanitizePhone(phone?: string, fallback: string = "905550000000"): string {
    const cleaned = (phone || "").replace(/[^0-9+]/g, "");
    if (cleaned.replace(/[^0-9]/g, "").length >= 7) {
        return cleaned.slice(0, 15);
    }
    return fallback;
}

export async function getFedExConfig(): Promise<FedExStoredConfig> {
    const rows = await db.systemSetting.findMany({
        where: {
            key: {
                in: [
                    "fedex_mode",
                    "fedex_client_id",
                    "fedex_client_secret",
                    "fedex_account_number",
                    "fedex_origin_json",
                    "fedex_defaults_json",
                ],
            },
        },
    });
    const map = rows.reduce((acc, r) => ({ ...acc, [r.key]: r.value }), {} as Record<string, string>);

    let origin = DEFAULT_FEDEX_ORIGIN;
    if (map.fedex_origin_json) {
        try {
            const parsed = JSON.parse(map.fedex_origin_json);
            if (parsed && typeof parsed === "object") {
                origin = { ...DEFAULT_FEDEX_ORIGIN, ...parsed, country_alpha2: "TR" };
            }
        } catch {}
    }

    let defaults = DEFAULT_FEDEX_DEFAULTS;
    if (map.fedex_defaults_json) {
        try {
            const parsed = JSON.parse(map.fedex_defaults_json);
            if (parsed && typeof parsed === "object") {
                defaults = { ...DEFAULT_FEDEX_DEFAULTS, ...parsed };
            }
        } catch {}
    }

    return {
        mode: map.fedex_mode === "sandbox" ? "sandbox" : "production",
        clientId: (map.fedex_client_id || "").trim(),
        clientSecret: (map.fedex_client_secret || "").trim(),
        accountNumber: (map.fedex_account_number || "").trim(),
        origin,
        defaults,
    };
}

function getFedExBaseUrl(mode: "sandbox" | "production"): string {
    return mode === "production" ? FEDEX_PROD_BASE : FEDEX_SANDBOX_BASE;
}

function extractFedExError(data: any, status: number): string {
    if (!data) return `FedEx API Hatası (HTTP ${status})`;
    if (Array.isArray(data.errors) && data.errors.length > 0) {
        return data.errors
            .map((e: any) => [e.code, e.message].filter(Boolean).join(": "))
            .join(" | ");
    }
    if (data.message) return String(data.message);
    return `FedEx API Hatası (HTTP ${status})`;
}

export async function getFedExAccessToken(override?: {
    mode?: "sandbox" | "production";
    clientId?: string;
    clientSecret?: string;
}): Promise<{ token?: string; baseUrl: string; error?: string }> {
    const config = await getFedExConfig();
    const mode = override?.mode || config.mode;
    const clientId = (override?.clientId ?? config.clientId).trim();
    const clientSecret = (override?.clientSecret ?? config.clientSecret).trim();
    const baseUrl = getFedExBaseUrl(mode);

    if (!clientId || !clientSecret) {
        return { baseUrl, error: "FedEx API Key (Client ID) veya Client Secret eksik." };
    }

    const cacheKey = `${mode}:${clientId}`;
    const now = Date.now();
    if (!override?.clientSecret && cachedFedExTokens[cacheKey] && cachedFedExTokens[cacheKey].expiresAt > now + 60000) {
        return { token: cachedFedExTokens[cacheKey].token, baseUrl };
    }

    try {
        const res = await fetch(`${baseUrl}/oauth/token`, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: clientSecret,
            }).toString(),
            cache: "no-store",
            signal: AbortSignal.timeout(15000),
        });

        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.access_token) {
            return { baseUrl, error: extractFedExError(data, res.status) };
        }

        const expiresInMs = (Number(data.expires_in) || 3599) * 1000;
        cachedFedExTokens[cacheKey] = {
            token: data.access_token,
            expiresAt: now + expiresInMs,
        };
        return { token: data.access_token, baseUrl };
    } catch (e: any) {
        return { baseUrl, error: `FedEx OAuth bağlantı hatası: ${e.message}` };
    }
}

export async function testFedExConnection(override?: {
    mode?: "sandbox" | "production";
    clientId?: string;
    clientSecret?: string;
}): Promise<{ success?: boolean; environment?: "sandbox" | "production"; message?: string; error?: string }> {
    const config = await getFedExConfig();
    const mode = override?.mode || config.mode;
    const auth = await getFedExAccessToken({
        mode,
        clientId: override?.clientId ?? config.clientId,
        clientSecret: override?.clientSecret ?? config.clientSecret,
    });
    if (auth.error || !auth.token) {
        return { error: auth.error || "FedEx bağlantısı kurulamadı." };
    }
    return {
        success: true,
        environment: mode,
        message: `FedEx OAuth bağlantısı başarılı! (${mode === "production" ? "Production / Canlı" : "Sandbox / Test"})`,
    };
}

function buildCommodities(items: FedExCommodityInput[], totalWeightKg: number) {
    const list = items.length > 0 ? items : [
        {
            description: "Wallpaper Mural",
            hs_code: "48142000",
            origin_country_alpha2: "TR",
            quantity: 1,
            declared_currency: "USD",
            declared_customs_value: 20,
        },
    ];

    const perItemWeight = Math.max(0.1, Number((totalWeightKg / list.length).toFixed(2)));

    return list.map((it) => {
        const qty = Math.max(1, Math.round(Number(it.quantity) || 1));
        const unitAmt = Math.max(1, Number(it.declared_customs_value) || 10);
        const totalAmt = Number((unitAmt * qty).toFixed(2));
        const currency = (it.declared_currency || "USD").toUpperCase();
        const hs = (it.hs_code || "48142000").replace(/[^0-9]/g, "") || "48142000";

        return {
            description: toAsciiSafe(it.description || "Wallpaper Mural").slice(0, 120),
            countryOfManufacture: (it.origin_country_alpha2 || "TR").toUpperCase(),
            harmonizedCode: hs,
            quantity: qty,
            quantityUnits: "PCS",
            unitPrice: {
                amount: unitAmt,
                currency,
            },
            customsValue: {
                amount: totalAmt,
                currency,
            },
            weight: {
                units: "KG",
                value: perItemWeight,
            },
        };
    });
}

export async function getFedExRates(params: {
    destination: FedExDestinationInput;
    box: { length: number; width: number; height: number };
    weightKg: number;
    incoterms: "DAP" | "DDP";
    items: FedExCommodityInput[];
}): Promise<{ success?: boolean; rates?: FedExRateOption[]; error?: string }> {
    const config = await getFedExConfig();
    if (!config.accountNumber) {
        return { error: "FedEx Hesap Numarası (Account Number) eksik. Lütfen Ayarlar > FedEx bölümünden giriniz." };
    }
    if (!config.origin.line_1 || !config.origin.city || !config.origin.postal_code) {
        return { error: "FedEx Türkiye çıkış adresi eksik. Lütfen Ayarlar > FedEx bölümünden tamamlayınız." };
    }
    if (!params.destination.line_1 || !params.destination.city || !params.destination.country_alpha2) {
        return { error: "Alıcı adresi (Adres Satırı 1, Şehir veya Ülke Kodu) eksik." };
    }

    const auth = await getFedExAccessToken();
    if (auth.error || !auth.token) {
        return { error: auth.error || "FedEx token alınamadı." };
    }

    const weightKg = Math.max(0.1, Number(params.weightKg) || config.defaults.weight_kg || 1.5);
    const destCountry = params.destination.country_alpha2.trim().toUpperCase();
    const destState = resolveStateCode(destCountry, params.destination.state);
    const incoterms = params.incoterms === "DDP" ? "DDP" : "DAP";
    const commodities = buildCommodities(params.items, weightKg);

    const payload: any = {
        accountNumber: {
            value: config.accountNumber,
        },
        rateRequestControlParameters: {
            returnTransitTimes: true,
        },
        requestedShipment: {
            shipper: {
                address: {
                    streetLines: splitStreetLines(config.origin.line_1, config.origin.line_2),
                    city: toAsciiSafe(config.origin.city),
                    postalCode: config.origin.postal_code.trim(),
                    countryCode: "TR",
                },
            },
            recipient: {
                address: {
                    streetLines: splitStreetLines(params.destination.line_1, params.destination.line_2),
                    city: toAsciiSafe(params.destination.city),
                    ...(destState ? { stateOrProvinceCode: destState } : {}),
                    postalCode: (params.destination.postal_code || "").trim(),
                    countryCode: destCountry,
                    residential: params.destination.residential !== false,
                },
            },
            pickupType: config.defaults.pickup_type || "USE_SCHEDULED_PICKUP",
            packagingType: "YOUR_PACKAGING",
            rateRequestType: ["ACCOUNT", "LIST"],
            customsClearanceDetail: {
                commercialInvoice: {
                    shipmentPurpose: "SOLD",
                    termsOfSale: incoterms,
                },
                // FedEx Rate Quotes API strictly requires paymentType="SENDER" on rate requests (RECIPIENT throws RATE.PAYMENTTYPE.NOTALLOWED)
                dutiesPayment: {
                    paymentType: "SENDER",
                    payor: {
                        responsibleParty: {
                            accountNumber: { value: config.accountNumber },
                        },
                    },
                },
                commodities,
            },
            requestedPackageLineItems: [
                {
                    weight: {
                        units: "KG",
                        value: weightKg,
                    },
                    dimensions: {
                        length: Math.max(1, Math.round(Number(params.box.length) || config.defaults.length_cm || 112)),
                        width: Math.max(1, Math.round(Number(params.box.width) || config.defaults.width_cm || 9)),
                        height: Math.max(1, Math.round(Number(params.box.height) || config.defaults.height_cm || 9)),
                        units: "CM",
                    },
                },
            ],
        },
    };

    try {
        const res = await fetch(`${auth.baseUrl}/rate/v1/rates/quotes`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${auth.token}`,
                "Content-Type": "application/json",
                "X-locale": "en_US",
            },
            body: JSON.stringify(payload),
            cache: "no-store",
            signal: AbortSignal.timeout(20000),
        });

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            return { error: extractFedExError(data, res.status) };
        }

        const replyDetails = Array.isArray(data?.output?.rateReplyDetails) ? data.output.rateReplyDetails : [];
        const rates: FedExRateOption[] = replyDetails
            .map((rd: any) => {
                const detailsList = Array.isArray(rd.ratedShipmentDetails) ? rd.ratedShipmentDetails : [];
                // Prefer negotiated ACCOUNT rate over LIST rate
                const picked =
                    detailsList.find((d: any) => d.rateType === "ACCOUNT") ||
                    detailsList.find((d: any) => d.rateType === "PAYOR_ACCOUNT_SHIPMENT") ||
                    detailsList[0];

                if (!picked) return null;

                const rawCharge = picked.totalNetCharge ?? picked.totalNetFedExCharge ?? 0;
                const amount =
                    typeof rawCharge === "object" && rawCharge !== null
                        ? Number(rawCharge.amount ?? 0)
                        : Number(rawCharge ?? 0);
                const currency =
                    (typeof rawCharge === "object" && rawCharge?.currency) ||
                    picked.currency ||
                    picked.shipmentRateDetail?.currency ||
                    "USD";

                const deliveryDate =
                    rd.commit?.dateDetail?.dayFormat ||
                    rd.operationalDetail?.deliveryDate ||
                    null;

                const transitTime =
                    rd.operationalDetail?.transitTime ||
                    rd.commit?.transitTime ||
                    null;

                return {
                    service_type: String(rd.serviceType || ""),
                    service_name: String(rd.serviceName || rd.serviceType || "FedEx"),
                    rate_type: String(picked.rateType || "ACCOUNT"),
                    total_charge: Number.isFinite(amount) ? amount : 0,
                    currency: String(currency).toUpperCase(),
                    delivery_date: deliveryDate ? String(deliveryDate) : null,
                    transit_time: transitTime ? String(transitTime) : null,
                    is_cheapest: false,
                };
            })
            .filter((r: FedExRateOption | null): r is FedExRateOption => Boolean(r && r.service_type && r.total_charge > 0))
            .sort((a: FedExRateOption, b: FedExRateOption) => a.total_charge - b.total_charge);

        if (rates.length > 0) {
            rates[0].is_cheapest = true;
        }

        return { success: true, rates };
    } catch (e: any) {
        if (e.name === "TimeoutError" || e.name === "AbortError") {
            return { error: "FedEx fiyat sorgulama zaman aşımına uğradı. Lütfen tekrar deneyin." };
        }
        return { error: `FedEx fiyat sorgulama hatası: ${e.message}` };
    }
}

/**
 * FedEx Ship API's `PAPER_4X6` + `PDF` places the 4x6 label in the top-left of an 8.5x11" (612x792 pt)
 * Letter canvas, leaving huge white margins on the right & bottom.
 * This lossless vector normalizer converts any FedEx Letter-padded 4x6 PDF into a true origin-(0,0)
 * 4x6 inch (288x432 pt / 10x15 cm) thermal barcode PDF with exact xref offsets.
 */
export function normalizeFedExLetterPdfTo4x6(pdfBuffer: Buffer): Buffer {
    try {
        const str = pdfBuffer.toString("latin1");

        // Only touch FedEx Letter-sized (612x792) PDFs
        if (!/\/MediaBox\s*\[\s*0\s+0\s+612\s+792\s*\]/.test(str)) {
            return pdfBuffer;
        }
        if (!str.includes("/FedExExpress") && !str.includes("FedEx")) {
            return pdfBuffer;
        }

        const contentsMatch = str.match(/\/Contents\s+(\d+)\s+(\d+)\s+R/);
        if (!contentsMatch) {
            return pdfBuffer;
        }

        const xrefIdx = str.lastIndexOf("\nxref\n");
        const trailerIdx = str.lastIndexOf("\ntrailer\n");
        if (xrefIdx === -1 || trailerIdx === -1) {
            return pdfBuffer;
        }

        let bodyPart = str.slice(0, xrefIdx + 1);
        const trailerPart = str.slice(trailerIdx + 1);

        const objRegex = /(?:^|\r?\n)(\d+)\s+(\d+)\s+obj\b/g;
        let m: RegExpExecArray | null;
        let maxObj = 0;
        while ((m = objRegex.exec(bodyPart)) !== null) {
            const num = parseInt(m[1], 10);
            if (num > maxObj) maxObj = num;
        }
        if (maxObj === 0) return pdfBuffer;

        const transformObjNum = maxObj + 1;
        // Center FedEx top-left 4x6 label region (x: 32..318, y: 330..757) inside exact 4x6 in [0 0 288 432]
        const transformStream = "0.97 0 0 0.97 -25.75 -311.20 cm\n";
        const transformObj = `${transformObjNum} 0 obj\n<< /Length ${transformStream.length} >>\nstream\n${transformStream}endstream\nendobj\n`;

        bodyPart = bodyPart.replace(
            /\/MediaBox\s*\[\s*0\s+0\s+612\s+792\s*\]/g,
            "/MediaBox [0 0 288 432]\n/CropBox [0 0 288 432]"
        );
        bodyPart = bodyPart.replace(
            /\/TrimBox\s*\[\s*0\s+0\s+612\s+792\s*\]/g,
            "/TrimBox [0 0 288 432]"
        );
        bodyPart = bodyPart.replace(
            /\/Contents\s+(\d+)\s+(\d+)\s+R/,
            `/Contents [${transformObjNum} 0 R $1 $2 R]`
        );

        bodyPart += transformObj;

        const objOffsets = new Map<number, number>();
        objRegex.lastIndex = 0;
        let newMaxObj = 0;
        while ((m = objRegex.exec(bodyPart)) !== null) {
            const num = parseInt(m[1], 10);
            const offset = m.index + (m[0].startsWith("\r\n") ? 2 : m[0].startsWith("\n") ? 1 : 0);
            objOffsets.set(num, offset);
            if (num > newMaxObj) newMaxObj = num;
        }

        const newXrefOffset = Buffer.byteLength(bodyPart, "latin1");
        let xrefLines = `xref\n0 ${newMaxObj + 1}\n0000000000 65535 f \n`;
        for (let i = 1; i <= newMaxObj; i++) {
            const off = objOffsets.get(i);
            if (off !== undefined) {
                xrefLines += `${String(off).padStart(10, "0")} 00000 n \n`;
            } else {
                xrefLines += `0000000000 65535 f \n`;
            }
        }

        let fixedTrailer = trailerPart.replace(/\/Size\s+\d+/, `/Size ${newMaxObj + 1}`);
        fixedTrailer = fixedTrailer.replace(
            /startxref\r?\n\d+\r?\n%%EOF/,
            `startxref\n${newXrefOffset}\n%%EOF`
        );

        return Buffer.from(bodyPart + xrefLines + fixedTrailer, "latin1");
    } catch {
        return pdfBuffer;
    }
}

export async function createFedExShipmentAndLabel(params: {
    orderReference: string;
    destination: FedExDestinationInput;
    box: { length: number; width: number; height: number };
    weightKg: number;
    incoterms: "DAP" | "DDP";
    items: FedExCommodityInput[];
    serviceType: string;
    labelStock?: "PAPER_4X6" | "PAPER_85X11_TOP_HALF_LABEL";
}): Promise<{
    success?: boolean;
    trackingNumber?: string;
    trackingUrl?: string;
    serviceType?: string;
    labelPdfDataUri?: string;
    error?: string;
}> {
    const config = await getFedExConfig();
    if (!config.accountNumber) {
        return { error: "FedEx Hesap Numarası (Account Number) eksik. Lütfen Ayarlar > FedEx bölümünden giriniz." };
    }
    if (!config.origin.line_1 || !config.origin.city || !config.origin.postal_code) {
        return { error: "FedEx Türkiye çıkış adresi eksik. Lütfen Ayarlar > FedEx bölümünden tamamlayınız." };
    }

    const auth = await getFedExAccessToken();
    if (auth.error || !auth.token) {
        return { error: auth.error || "FedEx token alınamadı." };
    }

    const weightKg = Math.max(0.1, Number(params.weightKg) || config.defaults.weight_kg || 1.5);
    const destCountry = params.destination.country_alpha2.trim().toUpperCase();
    const destState = resolveStateCode(destCountry, params.destination.state);
    const incoterms = params.incoterms === "DDP" ? "DDP" : "DAP";
    const labelStock = params.labelStock || config.defaults.label_stock || "PAPER_4X6";
    const commodities = buildCommodities(params.items, weightKg);

    const shipperTins =
        config.origin.tax_id && config.origin.tax_id.trim()
            ? [
                  {
                      number: config.origin.tax_id.trim(),
                      tinType: "BUSINESS_NATIONAL",
                  },
              ]
            : undefined;

    const requestedShipment: any = {
        shipper: {
            contact: {
                personName: toAsciiSafe(config.origin.contact_name || "Sender").slice(0, 35),
                phoneNumber: sanitizePhone(config.origin.contact_phone),
                companyName: toAsciiSafe(config.origin.company_name || "Wallpapermarkt").slice(0, 35),
                ...(config.origin.contact_email ? { emailAddress: config.origin.contact_email.trim() } : {}),
            },
            address: {
                streetLines: splitStreetLines(config.origin.line_1, config.origin.line_2),
                city: toAsciiSafe(config.origin.city).slice(0, 35),
                postalCode: config.origin.postal_code.trim(),
                countryCode: "TR",
            },
            ...(shipperTins ? { tins: shipperTins } : {}),
        },
        recipients: [
            {
                contact: {
                    personName: toAsciiSafe(params.destination.contact_name || "Customer").slice(0, 35),
                    phoneNumber: sanitizePhone(params.destination.contact_phone, sanitizePhone(config.origin.contact_phone)),
                    ...(params.destination.company_name
                        ? { companyName: toAsciiSafe(params.destination.company_name).slice(0, 35) }
                        : {}),
                    ...(params.destination.contact_email ? { emailAddress: params.destination.contact_email.trim() } : {}),
                },
                address: {
                    streetLines: splitStreetLines(params.destination.line_1, params.destination.line_2),
                    city: toAsciiSafe(params.destination.city).slice(0, 35),
                    ...(destState ? { stateOrProvinceCode: destState } : {}),
                    postalCode: (params.destination.postal_code || "").trim(),
                    countryCode: destCountry,
                    residential: params.destination.residential !== false,
                },
            },
        ],
        shipDatestamp: new Date().toISOString().slice(0, 10),
        serviceType: params.serviceType,
        packagingType: "YOUR_PACKAGING",
        pickupType: config.defaults.pickup_type || "USE_SCHEDULED_PICKUP",
        blockInsightVisibility: false,
        shippingChargesPayment: {
            paymentType: "SENDER",
            payor: {
                responsibleParty: {
                    accountNumber: {
                        value: config.accountNumber,
                    },
                },
            },
        },
        customsClearanceDetail: {
            isDocumentOnly: false,
            commercialInvoice: {
                shipmentPurpose: "SOLD",
                termsOfSale: incoterms,
            },
            dutiesPayment:
                incoterms === "DDP"
                    ? {
                          paymentType: "SENDER",
                          payor: {
                              responsibleParty: {
                                  accountNumber: { value: config.accountNumber },
                              },
                          },
                      }
                    : {
                          paymentType: "RECIPIENT",
                      },
            commodities,
        },
        labelSpecification: {
            imageType: "PDF",
            labelStockType: labelStock,
        },
        requestedPackageLineItems: [
            {
                weight: {
                    units: "KG",
                    value: weightKg,
                },
                dimensions: {
                    length: Math.max(1, Math.round(Number(params.box.length) || config.defaults.length_cm || 112)),
                    width: Math.max(1, Math.round(Number(params.box.width) || config.defaults.width_cm || 9)),
                    height: Math.max(1, Math.round(Number(params.box.height) || config.defaults.height_cm || 9)),
                    units: "CM",
                },
                customerReferences: [
                    {
                        customerReferenceType: "CUSTOMER_REFERENCE",
                        value: toAsciiSafe(params.orderReference).slice(0, 30),
                    },
                ],
            },
        ],
    };

    if (config.defaults.etd_enabled) {
        requestedShipment.shipmentSpecialServices = {
            specialServiceTypes: ["ELECTRONIC_TRADE_DOCUMENTS"],
            etdDetail: {
                requestedDocumentTypes: ["COMMERCIAL_INVOICE"],
            },
        };
        requestedShipment.shippingDocumentSpecification = {
            shippingDocumentTypes: ["COMMERCIAL_INVOICE"],
            commercialInvoiceDetail: {
                documentFormat: {
                    docType: "PDF",
                    stockType: "PAPER_LETTER",
                },
            },
        };
    }

    const payload = {
        labelResponseOptions: "LABEL",
        accountNumber: {
            value: config.accountNumber,
        },
        requestedShipment,
    };

    try {
        const res = await fetch(`${auth.baseUrl}/ship/v1/shipments`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${auth.token}`,
                "Content-Type": "application/json",
                "X-locale": "en_US",
            },
            body: JSON.stringify(payload),
            cache: "no-store",
            signal: AbortSignal.timeout(35000),
        });

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            return { error: extractFedExError(data, res.status) };
        }

        const shipment = data?.output?.transactionShipments?.[0];
        const piece = shipment?.pieceResponses?.[0];
        const trackingNumber = String(
            shipment?.masterTrackingNumber ||
            piece?.trackingNumber ||
            piece?.masterTrackingNumber ||
            ""
        ).trim();

        if (!trackingNumber) {
            return { error: "FedEx gönderi oluşturdu ancak takip numarası dönmedi." };
        }

        const docs = Array.isArray(piece?.packageDocuments) ? piece.packageDocuments : [];
        const labelDoc =
            docs.find((d: any) => String(d.contentType || "").toUpperCase() === "LABEL") ||
            docs.find((d: any) => d.encodedLabel || d.url);

        let labelPdfDataUri: string | undefined;
        let rawPdfBuffer: Buffer | null = null;
        if (labelDoc?.encodedLabel) {
            const b64 = String(labelDoc.encodedLabel).trim();
            const cleanB64 = b64.includes(";base64,") ? b64.slice(b64.indexOf(";base64,") + 8) : b64;
            rawPdfBuffer = Buffer.from(cleanB64.replace(/\s+/g, ""), "base64");
        } else if (labelDoc?.url) {
            try {
                const pdfRes = await fetch(labelDoc.url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
                if (pdfRes.ok) {
                    const buf = Buffer.from(await pdfRes.arrayBuffer());
                    if (buf.length > 100) {
                        rawPdfBuffer = buf;
                    }
                }
            } catch {}
        }

        if (rawPdfBuffer && rawPdfBuffer.length > 100) {
            const finalPdfBuffer =
                labelStock === "PAPER_4X6" ? normalizeFedExLetterPdfTo4x6(rawPdfBuffer) : rawPdfBuffer;
            labelPdfDataUri = `data:application/pdf;base64,${finalPdfBuffer.toString("base64")}`;
        }

        if (!labelPdfDataUri) {
            return { error: `FedEx gönderi oluşturuldu (${trackingNumber}) ancak PDF etiket verisi alınamadı.` };
        }

        return {
            success: true,
            trackingNumber,
            trackingUrl: `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(trackingNumber)}`,
            serviceType: params.serviceType,
            labelPdfDataUri,
        };
    } catch (e: any) {
        if (e.name === "TimeoutError" || e.name === "AbortError") {
            return { error: "FedEx etiket oluşturma zaman aşımına uğradı. Lütfen FedEx panelini kontrol edin." };
        }
        return { error: `FedEx gönderi hatası: ${e.message}` };
    }
}
