import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getEasyshipConfig, getEasyshipRates } from "@/lib/easyship";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
    try {
        const session = await getSession();
        if (!session) {
            return NextResponse.json({ error: "Oturum kapalı" }, { status: 401 });
        }

        const body = await req.json();
        const { originId, destination, box, weightKg, incoterms, items, outputCurrency } = body || {};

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
                { error: "Seçili gönderici (çıkış) adresi eksik. Lütfen Ayarlar > Easyship bölümünden çıkış adresini kaydediniz." },
                { status: 400 }
            );
        }

        const res = await getEasyshipRates({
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
            output_currency: outputCurrency || "USD",
        });

        if (res.error) {
            return NextResponse.json({ error: res.error }, { status: 400 });
        }

        return NextResponse.json({
            success: true,
            rates: res.rates || [],
        });
    } catch (e: any) {
        return NextResponse.json({ error: e.message || "Easyship fiyat sorgulama hatası" }, { status: 500 });
    }
}
