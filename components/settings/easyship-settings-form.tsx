"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Key, Save, Loader2, CheckCircle2, Globe, Package, MapPin, ShieldCheck } from "lucide-react"
import { toast } from "sonner"
import { saveEasyshipSettings, testEasyshipConnectionAction } from "@/app/actions"
import {
    DEFAULT_EASYSHIP_DEFAULTS,
    DEFAULT_EASYSHIP_ORIGINS,
    type EasyshipDefaults,
    type EasyshipOriginAddress,
} from "@/lib/easyship-types"

interface EasyshipSettingsFormProps {
    initialSettings: {
        easyship_api_token?: string
        easyship_origins_json?: string
        easyship_defaults_json?: string
    }
}

function parseOrigins(raw?: string): EasyshipOriginAddress[] {
    if (!raw) return DEFAULT_EASYSHIP_ORIGINS
    try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed
        }
    } catch {}
    return DEFAULT_EASYSHIP_ORIGINS
}

function parseDefaults(raw?: string): EasyshipDefaults {
    if (!raw) return DEFAULT_EASYSHIP_DEFAULTS
    try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === "object") {
            return { ...DEFAULT_EASYSHIP_DEFAULTS, ...parsed }
        }
    } catch {}
    return DEFAULT_EASYSHIP_DEFAULTS
}

export function EasyshipSettingsForm({ initialSettings }: EasyshipSettingsFormProps) {
    const router = useRouter()
    const [apiToken, setApiToken] = useState(initialSettings.easyship_api_token || "")
    const [origins, setOrigins] = useState<EasyshipOriginAddress[]>(() => parseOrigins(initialSettings.easyship_origins_json))
    const [defaults, setDefaults] = useState<EasyshipDefaults>(() => parseDefaults(initialSettings.easyship_defaults_json))
    const [activeOriginTab, setActiveOriginTab] = useState<string>("tr")
    const [isSaving, setIsSaving] = useState(false)
    const [isTesting, setIsTesting] = useState(false)

    const currentOrigin = origins.find((o) => o.id === activeOriginTab) || origins[0]

    const updateOriginField = (field: keyof EasyshipOriginAddress, value: any) => {
        setOrigins((prev) =>
            prev.map((o) => (o.id === currentOrigin.id ? { ...o, [field]: value } : o))
        )
    }

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault()
        setIsSaving(true)
        try {
            const res = await saveEasyshipSettings({
                apiToken,
                origins,
                defaults,
            })
            if (res.success) {
                toast.success(res.message)
                router.refresh()
            } else {
                toast.error(res.error || "Ayarlar kaydedilemedi.")
            }
        } catch (err: any) {
            toast.error("Hata: " + err.message)
        } finally {
            setIsSaving(false)
        }
    }

    const handleTest = async () => {
        if (!apiToken.trim()) {
            toast.error("Önce Easyship API Token giriniz.")
            return
        }
        setIsTesting(true)
        try {
            const res = await testEasyshipConnectionAction(apiToken.trim())
            if (res.success) {
                toast.success(res.message || "Easyship bağlantısı başarılı!")
            } else {
                toast.error(res.error || "Easyship bağlantısı başarısız.")
            }
        } catch (err: any) {
            toast.error("Bağlantı testi hatası: " + err.message)
        } finally {
            setIsTesting(false)
        }
    }

    const tokenEnvBadge = apiToken.trim()
        ? apiToken.trim().startsWith("sand_")
            ? { label: "SANDBOX (TEST)", cls: "bg-amber-100 text-amber-800 border-amber-300" }
            : { label: "PRODUCTION (CANLI)", cls: "bg-emerald-100 text-emerald-800 border-emerald-300" }
        : null

    return (
        <form onSubmit={handleSave} className="space-y-6">
            {/* API Token Card */}
            <div className="bg-sky-50/60 dark:bg-sky-950/20 border border-sky-200 dark:border-sky-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <label className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                            <Key className="w-4 h-4 text-sky-600" />
                            Easyship API Access Token (v2024-09)
                        </label>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                            Easyship Paneli &gt; <strong>Connect</strong> &gt; <strong>New Integration</strong> &gt; <strong>API</strong> bölümünden oluşturacağınız Sandbox (<code className="font-mono">sand_...</code>) veya Production (<code className="font-mono">prod_...</code>) token&apos;ı giriniz.
                        </p>
                    </div>
                    {tokenEnvBadge && (
                        <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border ${tokenEnvBadge.cls}`}>
                            {tokenEnvBadge.label}
                        </span>
                    )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                    <input
                        type="password"
                        value={apiToken}
                        onChange={(e) => setApiToken(e.target.value)}
                        placeholder="prod_xxxxxxxxxxxxxxxx veya sand_xxxxxxxxxxxxxxxx"
                        className="flex-1 p-2.5 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-sky-500 outline-none text-slate-900 bg-white font-mono"
                    />
                    <button
                        type="button"
                        onClick={handleTest}
                        disabled={isTesting || !apiToken.trim()}
                        className="px-4 py-2.5 bg-white hover:bg-sky-50 text-sky-700 border border-sky-300 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 shrink-0 shadow-xs"
                    >
                        {isTesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                        {isTesting ? "Test Ediliyor..." : "Bağlantıyı Test Et"}
                    </button>
                </div>
            </div>

            {/* Origin Addresses (TR + Optional US) */}
            <div className="bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                    <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-sky-600" />
                        Gönderici (Çıkış) Adresleri
                    </h3>
                    <div className="flex items-center gap-2">
                        {origins.map((orig) => (
                            <button
                                key={orig.id}
                                type="button"
                                onClick={() => setActiveOriginTab(orig.id)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                                    activeOriginTab === orig.id
                                        ? "bg-sky-600 text-white shadow-xs"
                                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                                }`}
                            >
                                <span>{orig.id === "tr" ? "🇹🇷" : "🇺🇸"}</span>
                                <span>{orig.label}</span>
                            </button>
                        ))}
                    </div>
                </div>

                {currentOrigin && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="md:col-span-2 flex items-center justify-between bg-slate-50 p-3 rounded-lg border border-slate-200">
                            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={currentOrigin.enabled}
                                    onChange={(e) => updateOriginField("enabled", e.target.checked)}
                                    className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                                />
                                Bu çıkış adresi Easyship modalında seçilebilir olsun
                            </label>
                            <label className="flex items-center gap-2 text-xs font-semibold text-sky-700 cursor-pointer">
                                <input
                                    type="radio"
                                    name="default_origin_id"
                                    checked={defaults.default_origin_id === currentOrigin.id}
                                    onChange={() => setDefaults((d) => ({ ...d, default_origin_id: currentOrigin.id }))}
                                />
                                Varsayılan Çıkış Adresi
                            </label>
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">Firma Adı</label>
                            <input
                                type="text"
                                value={currentOrigin.company_name}
                                onChange={(e) => updateOriginField("company_name", e.target.value)}
                                placeholder="Wallpapermarkt / DKM"
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">Yetkili Ad Soyad</label>
                            <input
                                type="text"
                                value={currentOrigin.contact_name}
                                onChange={(e) => updateOriginField("contact_name", e.target.value)}
                                placeholder="Mesut Sogutlu"
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">Telefon (Ülke Kodu ile)</label>
                            <input
                                type="text"
                                value={currentOrigin.contact_phone}
                                onChange={(e) => updateOriginField("contact_phone", e.target.value)}
                                placeholder={currentOrigin.id === "tr" ? "+905551234567" : "+12125551234"}
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">E-posta</label>
                            <input
                                type="email"
                                value={currentOrigin.contact_email}
                                onChange={(e) => updateOriginField("contact_email", e.target.value)}
                                placeholder="info@wallpapermarkt.com"
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div className="md:col-span-2">
                            <label className="block text-xs font-bold text-slate-700 mb-1">Adres Satırı 1 *</label>
                            <input
                                type="text"
                                value={currentOrigin.line_1}
                                onChange={(e) => updateOriginField("line_1", e.target.value)}
                                placeholder={currentOrigin.id === "tr" ? "Örn: Esentepe Mah. Milangaz Cad. No: 12" : "123 Warehouse St"}
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div className="md:col-span-2">
                            <label className="block text-xs font-bold text-slate-700 mb-1">Adres Satırı 2 (Opsiyonel)</label>
                            <input
                                type="text"
                                value={currentOrigin.line_2 || ""}
                                onChange={(e) => updateOriginField("line_2", e.target.value)}
                                placeholder="Kat / Daire / Blok"
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">Şehir *</label>
                            <input
                                type="text"
                                value={currentOrigin.city}
                                onChange={(e) => updateOriginField("city", e.target.value)}
                                placeholder={currentOrigin.id === "tr" ? "Istanbul" : "New York"}
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">İl / Eyalet (State)</label>
                            <input
                                type="text"
                                value={currentOrigin.state || ""}
                                onChange={(e) => updateOriginField("state", e.target.value)}
                                placeholder={currentOrigin.id === "tr" ? "Istanbul" : "NY"}
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">Posta Kodu *</label>
                            <input
                                type="text"
                                value={currentOrigin.postal_code}
                                onChange={(e) => updateOriginField("postal_code", e.target.value)}
                                placeholder={currentOrigin.id === "tr" ? "34870" : "10001"}
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                            />
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-700 mb-1">Ülke Kodu (ISO-2) *</label>
                            <input
                                type="text"
                                maxLength={2}
                                value={currentOrigin.country_alpha2}
                                onChange={(e) => updateOriginField("country_alpha2", e.target.value.toUpperCase())}
                                placeholder={currentOrigin.id === "tr" ? "TR" : "US"}
                                className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono uppercase"
                            />
                        </div>
                    </div>
                )}
            </div>

            {/* Default Parcel & Customs Settings */}
            <div className="bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2 border-b border-slate-200 pb-3">
                    <Package className="w-4 h-4 text-sky-600" />
                    Varsayılan Paket ve Gümrük Bilgileri
                </h3>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Uzunluk (cm)</label>
                        <input
                            type="number"
                            step="0.5"
                            min="1"
                            value={defaults.length_cm}
                            onChange={(e) => setDefaults((d) => ({ ...d, length_cm: Number(e.target.value) || 65 }))}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Genişlik (cm)</label>
                        <input
                            type="number"
                            step="0.5"
                            min="1"
                            value={defaults.width_cm}
                            onChange={(e) => setDefaults((d) => ({ ...d, width_cm: Number(e.target.value) || 12 }))}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Yükseklik (cm)</label>
                        <input
                            type="number"
                            step="0.5"
                            min="1"
                            value={defaults.height_cm}
                            onChange={(e) => setDefaults((d) => ({ ...d, height_cm: Number(e.target.value) || 12 }))}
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
                            onChange={(e) => setDefaults((d) => ({ ...d, weight_kg: Number(e.target.value) || 1.5 }))}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">HS Kodu (GTİP)</label>
                        <input
                            type="text"
                            value={defaults.hs_code}
                            onChange={(e) => setDefaults((d) => ({ ...d, hs_code: e.target.value }))}
                            placeholder="48142000"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Menşei Ülke (ISO-2)</label>
                        <input
                            type="text"
                            maxLength={2}
                            value={defaults.origin_country_alpha2}
                            onChange={(e) => setDefaults((d) => ({ ...d, origin_country_alpha2: e.target.value.toUpperCase() }))}
                            placeholder="TR"
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white font-mono uppercase"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Incoterms</label>
                        <select
                            value={defaults.incoterms}
                            onChange={(e) => setDefaults((d) => ({ ...d, incoterms: e.target.value === "DDP" ? "DDP" : "DDU" }))}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        >
                            <option value="DDU">DDU (Gümrük Alıcı Öder)</option>
                            <option value="DDP">DDP (Gümrük Gönderici Öder)</option>
                        </select>
                    </div>
                    <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Etiket Boyutu</label>
                        <select
                            value={defaults.label_size}
                            onChange={(e) => setDefaults((d) => ({ ...d, label_size: e.target.value === "A4" ? "A4" : "4x6" }))}
                            className="w-full p-2 text-sm border border-slate-300 rounded-lg text-slate-900 bg-white"
                        >
                            <option value="4x6">4x6 inç (Termal Barkod)</option>
                            <option value="A4">A4</option>
                        </select>
                    </div>
                </div>
            </div>

            <div className="flex justify-end">
                <button
                    type="submit"
                    disabled={isSaving}
                    className="bg-sky-600 text-white px-6 py-2.5 rounded-lg font-bold hover:bg-sky-700 transition-colors flex items-center gap-2 shadow-sm text-xs disabled:opacity-50"
                >
                    {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {isSaving ? "Kaydediliyor..." : "Easyship Ayarlarını Kaydet"}
                </button>
            </div>
        </form>
    )
}
