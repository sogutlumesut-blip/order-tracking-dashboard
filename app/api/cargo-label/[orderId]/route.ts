import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/prisma";

export const dynamic = 'force-dynamic';

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ orderId: string }> } // FIXED: App Router dynamic segments require Promise unwrapping in latest Next.js versions
) {
    const session = await getSession();
    if (!session) {
        return new NextResponse("Unauthorized", { status: 401 });
    }

    // Await params per Next.js 15+ convention
    const resolvedParams = await params;
    const orderId = parseInt(resolvedParams.orderId, 10);

    if (isNaN(orderId)) {
        return new NextResponse("Invalid order ID", { status: 400 });
    }

    const order = await db.order.findUnique({
        where: { id: orderId },
        select: {
            id: true,
            customer: true,
            note: true,
            cargoBarcode: true,
            cargoTrackingNumber: true,
            cargoLabelPdf: true,
            barcode: true,
            labels: true,
            items: {
                select: {
                    name: true,
                    quantity: true,
                    sku: true,
                    material: true,
                    dimensions: true,
                    productNote: true
                }
            }
        }
    });

    if (!order || (!order.cargoBarcode && !order.cargoLabelPdf)) {
        return new NextResponse("Barkod verisi bulunamadı", { status: 404 });
    }

    let zpl = order.cargoBarcode || "";

    const cargoLabelPdf = order.cargoLabelPdf?.trim() || "";

    if (!zpl.startsWith('^XA')) {
        if (cargoLabelPdf && cargoLabelPdf.startsWith('easyship_api:')) {
            const shipmentId = cargoLabelPdf.replace('easyship_api:', '').trim();
            try {
                const { fetchEasyshipLabelPdfBuffer } = await import("@/lib/easyship");
                const pdfData = await fetchEasyshipLabelPdfBuffer(shipmentId);
                if (pdfData && pdfData.buffer.length > 100) {
                    // Cache downloaded PDF in DB so future views are instant
                    const cachedDataUri = `data:${pdfData.mimeType};base64,${pdfData.buffer.toString('base64')}`;
                    db.order.update({
                        where: { id: orderId },
                        data: { cargoLabelPdf: cachedDataUri, hasCargoPdf: true },
                    }).catch(() => {});

                    return new NextResponse(new Uint8Array(pdfData.buffer), {
                        status: 200,
                        headers: {
                            "Content-Type": pdfData.mimeType,
                            "Content-Disposition": `inline; filename="easyship_label_${order.cargoTrackingNumber || shipmentId}.pdf"`,
                            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                            "Pragma": "no-cache",
                        },
                    });
                }
                return new NextResponse(
                    `Easyship etiketi (${shipmentId}) henüz hazır değil veya indirilemedi. Lütfen birkaç saniye sonra tekrar deneyiniz veya Easyship panelinden kontrol ediniz.`,
                    { status: 503 }
                );
            } catch (e: any) {
                return new NextResponse("Easyship PDF alınırken hata oluştu: " + e.message, { status: 500 });
            }
        }

        if (cargoLabelPdf && (cargoLabelPdf.startsWith('easyship:') || cargoLabelPdf.includes('/easyship:'))) {
            const labelId = cargoLabelPdf.split(':').pop()?.replace('/', '') || '';
            return new NextResponse(`
                <!DOCTYPE html>
                <html>
                <head>
                    <title>Easyship Etiketi</title>
                    <meta charset="utf-8">
                    <style>
                        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #f8fafc; color: #334155; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
                        .card { background: white; padding: 2.5rem; border-radius: 16px; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1); max-width: 480px; text-align: center; border: 1px solid #e2e8f0; }
                        h1 { color: #0284c7; margin-top: 0; font-size: 1.6rem; font-weight: 700; }
                        p { line-height: 1.6; margin-bottom: 1.5rem; font-size: 0.95rem; }
                        .badge-container { margin: 1.5rem 0; }
                        .badge { background: #f0f9ff; color: #0369a1; border: 1px solid #bae6fd; padding: 0.5rem 1rem; border-radius: 9999px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 1.1rem; }
                        .btn { background: #0284c7; color: white; padding: 0.8rem 1.8rem; border-radius: 10px; text-decoration: none; font-weight: 600; display: inline-block; transition: all 0.2s; box-shadow: 0 4px 6px -1px rgba(2, 132, 199, 0.4); }
                        .btn:hover { background: #0369a1; transform: translateY(-1px); }
                    </style>
                </head>
                <body>
                    <div class="card">
                        <h1>Easyship Kargo Etiketi</h1>
                        <p>Bu sipariş için PrintMarkt üzerinde Easyship kargo etiketi tanımlanmıştır:</p>
                        <div class="badge-container">
                            <span class="badge">${labelId}</span>
                        </div>
                        <p>Easyship etiketleri güvenlik nedeniyle harici olarak doğrudan indirilememektedir. Lütfen PrintMarkt paneline giriş yapıp bu siparişin etiketini indirdikten sonra, kargo takip sistemindeki sipariş panelinden manuel olarak yükleyiniz.</p>
                        <a href="https://printmarkt.co" target="_blank" class="btn">PrintMarkt Panelini Aç</a>
                    </div>
                </body>
                </html>
            `, {
                status: 200,
                headers: { "Content-Type": "text/html; charset=utf-8" }
            });
        }

        let shipmentId = null;
        if (order.cargoLabelPdf && order.cargoLabelPdf.includes('app.kargoentegrator.com/print-pdf')) {
            try {
                const urlObj = new URL(order.cargoLabelPdf);
                shipmentId = urlObj.searchParams.get('shipments[0]');
            } catch(e) {}
        } else if (order.cargoLabelPdf && order.cargoLabelPdf.startsWith('kargoentegrator:')) {
            shipmentId = order.cargoLabelPdf.replace('kargoentegrator:', '');
        }

        if (shipmentId) {
            const API_KEY = process.env.KARGO_ENTEGRATOR_API_KEY || "OylOoz2vKllZtByiBAbl65NpdsnaNPVlpVTRzgNte8e42427";
            const BASE_URL = "https://app.kargoentegrator.com/api";
            
            try {
                const pdfRes = await fetch(`${BASE_URL}/print-pdf?shipments[0]=${shipmentId}`, {
                    headers: {
                        "Authorization": `Bearer ${API_KEY}`,
                        "Accept": "application/pdf"
                    }
                });
                
                if (!pdfRes.ok) throw new Error("PDF alınamadı");
                
                return new NextResponse(pdfRes.body, {
                    status: 200,
                    headers: {
                        "Content-Type": "application/pdf",
                        "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.pdf"`,
                        "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                        "Pragma": "no-cache"
                    }
                });
            } catch (e: any) {
                return new NextResponse("Kargo Entegratör'den PDF çekilirken hata oluştu: " + e.message, { status: 500 });
            }
        } else if (cargoLabelPdf && cargoLabelPdf.startsWith('http')) {
            return NextResponse.redirect(cargoLabelPdf);
        } else if (cargoLabelPdf && cargoLabelPdf.startsWith('data:')) {
            const base64MarkerIndex = cargoLabelPdf.toLowerCase().indexOf(';base64,');
            if (base64MarkerIndex !== -1) {
                const headerPart = cargoLabelPdf.slice(5, base64MarkerIndex);
                let mimeType = headerPart.split(';')[0].trim().toLowerCase();
                const base64Data = cargoLabelPdf.slice(base64MarkerIndex + 8).replace(/\s+/g, '');
                const buffer = Buffer.from(base64Data, 'base64');

                // Detect actual type from magic bytes if MIME type is generic or missing
                if (!mimeType || mimeType === 'application/octet-stream') {
                    const fileHeader = buffer.subarray(0, 4).toString('utf-8');
                    if (fileHeader === '%PDF') {
                        mimeType = 'application/pdf';
                    } else if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
                        mimeType = 'image/jpeg';
                    } else if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
                        mimeType = 'image/png';
                    } else if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
                        mimeType = 'image/webp';
                    }
                }

                if (mimeType === 'application/pdf') {
                    let finalBuffer = buffer;
                    try {
                        const { normalizeFedExLetterPdfTo4x6 } = await import("@/lib/fedex");
                        finalBuffer = normalizeFedExLetterPdfTo4x6(buffer);
                    } catch {}
                    return new NextResponse(new Uint8Array(finalBuffer), {
                        status: 200,
                        headers: {
                            "Content-Type": "application/pdf",
                            "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.pdf"`,
                            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                            "Pragma": "no-cache"
                        }
                    });
                } else if (mimeType.startsWith('image/')) {
                    const rawExt = mimeType.split('/')[1] || 'png';
                    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt.replace(/[^a-z0-9]/gi, '') || 'png';
                    return new NextResponse(buffer, {
                        status: 200,
                        headers: {
                            "Content-Type": mimeType,
                            "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.${ext}"`,
                            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                            "Pragma": "no-cache"
                        }
                    });
                }
            }
            return new NextResponse("Geçersiz Barkod Formatı veya ZPL bulunamadı.", { status: 400 });
        } else if (cargoLabelPdf && cargoLabelPdf.startsWith('production_files/')) {
            return NextResponse.redirect(`https://printmarkt.co/${cargoLabelPdf}`);
        } else if (cargoLabelPdf && (cargoLabelPdf.startsWith('/uploads/') || cargoLabelPdf.startsWith('uploads/'))) {
            const cleanPath = cargoLabelPdf.startsWith('/') ? cargoLabelPdf : `/${cargoLabelPdf}`;
            return NextResponse.redirect(`https://duvarkagidimarketi.com${cleanPath}`);
        } else if (cargoLabelPdf && /^[A-Za-z0-9+/=\s]+$/.test(cargoLabelPdf)) {
            try {
                const buffer = Buffer.from(cargoLabelPdf.replace(/\s+/g, ''), 'base64');
                const fileHeader = buffer.subarray(0, 4).toString('utf-8');
                if (fileHeader === '%PDF') {
                    return new NextResponse(buffer, {
                        status: 200,
                        headers: {
                            "Content-Type": "application/pdf",
                            "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.pdf"`,
                            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                            "Pragma": "no-cache"
                        }
                    });
                }
                
                if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
                    return new NextResponse(buffer, {
                        status: 200,
                        headers: {
                            "Content-Type": "image/jpeg",
                            "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.jpg"`,
                            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                            "Pragma": "no-cache"
                        }
                    });
                } else if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
                    return new NextResponse(buffer, {
                        status: 200,
                        headers: {
                            "Content-Type": "image/png",
                            "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.png"`,
                            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                            "Pragma": "no-cache"
                        }
                    });
                }
            } catch (e) {}
            return new NextResponse("Geçersiz Barkod Formatı veya ZPL bulunamadı.", { status: 400 });
        } else {
            return new NextResponse("Geçersiz Barkod Formatı veya ZPL bulunamadı.", { status: 400 });
        }
    }

    // --- SECOND PAGE: INTERNAL RECEIPT (MANUAL BARCODE REPLACEMENT) ---
    // Helper to remove TR chars since standard ZPL fonts (A0N) might scramble them if CI28 isn't perfectly supported by the printer's specific firmware
    const cleanTR = (text: string) => {
        if (!text) return "";
        return text.replace(/Ğ/g, 'G').replace(/ğ/g, 'g')
            .replace(/Ü/g, 'U').replace(/ü/g, 'u')
            .replace(/Ş/g, 'S').replace(/ş/g, 's')
            .replace(/İ/g, 'I').replace(/ı/g, 'i')
            .replace(/Ö/g, 'O').replace(/ö/g, 'o')
            .replace(/Ç/g, 'C').replace(/ç/g, 'c')
            .toUpperCase();
    };

    let itemsZpl = "";
    let currentY = 780; // Start tighter below MNG

    if (order.items && order.items.length > 0) {
        order.items.forEach((item: any) => {
            if (currentY > 1150) return; // Prevent overflowing

            const rawName = cleanTR(item.name);
            const isMultiline = rawName.length > 40;

            // Product Name (Auto Word Wrap using ^FB)
            itemsZpl += `^FO20,${currentY}^A0N,22,22^FB640,2,2,L,0^FD${rawName}^FS\n`;

            // Quantity Box on right
            itemsZpl += `^FO670,${currentY}^A0N,28,28^FB100,1,0,R,0^FDx ${item.quantity}^FS\n`;
            
            // Advance Y after product name
            currentY += isMultiline ? 45 : 25;

            // Details Line: SKU | Material | Dimensions
            let details = [];
            let displaySku = item.sku || '';
            if (item.sampleData && (displaySku.startsWith('NU-') || displaySku.startsWith('nu-'))) {
                const parts = item.sampleData.split(' - ');
                const actualSku = parts[0]?.trim();
                if (actualSku && actualSku.length < 15) {
                    displaySku = `${displaySku} (${actualSku})`;
                }
            }
            if (displaySku) details.push(`KOD: ${displaySku}`);
            if (item.material) details.push(cleanTR(item.material).substring(0, 30));
            if (item.dimensions) details.push(cleanTR(item.dimensions));
            
            itemsZpl += `^FO20,${currentY}^A0N,18,18^FB760,1,0,L,0^FD${details.join('   -   ')}^FS\n`;

            currentY += 35; // Space for next item
        });
    } else {
        itemsZpl = `^FO20,${currentY}^A0N,24,24^FDURUN BULUNAMADI^FS\n`;
        currentY += 35;
    }

    const dividerY = currentY + 5;
    const qrY = dividerY + 15;

    const trackingNoSafe = order.cargoTrackingNumber || order.barcode || order.id.toString();
    const systemQrData = order.barcode || order.id.toString();
    const noteSafe = cleanTR(order.note || "NOT: YOK").substring(0, 90);
    const customerSafe = cleanTR(order.customer).substring(0, 45);

    // Parse labels to check for USA DEPO / USA UPS
    const getLabels = (labelsStr: string | null | undefined): string[] => {
        if (!labelsStr) return [];
        try {
            const parsed = typeof labelsStr === 'string' ? JSON.parse(labelsStr) : labelsStr;
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    };

    const orderLabels = getLabels(order.labels);
    const isUSA = orderLabels.some(l => {
        const upper = l.toUpperCase();
        return upper.includes("USA DEPO") || upper.includes("USA UPS") || upper.includes("USA");
    });

    let usaDepoZpl = "";
    if (isUSA) {
        // Draw a reverse-printed (white text on black background) "USA DEPO" badge on the top right
        usaDepoZpl = `^FO550,740^GB230,35,35^FS\n^FO570,746^A0N,22,22^FR^FDUSA DEPO^FS\n`;
    }

    const customReceiptZpl = `
${usaDepoZpl}
^FO20,750^A0N,18,18^FDSIPARIS ICERIGI: ${customerSafe}^FS

${itemsZpl}

^FO20,${dividerY}^GB760,2,2^FS

^FO20,${qrY}^A0N,18,18^FDSISTEM (QR)^FS
^FO20,${qrY + 25}^BQN,2,3^FDQA,${systemQrData}^FS
^FO20,${qrY + 115}^A0N,16,16^FD${systemQrData}^FS

^FO360,${qrY}^A0N,18,18^FDKARGO (DHL/STANDART)^FS
^FO360,${qrY + 25}^BY2,2,60^BCN,60,Y,N,N^FD${trackingNoSafe}^FS

^FO20,${qrY + 145}^A0N,20,20^FB760,2,2,L,0^FDMUSTERI NOTU: ${noteSafe}^FS
`;

    // Append our custom receipt natively inside the MNG label, before the closing ^XZ
    if (zpl.includes('^XZ')) {
        zpl = zpl.replace('^XZ', customReceiptZpl + '\n^XZ');
    } else {
        zpl = zpl + "\n" + customReceiptZpl;
    }


    // MNG ZPL typically contains native headers, but let's ensure Labelary parses it.
    // Ensure we POST it to Labelary APIs: http://api.labelary.com/v1/printers/8dpmm/labels/4x6/

    try {
        const url = "http://api.labelary.com/v1/printers/8dpmm/labels/4x6/0/";

        const response = await fetch(url, {
            method: "POST",
            headers: {
                "Accept": "application/pdf",
                "Content-Type": "application/x-www-form-urlencoded" // sending raw string works natively if it is not form encoded but Node handles it weirdly.
            },
            body: zpl // raw zpl body
        });

        if (!response.ok) {
            const err = await response.text();
            console.error("[Labelary Error]", response.status, err);
            return new NextResponse("PDF oluşturulurken hata oluştu: " + err, { status: 500 });
        }

        const pdfBuffer = await response.arrayBuffer();

        return new NextResponse(pdfBuffer, {
            status: 200,
            headers: {
                "Content-Type": "application/pdf",
                "Content-Disposition": `inline; filename="kargo_fisi_${order.cargoTrackingNumber || orderId}.pdf"`,
                "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                "Pragma": "no-cache"
            }
        });

    } catch (e: any) {
        console.error("Error generating label:", e);
        return new NextResponse("Sunucu hatası: " + e.message, { status: 500 });
    }
}
