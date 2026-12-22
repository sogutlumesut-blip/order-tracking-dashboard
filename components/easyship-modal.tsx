"use client"

import { useEffect, useState } from "react"
import { X, Loader2, Globe, Package, Truck, RefreshCw, CheckCircle2, AlertTriangle, Printer, ExternalLink } from "lucide-react"
import { toast } from "sonner"
import type { EasyshipOriginAddress, EasyshipRateOption } from "@/lib/easyship-types"

interface EasyshipModalProps {
    isOpen: boolean
    onClose: () => void
    orderId: number
    orderLabel: string
    onAddressHealed?: (address: string, city: string) => void
    onLabelCreated: (result: {
        trackingNumber: string
        cargoBarcode: string
        cargoTrackingNumber: string
        courierName: string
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
}

interface CustomsItemState {
    description: string
    sku: string
    quantity: number
    declared_customs_value: number
    declared_currency: string
    hs_code: string
    origin_country_alpha2: string
    category: string
}

export function EasyshipModal({
    isOpen,
    onClose,
    orderId,
    orderLabel,
    onAddressHealed,
    onLabelCreated,
}: EasyshipModalProps) {
    const [loadingPrepare, setLoadingPrepare] = useState(false)
    const [loadingRates, setLoadingRates] = useState(false)
    const [creatingLabel, setCreatingLabel] = useState(false)
    const [hasToken, setHasToken] = useState(true)
    const [environment, setEnvironment] = useState<"sandbox" | "production">("production")
    const [origins, setOrigins] = useState<EasyshipOriginAddress[]>([])
    const [selectedOriginId, setSelectedOriginId] = useState<string>("tr")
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
    })

    const [box, setBox] = useState({ length: 65, width: 12, height: 12 })
    const [weightKg, setWeightKg] = useState<number>(1.5)
    const [incoterms, setIncoterms] = useState<"DDU" | "DDP">("DDU")
    const [labelSize, setLabelSize] = useState<"4x6" | "A4">("4x6")
    const [items, setItems] = useState<CustomsItemState[]>([])

    const [rates, setRates] = useState<EasyshipRateOption[]>([])
    const [ratesFetched, setRatesFetched] = useState(false)
    const [selectedRateId, setSelectedRateId] = useState<string>("")
    const [syncToShopify, setSyncToShopify] = useState(true)
    const [markAsShipped, setMarkAsShipped] = useState(false)

    useEffect(() => {
        if (!isOpen || !orderId) return
        let cancelled = false

        const loadPrepare = async () => {
            setLoadingPrepare(true)
            setRates([])
            setRatesFetched(false)
            setSelectedRateId("")
            setShopifyWarning(null)
            try {
                const res = await fetch("/api/easyship/prepare", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ orderId }),
                })
                const data = await res.json()
                if (cancelled) return

                if (!res.ok || data.error) {
                    toast.error(data.error || "Easyship verileri hazırlanamadı.")
                    return
                }

                setHasToken(Boolean(data.hasToken))
                setEnvironment(data.environment === "sandbox" ? "sandbox" : "production")
                const loadedOrigins: EasyshipOriginAddress[] = Array.isArray(data.origins) ? data.origins : []
                setOrigins(loadedOrigins)

                const enabledOrigins = loadedOrigins.filter((o) => o.enabled)
                const defOriginId =
                    (enabledOrigins.find((o) => o.id === data.defaults?.default_origin_id)?.id) ||
                    enabledOrigins[0]?.id ||
                    loadedOrigins[0]?.id ||
                    "tr"
                setSelectedOriginId(defOriginId)

                if (data.defaults) {
                    setBox({
                        length: Number(data.defaults.length_cm) || 65,
                        width: Number(data.defaults.width_cm) || 12,
                        height: Number(data.defaults.height_cm) || 12,
                    })
                    setWeightKg(Number(data.defaults.weight_kg) || 1.5)
                    setIncoterms(data.defaults.incoterms === "DDP" ? "DDP" : "DDU")
                    setLabelSize(data.defaults.label_size === "A4" ? "A4" : "4x6")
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
                    toast.error("Easyship hazırlık hatası: " + e.message)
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

    const visibleOrigins = origins.filter((o) => o.enabled).length > 0 ? origins.filter((o) => o.enabled) : origins
    const selectedOrigin = origins.find((o) => o.id === selectedOriginId)
    const originMissingAddress = !selectedOrigin?.line_1 || !selectedOrigin?.city || !selectedOrigin?.country_alpha2
    const selectedRate = rates.find((r) => r.courier_service_id === selectedRateId) || null

    const handleFetchRates = async () => {
        if (!hasToken) {
            toast.error("Önce Ayarlar > Easyship bölümünden API Token giriniz.")
            return
        }
        if (originMissingAddress) {
            toast.error("Seçili gönderici adresi eksik. Lütfen Ayarlar > Easyship bölümünden doldurunuz.")
            return
        }
        if (!destination.line_1.trim() || !destination.city.trim() || !destination.country_alpha2.trim()) {
            toast.error("Alıcı Adres Satırı 1, Şehir ve Ülke Kodu (ISO-2) zorunludur.")
            return
        }

        setLoadingRates(true)
        setRates([])
        setSelectedRateId("")
        try {
            const res = await fetch("/api/easyship/rates", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    orderId,
                    originId: selectedOriginId,
                    destination,
                    box,
                    weightKg,
                    incoterms,
                    items,
                    outputCurrency: "USD",
                }),
            })
            const data = await res.json()
            if (!res.ok || data.error) {
                toast.error(data.error || "Fiyatlar alınamadı.")
                return
            }

            const list: EasyshipRateOption[] = Array.isArray(data.rates) ? data.rates : []
            setRates(list)
            setRatesFetched(true)
            if (list.length > 0) {
                setSelectedRateId(list[0].courier_service_id)
                toast.success(`${list.length} kargo seçeneği bulundu.`)
            } else {
                toast.warning("Bu ölçü/adres için uygun Easyship kargo seçeneği bulunamadı.")
            }
        } catch (e: any) {
            toast.error("Fiyat sorgulama hatası: " + e.message)
        } finally {
            setLoadingRates(false)
        }
    }

    const handleCreateLabel = async () => {
        if (!selectedRate) {
            toast.error("Lütfen bir kargo servisi seçiniz.")
            return
        }

        const chargeText = `${selectedRate.total_charge.toFixed(2)} ${selectedRate.currency}`
        if (
            environment === "production" &&
            !window.confirm(
                `${selectedRate.courier_name} (${selectedRate.service_name}) için ${chargeText} tutarında CANLI Easyship kargo etiketi satın alınacaktır. Onaylıyor musunuz?`
            )
        ) {
            return
        }

        // Open tab synchronously to prevent browser popup blocking
        const newTab = window.open("about:blank", "_blank")
        if (newTab) {
            newTab.document.write(
                "<html><head><title>Easyship Etiketi Oluşturuluyor...</title></head><body style='font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#0f172a;color:#e2e8f0;'><div style='width:42px;height:42px;border:4px solid #334155;border-top-color:#38bdf8;border-radius:50%;animation:spin 1s linear infinite;'></div><h2 style='margin-top:20px'>Easyship kargo etiketi oluşturuluyor, lütfen bekleyin...</h2><style>@keyframes spin{to{transform:rotate(360deg)}}</style></body></html>"
            )
            newTab.document.close()
        }

        setCreatingLabel(true)
        const toastId = toast.loading("Easyship etiketi satın alınıyor ve PDF hazırlanıyor...")
        try {
            const res = await fetch("/api/easyship/create", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    orderId,
                    originId: selectedOriginId,
                    destination,
                    box,
                    weightKg,
                    incoterms,
                    items,
                    courierServiceId: selectedRate.courier_service_id,
                    courierName: selectedRate.courier_name,
                    selectedChargeText: chargeText,
                    labelSize,
                    syncToShopify,
                    markAsShipped,
                }),
            })
            const data = await res.json()

            if (!res.ok || data.error || !data.success) {
                try { if (newTab) newTab.close() } catch {}
                toast.error(data.error || "Easyship etiketi oluşturulamadı.", { id: toastId })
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

            toast.success(`Easyship etiketi hazır! Takip: ${data.trackingNumber}${shopifyMsg}`, { id: toastId })

            onLabelCreated({
                trackingNumber: data.trackingNumber,
                cargoBarcode: data.cargoBarcode || data.trackingNumber,
                cargoTrackingNumber: data.cargoTrackingNumber || data.trackingNumber,
                courierName: data.courierName || selectedRate.courier_name,
                markAsShipped,
            })
            onClose()
        } catch (e: any) {
            try { if (newTab) newTab.close() } catch {}
            toast.error("Easyship etiket hatası: " + e.message, { id: toastId })
        } finally {
            setCreatingLabel(false)
        }
    }

    return (
        <div className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-sky-50/70 dark:bg-sky-950/30">
                    <div className="flex items-center gap-3">
                        <div className="p-2 rounded-xl bg-sky-600 text-white shadow-sm">
                            <Globe className="w-5 h-5" />
                        </div>
                        <div>
                            <h2 className="font-extrabold text-base text-slate-900 dark:text-white flex items-center gap-2">
                                Easyship Yurtdışı Kargo Etiketi
                                <span className="text-xs font-mono bg-sky-100 dark:bg-sky-900 text-sky-800 dark:text-sky-200 px-2 py-0.5 rounded-full">
                                    {orderLabel}
                                </span>
                                {hasToken && (
                                    <span
                                        className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                                            environment === "sandbox"
                                                ? "bg-amber-100 text-amber-800 border border-amber-300"
                                                : "bg-emerald-100 text-emerald-800 border border-emerald-300"
                                        }`}
                                    >
                                        {environment === "sandbox" ? "SANDBOX" : "CANLI"}
                                    </span>
                                )}
                            </h2>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                                Adresi doğrulayın, kargo fiyatlarını çekin ve tek tıkla PDF etiketi oluşturun.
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
                            <Loader2 className="w-8 h-8 animate-spin text-sky-600" />
                            <p className="text-sm font-medium">Shopify tam adresi ve Easyship ayarları yükleniyor...</p>
                        </div>
                    ) : (
                        <>
                            {(!hasToken || originMissingAddress) && (
                                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs flex items-start justify-between gap-3">
                                    <div className="flex items-start gap-2">
                                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                                        <div>
                                            <p className="font-bold">Easyship Ayarları Eksik</p>
                                            <p className="mt-0.5">
                                                {!hasToken
                                                    ? "Easyship API Token tanımlı değil. "
                                                    : ""}
                                                {originMissingAddress
                                                    ? "Gönderici (çıkış) adresi doldurulmamış. "
                                                    : ""}
                                                Ayarlar sayfasından Easyship bilgilerini kaydedin.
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
                                    Not: Shopify canlı adres çekilemedi ({shopifyWarning}); mevcut sipariş adresi yüklendi, lütfen alanları kontrol edin.
                                </div>
                            )}

                            {/* 1. Origin + Destination Grid */}
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                {/* Origin & Package */}
                                <div className="space-y-4">
                                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-3">
                                        <div className="flex items-center justify-between">
                                            <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                                <Truck className="w-4 h-4 text-sky-600" /> Çıkış Deposu (Origin)
                                            </h3>
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                            {visibleOrigins.map((orig) => (
                                                <button
                                                    key={orig.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setSelectedOriginId(orig.id)
                                                        setRates([])
                                                        setSelectedRateId("")
                                                    }}
                                                    className={`px-3 py-2 rounded-lg text-xs font-bold border transition-all flex items-center gap-1.5 ${
                                                        selectedOriginId === orig.id
                                                            ? "bg-sky-600 text-white border-sky-600 shadow-xs"
                                                            : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-sky-400"
                                                    }`}
                                                >
                                                    <span>{orig.id === "tr" ? "🇹🇷" : "🇺🇸"}</span>
                                                    <span>{orig.label}</span>
                                                </button>
                                            ))}
                                        </div>
                                        {selectedOrigin && (
                                            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                                                {selectedOrigin.line_1
                                                    ? `${selectedOrigin.company_name} — ${selectedOrigin.line_1}, ${selectedOrigin.city} ${selectedOrigin.postal_code} (${selectedOrigin.country_alpha2})`
                                                    : "Bu depo için henüz adres girilmemiş."}
                                            </p>
                                        )}
                                    </div>

                                    {/* Box & Customs Settings */}
                                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 space-y-3">
                                        <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                                            <Package className="w-4 h-4 text-sky-600" /> Koli Ölçüleri & Gümrük
                                        </h3>
                                        <div className="grid grid-cols-4 gap-2">
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Uzunluk (cm)</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    min="1"
                                                    value={box.length}
                                                    onChange={(e) => setBox({ ...box, length: Number(e.target.value) || 1 })}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Genişlik (cm)</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    min="1"
                                                    value={box.width}
                                                    onChange={(e) => setBox({ ...box, width: Number(e.target.value) || 1 })}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Yükseklik (cm)</label>
                                                <input
                                                    type="number"
                                                    step="0.5"
                                                    min="1"
                                                    value={box.height}
                                                    onChange={(e) => setBox({ ...box, height: Number(e.target.value) || 1 })}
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
                                                    onChange={(e) => setIncoterms(e.target.value === "DDP" ? "DDP" : "DDU")}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                >
                                                    <option value="DDU">DDU (Alıcı Öder)</option>
                                                    <option value="DDP">DDP (Gönderici Öder)</option>
                                                </select>
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-500 mb-1">Etiket Boyutu</label>
                                                <select
                                                    value={labelSize}
                                                    onChange={(e) => setLabelSize(e.target.value === "A4" ? "A4" : "4x6")}
                                                    className="w-full p-2 text-xs font-bold border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                                >
                                                    <option value="4x6">4x6 Termal</option>
                                                    <option value="A4">A4</option>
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
                                                                title="Gümrük Değeri"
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
                                        📍 Alıcı Tam Adresi (Destination)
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
                                            <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Eyalet / Bölge (State)</label>
                                            <input
                                                type="text"
                                                value={destination.state}
                                                onChange={(e) => setDestination({ ...destination, state: e.target.value })}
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
                                                placeholder="US, GB, CA..."
                                                className="w-full p-2 text-xs font-mono font-bold uppercase border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {/* Fetch Rates Action */}
                            <div className="flex items-center justify-between gap-3">
                                <button
                                    type="button"
                                    onClick={handleFetchRates}
                                    disabled={loadingRates || !hasToken || originMissingAddress}
                                    className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold flex items-center gap-2 shadow-sm disabled:opacity-50"
                                >
                                    {loadingRates ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                                    {loadingRates ? "Kargo Fiyatları Çekiliyor..." : "Kargo Fiyatlarını Getir (Easyship Rates)"}
                                </button>
                                {rates.length > 0 && (
                                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                                        {rates.length} seçenek bulundu (fiyata göre sıralı)
                                    </span>
                                )}
                            </div>

                            {/* Rates List */}
                            {ratesFetched && rates.length === 0 && !loadingRates && (
                                <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center text-xs text-slate-500">
                                    Bu gönderi için kargo teklifi dönmedi. Koli ölçülerini, posta kodunu veya ülke kodunu kontrol edin.
                                </div>
                            )}

                            {rates.length > 0 && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                                    {rates.map((rate) => {
                                        const isSelected = rate.courier_service_id === selectedRateId
                                        return (
                                            <button
                                                key={rate.courier_service_id}
                                                type="button"
                                                onClick={() => setSelectedRateId(rate.courier_service_id)}
                                                className={`p-3 rounded-xl border-2 text-left transition-all flex items-center justify-between gap-3 ${
                                                    isSelected
                                                        ? "border-sky-600 bg-sky-50/90 dark:bg-sky-950/40 shadow-sm"
                                                        : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-sky-300"
                                                }`}
                                            >
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="font-extrabold text-xs text-slate-900 dark:text-white truncate">
                                                            {rate.courier_name}
                                                        </span>
                                                        {rate.is_cheapest && (
                                                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                                                                EN UCUZ
                                                            </span>
                                                        )}
                                                        {rate.is_fastest && (
                                                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                                                EN HIZLI
                                                            </span>
                                                        )}
                                                        {rate.is_best_value && (
                                                            <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-sky-100 text-sky-800">
                                                                ÖNERİLEN
                                                            </span>
                                                        )}
                                                    </div>
                                                    <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate mt-0.5">
                                                        {rate.service_name}
                                                    </p>
                                                    <p className="text-[10px] text-slate-400 mt-0.5">
                                                        {rate.min_delivery_time && rate.max_delivery_time
                                                            ? `Tahmini: ${rate.min_delivery_time}-${rate.max_delivery_time} iş günü`
                                                            : "Teslimat süresi kargo firmasına göre"}
                                                        {rate.import_tax_charge + rate.import_duty_charge > 0
                                                            ? ` • Vergi/Gümrük: ${(rate.import_tax_charge + rate.import_duty_charge).toFixed(2)} ${rate.currency}`
                                                            : ""}
                                                    </p>
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <div className="font-black text-sm text-sky-700 dark:text-sky-300">
                                                        {rate.total_charge.toFixed(2)} {rate.currency}
                                                    </div>
                                                    {isSelected && (
                                                        <CheckCircle2 className="w-4 h-4 text-sky-600 ml-auto mt-1" />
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
                                className="rounded border-slate-300 text-sky-600"
                            />
                            Shopify&apos;a takip no bildir (Gönderildi yap)
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
                            <input
                                type="checkbox"
                                checked={markAsShipped}
                                onChange={(e) => setMarkAsShipped(e.target.checked)}
                                className="rounded border-slate-300 text-sky-600"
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
                                    ? `Etiketi Oluştur (${selectedRate.total_charge.toFixed(2)} ${selectedRate.currency})`
                                    : "Önce Kargo Seçiniz"}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}
