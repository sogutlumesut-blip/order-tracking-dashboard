"use client"

import { useEffect, useState } from "react"
import { X, Loader2, Package, Truck, RefreshCw, CheckCircle2, AlertTriangle, Printer, ExternalLink } from "lucide-react"
import { toast } from "sonner"
import type { FedExOriginAddress, FedExRateOption } from "@/lib/fedex-types"

interface FedExModalProps {
    isOpen: boolean
    onClose: () => void
    orderId: number
    orderLabel: string
    onAddressHealed?: (address: string, city: string) => void
    onLabelCreated: (result: {
        trackingNumber: string
        cargoBarcode: string
        cargoTrackingNumber: string
        markAsShipped: boolean
    }) => void
}

interface DestinationState {
    contact_name: string
    company_name: string
    contact_phone: string
    contact_email: string
    line_1: string
    line_2: string
    city: string
    state: string
    postal_code: string
    country_alpha2: string
    country_name: string
    residential: boolean
}

interface CommodityState {
    description: string
    sku: string
    quantity: number
    declared_customs_value: number
    declared_currency: string
    hs_code: string
    origin_country_alpha2: string
}

export function FedExModal({
    isOpen,
    onClose,
    orderId,
    orderLabel,
    onAddressHealed,
    onLabelCreated,
}: FedExModalProps) {
    const [loadingPrepare, setLoadingPrepare] = useState(false)
    const [loadingRates, setLoadingRates] = useState(false)
    const [creatingLabel, setCreatingLabel] = useState(false)
    const [isConfigured, setIsConfigured] = useState(true)
    const [mode, setMode] = useState<"sandbox" | "production">("production")
    const [origin, setOrigin] = useState<FedExOriginAddress | null>(null)
    const [shopifyWarning, setShopifyWarning] = useState<string | null>(null)

    const [destination, setDestination] = useState<DestinationState>({
        contact_name: "",
        company_name: "",
        contact_phone: "",
        contact_email: "",
        line_1: "",
        line_2: "",
        city: "",
        state: "",
        postal_code: "",
        country_alpha2: "",
        country_name: "",
        residential: true,
    })

    const [box, setBox] = useState({ length: 112, width: 9, height: 9 })
    const [weightKg, setWeightKg] = useState<number>(1.5)
    const [incoterms, setIncoterms] = useState<"DAP" | "DDP">("DAP")
    const [labelStock, setLabelStock] = useState<"PAPER_4X6" | "PAPER_85X11_TOP_HALF_LABEL">("PAPER_4X6")
    const [items, setItems] = useState<CommodityState[]>([])

    const [rates, setRates] = useState<FedExRateOption[]>([])
    const [ratesFetched, setRatesFetched] = useState(false)
    const [selectedServiceType, setSelectedServiceType] = useState<string>("")
    const [syncToShopify, setSyncToShopify] = useState(true)
    const [markAsShipped, setMarkAsShipped] = useState(false)

    useEffect(() => {
        if (!isOpen || !orderId) return
        let cancelled = false

        const loadPrepare = async () => {
            setLoadingPrepare(true)
            setRates([])
            setRatesFetched(false)
            setSelectedServiceType("")
            setShopifyWarning(null)
            try {
                const res = await fetch("/api/fedex/prepare", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ orderId }),
                })
                const data = await res.json()
                if (cancelled) return

                if (!res.ok || data.error) {
                    toast.error(data.error || "FedEx verileri hazırlanamadı.")
                    return
                }

                setIsConfigured(Boolean(data.isConfigured))
                setMode(data.mode === "production" ? "production" : "sandbox")
                setOrigin(data.origin || null)

                if (data.defaults) {
                    setBox({
                        length: Math.round(Number(data.defaults.length_cm) || 112),
                        width: Math.round(Number(data.defaults.width_cm) || 9),
                        height: Math.round(Number(data.defaults.height_cm) || 9),
                    })
                    setWeightKg(Number(data.defaults.weight_kg) || 1.5)
                    setIncoterms(data.defaults.incoterms === "DDP" ? "DDP" : "DAP")
                    setLabelStock(
                        data.defaults.label_stock === "PAPER_85X11_TOP_HALF_LABEL"
                            ? "PAPER_85X11_TOP_HALF_LABEL"
                            : "PAPER_4X6"
                    )
                }

                if (data.destination) {
                    setDestination(data.destination)
                }

                if (Array.isArray(data.items)) {
                    setItems(data.items)
                }

                if (data.shopifyFetchWarning) {
                    setShopifyWarning(data.shopifyFetchWarning)
                }

                if (onAddressHealed && data.formattedAddress && data.formattedCity) {
                    onAddressHealed(data.formattedAddress, data.formattedCity)
                }
            } catch (e: any) {
                if (!cancelled) {
                    toast.error("FedEx hazırlık hatası: " + e.message)
                }
            } finally {
                if (!cancelled) setLoadingPrepare(false)
            }
        }

        loadPrepare()
        return () => {
            cancelled = true
        }
    }, [isOpen, orderId])

    if (!isOpen) return null

    const originMissing = !origin?.line_1 || !origin?.city || !origin?.postal_code
    const selectedRate = rates.find((r) => r.service_type === selectedServiceType) || null

    const handleFetchRates = async () => {
        if (!isConfigured) {
            toast.error("Önce Ayarlar > FedEx bölümünden API Key, Secret Key ve Hesap Numarasını giriniz.")
            return
        }
        if (originMissing) {
            toast.error("FedEx Türkiye çıkış adresi eksik. Lütfen Ayarlar > FedEx bölümünden tamamlayınız.")
            return
        }
        if (!destination.line_1.trim() || !destination.city.trim() || !destination.country_alpha2.trim()) {
            toast.error("Alıcı Adres Satırı 1, Şehir ve Ülke Kodu (ISO-2) zorunludur.")
            return
        }

        setLoadingRates(true)
        setRates([])
        setSelectedServiceType("")
        try {
            const res = await fetch("/api/fedex/rates", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    destination,
                    box,
                    weightKg,
                    incoterms,
                    items,
                }),
            })
            const data = await res.json()
            if (!res.ok || data.error) {
                toast.error(data.error || "FedEx fiyatları alınamadı.")
                return
            }

            const list: FedExRateOption[] = Array.isArray(data.rates) ? data.rates : []
            setRates(list)
            setRatesFetched(true)
            if (list.length > 0) {
                setSelectedServiceType(list[0].service_type)
                toast.success(`${list.length} FedEx servisi bulundu.`)
            } else {
                toast.warning("Bu ölçü/adres için uygun FedEx servisi bulunamadı.")
            }
        } catch (e: any) {
            toast.error("FedEx fiyat sorgulama hatası: " + e.message)
        } finally {
            setLoadingRates(false)
        }
    }

    const handleCreateLabel = async () => {
        if (!selectedRate) {
            toast.error("Lütfen bir FedEx servisi seçiniz.")
            return
        }

        const chargeText = `${selectedRate.total_charge.toFixed(2)} ${selectedRate.currency}`
        if (
            mode === "production" &&
            !window.confirm(
                `${selectedRate.service_name} (${chargeText}) ile CANLI FedEx kargo etiketi oluşturulacaktır. Onaylıyor musunuz?`
            )
        ) {
            return
        }

        // Open tab synchronously to prevent browser popup blocking
        const newTab = window.open("about:blank", "_blank")
        if (newTab) {
            newTab.document.write(
                "<html><head><title>FedEx Etiketi Oluşturuluyor...</title></head><body style='font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#1e1033;color:#f3e8ff;'><div style='width:42px;height:42px;border:4px solid #4c1d95;border-top-color:#ff6600;border-radius:50%;animation:spin 1s linear infinite;'></div><h2 style='margin-top:20px'>FedEx kargo etiketi oluşturuluyor, lütfen bekleyin...</h2><style>@keyframes spin{to{transform:rotate(360deg)}}</style></body></html>"
            )
            newTab.document.close()
        }

        setCreatingLabel(true)
        const toastId = toast.loading("FedEx etiketi oluşturuluyor ve PDF indiriliyor...")
        try {
            const res = await fetch("/api/fedex/create", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    orderId,
                    destination,
                    box,
                    weightKg,
                    incoterms,
                    items,
                    serviceType: selectedRate.service_type,
                    serviceName: selectedRate.service_name,
                    selectedChargeText: chargeText,
                    labelStock,
                    syncToShopify,
                    markAsShipped,
                }),
            })
            const data = await res.json()

            if (!res.ok || data.error || !data.success) {
                try { if (newTab) newTab.close() } catch {}
                toast.error(data.error || "FedEx etiketi oluşturulamadı.", { id: toastId })
                return
            }

            const pdfUrl = `/api/cargo-label/${orderId}?t=${Date.now()}`
            try {
                if (newTab) {
                    newTab.location.href = pdfUrl
                } else {
                    window.open(pdfUrl, "_blank")
                }
            } catch {
                window.open(pdfUrl, "_blank")
            }

            const shopifyMsg = data.shopifyFulfill?.error
                ? ` (Shopify uyarısı: ${data.shopifyFulfill.error})`
                : data.shopifyFulfill?.success
                    ? " + Shopify'a takip no bildirildi!"
                    : ""

            toast.success(`FedEx etiketi hazır! Takip: ${data.trackingNumber}${shopifyMsg}`, { id: toastId })

            onLabelCreated({
                trackingNumber: data.trackingNumber,
                cargoBarcode: data.cargoBarcode || data.trackingNumber,
                cargoTrackingNumber: data.cargoTrackingNumber || data.trackingNumber,
                markAsShipped,
            })
            onClose()
        } catch (e: any) {
            try { if (newTab) newTab.close() } catch {}
            toast.error("FedEx etiket hatası: " + e.message, { id: toastId })
        } finally {
            setCreatingLabel(false)
        }
    }

    return (
        <div className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-purple-50/80 dark:bg-purple-950/30">
                    <div className="flex items-center gap-3">
                        <div className="px-2.5 py-2 rounded-xl bg-[#4D148C] text-white font-black text-sm shadow-sm tracking-tight">
                            Fed<span className="text-[#FF6600]">Ex</span>
                        </div>
                        <div>
                            <h2 className="font-extrabold text-base text-slate-900 dark:text-white flex items-center gap-2">
                                FedEx Yurtdışı Kargo Etiketi (Türkiye Çıkışlı)
                                <span className="text-xs font-mono bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200 px-2 py-0.5 rounded-full">
                                    {orderLabel}
                                </span>
                                {isConfigured && (
                                    <span
                                        className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                                            mode === "sandbox"
                                                ? "bg-amber-100 text-amber-800 border border-amber-300"
                                                : "bg-emerald-100 text-emerald-800 border border-emerald-300"
                                        }`}
                                    >
                                        {mode === "sandbox" ? "SANDBOX" : "CANLI"}
                                    </span>
                                )}
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                                Doğrudan kendi FedEx hesabınızdan fiyat sorgulayın ve tek tıkla PDF barkod oluşturun.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                    {loadingPrepare ? (
                        <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
                            <Loader2 className="w-8 h-8 animate-spin text-[#4D148C]" />
                            <p className="text-sm font-medium">Shopify tam adresi ve FedEx ayarları yükleniyor...</p>
                        </div>
                    ) : (
                        <>
                            {(!isConfigured || originMissing) && (
                                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs flex items-start justify-between gap-3">
                                    <div className="flex items-start gap-2">
                                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                                        <div>
                                            <p className="font-bold">FedEx Ayarları Eksik</p>
                                            <p className="mt-0.5">
                                                {!isConfigured ? "FedEx API Key / Secret Key / Hesap Numarası girilmemiş. " : ""}
                                                {originMissing ? "Türkiye çıkış adresi eksik. " : ""}
                                                Ayarlar sayfasından FedEx bilgilerini kaydedin.
                                            </p>
                                        </div>
                                    </div>
                                    <a
                                        href="/admin/settings"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold shrink-0 flex items-center gap-1"
                                    >
                                        Ayarlar <ExternalLink className="w-3 h-3" />
                                    </a>
                                </div>
                            )}

                            {shopifyWarning && (
                                <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs">
                                    Not: Shopify canlı adres çekilemedi ({shopifyWarning}); mevcut sipariş adresi yüklendi.
                                </div>
                            )}

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                {/* Origin & Package */}
                                <div className="space-y-4">
                                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-2">
                                        <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                            <Truck className="w-4 h-4 text-[#4D148C]" /> 🇹🇷 Çıkış Deposu (Türkiye / Antalya)
                                        </h3>
                                        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                                            {origin && origin.line_1
                                                ? `${origin.company_name} — ${origin.line_1}${origin.line_2 ? `, ${origin.line_2}` : ""}, ${origin.city} ${origin.postal_code} (TR)`
                                                : "Henüz Türkiye çıkış adresi girilmemiş."}
                                        </p>
                                    </div>

                                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-3">
                                        <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                            <Package className="w-4 h-4 text-[#4D148C]" /> Koli Ölçüleri & Gümrük
                                        </h3>
                                        <div className="grid grid-cols-4 gap-2">
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Uzunluk (cm)</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    value={box.length}
                                                    onChange={(e) => setBox({ ...box, length: Math.round(Number(e.target.value) || 1) })}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Genişlik (cm)</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    value={box.width}
                                                    onChange={(e) => setBox({ ...box, width: Math.round(Number(e.target.value) || 1) })}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Yükseklik (cm)</label>
                                                <input
                                                    type="number"
                                                    min="1"
                                                    value={box.height}
                                                    onChange={(e) => setBox({ ...box, height: Math.round(Number(e.target.value) || 1) })}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Ağırlık (kg)</label>
                                                <input
                                                    type="number"
                                                    step="0.1"
                                                    min="0.1"
                                                    value={weightKg}
                                                    onChange={(e) => setWeightKg(Number(e.target.value) || 0.5)}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                        </div>

                                        <div className="grid grid-cols-3 gap-2">
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Incoterms</label>
                                                <select
                                                    value={incoterms}
                                                    onChange={(e) => setIncoterms(e.target.value === "DDP" ? "DDP" : "DAP")}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                >
                                                    <option value="DAP">DAP (Alıcı Öder)</option>
                                                    <option value="DDP">DDP (Gönderici Öder)</option>
                                                </select>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Etiket Boyutu</label>
                                                <select
                                                    value={labelStock}
                                                    onChange={(e) =>
                                                        setLabelStock(
                                                            e.target.value === "PAPER_85X11_TOP_HALF_LABEL"
                                                                ? "PAPER_85X11_TOP_HALF_LABEL"
                                                                : "PAPER_4X6"
                                                        )
                                                    }
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                >
                                                    <option value="PAPER_4X6">4x6 Termal PDF</option>
                                                    <option value="PAPER_85X11_TOP_HALF_LABEL">A4 / Letter PDF</option>
                                                </select>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">HS Kodu</label>
                                                <input
                                                    type="text"
                                                    value={items[0]?.hs_code || "48142000"}
                                                    onChange={(e) =>
                                                        setItems((prev) => prev.map((it) => ({ ...it, hs_code: e.target.value })))
                                                    }
                                                    className="w-full p-2 text-xs font-mono font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                        </div>

                                        {items.length > 0 && (
                                            <div className="space-y-1.5 pt-1">
                                                <label className="block text-[10px] font-bold uppercase text-slate-500">
                                                    Gümrük Beyanı ({items.length} Kalem)
                                                </label>
                                                {items.map((it, idx) => (
                                                    <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                                                        <input
                                                            type="text"
                                                            value={it.description}
                                                            onChange={(e) =>
                                                                setItems((prev) =>
                                                                    prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x))
                                                                )
                                                            }
                                                            className="col-span-7 p-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                            placeholder="Ürün açıklaması"
                                                        />
                                                        <input
                                                            type="number"
                                                            min="1"
                                                            value={it.quantity}
                                                            onChange={(e) =>
                                                                setItems((prev) =>
                                                                    prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 1 } : x))
                                                                )
                                                            }
                                                            className="col-span-2 p-1.5 text-xs text-center border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                            title="Adet"
                                                        />
                                                        <div className="col-span-3 flex items-center gap-1">
                                                            <input
                                                                type="number"
                                                                step="0.01"
                                                                min="1"
                                                                value={it.declared_customs_value}
                                                                onChange={(e) =>
                                                                    setItems((prev) =>
                                                                        prev.map((x, i) =>
                                                                            i === idx ? { ...x, declared_customs_value: Number(e.target.value) || 1 } : x
                                                                        )
                                                                    )
                                                                }
                                                                className="w-full p-1.5 text-xs border border-slate-300 dark:border-slate-700 rounded bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                                title="Birim Gümrük Değeri"
                                                            />
                                                            <span className="text-[10px] font-bold text-slate-500">{it.declared_currency}</span>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Destination Address */}
                                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-2.5">
                                    <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                                        📍 Alıcı Tam Adresi (Recipient)
                                    </h3>

                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Alıcı Ad Soyad *</label>
                                            <input
                                                type="text"
                                                value={destination.contact_name}
                                                onChange={(e) => setDestination({ ...destination, contact_name: e.target.value })}
                                                className="w-full p-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Telefon *</label>
                                            <input
                                                type="text"
                                                value={destination.contact_phone}
                                                onChange={(e) => setDestination({ ...destination, contact_phone: e.target.value })}
                                                className="w-full p-2 text-xs font-mono border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                    </div>

                                    <div>
                                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">E-posta</label>
                                        <input
                                            type="email"
                                            value={destination.contact_email}
                                            onChange={(e) => setDestination({ ...destination, contact_email: e.target.value })}
                                            className="w-full p-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Adres Satırı 1 *</label>
                                        <input
                                            type="text"
                                            value={destination.line_1}
                                            onChange={(e) => setDestination({ ...destination, line_1: e.target.value })}
                                            className="w-full p-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Adres Satırı 2 (Apt/Suite)</label>
                                        <input
                                            type="text"
                                            value={destination.line_2}
                                            onChange={(e) => setDestination({ ...destination, line_2: e.target.value })}
                                            className="w-full p-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                        />
                                    </div>

                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Şehir (City) *</label>
                                            <input
                                                type="text"
                                                value={destination.city}
                                                onChange={(e) => setDestination({ ...destination, city: e.target.value })}
                                                className="w-full p-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Eyalet (US/CA için 2 harf)</label>
                                            <input
                                                type="text"
                                                value={destination.state}
                                                onChange={(e) => setDestination({ ...destination, state: e.target.value })}
                                                placeholder="Örn: MD, NY, CA"
                                                className="w-full p-2 text-xs border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Posta Kodu (ZIP) *</label>
                                            <input
                                                type="text"
                                                value={destination.postal_code}
                                                onChange={(e) => setDestination({ ...destination, postal_code: e.target.value })}
                                                className="w-full p-2 text-xs font-mono font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                                                Ülke Kodu (ISO-2) * {destination.country_name ? `(${destination.country_name})` : ""}
                                            </label>
                                            <input
                                                type="text"
                                                maxLength={2}
                                                value={destination.country_alpha2}
                                                onChange={(e) =>
                                                    setDestination({ ...destination, country_alpha2: e.target.value.toUpperCase() })
                                                }
                                                placeholder="US, GB, DE..."
                                                className="w-full p-2 text-xs font-mono font-bold uppercase border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                    </div>

                                    <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer pt-1">
                                        <input
                                            type="checkbox"
                                            checked={destination.residential}
                                            onChange={(e) => setDestination({ ...destination, residential: e.target.checked })}
                                            className="rounded border-slate-300 text-[#4D148C]"
                                        />
                                        Bireysel / Konut adresi (Residential)
                                    </label>
                                </div>
                            </div>

                            {/* Fetch Rates Action */}
                            <div className="flex items-center justify-between gap-3">
                                <button
                                    type="button"
                                    onClick={handleFetchRates}
                                    disabled={loadingRates || !isConfigured || originMissing}
                                    className="px-5 py-2.5 rounded-xl bg-[#4D148C] hover:bg-[#3b0f6c] text-white text-xs font-extrabold flex items-center gap-2 shadow-sm disabled:opacity-50"
                                >
                                    {loadingRates ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                                    {loadingRates ? "FedEx Fiyatları Çekiliyor..." : "FedEx Fiyatlarını Getir (Rates)"}
                                </button>
                                {rates.length > 0 && (
                                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                        {rates.length} FedEx servisi bulundu
                                    </span>
                                )}
                            </div>

                            {ratesFetched && rates.length === 0 && !loadingRates && (
                                <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500">
                                    Bu gönderi için FedEx servisi dönmedi. Koli ölçülerini, posta kodunu veya ülke kodunu kontrol edin.
                                </div>
                            )}

                            {rates.length > 0 && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                                    {rates.map((rate) => {
                                        const isSelected = rate.service_type === selectedServiceType
                                        return (
                                            <button
                                                key={rate.service_type}
                                                type="button"
                                                onClick={() => setSelectedServiceType(rate.service_type)}
                                                className={`p-3 rounded-xl border-2 text-left transition-all flex items-center justify-between gap-3 ${
                                                    isSelected
                                                        ? "border-[#4D148C] bg-purple-50/90 dark:bg-purple-950/40 shadow-sm"
                                                        : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-purple-300"
                                                }`}
                                            >
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="font-extrabold text-xs text-slate-900 dark:text-white truncate">
                                                            {rate.service_name}
                                                        </span>
                                                        {rate.is_cheapest && (
                                                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                                                                EN UCUZ
                                                            </span>
                                                        )}
                                                        {rate.rate_type === "ACCOUNT" && (
                                                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-800">
                                                                ANLAŞMALI
                                                            </span>
                                                        )}
                                                    </div>
                                                    <p className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                                                        {rate.service_type}
                                                    </p>
                                                    {(rate.delivery_date || rate.transit_time) && (
                                                        <p className="text-[10px] text-slate-400 mt-0.5">
                                                            {rate.delivery_date ? `Tahmini Teslim: ${rate.delivery_date}` : ""}
                                                            {rate.delivery_date && rate.transit_time ? " • " : ""}
                                                            {rate.transit_time || ""}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <div className="font-black text-sm text-[#4D148C] dark:text-purple-300">
                                                        {rate.total_charge.toFixed(2)} {rate.currency}
                                                    </div>
                                                    {isSelected && (
                                                        <CheckCircle2 className="w-4 h-4 text-[#4D148C] dark:text-purple-400 ml-auto mt-1" />
                                                    )}
                                                </div>
                                            </button>
                                        )
                                    })}
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
                        <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
                            <input
                                type="checkbox"
                                checked={syncToShopify}
                                onChange={(e) => setSyncToShopify(e.target.checked)}
                                className="rounded border-slate-300 text-[#4D148C]"
                            />
                            Shopify&apos;a takip no bildir (Gönderildi yap)
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
                            <input
                                type="checkbox"
                                checked={markAsShipped}
                                onChange={(e) => setMarkAsShipped(e.target.checked)}
                                className="rounded border-slate-300 text-[#4D148C]"
                            />
                            Panelde Kargolandı yap
                        </label>
                    </div>

                    <div className="flex items-center gap-2 ml-auto">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                            Vazgeç
                        </button>
                        <button
                            type="button"
                            onClick={handleCreateLabel}
                            disabled={!selectedRate || creatingLabel}
                            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-2 shadow-sm disabled:opacity-50"
                        >
                            {creatingLabel ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
                            {creatingLabel
                                ? "Etiket Oluşturuluyor..."
                                : selectedRate
                                    ? `FedEx Etiketi Oluştur (${selectedRate.total_charge.toFixed(2)} ${selectedRate.currency})`
                                    : "Önce Servis Seçiniz"}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}
