import { useState, useEffect, useMemo } from "react"

import { Order } from "../data/mock-orders"
import Image from "next/image"
import { Calendar, Package, AlertCircle, User, Truck, Clock, AlertTriangle, Scissors, ExternalLink, ScrollText, Droplet, Printer } from "lucide-react"
import { getColorClasses } from "@/lib/colors"

// Wayfair ölçüleri genelde inç olarak gelir; açıkça inç olarak belirt
export function formatDimensions(dimensions: string | null | undefined, source?: string | null, barcode?: string | null): string {
    const dim = (dimensions || "").trim()
    if (!dim || dim === '-') return dim
    const isWayfair = (source || "").toLowerCase() === 'wayfair' || (barcode || "").toUpperCase().startsWith('WF-')
    if (isWayfair) {
        const hasUnit = dim.includes('"') || /(cm|mm|m²|m2|\bm\b|in|inch|inches|inç|ft)/i.test(dim)
        if (!hasUnit) {
            return `${dim} inç`
        }
        if (/\b(in|inch|inches)\b/i.test(dim) && !dim.includes('inç')) {
            return dim.replace(/\b(in|inch|inches)\b/gi, 'inç')
        }
    }
    return dim
}

function getPersonnelColorClass(name: string): string {
    const cleanName = (name || "Sistem").trim().toLocaleUpperCase('tr-TR');
    
    const staffColors: Record<string, string> = {
        'YEŞİM': 'bg-pink-600 dark:bg-pink-500',
        'YASEMİN': 'bg-teal-600 dark:bg-teal-500',
        'DOGUKAN': 'bg-violet-600 dark:bg-violet-500',
        'DOĞUKAN': 'bg-violet-600 dark:bg-violet-500',
        'MESUT': 'bg-indigo-600 dark:bg-indigo-500',
        'SİSTEM': 'bg-slate-600 dark:bg-slate-500',
        'SYSTEM': 'bg-slate-600 dark:bg-slate-500',
        'AHMET': 'bg-emerald-600 dark:bg-emerald-500',
        'MEHMET': 'bg-amber-600 dark:bg-amber-500',
    };
    
    const firstWord = cleanName.split(' ')[0];
    if (staffColors[firstWord]) {
        return staffColors[firstWord];
    }
    
    // Fallback: simple deterministic hash based on name characters
    const colors = [
        'bg-purple-600 dark:bg-purple-500',
        'bg-emerald-600 dark:bg-emerald-500',
        'bg-amber-600 dark:bg-amber-500',
        'bg-rose-600 dark:bg-rose-500',
        'bg-indigo-600 dark:bg-indigo-500',
        'bg-teal-600 dark:bg-teal-500',
        'bg-fuchsia-600 dark:bg-fuchsia-500',
        'bg-violet-600 dark:bg-violet-500'
    ];
    let hash = 0;
    for (let i = 0; i < firstWord.length; i++) {
        hash = firstWord.charCodeAt(i) + ((hash << 5) - hash);
    }
    const index = Math.abs(hash) % colors.length;
    return colors[index];
}

function MaterialHeroBanner({ item, totalItems }: { item?: any; totalItems: number }) {
    if (!item) {
        return (
            <div className="w-full h-full bg-slate-900 flex items-center justify-center text-slate-400">
                <Package className="w-10 h-10" />
            </div>
        )
    }

    const name = (item.name || "").trim()
    const material = (item.material || "").trim()
    const sku = (item.sku || "").toUpperCase()
    const matLower = material.toLowerCase()

    const isHp = matLower.includes('hp') || sku.includes('HP')
    const isEpson = matLower.includes('epson') || sku.includes('EPSON')
    const isPaper = !isHp && !isEpson && (matLower.includes('kağıt') || matLower.includes('kagit') || sku.includes('PAPER') || sku.includes('KGT') || sku.includes('NW') || sku.includes('TEX'))

    const lowerName = name.toLowerCase()
    let colorHex: string | undefined
    if (lowerName.includes('light cyan')) colorHex = '#7DD3FC'
    else if (lowerName.includes('light macenta') || lowerName.includes('light magenta')) colorHex = '#F472B6'
    else if (lowerName.includes('cyan')) colorHex = '#00AEEF'
    else if (lowerName.includes('magenta') || lowerName.includes('macenta')) colorHex = '#EC008C'
    else if (lowerName.includes('yellow')) colorHex = '#FACC15'
    else if (lowerName.includes('light black')) colorHex = '#64748B'
    else if (lowerName.includes('black')) colorHex = '#18181B'
    else if (lowerName.includes('orange')) colorHex = '#EA580C'
    else if (lowerName.includes('red')) colorHex = '#DC2626'
    else if (lowerName.includes('optimizer')) colorHex = '#94A3B8'
    else if (lowerName.includes('overcoat')) colorHex = '#CBD5E1'
    else if (lowerName.includes('cleaning')) colorHex = '#06B6D4'
    else if (lowerName.includes('temizlik kiti') || lowerName.includes('kiti')) colorHex = '#0D9488'
    else if (lowerName.includes('stick')) colorHex = '#8B5CF6'
    else if (lowerName.includes('universal') || lowerName.includes('kafa')) colorHex = '#6366F1'
    else if (lowerName.includes('maintenance')) colorHex = '#64748B'
    else if (lowerName.includes('collection')) colorHex = '#475569'

    const accentColor = colorHex || (isPaper ? '#38BDF8' : isHp ? '#EC4899' : '#F97316')
    const categoryTitle = isPaper ? 'Kağıt' : isHp ? 'HP Makina Boyası' : isEpson ? 'Epson Makina Boyası' : 'Malzeme'

    return (
        <div className="w-full h-full relative overflow-hidden bg-slate-950 flex flex-col items-center justify-center p-4 select-none group/hero">
            {/* Ambient Background Glow */}
            <div 
                className="absolute inset-0 opacity-30 blur-2xl pointer-events-none transition-opacity duration-500 group-hover/hero:opacity-45"
                style={{
                    background: `radial-gradient(circle at 50% 50%, ${accentColor} 0%, transparent 70%)`
                }}
            />

            {/* Subtle Grid Lines */}
            <div className="absolute inset-0 bg-[linear-gradient(to_right,#ffffff05_1px,transparent_1px),linear-gradient(to_bottom,#ffffff05_1px,transparent_1px)] bg-[size:16px_16px] pointer-events-none" />

            {/* Top Right: Category Pill */}
            <div className="absolute top-2.5 right-2.5 z-20">
                <span 
                    className="text-[10px] font-black tracking-wider uppercase px-2.5 py-0.5 rounded-full border shadow-md flex items-center gap-1 backdrop-blur-md"
                    style={{
                        backgroundColor: `${accentColor}25`,
                        borderColor: `${accentColor}70`,
                        color: accentColor === '#18181B' ? '#E2E8F0' : accentColor
                    }}
                >
                    {isPaper ? '📜' : isHp ? '🎨' : '🖨️'} {categoryTitle}
                </span>
            </div>

            {/* Center Content: Icon + Title */}
            <div className="relative z-10 flex flex-col items-center text-center max-w-[90%]">
                <div 
                    className="w-14 h-14 rounded-2xl flex items-center justify-center shadow-xl mb-2 transition-transform duration-300 group-hover:scale-110"
                    style={{
                        backgroundColor: `${accentColor}25`,
                        border: `2px solid ${accentColor}`,
                        boxShadow: `0 8px 24px ${accentColor}40`
                    }}
                >
                    {isPaper ? (
                        <ScrollText className="w-7 h-7 text-blue-400 drop-shadow" />
                    ) : isEpson ? (
                        <Printer className="w-7 h-7 text-white drop-shadow" />
                    ) : (
                        <Droplet className="w-7 h-7 text-white drop-shadow" />
                    )}
                </div>

                <h3 className="text-base font-extrabold text-white tracking-tight drop-shadow truncate max-w-full">
                    {name}
                </h3>

                {item.dimensions && item.dimensions !== '-' && (
                    <span className="mt-1 text-[11px] font-bold text-slate-200 bg-white/10 px-2 py-0.5 rounded-md border border-white/20">
                        {item.dimensions === 'SAMPLE' ? '✨ Numune' : item.dimensions === 'ROLL' ? '📜 Rulo' : `En: ${item.dimensions}`}
                    </span>
                )}
            </div>

            {/* Bottom Right Multiple Items Indicator */}
            {totalItems > 1 && (
                <div className="absolute bottom-2 right-2 z-20 bg-slate-900/90 text-amber-300 border border-amber-500/40 text-[10px] font-bold px-2 py-0.5 rounded-full backdrop-blur-md shadow-md flex items-center gap-1">
                    <span>+{totalItems - 1} malzeme daha</span>
                </div>
            )}
        </div>
    )
}

interface OrderCardProps {
    order: Order
    onClick: () => void
    onPrefetch?: () => void // New callback for hover pre-fetching
    tags: { id: string; name: string; color: string | null }[]
    // New Props for Bulk Selection
    selected?: boolean
    onSelect?: (selected: boolean) => void
    selectionMode?: boolean
    // DEMO MODE Otomatik Taslak entegrasyonu
    isDemoMode?: boolean
    demoDraft?: any
    onDemoAction?: (order: Order, tab: "preview" | "edit" | "detail" | "ppi" | "server" | "whatsapp" | "print", autoGenerate?: boolean) => void
}

export function OrderCard({ order, onClick, onPrefetch, tags, selected = false, onSelect, selectionMode = false, isDemoMode = false, demoDraft, onDemoAction }: OrderCardProps) {
    // We use the first item's image as the main visual
    const rawImage = order.items[0]?.image_src?.split('|')[0]
    const [imgError, setImgError] = useState(false)
    const mainImage = useMemo(() => {
        if (!rawImage || rawImage.startsWith('blob:')) return null
        const driveMatch = rawImage.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([a-zA-Z0-9_-]+)/)
        if (driveMatch && driveMatch[1]) {
            return `https://lh3.googleusercontent.com/d/${driveMatch[1]}`
        }
        if (rawImage.includes('dropbox.com') && rawImage.includes('dl=0')) {
            return rawImage.replace('dl=0', 'raw=1')
        }
        return rawImage
    }, [rawImage])

    // Check for "Stale" printing orders (User Request: 2 days in "BASKI")
    // Use state to avoid hydration mismatch (server time vs client time)
    const [isStuck, setIsStuck] = useState(false)
    const [daysSinceUpdate, setDaysSinceUpdate] = useState(0)

    const isPaymentFailed = order.labels.includes('Ödeme Başarısız')
    const isPaymentPending = order.labels.some(l => l.toLocaleLowerCase('tr-TR') === 'ödeme bekleniyor')
    const normalizedPaymentMethod = (order.paymentMethod || '').toLowerCase()
    const isMoneyOrder =
        normalizedPaymentMethod.includes('money_order') ||
        normalizedPaymentMethod.includes('money order') ||
        normalizedPaymentMethod.includes('bank_deposit') ||
        normalizedPaymentMethod.includes('bank deposit')
    const isBankTransfer =
        isMoneyOrder ||
        normalizedPaymentMethod.includes('havale') ||
        normalizedPaymentMethod.includes('eft')
    const isCancelled = order.labels.includes('İPTAL EDİLDİ') || order.labels.includes('İptal Edildi')
    const isDeleted = order.labels.includes('SİLİNDİ') || order.labels.includes('Silindi')
    const isMaterialOrder = order.source === 'malzeme' || order.labels.includes('Malzeme') || (order.items && order.items.length > 0 && !!order.items[0]?.sku?.startsWith('MLZ'))
    const isProofRequest = order.labels.includes('TASLAK TALEBİ VAR') || 
                           (order.barcode && order.barcode.startsWith('PM-DRAFT-')) ||
                           (order.externalId && order.externalId.startsWith('pm_proof_'))

    useEffect(() => {
        const isPrintingStatus = ['processing', 'baski', 'printing', 'printed'].includes(order.status.toLowerCase()) || order.status.toLowerCase().includes('print')
        const diff = (new Date().getTime() - new Date(order.updatedAt).getTime()) / (1000 * 3600 * 24)
        setDaysSinceUpdate(diff)
        setIsStuck(isPrintingStatus && diff > 2)
    }, [order.status, order.updatedAt])

    return (
        <div
            onClick={onClick}
            onMouseEnter={() => onPrefetch?.()}
            className={`bg-white dark:bg-slate-900 rounded-xl shadow-sm cursor-pointer hover:shadow-md transition-all relative group overflow-hidden border-2 ${selected ? 'border-blue-600 ring-2 ring-blue-300 transform scale-[1.02]' :
                isProofRequest ? 'border-amber-500 bg-amber-50/15 dark:bg-amber-950/20 shadow-md ring-1 ring-amber-400' :
                isPaymentFailed ? 'border-red-600 bg-red-50 dark:bg-red-900/20' :
                    isCancelled ? 'border-rose-500 bg-rose-50/10 dark:bg-rose-950/20' :
                        isDeleted ? 'border-slate-500 bg-slate-50/10 dark:bg-slate-950/20' :
                            isPaymentPending ? 'border-red-500 ring-1 ring-red-400/70 bg-red-50/20 dark:bg-red-950/25 shadow-md' :
                                order.hasNotification ? 'border-blue-500 bg-blue-50/30 dark:bg-blue-900/20' :
                                    isStuck ? 'border-amber-400 bg-amber-50/30' : 'border-slate-200 dark:border-slate-800'
                }`}
        >
            {/* SELECTION CHECKBOX (Visible on hover or if selected or if selectionMode is active) */}
            <div
                className={`absolute top-3 left-3 z-50 transition-all duration-200 ${selected || selectionMode ? 'opacity-100 scale-100' : 'opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100'}`}
                onClick={(e) => {
                    e.stopPropagation()
                    if (onSelect) onSelect(!selected)
                }}
            >
                <div className={`w-6 h-6 rounded-md border-2 flex items-center justify-center shadow-lg transition-colors ${selected ? 'bg-blue-600 border-blue-600' : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-600 hover:border-blue-500'}`}>
                    {selected && <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
                </div>
            </div>

            {/* Notification Pulse Overlay */}
            {order.hasNotification && (
                <div className="absolute inset-0 bg-blue-500/5 animate-pulse z-0 pointer-events-none" />
            )}

            {/* 1. VISUAL HERO SECTION */}
            <div className="aspect-video relative bg-slate-100 dark:bg-slate-900 border-b dark:border-slate-800 z-10">
                {isMaterialOrder ? (
                    <MaterialHeroBanner item={order.items[0]} totalItems={order.items.length} />
                ) : (mainImage && !imgError) ? (
                    <Image
                        src={mainImage}
                        alt="Sipariş Görseli"
                        fill
                        unoptimized
                        onError={() => setImgError(true)}
                        className={`object-cover group-hover:scale-105 transition-transform duration-500 ${(isPaymentFailed || isCancelled || isDeleted) ? 'grayscale' : ''}`}
                    />
                ) : (
                    <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-1.5 p-4 text-center">
                        <Package className="w-8 h-8 opacity-40" />
                        <span className="text-[11px] font-medium text-slate-400">Görsel Yok</span>
                    </div>
                )}

                {/* Payment Failed Badge (Highest Priority) */}
                {isPaymentFailed && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 z-30">
                        <div className="bg-red-600 text-white font-bold px-3 py-1.5 rounded-lg shadow-2xl flex items-center gap-2 transform -rotate-6 border-2 border-white">
                            <AlertTriangle className="w-5 h-5 text-white" />
                            ÖDEME BAŞARISIZ
                        </div>
                    </div>
                )}

                {/* Cancelled Badge */}
                {isCancelled && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 z-30">
                        <div className="bg-rose-600 text-white font-bold px-3 py-1.5 rounded-lg shadow-2xl flex items-center gap-2 transform -rotate-6 border-2 border-white">
                            <AlertTriangle className="w-5 h-5 text-white" />
                            İPTAL EDİLDİ
                        </div>
                    </div>
                )}

                {/* Deleted Badge */}
                {isDeleted && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 z-30">
                        <div className="bg-slate-700 text-white font-bold px-3 py-1.5 rounded-lg shadow-2xl flex items-center gap-2 transform -rotate-6 border-2 border-white">
                            <AlertTriangle className="w-5 h-5 text-white" />
                            SİLİNDİ
                        </div>
                    </div>
                )}

                {/* Badges Container */}
                <div className={`absolute top-2 right-2 flex flex-col gap-1 z-20 items-start transition-all duration-200 ${selected || selectionMode ? 'left-11' : 'left-2 group-hover:left-11'}`}>
                    {/* Proof Request Alert Badge (TASLAK TALEBİ VAR) */}
                    {isProofRequest && !isPaymentFailed && !isCancelled && !isDeleted && (
                        <div className="bg-amber-600 border border-amber-300 text-white text-[10px] font-black px-2 py-1 rounded-md shadow-xl flex items-center gap-1.5 uppercase tracking-wide animate-pulse">
                            <span className="text-xs">📋</span>
                            <span>TASLAK TALEBİ VAR</span>
                        </div>
                    )}

                    {/* Payment Pending Alert Badge (Havale/EFT / Money Order / Ödeme Bekleniyor) */}
                    {isPaymentPending && !isPaymentFailed && !isCancelled && !isDeleted && (
                        <div className="bg-red-600 border border-red-300 text-white text-[10px] font-black px-2 py-1 rounded-md shadow-xl flex items-center gap-1 uppercase tracking-wide animate-pulse max-w-full">
                            <span>⚠️</span>
                            <span>{isBankTransfer ? 'HAVALE / EFT • ÖDEME BEKLİYOR' : 'ÖDEME BEKLENİYOR'}</span>
                        </div>
                    )}

                    {/* Notification Badge */}
                    {order.hasNotification && !isPaymentFailed && !isCancelled && !isDeleted && (() => {
                        let badgeText = order.status === 'pending' || order.status.toLowerCase().includes('yeni') ? 'YENİ SİPARİŞ' : 'YENİ GÜNCELLEME';
                        let bgColorClass = 'bg-blue-600'; // Default Blue
                        let badgeEmoji = '🔔';

                        if (order.comments && order.comments.length > 0) {
                            const latest = [...order.comments].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())[0];
                            const commentTime = new Date(latest.timestamp).getTime();
                            const orderUpdateTime = new Date(order.updatedAt).getTime();

                            // If the comment was added around the same time as the latest update (within 30 seconds)
                            if (Math.abs(orderUpdateTime - commentTime) < 30000) {
                                const typeLabel = latest.type === 'note' ? 'NOT' : 'MESAJ';
                                const authorName = (latest.author || "Sistem").split(' ')[0].toLocaleUpperCase('tr-TR');
                                badgeText = `YENİ ${typeLabel}: ${authorName}`;
                                badgeEmoji = latest.type === 'note' ? '📝' : '💬';
                                bgColorClass = getPersonnelColorClass(latest.author);
                            }
                        }

                        return (
                            <div className={`${bgColorClass} text-white justify-self-start text-[10px] font-bold px-2 py-1 rounded-full shadow-lg animate-bounce flex items-center gap-1`}>
                                <span>{badgeEmoji}</span>
                                <span>{badgeText}</span>
                            </div>
                        );
                    })()}

                    {/* Stale Warning Badge */}
                    {isStuck && !isPaymentFailed && (
                        <div className="bg-amber-500 text-white text-[10px] font-bold px-2 py-1 rounded-full shadow-lg flex items-center gap-1 animate-pulse">
                            <Clock className="w-3 h-3" />
                            <span>{Math.floor(daysSinceUpdate)} GÜNDÜR BEKLİYOR</span>
                        </div>
                    )}

                    {/* Warehouse Stock Match Badge (High Priority Alert) */}
                    {order.warehouseStockMatch && !isPaymentFailed && !isCancelled && !isDeleted && (
                        <div className={`text-white text-[10px] font-black px-2.5 py-1 rounded-full shadow-xl flex items-center gap-1.5 animate-bounce ${
                            order.warehouseStockMatch.matchType === "close_smaller"
                                ? "bg-amber-600 border border-amber-300"
                                : "bg-emerald-600 border border-emerald-300"
                        }`}>
                            <span>{order.warehouseStockMatch.matchType === "close_smaller" ? "✂️" : "📦"}</span>
                            <span>
                                {order.warehouseStockMatch.matchType === "close_smaller"
                                    ? `DEPODA KESİLEBİLİR STOK! (${order.warehouseStockMatch.source?.toUpperCase()} İADESİ)`
                                    : `DEPODA STOK! (${order.warehouseStockMatch.source?.toUpperCase()} İADESİ)`}
                            </span>
                        </div>
                    )}
                </div>

                {/* Visual Status Indicator for Shipped Orders using Tracking Number */}
                {order.status === 'shipped' && (
                    <div className="absolute top-2 right-2 bg-green-500 text-white p-1 rounded-full shadow-lg z-10">
                        <Truck className="w-4 h-4" />
                    </div>
                )}

                {/* Cropped Image Link Pill on Hero */}
                {order.items && order.items[0]?.croppedImage && (
                    <a
                        href={order.items[0].croppedImage}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="absolute bottom-2 left-2 z-20 bg-emerald-600/95 hover:bg-emerald-700 text-white text-[11px] font-bold px-2.5 py-1 rounded-md shadow-lg backdrop-blur-xs flex items-center gap-1.5 transition-all hover:scale-105 border border-emerald-400/50"
                        title="Müşterinin kırptığı görseli yeni sekmede aç"
                    >
                        <Scissors className="w-3.5 h-3.5" />
                        <span>Kırpma Linki</span>
                        <ExternalLink className="w-3 h-3 opacity-80" />
                    </a>
                )}

                {/* Overlay Badge for Item Count if multiple (only for standard orders, material orders show inside banner) */}
                {!isMaterialOrder && order.items.length > 1 && (
                    <div className="absolute bottom-2 right-2 bg-black/70 text-white text-xs px-2 py-1 rounded-full backdrop-blur-sm">
                        +{order.items.length - 1} ürün daha
                    </div>
                )}
            </div>

            {/* 2. ORDER DETAILS */}
            <div className="p-3 space-y-2.5 min-w-0">
                <div className="space-y-1.5 min-w-0">
                    {/* Top Row: Order ID / Barcode / Source + Price (never clipped) */}
                    <div className="flex items-start justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
                            {order.barcode && order.barcode.trim() && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 flex items-center gap-1 max-w-full truncate">
                                    {order.barcode}
                                </span>
                            )}
                            <h3 className="font-bold text-slate-900 dark:text-slate-100 shrink-0">
                                {isProofRequest
                                    ? `#${order.externalId ? order.externalId.replace('pm_proof_', 'TASLAK-') : order.id}`
                                    : ((order.source === 'woo' || order.source === 'wayfair' || order.source === 'shopify' || order.source === 'shopify_2' || order.source === 'ozon' || order.source === 'faire') && order.externalId ? `#${order.externalId}` : (order.id > 0 ? `#${order.id}` : null))}
                            </h3>
                            {isProofRequest && (
                                <span className="bg-amber-500 text-white text-[10px] font-extrabold px-1.5 py-0.5 rounded shadow-sm whitespace-nowrap">
                                    TASLAK TALEBİ
                                </span>
                            )}
                            {(order.source === 'shopify' || order.source === 'shopify_2') && (
                                <div className="flex items-center gap-1 flex-wrap">
                                    <span className={`text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap ${order.source === 'shopify_2' ? 'bg-[#5c6ac4]' : 'bg-[#008060]'}`}>
                                        {order.source === 'shopify_2' ? 'SHOPIFY 2' : 'SHOPIFY'}
                                    </span>
                                    {order.externalId && (
                                        <span className="text-[10px] text-slate-400 font-mono">({order.id})</span>
                                    )}
                                </div>
                            )}
                            {order.source === 'etsy' && (
                                <span className="bg-[#F1641E] text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap">
                                    <span className="font-serif italic lowercase font-extrabold translate-y-[1px]">E</span>
                                    ETSY
                                </span>
                            )}
                            {order.source === 'wayfair' && (
                                <span className="bg-purple-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap">
                                    WAYFAIR
                                </span>
                            )}
                            {order.source === 'ozon' && (
                                <span className="bg-[#005BFF] text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap">
                                    OZON
                                </span>
                            )}
                            {order.source === 'faire' && (
                                <span className="bg-[#2B4736] text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap">
                                    FAIRE
                                </span>
                            )}
                            {order.source === 'malzeme' && (
                                <span className="bg-amber-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap">
                                    MALZEME
                                </span>
                            )}
                            {(order.source === 'woo' || (!order.source && order.barcode?.startsWith('WC-'))) && (
                                <div className="flex items-center gap-1 flex-wrap">
                                    <span className="bg-[#96588A] text-white text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-1 shadow-sm whitespace-nowrap">
                                        WOO
                                    </span>
                                    {order.source === 'woo' && order.externalId && (
                                        <span className="text-[10px] text-slate-400 font-mono">({order.id})</span>
                                    )}
                                </div>
                            )}
                        </div>
                        <div className="shrink-0">
                            {isProofRequest ? (
                                <span className="text-[11px] font-black px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 dark:bg-amber-900/60 dark:text-amber-200 border border-amber-300 shadow-sm flex items-center gap-1 whitespace-nowrap">
                                    <span>SİPARİŞ DEĞİL</span>
                                </span>
                            ) : (
                                <span className={`inline-block text-sm font-semibold px-2 py-0.5 rounded-md whitespace-nowrap ${
                                    isPaymentFailed
                                        ? 'text-red-700 bg-red-100 line-through'
                                        : isPaymentPending
                                            ? 'text-red-700 bg-red-100 border border-red-300 font-bold'
                                            : 'text-green-600 bg-green-50'
                                }`}>
                                    {order.source === 'PrintMarkt' || order.source === 'wayfair' || (order.source?.startsWith('shopify') && order.total.includes('$'))
                                        ? `$${order.total.replace('$', '').replace('USD', '').trim()}`
                                        : (order.source?.startsWith('shopify') && order.total.includes('€'))
                                        ? `€${order.total.replace('€', '').replace('EUR', '').trim()}`
                                        : `${order.total.replace('₺', '').replace('TL', '').replace('$', '').replace('USD', '').replace('€', '').replace('EUR', '').trim()} ₺`}
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Customer / Dealer Name (full card width so long names fit cleanly) */}
                    <div className="text-sm text-slate-600 dark:text-slate-400 font-medium flex flex-col leading-snug min-w-0">
                        {order.customer.split('\n').map((line, i, arr) => (
                            <span key={i} className={`break-words [overflow-wrap:anywhere] ${
                                arr.length > 1 && i === 0 
                                    ? "font-bold text-red-800 dark:text-red-400 text-[15px] leading-tight" 
                                    : arr.length > 1 && i > 0 
                                        ? "text-[11px] text-slate-500 dark:text-slate-400 uppercase mt-0.5" 
                                        : ""
                            }`}>
                                {line}
                            </span>
                        ))}
                    </div>

                    {/* Payment & Source Badges (full width wrap so CREDIT CARD / PRINTMARKT never clip) */}
                    {(order.source === 'PrintMarkt' || order.paymentMethod) && (
                        <div className="flex flex-wrap items-center gap-1">
                            {order.source === 'PrintMarkt' && (
                                <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded border text-blue-700 bg-blue-100 border-blue-200 shadow-sm whitespace-nowrap">
                                    PRINTMARKT
                                </span>
                            )}
                            {order.paymentMethod && (
                                <span className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded border shadow-sm whitespace-nowrap max-w-full ${
                                    isBankTransfer
                                        ? isPaymentPending
                                            ? 'bg-red-600 text-white border-red-400 font-extrabold'
                                            : 'text-amber-900 bg-amber-100 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-700'
                                        : (order.paymentMethod.toUpperCase() === 'ON_ACCOUNT' || order.paymentMethod.toUpperCase() === 'PRINTMARKT' || order.paymentMethod.toUpperCase() === 'CARI')
                                            ? 'text-emerald-700 bg-emerald-100 border-emerald-200'
                                            : 'text-slate-600 bg-slate-100 border-slate-200'
                                }`}>
                                    {(order.paymentMethod.toUpperCase() === 'ON_ACCOUNT' || order.paymentMethod.toUpperCase() === 'PRINTMARKT') 
                                        ? 'CARI' 
                                        : isMoneyOrder
                                            ? '🏦 HAVALE / EFT (MONEY ORDER)'
                                            : isBankTransfer
                                                ? `🏦 ${order.paymentMethod.replace(/_/g, ' ')}`
                                                : order.paymentMethod.replace(/_/g, ' ')}
                                </span>
                            )}
                        </div>
                    )}
                </div>

                {/* LABELS ROW */}
                {order.labels.length > 0 && (
                <div className="flex flex-wrap gap-1 min-w-0">
                    {order.labels.map(labelName => {
                        let displayLabel = labelName;
                        if (displayLabel.toUpperCase().includes('SHIPENTEGRA')) {
                            displayLabel = 'SHIPENTEGRA';
                        } else if (displayLabel.includes(':')) {
                            const prefix = displayLabel.split(':')[0].trim();
                            if (prefix) displayLabel = prefix.toUpperCase();
                        }

                        const isPendingPaymentLabel = displayLabel.toLocaleLowerCase('tr-TR') === 'ödeme bekleniyor'
                        const tagDef = tags.find(t => t.name === labelName || t.name === displayLabel)
                        const colors = displayLabel === 'TASLAK TALEBİ VAR'
                            ? { bg: 'bg-amber-500 shadow-sm', text: 'text-white font-extrabold', border: 'border-amber-600' }
                            : isPendingPaymentLabel
                            ? { bg: 'bg-red-600 shadow-sm animate-pulse', text: 'text-white font-extrabold', border: 'border-red-400' }
                            : displayLabel === 'Hazır Taslak'
                            ? { bg: 'bg-emerald-100 dark:bg-emerald-950/60', text: 'text-emerald-800 dark:text-emerald-300 font-bold', border: 'border-emerald-300 dark:border-emerald-700' }
                            : displayLabel === 'Taslak Bekliyor'
                            ? { bg: 'bg-orange-100 dark:bg-orange-950/60', text: 'text-orange-800 dark:text-orange-300 font-bold', border: 'border-orange-300 dark:border-orange-700' }
                            : displayLabel === 'Malzeme'
                            ? { bg: 'bg-amber-100 dark:bg-amber-950/60', text: 'text-amber-800 dark:text-amber-300', border: 'border-amber-300 dark:border-amber-700' }
                            : (displayLabel === 'Numune' || displayLabel === 'Örnek')
                            ? { bg: 'bg-purple-100 dark:bg-purple-950/60', text: 'text-purple-800 dark:text-purple-300', border: 'border-purple-300 dark:border-purple-700' }
                            : (displayLabel === 'Rulo')
                            ? { bg: 'bg-emerald-100 dark:bg-emerald-950/60', text: 'text-emerald-800 dark:text-emerald-300 font-bold', border: 'border-emerald-300 dark:border-emerald-700' }
                            : (displayLabel === 'SHIPENTEGRA')
                            ? { bg: 'bg-blue-50 dark:bg-blue-950/60', text: 'text-blue-700 dark:text-blue-300', border: 'border-blue-300 dark:border-blue-700' }
                            : getColorClasses(tagDef?.color)

                        return (
                            <span
                                key={labelName}
                                className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded-sm border max-w-full break-words leading-tight ${colors.bg} ${colors.text} ${colors.border}`}
                            >
                                {isPendingPaymentLabel ? `⚠️ ${displayLabel}` : displayLabel}
                            </span>
                        )
                    })}
                </div>
                )}

                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-col gap-2 min-w-0">
                    {/* Product Name */}
                    <div className="flex flex-col gap-1 min-w-0">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-200 line-clamp-2 break-words leading-snug">
                            {order.items && order.items.length > 0 ? order.items[0].name : "Ürün detayı yok"}
                        </p>
                        <div className="flex flex-wrap gap-1.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
                            {order.items && order.items.length > 0 && order.items[0].sku && (() => {
                                let displaySku = order.items[0].sku;
                                if (order.items[0].sampleData && (displaySku.startsWith('NU-') || displaySku.startsWith('nu-'))) {
                                    const parts = order.items[0].sampleData.split(' - ');
                                    const actualSku = parts[0]?.trim();
                                    if (actualSku && actualSku.length < 15) {
                                        displaySku = `${displaySku} (${actualSku})`;
                                    }
                                }
                                return (
                                    <span className="bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded text-slate-800 dark:text-slate-200 text-xs font-bold border border-slate-200 dark:border-slate-700 max-w-full break-words">
                                        Kod: {displaySku}
                                    </span>
                                );
                            })()}
                            {order.items && order.items.length > 0 && order.items[0].dimensions && order.items[0].dimensions !== '-' && (
                                <span className={order.items[0].dimensions === 'SAMPLE' ? "bg-pink-50 dark:bg-pink-900/30 px-2 py-1 rounded text-pink-700 dark:text-pink-400 font-bold border border-pink-100 dark:border-pink-800 animate-pulse flex flex-wrap items-center gap-1 text-xs max-w-full" : "bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded text-slate-800 dark:text-slate-200 font-bold border border-slate-200 dark:border-slate-700 flex flex-wrap items-center gap-1 text-xs max-w-full"}>
                                    <span className="break-words">{order.items[0].dimensions === 'SAMPLE' ? '✨ SAMPLE' : `📏 ${formatDimensions(order.items[0].dimensions, order.source, order.barcode)}`}</span>
                                    {/* Auto M2 Calculation */}
                                    {(() => {
                                        const dimStr = order.items[0].dimensions!;
                                        if (/m²|m2/i.test(dimStr)) return null;

                                        // Try to parse dimensions (supports decimals and spaces like "195x96.5")
                                        const match = dimStr.match(/(\d+(?:\.\d+)?)\s*[^0-9]*?\s*[x*]\s*[^0-9]*?\s*(\d+(?:\.\d+)?)/)
                                        if (match) {
                                            const w = parseFloat(match[1])
                                            const h = parseFloat(match[2])
                                            
                                            // Detect if it is in inches
                                            const isInch = (order.source || '').toLowerCase() === 'wayfair' || 
                                                           (order.barcode && order.barcode.toUpperCase().startsWith('WF-')) ||
                                                           dimStr.includes('"') || 
                                                           /(?:^|\d|\s)(in|inch|inches|inc|inç)(?:\b|$)/i.test(dimStr);
                                            
                                            let m2 = 0
                                            if (isInch) {
                                                // 1 inch = 0.0254 meters
                                                m2 = (w * 0.0254) * (h * 0.0254)
                                            } else {
                                                // Assuming cm, convert to m²
                                                m2 = (w * h) / 10000
                                            }
                                            return <span className="text-slate-400 font-normal whitespace-nowrap">({m2.toFixed(2)} m²)</span>
                                        }
                                        return null
                                    })()}
                                </span>
                            )}
                            {/* Category / Texture Badge */}
                            {order.items && order.items.length > 0 && order.items[0].material && (
                                isMaterialOrder ? (
                                    <span className={`px-2 py-1 rounded text-xs font-bold border flex items-center gap-1 shadow-2xs max-w-full break-words ${
                                        order.items[0].material.toLowerCase().includes('hp')
                                            ? 'bg-pink-100 dark:bg-pink-950/60 text-pink-800 dark:text-pink-300 border-pink-300 dark:border-pink-800'
                                            : order.items[0].material.toLowerCase().includes('epson')
                                                ? 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300 border-orange-300 dark:border-orange-800'
                                                : 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800'
                                    }`}>
                                        <span>{order.items[0].material.toLowerCase().includes('hp') ? '🎨' : order.items[0].material.toLowerCase().includes('epson') ? '🖨️' : '📜'}</span>
                                        <span className="break-words">{order.items[0].material}</span>
                                    </span>
                                ) : (
                                    <span className="bg-purple-50 dark:bg-purple-950/40 px-2 py-1 rounded text-purple-700 dark:text-purple-300 font-bold border border-purple-200 dark:border-purple-800 text-xs max-w-full break-words">
                                        Doku: {order.items[0].material}
                                    </span>
                                )
                            )}
                            {/* Sample Data Badge */}
                            {order.items && order.items.length > 0 && order.items[0].sampleData && (
                                <span className="bg-pink-50 dark:bg-pink-900/30 px-2 py-1 rounded text-pink-700 dark:text-pink-400 font-bold border border-pink-100 dark:border-pink-800 animate-pulse text-xs max-w-full break-words">
                                    ✨ NUMUNE: {order.items[0].sampleData}
                                </span>
                            )}
                            {/* Quantity Badge */}
                            {order.items && order.items.length > 0 && order.items[0].quantity !== undefined && (
                                <span className="bg-amber-100 dark:bg-amber-950/40 px-2 py-1 rounded text-amber-900 dark:text-amber-300 font-bold border border-amber-200 dark:border-amber-900/50 text-xs whitespace-nowrap">
                                    ADET: {order.items[0].quantity}
                                </span>
                            )}
                            {/* Cropped Image Badge */}
                            {order.items && order.items.length > 0 && order.items[0].croppedImage && (
                                <a
                                    href={order.items[0].croppedImage}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300 font-bold px-1.5 py-0.5 rounded text-[11px] border border-emerald-300 dark:border-emerald-800 flex items-center gap-1 shadow-2xs transition-all hover:scale-105 whitespace-nowrap"
                                    title="Müşterinin kırptığı görseli görüntüle"
                                >
                                    <Scissors className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    <span>Kırpma Linki</span>
                                    <ExternalLink className="w-2.5 h-2.5 opacity-70 shrink-0" />
                                </a>
                            )}
                        </div>

                        {/* WAREHOUSE STOCK MATCH DETAIL BOX */}
                        {order.warehouseStockMatch && (
                            <div className={`mt-2 p-2 rounded-lg flex items-center justify-between gap-2 text-xs shadow-xs border min-w-0 ${
                                order.warehouseStockMatch.matchType === "close_smaller"
                                    ? "bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200"
                                    : "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200"
                            }`}>
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                    {(order.warehouseStockMatch.imageUrl || order.warehouseStockMatch.id) ? (
                                        <img
                                            src={order.warehouseStockMatch.imageUrl || `/api/warehouse-stock/image?id=${order.warehouseStockMatch.id}`}
                                            alt={order.warehouseStockMatch.sku || "Depo"}
                                            className="w-8 h-8 rounded-md object-cover border border-emerald-300 dark:border-emerald-700 shrink-0 bg-white"
                                            onError={(e) => {
                                                const target = e.target as HTMLElement;
                                                target.style.display = 'none';
                                                const next = target.nextElementSibling as HTMLElement;
                                                if (next) next.style.display = 'inline';
                                            }}
                                        />
                                    ) : null}
                                    <span className="text-base shrink-0" style={{ display: (order.warehouseStockMatch.imageUrl || order.warehouseStockMatch.id) ? 'none' : 'inline' }}>
                                        {order.warehouseStockMatch.matchType === "close_smaller" ? "✂️" : "📦"}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <div className="font-extrabold text-[11px] uppercase tracking-wide flex flex-wrap items-center gap-1">
                                            <span>{order.warehouseStockMatch.matchType === "close_smaller" ? "Kesilebilir Stok:" : "Depoda Mevcut:"}</span>
                                            <span className={`px-1.5 py-0.2 rounded font-black text-[10px] ${
                                                order.warehouseStockMatch.matchType === "close_smaller"
                                                    ? "bg-amber-200 dark:bg-amber-800 text-amber-900 dark:text-amber-100"
                                                    : "bg-emerald-200 dark:bg-emerald-800 text-emerald-900 dark:text-emerald-100"
                                            }`}>
                                                {order.warehouseStockMatch.source} İADESİ
                                            </span>
                                            {order.warehouseStockMatch.orderNo && (
                                                <span className="text-[10px] opacity-75 font-mono">
                                                    (#{order.warehouseStockMatch.orderNo})
                                                </span>
                                            )}
                                        </div>
                                        <div className="text-[10px] font-medium opacity-90 break-words leading-snug">
                                            {order.warehouseStockMatch.matchType === "close_smaller"
                                                ? `Depo: ${order.warehouseStockMatch.dimensions} (Sipariş daha küçük, kesilebilir)`
                                                : `Depo: ${order.warehouseStockMatch.dimensions} (Birebir ölçü)`}
                                        </div>
                                    </div>
                                </div>
                                <span className={`text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-xs uppercase shrink-0 whitespace-nowrap ${
                                    order.warehouseStockMatch.matchType === "close_smaller" ? "bg-amber-600" : "bg-emerald-600"
                                }`}>
                                    {order.warehouseStockMatch.matchType === "close_smaller" ? "KESİP KULLAN" : "RAFTAN AL"}
                                </span>
                            </div>
                        )}
                    </div>

                    {/* Action Buttons Row (single-line pills that wrap cleanly inside the card) */}
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        {/* DESIGN PDF LINK (PrintMarkt / Custom URL) */}
                        {order.items && order.items.length > 0 && order.items[0].url && (order.items[0].url.startsWith('http') || order.items[0].url.startsWith('blob')) && (
                            <a
                                href={order.items[0].url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 text-[10.5px] font-bold text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 px-2 py-1 rounded transition-colors shadow-sm z-10 relative whitespace-nowrap"
                                title="Tasarım Dosyasını İndir"
                            >
                                <span>📄</span>
                                <span>PDF İndir</span>
                            </a>
                        )}
                        {/* CARGO LABEL PDF LINK */}
                        {(order.hasCargoPdf || !!(order as any).cargoLabelPdf || !!(order as any).cargoBarcode) && (
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    window.open(`/api/cargo-label/${order.id}`, '_blank');
                                }}
                                className="inline-flex items-center gap-1 text-[10.5px] font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2 py-1 rounded transition-colors shadow-sm z-10 relative whitespace-nowrap"
                                title="Kargo Etiketi"
                            >
                                <span>🏷️</span>
                                <span>Etiket</span>
                            </button>
                        )}
                        {/* INVOICE PDF LINK */}
                        {(order.invoiceStatus === 'created' || !!order.invoiceUrl) && (
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    const pdfUrl = order.invoiceUrl?.includes("faturaentegrator.com/download/invoice/")
                                        ? `/api/invoice-pdf/${order.id}`
                                        : (order.invoiceUrl || `/api/invoice-pdf/${order.id}`);
                                    window.open(pdfUrl, '_blank');
                                }}
                                className="inline-flex items-center gap-1 text-[10.5px] font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800 px-2 py-1 rounded transition-colors shadow-sm z-10 relative whitespace-nowrap"
                                title="Fatura Kesildi (Görüntüle / İndir)"
                            >
                                <span>🧾</span>
                                <span>Fatura</span>
                            </button>
                        )}
                        {/* SHARE TO CHAT BUTTON */}
                        <button
                            onClick={async (e) => {
                                e.stopPropagation();
                                const orderNo = (order.source === 'woo' || order.source === 'wayfair' || order.source === 'shopify' || order.source === 'shopify_2' || order.source === 'ozon' || order.source === 'faire') && order.externalId ? `#${order.externalId}` : `#${order.id}`;
                                const productName = order.items && order.items.length > 0 ? order.items[0].name : "Ürün detayı yok";
                                const productSku = order.items && order.items.length > 0 && order.items[0].sku ? ` (Kod: ${order.items[0].sku})` : "";
                                const text = `📦 Sipariş Paylaşıldı:\n• Sipariş No: ${orderNo}\n• Müşteri: ${order.customer}\n• Ürün: ${productName}${productSku}\n• Tutar: ${order.total}`;
                                
                                try {
                                    const res = await fetch('/api/chat', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ 
                                            text,
                                            attachment: mainImage || undefined
                                        })
                                    });
                                    if (res.ok) {
                                        window.dispatchEvent(new CustomEvent('open-team-chat'));
                                    } else {
                                        alert("Sohbete gönderilemedi.");
                                    }
                                } catch (err) {
                                    console.error(err);
                                    alert("Sohbete gönderilirken hata oluştu.");
                                }
                            }}
                            className="inline-flex items-center gap-1 text-[10.5px] font-bold text-emerald-600 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-1 rounded transition-colors shadow-sm z-10 relative whitespace-nowrap"
                            title="Sohbette Paylaş"
                        >
                            <span>💬</span>
                            <span>Sohbete Gönder</span>
                        </button>
                        {/* PRINTMARKT PROOF DIRECT LINK */}
                        {isProofRequest && (() => {
                            const proofId = order.externalId?.startsWith('pm_proof_') 
                                ? order.externalId.replace('pm_proof_', '') 
                                : (order.barcode?.startsWith('PM-DRAFT-') ? order.barcode.replace('PM-DRAFT-', '') : '');
                            const pmProofUrl = proofId 
                                ? `https://printmarkt.co/admin/proof-requests/#:~:text=%23${proofId}`
                                : 'https://printmarkt.co/admin/proof-requests/';
                            return (
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        window.open(pmProofUrl, '_blank');
                                    }}
                                    className="inline-flex items-center gap-1 text-[10.5px] font-extrabold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-700 px-2 py-1 rounded transition-colors shadow-sm z-10 relative whitespace-nowrap"
                                    title={`PrintMarkt üzerinde #${proofId} talebini aç`}
                                >
                                    <span>📋</span>
                                    <span>PM #{proofId} ↗</span>
                                </button>
                            );
                        })()}
                    </div>

                    {/* Meta Row: Date + Assigned Staff (full readable text, never clipped) */}
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800/80 min-w-0">
                        <div className="flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            <Calendar className="w-3 h-3 shrink-0" />
                            <span>{order.date ? new Date(order.date).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</span>
                        </div>
                        {order.assignedTo && (
                            <div 
                                className="flex items-center gap-1 text-[11px] font-semibold text-purple-700 bg-purple-50 dark:bg-purple-950/60 dark:text-purple-300 border border-purple-200/80 dark:border-purple-800/60 px-2 py-0.5 rounded-full shadow-2xs max-w-full min-w-0"
                                title={`Siparişi Oluşturan Personel: ${order.assignedTo}`}
                            >
                                <User className="w-3 h-3 text-purple-600 dark:text-purple-400 shrink-0" />
                                <span className="break-words leading-tight">{order.assignedTo}</span>
                            </div>
                        )}
                    </div>

                    {/* Note Warning */}
                    {order.note && (
                        <div className="flex items-start gap-1.5 text-xs text-amber-600 bg-amber-50 p-2 rounded-md min-w-0">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span className="break-words [overflow-wrap:anywhere] min-w-0 leading-snug">{order.note}</span>
                        </div>
                    )}

                    {/* Stuck Warning Detail */}
                    {isStuck && (
                        <div className="flex items-start gap-1.5 text-xs text-red-600 bg-red-50 p-2 rounded-md font-bold min-w-0">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span className="break-words min-w-0 leading-snug">Dikkat: Bu sipariş {Math.floor(daysSinceUpdate)} gündür işlem görmedi!</span>
                        </div>
                    )}

                    {/* DEMO MODE: OTOMATİK TASLAK ÖNİZLEME & BUTONLAR (Mevcut kart tasarımını bozmadan) */}
                    {isDemoMode && onDemoAction && (
                        <div
                            className="mt-2 pt-2 border-t border-amber-200 dark:border-amber-800/60 space-y-1.5"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {demoDraft?.previewPath && (
                                <div className="relative rounded-md overflow-hidden border border-amber-300 dark:border-amber-700 bg-slate-950">
                                    <img
                                        src={`/api/demo/files/preview/${demoDraft.id}?v=${demoDraft.version}`}
                                        alt="Otomatik Taslak"
                                        className="w-full h-24 object-cover cursor-pointer"
                                        onClick={() => onDemoAction(order, "preview")}
                                    />
                                    <div className="absolute top-1 left-1 flex gap-1">
                                        <span className="px-1.5 py-0.5 rounded bg-slate-900/90 text-amber-300 text-[9px] font-bold">
                                            Taslak v{demoDraft.version}
                                        </span>
                                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                            demoDraft.ppiStatus === "ok" ? "bg-emerald-600 text-white" : demoDraft.ppiStatus === "warn" ? "bg-amber-500 text-slate-950" : "bg-red-600 text-white"
                                        }`}>
                                            {Math.round(demoDraft.effectivePpi || 0)} PPI
                                        </span>
                                    </div>
                                    {demoDraft.printReadyPath && (
                                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold">
                                            {process.env.NEXT_PUBLIC_DKM_DEMO_MODE === "1" ? "BASKI HAZIR (TEST)" : "BASKI HAZIR"}
                                        </span>
                                    )}
                                </div>
                            )}
                            {demoDraft?.errorMessage && (
                                <div className="text-[10px] text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded px-1.5 py-1 truncate" title={demoDraft.errorMessage}>
                                    ⚠️ {demoDraft.errorCode}: {demoDraft.errorMessage}
                                </div>
                            )}
                            <div className="grid grid-cols-3 gap-1 text-[9.5px] font-semibold">
                                <button type="button" onClick={() => onDemoAction(order, "preview", true)} className="px-1.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white truncate">
                                    Otomatik Taslak
                                </button>
                                <button type="button" onClick={() => onDemoAction(order, "server")} className="px-1.5 py-1 rounded bg-slate-700 hover:bg-slate-800 text-white truncate">
                                    Server Dosyası
                                </button>
                                <button type="button" onClick={() => onDemoAction(order, "preview")} className="px-1.5 py-1 rounded bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 truncate">
                                    Taslağı Gör
                                </button>
                                <button type="button" onClick={() => onDemoAction(order, "edit")} className="px-1.5 py-1 rounded bg-amber-50 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 truncate">
                                    Taslağı Düzenle
                                </button>
                                <button type="button" onClick={() => onDemoAction(order, "ppi")} className="px-1.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 truncate">
                                    Çözünürlük
                                </button>
                                <button type="button" onClick={() => onDemoAction(order, "detail")} className="px-1.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 truncate">
                                    %100 Detay
                                </button>
                                <button type="button" onClick={() => onDemoAction(order, "whatsapp")} className="px-1.5 py-1 rounded bg-green-50 dark:bg-green-950 text-green-700 dark:text-green-300 border border-green-200 dark:border-green-800 truncate">
                                    {process.env.NEXT_PUBLIC_DKM_DEMO_MODE === "1" ? "Test WhatsApp" : "WhatsApp"}
                                </button>
                                {demoDraft?.approvalToken && demoDraft?.ppiStatus !== "low" ? (
                                    <a href={`/approve/${demoDraft.approvalToken}`} target="_blank" rel="noreferrer" className="px-1.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-center truncate">
                                        Onay Linki
                                    </a>
                                ) : (
                                    <button type="button" onClick={() => onDemoAction(order, "whatsapp")} className="px-1.5 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-200 dark:border-slate-700 truncate">
                                        Onay Linki
                                    </button>
                                )}
                                <button type="button" onClick={() => onDemoAction(order, "print")} className="px-1.5 py-1 rounded bg-purple-50 dark:bg-purple-950 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800 truncate">
                                    Baskı Dosyası
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Optimistic Saving Indicator */}
            {order.id < 0 && (
                <div className="absolute bottom-0 left-0 w-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold text-center py-1 flex items-center justify-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                    Sunucuya Kaydediliyor... Lütfen sayfayı yenilemeyin.
                </div>
            )}
        </div>
    )
}
