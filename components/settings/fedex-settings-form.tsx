"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Key, Save, Loader2, Package, MapPin, ShieldCheck, Hash } from "lucide-react"
import { toast } from "sonner"
import { saveFedExSettings, testFedExConnectionAction } from "@/app/actions"
import {
    DEFAULT_FEDEX_DEFAULTS,
    DEFAULT_FEDEX_ORIGIN,
    type FedExDefaults,
    type FedExOriginAddress,
} from "@/lib/fedex-types"

interface FedExSettingsFormProps {
    initialSettings: {
        fedex_mode?: string
        fedex_client_id?: string
        fedex_client_secret?: string
        fedex_account_number?: string
        fedex_origin_json?: string
        fedex_defaults_json?: string
    }
}

function parseOrigin(raw?: string): FedExOriginAddress {
    if (!raw) return DEFAULT_FEDEX_ORIGIN
    try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === "object") {
            return { ...DEFAULT_FEDEX_ORIGIN, ...parsed, country_alpha2: "TR" }
        }
    } catch {}
    return DEFAULT_FEDEX_ORIGIN
}

function parseDefaults(raw?: string): FedExDefaults {
    if (!raw) return DEFAULT_FEDEX_DEFAULTS
    try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === "object") {
            return { ...DEFAULT_FEDEX_DEFAULTS, ...parsed }
        }
    } catch {}
    return DEFAULT_FEDEX_DEFAULTS
}

export function FedExSettingsForm({ initialSettings }: FedExSettingsFormProps) {
    const router = useRouter()
    const [mode, setMode] = useState<"sandbox" | "production">(
        initialSettings.fedex_mode === "sandbox" ? "sandbox" : "production"
    )
    const [clientId, setClientId] = useState(initialSettings.fedex_client_id || "")
    const [clientSecret, setClientSecret] = useState(initialSettings.fedex_client_secret || "")
    const [accountNumber, setAccountNumber] = useState(initialSettings.fedex_account_number || "")
    const [origin, setOrigin] = useState<FedExOriginAddress>(() => parseOrigin(initialSettings.fedex_origin_json))
    const [defaults, setDefaults] = useState<FedExDefaults>(() => parseDefaults(initialSettings.fedex_defaults_json))
    const [isSaving, setIsSaving] = useState(false)
    const [isTesting, setIsTesting] = useState(false)

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault()
        setIsSaving(true)
        try {
            const res = await saveFedExSettings({
                mode,
                clientId,
                clientSecret,
                accountNumber,
                origin: { ...origin, country_alpha2: "TR" },
                defaults,
            })
            if (res.success) {
                toast.success(res.message)
                router.refresh()
            } else {
                toast.error(res.error || "FedEx ayarları kaydedilemedi.")
            }
        } catch (err: any) {
            toast.error("Hata: " + err.message)
        } finally {
            setIsSaving(false)
        }
    }

    const handleTest = async () => {
        if (!clientId.trim() || !clientSecret.trim()) {
            toast.error("Önce FedEx API Key (Client ID) ve Client Secret giriniz.")
            return
        }
        setIsTesting(true)
        try {
            const res = await testFedExConnectionAction({
                mode,
                clientId: clientId.trim(),
                clientSecret: clientSecret.trim(),
            })
            if (res.success) {
                toast.success(res.message || "FedEx OAuth bağlantısı başarılı!")
            } else {
                toast.error(res.error || "FedEx bağlantısı başarısız.")
            }
        } catch (err: any) {
            toast.error("Bağlantı testi hatası: " + err.message)
        } finally {
            setIsTesting(false)
        }
    }

    return (
        <form onSubmit={handleSave} className="space-y-6">
            {/* Credentials Card */}
            <div className="bg-purple-50/70 border border-purple-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <label className="text-xs font-bold text-slate-800 flex items-center gap-2">
                            <Key className="w-4 h-4 text-[#4D148C]" />
                            FedEx Developer Portal API Bilgileri (REST API v1)
                        </label>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                            <a
                                href="https://developer.fedex.com"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[#4D148C] underline font-semibold"
                            >
                                developer.fedex.com
                            </a>{" "}
                            &gt; <strong>My Projects</strong> bölümünden <strong>Ship API</strong> + <strong>Rates and Transit Times API</strong> ekli projenizin API Key, Secret Key ve Account Number bilgilerini giriniz.
                        </p>
                    </div>
                    <span
                        className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full border ${
                            mode === "production"
                                ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                                : "bg-amber-100 text-amber-800 border-amber-300"
                        }`}
                    >
                        {mode === "production" ? "PRODUCTION (CANLI)" : "SANDBOX (TEST)"}
                    </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">API Ortamı</label>
                        <select
                            value={mode}
                            onChange={(e) => setMode(e.target.value === "production" ? "production" : "sandbox")}
                            className="w-full p-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-semibold"
                        >
                            <option value="production">Production (Canlı - apis.fedex.com)</option>
                            <option value="sandbox">Sandbox (Test - apis-sandbox.fedex.com)</option>
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1">
                            <Hash className="w-3.5 h-3.5 text-slate-500" />
                            FedEx Hesap Numarası (Account Number) *
                        </label>
                        <input
                            type="text"
                            value={accountNumber}
                            onChange={(e) => setAccountNumber(e.target.value)}
                            placeholder="Örn: 740561073"
                            className="w-full p-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-mono"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">API Key (Client ID) *</label>
                        <input
                            type="text"
                            value={clientId}
                            onChange={(e) => setClientId(e.target.value)}
                            placeholder="l7xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                            className="w-full p-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-mono"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Secret Key (Client Secret) *</label>
                        <input
                            type="password"
                            value={clientSecret}
                            onChange={(e) => setClientSecret(e.target.value)}
                            placeholder="xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                            className="w-full p-2.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-mono"
                        />
                    </div>
                </div>

                <div className="flex justify-end">
                    <button
                        type="button"
                        onClick={handleTest}
                        disabled={isTesting || !clientId.trim() || !clientSecret.trim()}
                        className="px-4 py-2 bg-white hover:bg-purple-50 text-[#4D148C] border border-purple-300 rounded-lg text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
                    >
                        {isTesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                        {isTesting ? "Test Ediliyor..." : "Bağlantıyı Test Et"}
                    </button>
                </div>
            </div>

            {/* Turkey Origin Address */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2 border-b border-slate-200 pb-3">
                    <MapPin className="w-4 h-4 text-[#4D148C]" />
                    🇹🇷 Gönderici (Çıkış) Adresi — Türkiye / Antalya
                </h3>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Firma Adı *</label>
                        <input
                            type="text"
                            value={origin.company_name}
                            onChange={(e) => setOrigin({ ...origin, company_name: e.target.value })}
                            placeholder="Wallpapermarkt / DKM"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Yetkili Ad Soyad *</label>
                        <input
                            type="text"
                            value={origin.contact_name}
                            onChange={(e) => setOrigin({ ...origin, contact_name: e.target.value })}
                            placeholder="Mesut Sogutlu"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Telefon (+90...) *</label>
                        <input
                            type="text"
                            value={origin.contact_phone}
                            onChange={(e) => setOrigin({ ...origin, contact_phone: e.target.value })}
                            placeholder="+905321234567"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">E-posta</label>
                        <input
                            type="email"
                            value={origin.contact_email}
                            onChange={(e) => setOrigin({ ...origin, contact_email: e.target.value })}
                            placeholder="info@wallpapermarkt.com"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div className="md:col-span-2">
                        <label className="block text-xs font-bold text-slate-700 mb-1">Adres Satırı 1 (İngilizce karakter önerilir) *</label>
                        <input
                            type="text"
                            value={origin.line_1}
                            onChange={(e) => setOrigin({ ...origin, line_1: e.target.value })}
                            placeholder="Örn: Esentepe Mah. Milangaz Cad. No: 12"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div className="md:col-span-2">
                        <label className="block text-xs font-bold text-slate-700 mb-1">Adres Satırı 2 (Opsiyonel)</label>
                        <input
                            type="text"
                            value={origin.line_2 || ""}
                            onChange={(e) => setOrigin({ ...origin, line_2: e.target.value })}
                            placeholder="Kartal / Kat / Daire"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Şehir *</label>
                        <input
                            type="text"
                            value={origin.city}
                            onChange={(e) => setOrigin({ ...origin, city: e.target.value })}
                            placeholder="Antalya"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Posta Kodu *</label>
                        <input
                            type="text"
                            value={origin.postal_code}
                            onChange={(e) => setOrigin({ ...origin, postal_code: e.target.value })}
                            placeholder="07000"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Vergi No / VKN (Opsiyonel - İhracat için)</label>
                        <input
                            type="text"
                            value={origin.tax_id || ""}
                            onChange={(e) => setOrigin({ ...origin, tax_id: e.target.value })}
                            placeholder="Örn: 1234567890"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Ülke Kodu</label>
                        <input
                            type="text"
                            value="TR"
                            disabled
                            className="w-full p-2 text-sm border border-slate-200 rounded-lg text-slate-500 bg-slate-100 font-mono"
                        />
                    </div>
                </div>
            </div>

            {/* Default Package & Customs Settings */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2 border-b border-slate-200 pb-3">
                    <Package className="w-4 h-4 text-[#4D148C]" />
                    Varsayılan Paket ve Gümrük Bilgileri
                </h3>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Uzunluk (cm)</label>
                        <input
                            type="number"
                            min="1"
                            value={defaults.length_cm}
                            onChange={(e) => setDefaults({ ...defaults, length_cm: Math.round(Number(e.target.value) || 112) })}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Genişlik (cm)</label>
                        <input
                            type="number"
                            min="1"
                            value={defaults.width_cm}
                            onChange={(e) => setDefaults({ ...defaults, width_cm: Math.round(Number(e.target.value) || 9) })}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Yükseklik (cm)</label>
                        <input
                            type="number"
                            min="1"
                            value={defaults.height_cm}
                            onChange={(e) => setDefaults({ ...defaults, height_cm: Math.round(Number(e.target.value) || 9) })}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Ağırlık (kg)</label>
                        <input
                            type="number"
                            step="0.1"
                            min="0.1"
                            value={defaults.weight_kg}
                            onChange={(e) => setDefaults({ ...defaults, weight_kg: Number(e.target.value) || 1.5 })}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">HS Kodu (GTİP)</label>
                        <input
                            type="text"
                            value={defaults.hs_code}
                            onChange={(e) => setDefaults({ ...defaults, hs_code: e.target.value })}
                            placeholder="48142000"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Incoterms</label>
                        <select
                            value={defaults.incoterms}
                            onChange={(e) => setDefaults({ ...defaults, incoterms: e.target.value === "DDP" ? "DDP" : "DAP" })}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        >
                            <option value="DAP">DAP / DDU (Gümrük Alıcı Öder)</option>
                            <option value="DDP">DDP (Gümrük Gönderici Öder)</option>
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Teslim Şekli (Pickup)</label>
                        <select
                            value={defaults.pickup_type}
                            onChange={(e) =>
                                setDefaults({
                                    ...defaults,
                                    pickup_type: e.target.value as FedExDefaults["pickup_type"],
                                })
                            }
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        >
                            <option value="USE_SCHEDULED_PICKUP">Düzenli Alım (Scheduled Pickup)</option>
                            <option value="DROPOFF_AT_FEDEX_LOCATION">FedEx Şubesine Teslim (Dropoff)</option>
                            <option value="CONTACT_FEDEX_TO_SCHEDULE">Alım Planla (Contact FedEx)</option>
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Etiket Boyutu</label>
                        <select
                            value={defaults.label_stock}
                            onChange={(e) =>
                                setDefaults({
                                    ...defaults,
                                    label_stock: e.target.value === "PAPER_85X11_TOP_HALF_LABEL" ? "PAPER_85X11_TOP_HALF_LABEL" : "PAPER_4X6",
                                })
                            }
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        >
                            <option value="PAPER_4X6">4x6 inç (Termal Barkod PDF)</option>
                            <option value="PAPER_85X11_TOP_HALF_LABEL">A4 / Letter PDF</option>
                        </select>
                    </div>
                </div>

                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer pt-1">
                    <input
                        type="checkbox"
                        checked={defaults.etd_enabled}
                        onChange={(e) => setDefaults({ ...defaults, etd_enabled: e.target.checked })}
                        className="rounded border-slate-300 text-[#4D148C]"
                    />
                    Elektronik Ticari Fatura (ETD - Paperless Trade) otomatik gönder (FedEx hesabınızda ETD aktifse işaretleyin)
                </label>
            </div>

            <div className="flex justify-end">
                <button
                    type="submit"
                    disabled={isSaving}
                    className="bg-[#4D148C] text-white px-6 py-2.5 rounded-lg font-bold hover:bg-[#3b0f6c] transition-colors flex items-center gap-2 shadow-sm text-xs disabled:opacity-50"
                >
                    {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {isSaving ? "Kaydediliyor..." : "FedEx Ayarlarını Kaydet"}
                </button>
            </div>
        </form>
    )
}
