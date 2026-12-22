import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getFedExRates } from "@/lib/fedex";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
    try {
        const session = await getSession();
        if (!session) {
            return NextResponse.json({ error: "Oturum kapalı" }, { status: 401 });
        }

        const body = await req.json();
        const { destination, box, weightKg, incoterms, items } = body || {};

        const res = await getFedExRates({
            destination,
            box: {
                length: Number(box?.length) || 112,
                width: Number(box?.width) || 9,
                height: Number(box?.height) || 9,
            },
            weightKg: Number(weightKg) || 1.5,
            incoterms: incoterms === "DDP" ? "DDP" : "DAP",
            items: Array.isArray(items) ? items : [],
        });

        if (res.error) {
            return NextResponse.json({ error: res.error }, { status: 400 });
        }

        return NextResponse.json({
            success: true,
            rates: res.rates || [],
        });
    } catch (e: any) {
        return NextResponse.json({ error: e.message || "FedEx fiyat sorgulama hatası" }, { status: 500 });
    }
}
