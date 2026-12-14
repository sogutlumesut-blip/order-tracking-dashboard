"use client"

import { Order, OrderStatus, Comment } from "../data/mock-orders"
import { OrderCard } from "./order-card"
import { DemoDraftModal, type DemoModalTab } from "./demo-draft-modal"
import { useState, useEffect, useRef, useMemo } from "react"
import { ChevronDown, ChevronUp, ChevronRight, Search, RefreshCw, Loader2, Plus, Filter, X, LogOut, User, Settings, Volume2, VolumeX, Truck, ScanBarcode, Clock, CheckCircle, Lock, Unlock, Package, Boxes, Sparkles, Scroll } from "lucide-react"
import { Html5QrcodeScanner } from "html5-qrcode"
import { DndContext, DragEndEvent, DragOverlay, DragStartEvent, PointerSensor, TouchSensor, MouseSensor, useSensor, useSensors, useDraggable, useDroppable, closestCorners, defaultDropAnimationSideEffects } from "@dnd-kit/core"
import { arrayMove, SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { BarcodeScanner } from "./barcode-scanner"
import { OrderDetailPanel } from "./order-detail-panel"
import { toast } from "sonner"
import { Toaster } from "sonner"
// Removed duplicate import
import { updateOrderStatusV3 } from '../app/actionsV2'
import { getStatuses, getOrders, getLabels, updateOrderDetails, addCommentAction, getOrderDetails, logoutAction, syncWooCommerceOrders, syncEtsyOrders, syncPrintMarktOrders, syncWayfairOrders, syncShopifyOrders, syncCargoKargoEntegrator, createManualOrder, createMaterialOrder, simulateWooCommerceOrder, markOrderAsRead, bulkUpdateOrderStatus, updateStatusOrder, createDHLShipmentAction } from '../app/actions'
import Link from "next/link"
import { ManualOrderModal } from "./manual-order-modal"
import { MaterialOrderModal } from "./material-order-modal"
import { WarehouseStockModal } from "./warehouse-stock-modal"
import { useRouter } from "next/navigation"
import { matchOrderSearch } from "@/lib/search-utils"

import { ThemeToggle } from "@/components/theme-toggle"

async function submitManualOrder(payload: any) {
    try {
        const response = await fetch('/api/orders/create-manual', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        
        if (response.ok) {
            return await response.json();
        }
        
        const errData = await response.json().catch(() => null);
        throw new Error(errData?.error || `Sunucu hatası (HTTP ${response.status})`);
    } catch (fetchErr: any) {
        console.warn("API route createManualOrder failed, falling back to Server Action:", fetchErr);
        try {
            return await createManualOrder(payload);
        } catch (actionErr: any) {
            if (actionErr?.message?.includes("was not found on the server")) {
                throw new Error("Sayfa oturumu güncel değil. Lütfen sayfayı yenileyip (F5) tekrar deneyiniz.");
            }
            throw actionErr;
        }
    }
}

async function submitMaterialOrder(payload: any) {
    try {
        const response = await fetch('/api/orders/create-material', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        
        if (response.ok) {
            return await response.json();
        }
        
        const errData = await response.json().catch(() => null);
        throw new Error(errData?.error || `Sunucu hatası (HTTP ${response.status})`);
    } catch (fetchErr: any) {
        console.warn("API route createMaterialOrder failed, falling back to Server Action:", fetchErr);
        try {
            return await createMaterialOrder(payload);
        } catch (actionErr: any) {
            if (actionErr?.message?.includes("was not found on the server")) {
                throw new Error("Sayfa oturumu güncel değil. Lütfen sayfayı yenileyip (F5) tekrar deneyiniz.");
            }
            throw actionErr;
        }
    }
}

interface KanbanBoardProps {
    initialOrders: Order[]
    currentUser: { 
        id: string; 
        name: string; 
        role: string; 
        allowedStatuses?: string[];
        permissions?: {
            view: string[];
            move: string[];
            flags: string[];
        }
    }
    cols: { id: string; title: string; color: string }[]
    tags: { id: string; name: string; color: string | null }[]
    isDemoMode?: boolean
}

function deduplicateOrders(orderList: Order[]): Order[] {
    if (!Array.isArray(orderList) || orderList.length <= 1) return orderList || [];
    const map = new Map<number, Order>();
    for (const o of orderList) {
        if (!o || typeof o.id !== 'number') continue;
        const existing = map.get(o.id);
        if (!existing) {
            map.set(o.id, o);
        } else {
            const existingTime = new Date(existing.updatedAt || existing.date || 0).getTime();
            const currentTime = new Date(o.updatedAt || o.date || 0).getTime();
            if (currentTime >= existingTime) {
                map.set(o.id, o);
            }
        }
    }
    return Array.from(map.values());
}

export function KanbanBoard({ initialOrders, currentUser, cols, tags, isDemoMode = false }: KanbanBoardProps) {
    const [orders, setOrders] = useState<Order[]>(() => deduplicateOrders(initialOrders))
    const [orderedCols, setOrderedCols] = useState(cols)
    const [collapsedIds, setCollapsedIds] = useState<string[]>([])
    const [searchTerm, setSearchTerm] = useState("")
    const [demoDraftsByOrder, setDemoDraftsByOrder] = useState<Record<number, any>>({})
    const [demoModal, setDemoModal] = useState<{ order: Order; tab: DemoModalTab } | null>(null)

    const loadDemoDrafts = async () => {
        if (!isDemoMode) return
        try {
            const r = await fetch("/api/demo/drafts")
            const d = await r.json()
            if (r.ok && d.draftsByOrder) setDemoDraftsByOrder(d.draftsByOrder)
        } catch {}
    }

    useEffect(() => {
        if (isDemoMode) loadDemoDrafts()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isDemoMode])

    const handleDemoAction = async (order: Order, tab: DemoModalTab, autoGenerate = false) => {
        if (autoGenerate) {
            const tId = toast.loading(`#${order.barcode || order.id} için Server dosyası aranıp otomatik taslak hazırlanıyor...`)
            try {
                const r = await fetch("/api/demo/drafts", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "generate", orderId: order.id, autoSendWhatsApp: false }),
                })
                const d = await r.json()
                await loadDemoDrafts()
                if (!r.ok || !d.ok) {
                    toast.error(d.error || d.draft?.errorMessage || "Otomatik taslak oluşturulamadı", { id: tId })
                } else {
                    toast.success(`Taslak v${d.draft.version} hazır (${Math.round(d.draft.effectivePpi)} PPI, ${d.draft.totalMs}ms)`, { id: tId })
                }
            } catch (e: any) {
                toast.error(e?.message || "Taslak hatası", { id: tId })
            }
        }
        setDemoModal({ order, tab })
    }

    const router = useRouter()

    useEffect(() => {
        const saved = localStorage.getItem("collapsedColumns")
        if (saved) {
            try {
                setCollapsedIds(JSON.parse(saved))
            } catch (e) { }
        }
    }, [])

    useEffect(() => {
        setOrderedCols(cols)
    }, [cols])

    const [activeId, setActiveId] = useState<number | string | null>(null)
    const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
    const [isPanelOpen, setIsPanelOpen] = useState(false)
    const [isManualOrderOpen, setIsManualOrderOpen] = useState(false)
    const [manualOrderInitialMode, setManualOrderInitialMode] = useState<'standard' | 'sample' | 'roll'>('standard')
    const [isMaterialOrderOpen, setIsMaterialOrderOpen] = useState(false)
    const [isWarehouseStockOpen, setIsWarehouseStockOpen] = useState(false)
    const [isSyncing, setIsSyncing] = useState(false)
    const [lastSynced, setLastSynced] = useState<Date | null>(null)
    const [isValidating, setIsValidating] = useState(false) // Added missing state
    // Force re-render for timer
    const [currentTime, setCurrentTime] = useState(Date.now())

    const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

    // BULK SELECTION STATE
    const [selectedOrders, setSelectedOrders] = useState<number[]>([])
    const [isBulkProcessing, setIsBulkProcessing] = useState(false)
    const isBulkProcessingRef = useRef(false)
    const interactionLocks = useRef<Record<string, number>>({})
    const [isDragLocked, setIsDragLocked] = useState(true) // Locked by default for safety

    useEffect(() => {
        isBulkProcessingRef.current = isBulkProcessing
    }, [isBulkProcessing])

    // Load/Save Drag Lock State
    useEffect(() => {
        const saved = localStorage.getItem("isDragLocked")
        if (saved !== null) {
            setIsDragLocked(saved === "true")
        }
    }, [])

    // Automatic Background Sync Trigger:
    // Periodically pings /api/cron/sync every 60 seconds (full sync) and /api/cron/sync?source=pm every 30 seconds (fast PrintMarkt sync).
    // When new orders arrive, pollInterval (/api/orders) picks them up within 10s and notifies the user.
    useEffect(() => {
        const triggerSync = () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            fetch('/api/cron/sync').catch(err => console.debug("Auto-sync ping failed", err));
        };

        const triggerPmSync = () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            fetch('/api/cron/sync?source=pm').catch(err => console.debug("Auto PM sync ping failed", err));
        };

        // Ping PM fast sync on mount after 1.5 seconds, full sync after 3 seconds
        const pmTimer = setTimeout(triggerPmSync, 1500);
        const initialTimer = setTimeout(triggerSync, 3000);

        // Fast PrintMarkt sync every 60 seconds
        const pmSyncInterval = setInterval(triggerPmSync, 60000);
        // Full multi-platform sync every 120 seconds
        const autoSyncInterval = setInterval(triggerSync, 120000);

        return () => {
            clearTimeout(pmTimer);
            clearTimeout(initialTimer);
            clearInterval(pmSyncInterval);
            clearInterval(autoSyncInterval);
        };
    }, []);

    const hasMovePermission = (statusId: string) => {
        if (currentUser.role === 'admin') return true
        if (currentUser.permissions) {
            return currentUser.permissions.move.includes(statusId)
        }
        if (currentUser.allowedStatuses) {
            return currentUser.allowedStatuses.includes(statusId)
        }
        return true
    }

    const toggleDragLock = () => {
        const newState = !isDragLocked
        setIsDragLocked(newState)
        localStorage.setItem("isDragLocked", newState.toString())
        toast.info(newState ? "Sürükleme Kilidi Aktif 🔒" : "Sürükleme Kilidi Açıldı 🔓")
    }

    const handleSafeAction = async (
        actionFn: () => Promise<any>,
        loadingMessage: string,
        successMessage?: string | ((res: any) => string)
    ) => {
        toast.info(loadingMessage);
        try {
            const res = await actionFn();
            if (res && res.error) {
                toast.error(res.error);
            } else {
                const msg = typeof successMessage === 'function' 
                    ? successMessage(res) 
                    : (successMessage || res?.message || "İşlem tamamlandı");
                toast.success(msg);
                router.refresh();
            }
        } catch (e: any) {
            console.error("Action Error:", e);
            if (e?.message?.includes("Failed to find Server Action") || e?.message?.includes("server-action") || e?.message?.includes("not found on the server")) {
                toast.warning("Sistem güncellendiği için sayfa yenileniyor...");
                setTimeout(() => window.location.reload(), 1500);
            } else {
                toast.error("Bir hata oluştu: " + e.message);
            }
        }
    };

    const toggleOrderSelection = (orderId: number) => {
        setSelectedOrders(prev =>
            prev.includes(orderId) ? prev.filter(id => id !== orderId) : [...prev, orderId]
        )
    }

    // Refs to track modal state allows accessing current state inside setInterval closure
    const isPanelOpenRef = useRef(isPanelOpen)
    const isManualOrderOpenRef = useRef(isManualOrderOpen)
    const isMaterialOrderOpenRef = useRef(isMaterialOrderOpen)
    const selectedOrderRef = useRef(selectedOrder)

    useEffect(() => { isPanelOpenRef.current = isPanelOpen }, [isPanelOpen])
    useEffect(() => { isManualOrderOpenRef.current = isManualOrderOpen }, [isManualOrderOpen])
    useEffect(() => { isMaterialOrderOpenRef.current = isMaterialOrderOpen }, [isMaterialOrderOpen])
    useEffect(() => { selectedOrderRef.current = selectedOrder }, [selectedOrder])

    useEffect(() => {
        setOrders(currentOrders => {
            const merged = initialOrders.map(initialOrder => {
                const localOrder = currentOrders.find(o => o.id === initialOrder.id);
                if (localOrder) {
                    const lockKey = String(initialOrder.id);
                    const lockTime = interactionLocks.current[lockKey];
                    const isLocked = lockTime && (Date.now() - lockTime < 8000);
                    const serverTime = new Date(initialOrder.updatedAt).getTime();
                    const localTime = new Date(localOrder.updatedAt).getTime();

                    if (localTime > serverTime) {
                        return localOrder;
                    }

                    if (isLocked && localOrder.status !== initialOrder.status) {
                        return {
                            ...initialOrder,
                            status: localOrder.status,
                            assignedTo: localOrder.assignedTo,
                            updatedAt: localOrder.updatedAt
                        };
                    }
                }
                return initialOrder;
            }) as any;
            return deduplicateOrders(merged);
        });
        // Sync the detail panel if it's open
        if (isPanelOpen && selectedOrder) {
            const updated = initialOrders.find(o => o.id === (selectedOrder as any).id)
            if (updated) {
                // Check if comments changed to notify or log
                const oldLen = selectedOrder.commentCount || 0
                const newLen = updated.commentCount || 0
                if (newLen > oldLen && !activeId) {
                    console.log("New comments synced in background for order:", updated.id)
                }
                setSelectedOrder(updated)
            }
        }
    }, [initialOrders])

    // Mobile Menu Drag (Always enabled on desktop, disabled by default on touch if necessary)
    const [isMobile, setIsMobile] = useState(false)

    // CAMERA SCANNER LOGIC
    const [showCamera, setShowCamera] = useState(false)

    useEffect(() => {
        if (showCamera) {
            let html5QrCode: any = null;

            // Wait for DOM to be ready
            const timer = setTimeout(async () => {
                try {
                    const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import("html5-qrcode")
                    const formats = [
                        Html5QrcodeSupportedFormats.QR_CODE,
                        Html5QrcodeSupportedFormats.CODE_128,
                        Html5QrcodeSupportedFormats.CODE_39,
                        Html5QrcodeSupportedFormats.EAN_13,
                        Html5QrcodeSupportedFormats.EAN_8,
                        Html5QrcodeSupportedFormats.UPC_A,
                        Html5QrcodeSupportedFormats.UPC_E,
                        Html5QrcodeSupportedFormats.CODABAR
                    ]

                    // Use the verbose=false constructor
                    html5QrCode = new Html5Qrcode("reader", /* verbose= */ false);

                    const config = {
                        fps: 10,
                        qrbox: { width: 250, height: 250 },
                        aspectRatio: 1.0,
                        formatsToSupport: formats
                    };

                    await html5QrCode.start(
                        { facingMode: "environment" },
                        config,
                        (decodedText: string) => {
                            // Success
                            handleBarcodeScan(decodedText)
                            html5QrCode.stop().then(() => {
                                html5QrCode.clear()
                                setShowCamera(false)
                            }).catch((err: any) => {
                                console.error("Failed to stop scanner", err)
                                setShowCamera(false)
                            })
                        },
                        (errorMessage: any) => {
                            // parse error, ignore it.
                        }
                    );

                } catch (e) {
                    console.error("Scanner failed to start", e)
                    toast.error("Kamera başlatılamadı. İzinleri kontrol edin.")
                }
            }, 100)

            return () => {
                clearTimeout(timer)
                if (html5QrCode) {
                    if (html5QrCode.isScanning) {
                        html5QrCode.stop().then(() => {
                            html5QrCode.clear()
                        }).catch((e: any) => console.error("Stop failed", e))
                    } else {
                        html5QrCode.clear()
                    }
                }
            }
        }
    }, [showCamera])


    // Use useRef for Audio to avoid hydration mismatch (Audio is not defined on server)
    const audioRef = useRef<HTMLAudioElement | null>(null)
    const [mounted, setMounted] = useState(false)

    useEffect(() => {
        setMounted(true)
        if (typeof Audio !== "undefined") {
            // Cash Register Sound (Ka-ching!)
            audioRef.current = new Audio("/sounds/notification.mp3")
            audioRef.current.volume = 0.7
        }
    }, [])

    // Track orders in ref to access inside interval without resetting it
    const ordersRef = useRef(orders)
    useEffect(() => {
        ordersRef.current = orders
    }, [orders])

    // Store IDs to detect NEW ones specifically
    const previousOrderIds = useRef<Set<number>>(new Set(initialOrders.map(o => o.id)))
    const lastKargoSyncRef = useRef<number>(Date.now())

    // Initial Sync on Mount
    useEffect(() => {
        // handleSync() // This function is not defined in the provided context.
        // Simulate validation check every 30s
        const interval = setInterval(() => {
            setIsValidating(true)
            setTimeout(() => setIsValidating(false), 2000)
        }, 30000)
        return () => clearInterval(interval)
    }, [])

    // Timer for UI
    useEffect(() => {
        const timer = setInterval(() => setCurrentTime(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])

    const searchTermRef = useRef(searchTerm)
    useEffect(() => {
        searchTermRef.current = searchTerm
    }, [searchTerm])

    // Fetch searched orders immediately on search changes (debounced)
    useEffect(() => {
        if (!searchTerm) {
            // If search is cleared, fetch default list immediately to restore columns
            const restoreList = async () => {
                try {
                    const response = await fetch('/api/orders');
                    if (response.ok) {
                        const latestOrders = await response.json();
                        setOrders(deduplicateOrders(latestOrders));
                    }
                } catch (e) {
                    console.error("Failed to restore list:", e);
                }
            };
            restoreList();
            return;
        }

        const delayDebounce = setTimeout(async () => {
            try {
                const response = await fetch(`/api/orders?search=${encodeURIComponent(searchTerm)}`);
                if (response.ok) {
                    const searchedOrders = await response.json();
                    setOrders(deduplicateOrders(searchedOrders));
                }
            } catch (e) {
                console.error("Failed to fetch searched orders:", e);
            }
        }, 400); // 400ms debounce

        return () => clearTimeout(delayDebounce);
    }, [searchTerm]);

    // Unified Polling & Sync Logic (v43 REALTIME_SYNC)
    useEffect(() => {
        // 2. High-frequency Polling for DB changes (Chat/Status/Internal)
        const pollInterval = setInterval(async () => {
            if (activeId || isBulkProcessingRef.current || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;

            try {
                const currentSearch = searchTermRef.current;
                const url = currentSearch ? `/api/orders?search=${encodeURIComponent(currentSearch)}` : '/api/orders';
                const response = await fetch(url);
                if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
                const rawLatestOrders = await response.json();
                const latestOrders = deduplicateOrders(rawLatestOrders);
                
                if (latestOrders && Array.isArray(latestOrders)) {
                    setLastSynced(new Date());

                    setOrders(currentOrders => {
                    let hasChanges = false;

                    // Filter out local optimistic orders (id < 0) from currentOrders for comparison
                    const currentNonOptimistic = currentOrders.filter(o => o.id >= 0);

                    // Check if the set of non-optimistic IDs has changed or if local duplicates exist
                    const localIds = new Set(currentNonOptimistic.map(o => o.id));
                    const serverIds = new Set(latestOrders.map((o: any) => o.id));

                    const hasLocalDuplicates = currentNonOptimistic.length !== localIds.size;
                    let idsChanged = hasLocalDuplicates || (localIds.size !== serverIds.size);
                    if (!idsChanged) {
                        for (const id of serverIds) {
                            if (!localIds.has(id)) {
                                idsChanged = true;
                                break;
                            }
                        }
                    }

                    const mergedOrders = latestOrders.map((serverOrder: any) => {
                        const localOrder = currentOrders.find(o => o.id === serverOrder.id);

                        if (!localOrder) {
                            hasChanges = true;
                            return serverOrder;
                        }

                        // Check if this order is currently locked by a client interaction
                        const lockKey = String(serverOrder.id);
                        const lockTime = interactionLocks.current[lockKey];
                        const isLocked = lockTime && (Date.now() - lockTime < 8000);

                        if (isLocked) {
                            if (serverOrder.status === localOrder.status) {
                                delete interactionLocks.current[lockKey];
                            } else {
                                // Server hasn't updated yet. Preserve the local status.
                                const otherFieldsChanged = 
                                    localOrder.commentCount !== serverOrder.commentCount ||
                                    localOrder.hasNotification !== serverOrder.hasNotification ||
                                    localOrder.customer !== serverOrder.customer ||
                                    localOrder.phone !== serverOrder.phone ||
                                    localOrder.address !== serverOrder.address ||
                                    localOrder.total !== serverOrder.total ||
                                    localOrder.printNotes !== serverOrder.printNotes ||
                                    localOrder.note !== serverOrder.note ||
                                    localOrder.cargoTrackingNumber !== serverOrder.cargoTrackingNumber ||
                                    localOrder.cargoBarcode !== serverOrder.cargoBarcode ||
                                    JSON.stringify(localOrder.labels) !== JSON.stringify(serverOrder.labels);

                                if (otherFieldsChanged) {
                                    hasChanges = true;
                                    return {
                                        ...serverOrder,
                                        status: localOrder.status,
                                        assignedTo: localOrder.assignedTo,
                                        updatedAt: localOrder.updatedAt
                                    };
                                }
                                return localOrder;
                            }
                        }

                        // Safety check for newer local data vs server
                        const serverTime = new Date(serverOrder.updatedAt).getTime();
                        const localTime = new Date(localOrder.updatedAt).getTime();

                        if (localTime > serverTime) {
                            return localOrder;
                        }

                        if (serverTime > localTime) {
                            hasChanges = true;
                            return serverOrder;
                        }

                        // Check other fields that might change
                        if (localOrder.status !== serverOrder.status ||
                            localOrder.commentCount !== serverOrder.commentCount ||
                            localOrder.hasNotification !== serverOrder.hasNotification ||
                            localOrder.customer !== serverOrder.customer ||
                            localOrder.phone !== serverOrder.phone ||
                            localOrder.address !== serverOrder.address ||
                            localOrder.total !== serverOrder.total ||
                            localOrder.printNotes !== serverOrder.printNotes ||
                            localOrder.note !== serverOrder.note ||
                            localOrder.assignedTo !== serverOrder.assignedTo ||
                            localOrder.cargoTrackingNumber !== serverOrder.cargoTrackingNumber ||
                            localOrder.cargoBarcode !== serverOrder.cargoBarcode ||
                            JSON.stringify(localOrder.labels) !== JSON.stringify(serverOrder.labels)) {
                            hasChanges = true;
                            return serverOrder;
                        }

                        return localOrder;
                    });

                    if (hasChanges || idsChanged) {
                        // Notify Panel if open
                        if (isPanelOpenRef.current && selectedOrderRef.current) {
                            const currentId = (selectedOrderRef.current as any).id;
                            const refreshed = latestOrders.find((o: any) => o.id === currentId);
                            if (refreshed) setSelectedOrder(refreshed);
                        }
                    }

                    // Keep local optimistic orders that haven't been returned by the server yet
                    const serverBarcodes = new Set(latestOrders.map((o: any) => o.barcode));
                    const optimisticOrders = currentOrders.filter(o => o.id < 0 && !serverBarcodes.has(o.barcode));

                    if (hasChanges || idsChanged || optimisticOrders.length > 0) {
                        return deduplicateOrders([...optimisticOrders, ...mergedOrders]) as any;
                    }

                    return hasLocalDuplicates ? deduplicateOrders(currentOrders) : currentOrders;
                });

                // Sound Logic (Only evaluate when not searching, to avoid false alerts when clearing search)
                if (!currentSearch) {
                    const latestIds = new Set<number>(latestOrders.map((o: Order) => o.id));
                    const prevIds = previousOrderIds.current;
                    if (prevIds.size > 0) {
                        const newArrivals = latestOrders.filter((o: Order) => !prevIds.has(o.id));
                        if (newArrivals.length > 0) {
                            if (audioRef.current) {
                                audioRef.current.play()
                                    .then(() => toast.success(`${newArrivals.length} yeni sipariş! 🔔`))
                                    .catch(e => console.log("Audio failed", e));
                            }
                        }
                    }
                    previousOrderIds.current = latestIds;
                }
                }
            } catch (error: any) {
                console.error("Polling Error:", error);
                if (error?.message?.includes('Failed to find Server Action')) {
                    window.location.reload();
                }
            }
        }, 10000); // FIXED 10S POLLING (Optimized to reduce DB load)

        return () => {
            clearInterval(pollInterval);
        };
    }, [activeId]);

    const isDragDisabled = isMobile || isDragLocked

    const sensors = useSensors(
        useSensor(MouseSensor, {
            activationConstraint: { distance: 8 },
        }),
        useSensor(TouchSensor, {
            activationConstraint: {
                delay: 200, // Wait 200ms before dragging starts
                tolerance: 5, // Allow 5px of movement before canceling drag
            },
        })
    )

    const [columnFilters, setColumnFilters] = useState<Record<string, string>>({})
    const [openFilterId, setOpenFilterId] = useState<string | null>(null)

    const toggleFilter = (columnId: string) => {
        setOpenFilterId(prev => prev === columnId ? null : columnId)
    }

    const uniqueTextures = useMemo(() => {
        const textures = new Set<string>()
        orders.forEach(o => {
            o.items.forEach(i => {
                if (i.material) textures.add(i.material)
            })
        })
        return Array.from(textures).sort()
    }, [orders])

    // Filter Logic: ensure unique orders by ID so no order is ever rendered in multiple columns
    const filteredOrders = useMemo(() => {
        return deduplicateOrders(orders).filter(order => matchOrderSearch(order, searchTerm));
    }, [orders, searchTerm]);

    const getOrdersByStatus = (statusId: string, statusTitle: string) => {
        let ordersInColumn = filteredOrders.filter(order => order.status === statusId || order.status === statusTitle)

        // Apply Column Specific Filter (bypassed when searching so all matching customer orders/products remain visible)
        const filter = columnFilters[statusId]
        if (filter && !searchTerm) {
            ordersInColumn = ordersInColumn.filter(o => o.items.some(i => i.material === filter))
        }

        // Stable sort: newest orders first by order creation date / id (strictly prevents jitter/reordering on poll)
        return ordersInColumn.sort((a, b) => {
            const aDate = new Date(a.date || a.createdAt || 0).getTime();
            const bDate = new Date(b.date || b.createdAt || 0).getTime();

            if (aDate !== bDate) {
                return bDate - aDate;
            }

            return b.id - a.id;
        });
    }

    const handleDragStart = (event: DragStartEvent) => {
        setActiveId(event.active.id as number | string)
    }

    const handleDragEnd = async (event: DragEndEvent) => {
        const { active, over } = event

        if (!over) {
            setActiveId(null)
            return
        }

        // --- COLUMN REORDERING LOGIC ---
        if (typeof active.id === 'string' && typeof over.id === 'string') {
            if (active.id !== over.id) {
                const oldIndex = orderedCols.findIndex((col) => col.id === active.id)
                const newIndex = orderedCols.findIndex((col) => col.id === over.id)
                const newCols = arrayMove(orderedCols, oldIndex, newIndex)

                const reordered = newCols.map((col, index) => ({ ...col, order: index }))
                setOrderedCols(reordered)

                try {
                    await updateStatusOrder(reordered.map(c => ({ id: c.id, order: c.order || 0 })))
                    toast.success("Sütun sırası güncellendi")
                    router.refresh()
                } catch (e) {
                    toast.error("Sütun sırası kaydedilemedi")
                    setOrderedCols(orderedCols)
                }
            }
            setActiveId(null)
            return
        }

        // --- ORDER MOVEMENT LOGIC ---
        const activeId = active.id as number
        let overId = over.id as string // status id or order id

        // If dropped over another order, resolve that order's status
        const overOrder = orders.find(o => o.id === Number(over.id))
        if (overOrder) {
            overId = overOrder.status
        }

        const order = orders.find(o => o.id === activeId)
        if (!order) return

        // Check if user has move permission for target status
        if (!hasMovePermission(overId)) {
            setActiveId(null)
            toast.error("Bu kolona sipariş taşıma yetkiniz yok!")
            return
        }

        // Optimistic Update
        const oldStatus = order.status
        if (oldStatus === overId) {
            setActiveId(null)
            return
        }

        const newOrders = deduplicateOrders(orders.map(o => {
            if (o.id === activeId) {
                return { ...o, status: overId as OrderStatus, updatedAt: new Date().toISOString() }
            }
            return o
        }))
        interactionLocks.current[String(activeId)] = Date.now() // Lock immediately to prevent polling bounce
        setOrders(newOrders)
        setActiveId(null)

        // Server Action / API
        try {
            console.log(`[CLIENT_DEBUG] Calling Unified API for #${activeId} -> ${overId} (v3.6.6.32)`);

            const response = await fetch('/api/update-status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    mode: 'single_status',
                    orderId: activeId,
                    status: overId,
                    userName: currentUser.name,
                    version: "v3.6.6.36"
                })
            });

            const res = await response.json();
            console.log(`[CLIENT_DEBUG] API Response:`, res);

            if (!response.ok || (res && res.error)) throw new Error(res?.error || "API Hatası")

            if (res.printmarkt_sync?.pending) toast.warning("PrintMarkt eşitlemesi bekliyor. Sipariş hareketlerinden durumu takip edebilirsiniz.", {id:"printmarkt-status-sync"});
            toast.success(`Sipariş #${activeId} durumu güncellendi (v3.6.6.45)`)

            // DEMO MODE: Taslak sütununa taşındığında otomatik taslak motorunu tetikle
            if (isDemoMode && activeId !== null) {
                const targetCol = orderedCols.find((c) => c.id === String(overId))
                const isTaslakCol = String(overId).toLowerCase() === "draft" || /taslak/i.test(targetCol?.title || "")
                if (isTaslakCol) {
                    const tId = toast.loading(`#${activeId} Taslak sütununa alındı — Server'dan otomatik taslak hazırlanıyor...`)
                    fetch("/api/demo/drafts", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action: "generate", orderId: Number(activeId), autoSendWhatsApp: false }),
                    })
                        .then((r) => r.json().then((d) => ({ ok: r.ok && d.ok, d })))
                        .then(({ ok, d }) => {
                            loadDemoDrafts()
                            if (ok) {
                                toast.success(`Taslak v${d.draft.version} oluşturuldu (${Math.round(d.draft.effectivePpi)} PPI, ${d.draft.totalMs}ms)`, { id: tId })
                            } else {
                                toast.error(d.error || d.draft?.errorMessage || "Taslak oluşturulamadı", { id: tId })
                            }
                        })
                        .catch((err) => toast.error(err?.message || "Taslak hatası", { id: tId }))
                }
            }

            // Mark last successful interaction
            if (activeId !== null) {
                interactionLocks.current[String(activeId)] = Date.now()
            }
        } catch (error: any) {
            console.error("Status update failed:", error)
            toast.error(`Güncelleme başarısız: ${error.message || "Bilinmeyen hata"}`)
            setOrders(deduplicateOrders(orders)) // Revert
        }
    }

    const handlePrintCargoLabel = (order: Order) => {
        if (order.cargoBarcode || order.cargoLabelPdf || order.hasCargoPdf) {
            const url = `/api/cargo-label/${order.id}`;

            // DIRECT PRINT IMPLEMENTATION (Mobile Friendly)
            // 1. Try invisible Iframe (Best for "Direct" feel)
            const iframe = document.createElement('iframe');
            iframe.style.display = 'none';
            iframe.src = url;
            document.body.appendChild(iframe);

            iframe.onload = () => {
                try {
                    iframe.contentWindow?.print();
                    toast.success("Yazdırma penceresi açıldı.");
                } catch (e) {
                    console.error("Iframe print failed", e);
                    fallbackPrint(url);
                } finally {
                    // Cleanup after a delay
                    setTimeout(() => {
                        if (document.body.contains(iframe)) {
                            document.body.removeChild(iframe);
                        }
                    }, 60000);
                }
            };

            // Fallback function if iframe hangs or fails
            const fallbackPrint = (pdfUrl: string) => {
                const newWindow = window.open(pdfUrl, '_blank');
                if (!newWindow || typeof window.orientation !== 'undefined') {
                    toast("Yazdırma Penceresi Engellendi", {
                        description: "Lütfen manuel olarak 'YAZDIR' butonuna basın.",
                        action: {
                            label: "YAZDIR",
                            onClick: () => window.open(pdfUrl, '_blank')
                        },
                        duration: 10000,
                    });
                }
            }

            // Safety timeout for iframe
            setTimeout(() => {
                if (document.body.contains(iframe)) {
                    // Just wait for onload to handle cleanup
                }
            }, 3000)

            toast.success("Yazdırılıyor...")
        } else {
            toast.warning("Kargo etiketi henüz oluşturulmamış.")
        }
    }

    const handleBarcodeScan = async (code: string) => {
        const cleanCode = code.trim()
        // Use Ref to ensure we always search in the LATEST orders list, 
        // even if called from a stale closure (like a keyboard listener initialized via useEffect[])
        const targetOrder = ordersRef.current.find(o =>
            o.barcode === cleanCode ||
            o.id.toString() === cleanCode ||
            o.trackingNumber === cleanCode ||
            o.cargoBarcode === cleanCode ||
            o.cargoTrackingNumber === cleanCode ||
            // Fallback: Check if cargo tracking number contains the code (useful if scanner drops check digits)
            (o.cargoTrackingNumber && o.cargoTrackingNumber.includes(cleanCode))
        )

        if (targetOrder) {
            let nextStatus = 'shipped'
            let successMessage = `Sipariş #${targetOrder.id} Kargolandı!`

            // 1. Identify Logic Type
            let isCargoScan = false

            // Determine if strict cargo scan
            const rawCode = cleanCode.replace("WC-", "")
            const isReadyOrPacked = ['ready', 'packed', 'hazir', 'paketlendi'].includes(targetOrder.status.toLowerCase()) || targetOrder.status.toLowerCase().includes("paket") || targetOrder.status.toLowerCase().includes("hazir")

            if (targetOrder.cargoBarcode === cleanCode || targetOrder.cargoTrackingNumber === cleanCode ||
                (targetOrder.cargoTrackingNumber && targetOrder.cargoTrackingNumber.includes(rawCode)) ||
                (targetOrder.cargoTrackingNumber && cleanCode.includes(targetOrder.cargoTrackingNumber))) {
                isCargoScan = true
            } else if (targetOrder.trackingNumber === cleanCode || targetOrder.trackingNumber === rawCode) {
                isCargoScan = true // Manually entered tracking number
            } else if (cleanCode.length > 20 || (cleanCode.length > 7 && !cleanCode.startsWith("WC-"))) {
                // Heuristic: Long codes are likely cargo
                isCargoScan = true
            } else if (isReadyOrPacked) {
                // USER REQUEST (v3.6.6.42 - COLUMN_REORDER_FIX): If already ready/packed, any scan of ID/WC- code moves it to Shipping
                isCargoScan = true
            }

            if (isCargoScan) {
                // CARGO SCAN -> SHIPPED / KARGOLANDI
                const shippedCol = cols.find(c =>
                    c.id === 'shipped' ||
                    c.title.toLowerCase().includes("kargo")
                )

                if (shippedCol) {
                    nextStatus = shippedCol.id
                    successMessage = `Sipariş #${targetOrder.id} Kargolandı!`
                } else {
                    nextStatus = 'shipped'
                    successMessage = `Sipariş #${targetOrder.id} Kargolandı!`
                }

                if (targetOrder.status === nextStatus || targetOrder.status === 'completed') {
                    toast.info(`Sipariş #${targetOrder.id} zaten kargolanmış.`)
                    return
                }
            } else {
                // INTERNAL SCAN (WC-*, ID) -> READY / PACKED / HAZIR / PAKETLENDİ
                const readyCol = cols.find(c =>
                    c.title.toLowerCase().includes("paket") ||
                    c.title.toLowerCase().includes("hazır") ||
                    c.id === 'ready' ||
                    c.id === 'packed'
                )

                if (readyCol) {
                    nextStatus = readyCol.id
                    successMessage = `Sipariş #${targetOrder.id} Paketlendi / Hazırlandı!`
                } else {
                    toast.warning("Hazır/Paketlendi sütunu bulunamadı.")
                    return
                }

                // AUTO-PRINT PDF LOGIC
                if (targetOrder.cargoBarcode || targetOrder.cargoLabelPdf || targetOrder.hasCargoPdf) {
                    handlePrintCargoLabel(targetOrder);
                    successMessage += " (Etiket Açılıyor...)";
                }

                if (targetOrder.status === nextStatus) {
                    if (!targetOrder.cargoBarcode && !targetOrder.cargoLabelPdf && !targetOrder.hasCargoPdf) toast.info(`Sipariş #${targetOrder.id} zaten bu aşamada.`)
                    return
                }
            }

            interactionLocks.current[String(targetOrder.id)] = Date.now() // Lock immediately to prevent polling bounce

            // Optimistic Update: Also update 'assignedTo' to 'Siz' (or current user name if we had it, but 'Siz' is clear)
            // The server will overwrite with actual name, but this gives immediate feedback.
            setOrders(prev => prev.map(o => o.id === targetOrder.id ? {
                ...o,
                status: nextStatus as OrderStatus,
                assignedTo: "Siz (Kayıt Ediliyor...)", // Temporary feedback
                updatedAt: new Date().toISOString() // Force timestamp update for local checks
            } : o))

            // Play sound immediately for feedback
            if (audioRef.current) {
                audioRef.current.play().catch(() => { })
            }

            try {
                console.log(`[CLIENT_DEBUG] Calling Unified API (Scan) for #${targetOrder.id} -> ${nextStatus}`);
                const response = await fetch('/api/update-status', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        mode: 'single_status',
                        orderId: targetOrder.id,
                        status: nextStatus,
                        userName: currentUser.name,
                        version: "v3.6.6.36"
                    })
                });
                const res = await response.json();
                if (!response.ok || (res && res.error)) throw new Error(res?.error || "API Hatası")
            if (res.printmarkt_sync?.pending) toast.warning("PrintMarkt eşitlemesi bekliyor. Sipariş hareketlerinden durumu takip edebilirsiniz.", {id:"printmarkt-status-sync"});
                toast.success(successMessage)
            } catch (e) {
                toast.error("Durum güncellenemedi")
                // Revert
                setOrders(orders)
            }
        } else {
            toast.error(`Barkod bulunamadı: ${cleanCode}`)
            console.log("Scanned Code not found:", cleanCode)
        }
    }

    // --------------------------------------------------------------------------
    // USB BARCODE SCANNER LISTENER (Desktop Support)
    // --------------------------------------------------------------------------
    useEffect(() => {
        let barcodeBuffer = ""
        let lastKeyTime = Date.now()

        const handleKeyDown = (e: KeyboardEvent) => {
            // Ignore if user is typing in an input field
            const target = e.target as HTMLElement
            if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
                return
            }

            const now = Date.now()

            // If pauses > 100ms, assume new scan or random typing, reset buffer
            if (now - lastKeyTime > 100) {
                barcodeBuffer = ""
            }
            lastKeyTime = now

            if (e.key === 'Enter') {
                if (barcodeBuffer.length > 2) {
                    console.log("Scanner Input Detected:", barcodeBuffer)
                    // We can safely call this because we updated it to use ordersRef
                    handleBarcodeScan(barcodeBuffer)
                    barcodeBuffer = ""
                    e.preventDefault()
                }
            } else if (e.key.length === 1) {
                barcodeBuffer += e.key
            }
        }

        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [])

    const handleBulkMove = async (targetStatusId: string) => {
        if (selectedOrders.length === 0) return
        if (isBulkProcessing) return

        if (!hasMovePermission(targetStatusId)) {
            toast.error("Bu kolona sipariş taşıma yetkiniz yok!")
            return
        }

        setIsBulkProcessing(true)
        const toastId = toast.loading(`Toplu taşıma başlatılıyor (${selectedOrders.length} sipariş)...`)

        // 1. Optimistic Update (Immediate Feedback for all)
        const timestamp = new Date().toISOString()
        setOrders(prev => prev.map(o => {
            if (selectedOrders.includes(o.id)) {
                return {
                    ...o,
                    status: targetStatusId as OrderStatus,
                    assignedTo: "Siz",
                    updatedAt: timestamp
                }
            }
            return o
        }))

        try {
            // 2. Client-Side Chunking (Batch Size: 50)
            const chunkSize = 50
            const chunks = []
            for (let i = 0; i < selectedOrders.length; i += chunkSize) {
                chunks.push(selectedOrders.slice(i, i + chunkSize))
            }

            let successCount = 0
            let failCount = 0

            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i]

                // Update Progress explicitly
                const processed = (i * chunkSize) + chunk.length
                toast.loading(`Taşınıyor... ${processed}/${selectedOrders.length}`, { id: toastId })

                // Unified API for this chunk
                const response = await fetch('/api/update-status', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        mode: 'bulk_status',
                        orderIds: chunk,
                        status: targetStatusId,
                        userName: currentUser.name,
                        version: "v3.6.6.36"
                    })
                });

                const result = await response.json();
                if (result.printmarkt_sync?.pending) toast.warning("PrintMarkt eşitlemesi bekliyor. Sipariş hareketlerinden durumu takip edebilirsiniz.", {id:"printmarkt-status-sync"});
                if (!response.ok) result.success = false; // Normalizing for the loop logic

                if (result.success) {
                    successCount += chunk.length
                } else {
                    failCount += chunk.length
                    console.error("Chunk failed:", result)
                    toast.error(`Kısmi hata (${processed}. sipariş civarı): ${result.error}`, { duration: 3000 })
                }
            }

            // 3. Final Result Handling
            console.log(`[BULK_MOVE_CLIENT] Finished with success: ${successCount}, fail: ${failCount}`);

            if (failCount > 0) {
                toast.warning(`${successCount} sipariş taşındı, ${failCount} hata oluştu.`, { id: toastId, duration: 4000 })
            } else {
                toast.success(`${successCount} sipariş başarıyla taşındı!`, { id: toastId, duration: 2000 })
            }

            setSelectedOrders([]) // Clean up selection

            // Give DB 200ms before refreshing UI
            setTimeout(() => {
                router.refresh()
                setIsBulkProcessing(false) // Release lock after refresh trigger
            }, 200)

        } catch (e: any) {
            console.error("Bulk Move Hook Error:", e)
            toast.error(`Beklenmeyen hata: ${e.message}`, { id: toastId })
            setIsBulkProcessing(false)
        }
    }

    const handleOrderUpdate = async (updatedOrder: Order) => {
        const previousOrders = [...orders]
        const nowIso = new Date().toISOString()
        const orderWithNotification = { ...updatedOrder, hasNotification: true, updatedAt: nowIso }
        interactionLocks.current[String(updatedOrder.id)] = Date.now()
        setOrders(prev => prev.map(o => o.id === updatedOrder.id ? orderWithNotification : o))
        if (selectedOrder && selectedOrder.id === updatedOrder.id) {
            setSelectedOrder(orderWithNotification)
        }

        try {
            console.log(`[CLIENT_DEBUG] Using Unified API for Detail Update #${updatedOrder.id}`);
            const response = await fetch('/api/update-status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    mode: 'full_update',
                    orderData: orderWithNotification,
                    userName: currentUser.name,
                    version: "v3.6.6.36"
                })
            });

            const res = await response.json();
            if (!response.ok || (res && res.error)) throw new Error(res?.error || "API Hatası")

            interactionLocks.current[String(updatedOrder.id)] = Date.now()
            if (res.printmarkt_sync?.pending) toast.warning("PrintMarkt eşitlemesi bekliyor. Sipariş hareketlerinden durumu takip edebilirsiniz.", {id:"printmarkt-status-sync"});
            toast.success("Sipariş güncellendi")
        } catch (error: any) {
            console.error("Update failed:", error)
            toast.error(`Güncelleme başarısız: ${error.message || "Bilinmeyen hata"}`)
            setOrders(previousOrders) // Revert
        }
    }

    const handleAddComment = async (orderId: number, message: string, attachments: any[], type: string) => {
        // Save current orders for rollback
        const previousOrders = [...orders]
        const nowIso = new Date().toISOString()

        const newComment: Comment = {
            id: Date.now().toString(),
            author: currentUser.name,
            message,
            timestamp: nowIso,
            attachments,
            type
        }

        interactionLocks.current[String(orderId)] = Date.now()

        // Optimistic UI update
        const updatedOrders = orders.map(o => {
            if (o.id === orderId) {
                const refreshedOrder = {
                    ...o,
                    hasNotification: true,
                    updatedAt: nowIso,
                    comments: [newComment],
                    commentCount: (o.commentCount || 0) + 1
                }
                // Update selected order IF it is this order
                if (selectedOrder && selectedOrder.id === orderId) {
                    setSelectedOrder(refreshedOrder)
                }
                return refreshedOrder
            }
            return o
        })
        setOrders(updatedOrders)

        try {
            console.log(`[CLIENT_DEBUG] Calling Add Comment API for #${orderId}`);
            const response = await fetch('/api/add-comment', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    orderId,
                    message,
                    attachments,
                    type
                })
            });

            const result = await response.json();

            if (!response.ok || (result && result.error)) {
                const errMsg = result?.error || `Sunucu hatası (${response.status})`;
                toast.error(`Mesaj gönderilemedi: ${errMsg}`)
                setOrders(previousOrders)
                // Update selected order IF it is this order
                if (selectedOrder && selectedOrder.id === orderId) {
                    const prevOrder = previousOrders.find(po => po.id === orderId)
                    if (prevOrder) setSelectedOrder(prevOrder)
                }
                throw new Error(errMsg) // Re-throw for child components
            } else {
                // Replace temporary ID in local orders state with real DB ID if returned
                const createdComment = result?.comment;
                if (createdComment?.id) {
                    const syncedComment: Comment = {
                        ...newComment,
                        id: createdComment.id,
                        timestamp: createdComment.timestamp || nowIso
                    };
                    setOrders(prev => prev.map(o => {
                        if (o.id !== orderId) return o;
                        const updated = { ...o, comments: [syncedComment] };
                        if (selectedOrderRef.current && (selectedOrderRef.current as any).id === orderId) {
                            setSelectedOrder(updated);
                        }
                        return updated;
                    }));
                }
                // Successful save
                toast.success(type === 'note' ? "Not kaydedildi" : "Mesaj gönderildi")
                router.refresh()
                return createdComment || null
            }
        } catch (e: any) {
            console.error("[KANBAN] handleAddComment Error:", e)
            if (!e.message?.includes("Mesaj gönderilemedi")) {
                toast.error("İşlem sırasında bir hata oluştu.")
            }
            setOrders(previousOrders)
            // Update selected order IF it is this order
            if (selectedOrder && selectedOrder.id === orderId) {
                // Find previous state for selectedOrder
                const prevOrder = previousOrders.find(po => po.id === orderId)
                if (prevOrder) setSelectedOrder(prevOrder)
            }
            throw e // Re-throw to trigger rollback in OrderDetailPanel
        }
    }

    const handleCommentDeleted = (orderId: number, _commentId: string) => {
        const nowIso = new Date().toISOString()
        interactionLocks.current[String(orderId)] = Date.now()
        setOrders(prev => prev.map(o => {
            if (o.id !== orderId) return o
            const updated = {
                ...o,
                updatedAt: nowIso,
                commentCount: Math.max(0, (o.commentCount || 1) - 1)
            }
            if (selectedOrderRef.current && (selectedOrderRef.current as any).id === orderId) {
                setSelectedOrder(updated)
            }
            return updated
        }))
    }

    const handleSync = async () => {
        setIsSyncing(true)
        toast.info("Entegrasyonlar senkronize ediliyor...")
        try {
            // Sync WooCommerce
            const wooResult = await syncWooCommerceOrders()
            if (wooResult.success) {
                toast.success(wooResult.message)
            } else if (wooResult.error) {
                toast.error(`WooCommerce Hatası: ${wooResult.error}`)
            }

            // Sync Etsy
            const etsyResult = await syncEtsyOrders()
            if (etsyResult.success) {
                toast.success(etsyResult.message)
            } else if (etsyResult.error) {
                toast.error(`Etsy Hatası: ${etsyResult.error}`)
            }

            // Refresh local state immediately
            const latest = await getOrders(Date.now())
            setOrders(deduplicateOrders(latest as any))
            setLastSynced(new Date())

        } catch (e: any) {
            console.error("Sync Error:", e)
            toast.error(`Bağlantı hatası: ${e.message || "Bilinmeyen bir sorun oluştu"}`)
        } finally {
            setIsSyncing(false)
        }
    }


    if (!mounted) {
        return (
            <div className="flex items-center justify-center h-full">
                <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
            </div>
        )
    }

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
        >
            <div className="flex flex-col h-full w-full min-w-0 overflow-x-hidden bg-transparent">
                {/* Main Header (Row 1: Brand, Search, User & System Controls) */}
                <header className="bg-white dark:bg-[#020617] border-b border-slate-200 dark:border-slate-800 min-h-[56px] py-2 flex items-center justify-between gap-2 lg:gap-3 px-3 lg:px-5 shrink-0 z-20 relative transition-colors duration-300">
                    {/* Left: Brand & Live Status */}
                    <div className="flex items-center gap-2 shrink-0 min-w-0">
                        <img
                            src="/logo.png"
                            alt="Logo"
                            className="w-9 h-9 rounded-lg object-contain shrink-0 bg-white"
                        />
                        <div className="flex items-center gap-1.5 min-w-0">
                            <h1 className="font-bold text-sm lg:text-base text-slate-800 dark:text-slate-100 whitespace-nowrap">
                                Sipariş Takip
                            </h1>
                            {isValidating ? (
                                <span
                                    className="inline-flex items-center gap-1 text-[10px] text-amber-600 bg-amber-50 dark:bg-amber-900/30 px-1.5 py-0.5 rounded whitespace-nowrap animate-pulse"
                                    title="Veriler güncelleniyor"
                                >
                                    <RefreshCw className="w-3 h-3 animate-spin" />
                                    <span className="hidden xl:inline">Yükleniyor</span>
                                </span>
                            ) : (
                                <span
                                    className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 font-bold bg-emerald-50 dark:bg-emerald-900/30 px-1.5 py-0.5 rounded whitespace-nowrap"
                                    title="v3.6.6.81 - Bağlantı Aktif"
                                >
                                    <CheckCircle className="w-3 h-3" />
                                    <span className="hidden 2xl:inline">v3.6.6.81</span>
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Center (Desktop): Search Input + Order Count */}
                    <div className="hidden md:flex items-center gap-2.5 flex-1 min-w-[180px] max-w-md mx-1">
                        <div className="relative flex-1 min-w-0">
                            <div className="absolute inset-y-0 left-0 pl-2.5 flex items-center pointer-events-none">
                                <Search className="h-4 w-4 text-slate-400" />
                            </div>
                            <input
                                type="text"
                                placeholder="Sipariş ara (Müşteri, No, Tel, Barkod)..."
                                className="block w-full pl-8 pr-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded-lg text-xs lg:text-sm bg-slate-50 dark:bg-slate-800/90 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 transition text-slate-900 dark:text-slate-100 font-medium"
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                            />
                        </div>
                        <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
                            <span className="font-bold text-slate-900 dark:text-slate-100">{filteredOrders.length}</span>
                            <span>sipariş</span>
                        </div>
                    </div>

                    {/* Right (Desktop): Compact Utility Controls */}
                    <div className="hidden md:flex items-center gap-1.5 lg:gap-2 shrink-0">
                        <ThemeToggle />

                        {/* Drag Lock Toggle */}
                        <button
                            onClick={toggleDragLock}
                            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border transition-all whitespace-nowrap shrink-0 ${isDragLocked ? 'bg-amber-50 dark:bg-amber-900/30 border-amber-200 dark:border-amber-700 text-amber-700 dark:text-amber-300' : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
                            title={isDragLocked ? "Sürüklemeyi Aç" : "Sürüklemeyi Kilitle"}
                        >
                            {isDragLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                            <span className="text-[10px] font-bold uppercase tracking-wider">{isDragLocked ? "Kilitli" : "Açık"}</span>
                        </button>

                        {/* Last Sync Time */}
                        <div
                            className="hidden xl:flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 rounded-full border border-slate-200 dark:border-slate-700 whitespace-nowrap shrink-0"
                            title="Son senkronizasyon saati"
                        >
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>{lastSynced ? lastSynced.toLocaleTimeString('tr-TR') : '...'}</span>
                        </div>

                        {/* Sound Toggle */}
                        <button
                            onClick={() => {
                                if (audioRef.current) {
                                    audioRef.current.play()
                                        .then(() => {
                                            toast.success("Bildirim sesi test edildi 🔔")
                                        })
                                        .catch(() => toast.error("Ses çalınamadı. Tarayıcı izinlerini kontrol edin."))
                                }
                            }}
                            className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-800 rounded-full transition-colors shrink-0"
                            title="Bildirim sesini test et"
                        >
                            <Volume2 className="w-4 h-4" />
                        </button>

                        {/* User Pill */}
                        <div
                            className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 rounded-full max-w-[170px] shrink-0"
                            title={`${currentUser.name} (${currentUser.role})`}
                        >
                            <User className="w-3.5 h-3.5 shrink-0" />
                            <span className="font-medium truncate">{currentUser.name}</span>
                            <span className="hidden xl:inline text-[11px] text-slate-400 shrink-0">({currentUser.role})</span>
                        </div>

                        {currentUser.role === 'admin' && (
                            <Link
                                href="/admin/settings"
                                className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full transition-colors shrink-0"
                                title="Ayarlar"
                            >
                                <Settings className="w-4 h-4" />
                            </Link>
                        )}

                        {/* CAMERA SCANNER TRIGGER */}
                        <button
                            onClick={() => setShowCamera(true)}
                            className="p-1.5 bg-slate-900 dark:bg-slate-800 border border-slate-700 text-white rounded-full hover:bg-slate-800 dark:hover:bg-slate-700 transition-colors shadow-sm shrink-0"
                            title="Kamera ile Barkod Tara"
                        >
                            <ScanBarcode className="w-4 h-4" />
                        </button>

                        <form action={async () => {
                            await logoutAction()
                        }}>
                            <button className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-full transition-colors shrink-0" title="Çıkış Yap">
                                <LogOut className="w-4 h-4" />
                            </button>
                        </form>
                    </div>

                    {/* Mobile Menu Trigger */}
                    <div className="md:hidden flex items-center gap-2">
                        {/* Mobile Camera Trigger */}
                        <button
                            onClick={() => setShowCamera(true)}
                            className="p-2 bg-slate-900 text-white rounded-full hover:bg-slate-800 transition-colors shadow-sm mr-1"
                        >
                            <ScanBarcode className="w-5 h-5" />
                        </button>

                        <button
                            onClick={() => {
                                setManualOrderInitialMode('standard')
                                setIsManualOrderOpen(true)
                            }}
                            className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 shadow-xs"
                        >
                            <Plus className="w-4 h-4" />
                            <span>Ekle</span>
                        </button>

                        <button
                            onClick={() => {
                                setManualOrderInitialMode('sample')
                                setIsManualOrderOpen(true)
                            }}
                            className="px-3 py-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 shadow-xs"
                            title="Örnek / Numune Al"
                        >
                            <Sparkles className="w-4 h-4" />
                            <span>Örnek</span>
                        </button>

                        <button
                            onClick={() => {
                                setManualOrderInitialMode('roll')
                                setIsManualOrderOpen(true)
                            }}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 shadow-xs"
                            title="Rulo Siparişi Al"
                        >
                            <Scroll className="w-4 h-4" />
                            <span>Rulo</span>
                        </button>

                        <button onClick={() => setMobileMenuOpen(!mobileMenuOpen)} className="p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md">
                            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Settings className="w-6 h-6" />}
                        </button>
                    </div>
                </header>

                {/* Desktop Action Toolbar (Row 2: Order Creation & Integration Sync — Fits cleanly on 14" screens) */}
                <div className="hidden md:flex flex-wrap items-center justify-between gap-1.5 px-3 lg:px-5 py-2 bg-white dark:bg-slate-900/95 border-b border-slate-200 dark:border-slate-800 shrink-0 transition-colors">
                    {/* Order & Warehouse Actions */}
                    <div className="flex flex-wrap items-center gap-1.5">
                        <button
                            onClick={() => {
                                setManualOrderInitialMode('standard')
                                setIsManualOrderOpen(true)
                            }}
                            className="px-2.5 py-1.5 bg-green-600 hover:bg-green-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 shadow-xs"
                            title="Manuel sipariş oluştur"
                        >
                            <Plus className="w-3.5 h-3.5 shrink-0" />
                            <span>Manuel Sipariş</span>
                        </button>

                        <button
                            onClick={() => {
                                setManualOrderInitialMode('sample')
                                setIsManualOrderOpen(true)
                            }}
                            className="px-2.5 py-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 shadow-xs"
                            title="Örnek / Numune siparişi oluştur (Ölçüsüz, sadece kağıt türü)"
                        >
                            <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            <span>Örnek Al</span>
                        </button>

                        <button
                            onClick={() => {
                                setManualOrderInitialMode('roll')
                                setIsManualOrderOpen(true)
                            }}
                            className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 shadow-xs"
                            title="Rulo siparişi oluştur (Ürün kodu, firma adı, adet)"
                        >
                            <Scroll className="w-3.5 h-3.5 shrink-0" />
                            <span>Rulo Sipariş</span>
                        </button>

                        <button
                            onClick={() => setIsMaterialOrderOpen(true)}
                            className="px-2.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 shadow-xs"
                            title="Malzeme siparişi oluştur (Kağıt & Boya)"
                        >
                            <Boxes className="w-3.5 h-3.5 shrink-0" />
                            <span>Malzemeler</span>
                        </button>

                        <button
                            onClick={() => setIsWarehouseStockOpen(true)}
                            className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 shadow-xs"
                            title="Depo stoklarını ve iadeleri görüntüle / PDF yükle"
                        >
                            <Package className="w-3.5 h-3.5 shrink-0" />
                            <span>Depo Stokları</span>
                        </button>
                    </div>

                    {/* Integration & Cargo Sync Actions */}
                    {(currentUser.role === 'admin' || (currentUser as any).allowedStatuses?.includes("MANUAL_SYNC")) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                onClick={() => handleSafeAction(() => syncWooCommerceOrders(true), "WooCommerce senkronizasyonu...", "Senkronizasyon tamamlandı")}
                                className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                                title="WooCommerce'den son siparişleri manuel çek"
                            >
                                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                                <span>Woo Çek</span>
                            </button>

                            <button
                                onClick={() => handleSafeAction(() => syncPrintMarktOrders(true), "PrintMarkt senkronizasyonu...")}
                                className="px-2.5 py-1.5 bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                                title="PrintMarkt.co'dan siparişleri manuel çek"
                            >
                                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                                <span>PM Çek</span>
                            </button>

                            {currentUser.role === 'admin' && (
                                <button
                                    onClick={() => handleSafeAction(() => syncEtsyOrders(), "Etsy senkronizasyonu...", "Senkronizasyon tamamlandı")}
                                    className="px-2.5 py-1.5 bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                                    title="Etsy'den son siparişleri manuel çek"
                                >
                                    <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                                    <span>Etsy Çek</span>
                                </button>
                            )}

                            <button
                                onClick={() => handleSafeAction(() => syncWayfairOrders(true), "Wayfair senkronizasyonu...", "Senkronizasyon tamamlandı")}
                                className="px-2.5 py-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                                title="Wayfair'den son siparişleri manuel çek"
                            >
                                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                                <span>Wayfair Çek</span>
                            </button>

                            <button
                                onClick={() => handleSafeAction(() => syncShopifyOrders(true), "Shopify senkronizasyonu...", "Senkronizasyon tamamlandı")}
                                className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                                title="Shopify'dan son siparişleri manuel çek"
                            >
                                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                                <span>Shopify Çek</span>
                            </button>

                            <button
                                onClick={() => handleSafeAction(() => syncCargoKargoEntegrator(), "Kargo entegrasyonu (MNG/DHL) kontrol ediliyor...")}
                                className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-md transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
                                title="Kargo takip numaralarını ve etiketleri çek"
                            >
                                <Truck className="w-3.5 h-3.5 shrink-0" />
                                <span>Kargo Çek</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* CAMERA SCANNER MODAL */}
                {showCamera && (
                    <div className="fixed inset-0 z-[60] bg-black/90 flex flex-col items-center justify-center p-4">
                        <div className="bg-white rounded-xl w-full max-w-md overflow-hidden relative">
                            <div className="p-4 border-b flex justify-between items-center bg-slate-50">
                                <h3 className="font-bold text-lg">Barkod Okut</h3>
                                <button onClick={() => setShowCamera(false)} className="p-2 hover:bg-slate-200 rounded-full">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>
                            <div className="p-4">
                                <div id="reader" className="w-full"></div>
                                <p className="text-center text-xs text-slate-500 mt-4">
                                    Kamerayı barkoda veya QR koda tutun.
                                </p>
                            </div>
                        </div>
                    </div>
                )}

                {/* Mobile Menu Dropdown */}
                {mobileMenuOpen && (
                    <div className="md:hidden bg-white dark:bg-[#020617] border-b p-4 flex flex-col gap-4 absolute top-16 left-0 w-full z-[100] shadow-2xl animate-in slide-in-from-top-2">
                        <div className="flex items-center justify-between bg-slate-50 dark:bg-slate-800/50 p-3 rounded-lg border dark:border-slate-800">
                            <div className="flex flex-col">
                                <div className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                                    <User className="w-4 h-4" />
                                    <span className="font-bold">{currentUser.name}</span>
                                </div>
                                <span className="text-[10px] text-slate-400 uppercase font-bold mt-0.5 tracking-wider">{currentUser.role}</span>
                            </div>
                            <ThemeToggle />
                        </div>

                        <div className="flex flex-col gap-2">
                            {(currentUser.role === 'admin' || (currentUser as any).allowedStatuses?.includes("MANUAL_SYNC")) && (
                                <button
                                    onClick={() => {
                                        setMobileMenuOpen(false);
                                        handleSafeAction(() => syncWooCommerceOrders(true), "WooCommerce senkronizasyonu...", "Senkronizasyon tamamlandı");
                                    }}
                                    className="w-full flex items-center justify-between p-3 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded-lg hover:bg-blue-100 font-bold text-sm border border-blue-100 dark:border-blue-900/30"
                                >
                                    <div className="flex items-center gap-2">
                                        <RefreshCw className="w-4 h-4" />
                                        WooCommerce Çek
                                    </div>
                                    <ChevronRight className="w-4 h-4 opacity-50" />
                                </button>
                            )}

                            {currentUser.role === 'admin' && (
                                <button
                                    onClick={() => {
                                        setMobileMenuOpen(false);
                                        handleSafeAction(() => syncEtsyOrders(), "Etsy senkronizasyonu...", "Senkronizasyon tamamlandı");
                                    }}
                                    className="w-full flex items-center justify-between p-3 bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400 rounded-lg hover:bg-orange-100 font-bold text-sm border border-orange-100 dark:border-orange-900/30"
                                >
                                    <div className="flex items-center gap-2">
                                        <RefreshCw className="w-4 h-4" />
                                        Etsy Siparişleri Çek
                                    </div>
                                    <ChevronRight className="w-4 h-4 opacity-50" />
                                </button>
                            )}

                            {(currentUser.role === 'admin' || (currentUser as any).allowedStatuses?.includes("MANUAL_SYNC")) && (
                                <button
                                    onClick={() => {
                                        setMobileMenuOpen(false);
                                        handleSafeAction(() => syncWayfairOrders(true), "Wayfair senkronizasyonu...", "Senkronizasyon tamamlandı");
                                    }}
                                    className="w-full flex items-center justify-between p-3 bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded-lg hover:bg-purple-100 font-bold text-sm border border-purple-100 dark:border-purple-900/30"
                                >
                                    <div className="flex items-center gap-2">
                                        <RefreshCw className="w-4 h-4" />
                                        Wayfair Siparişleri Çek
                                    </div>
                                    <ChevronRight className="w-4 h-4 opacity-50" />
                                </button>
                            )}

                            {(currentUser.role === 'admin' || (currentUser as any).allowedStatuses?.includes("MANUAL_SYNC")) && (
                                <button
                                    onClick={() => {
                                        setMobileMenuOpen(false);
                                        handleSafeAction(() => syncShopifyOrders(true), "Shopify senkronizasyonu...", "Senkronizasyon tamamlandı");
                                    }}
                                    className="w-full flex items-center justify-between p-3 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 rounded-lg hover:bg-emerald-100 font-bold text-sm border border-emerald-100 dark:border-emerald-900/30"
                                >
                                    <div className="flex items-center gap-2">
                                        <RefreshCw className="w-4 h-4" />
                                        Shopify Siparişleri Çek
                                    </div>
                                    <ChevronRight className="w-4 h-4 opacity-50" />
                                </button>
                            )}

                            {(currentUser.role === 'admin' || (currentUser as any).allowedStatuses?.includes("MANUAL_SYNC")) && (
                                <button
                                    onClick={() => {
                                        setMobileMenuOpen(false);
                                        handleSafeAction(() => syncCargoKargoEntegrator(), "Kargo entegrasyonu (MNG/DHL) kontrol ediliyor...");
                                    }}
                                    className="w-full flex items-center justify-between p-3 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-400 rounded-lg hover:bg-indigo-100 font-bold text-sm border border-indigo-100 dark:border-indigo-900/30"
                                >
                                    <div className="flex items-center gap-2">
                                        <Truck className="w-4 h-4" />
                                        Kargo Bilgilerini Çek
                                    </div>
                                    <ChevronRight className="w-4 h-4 opacity-50" />
                                </button>
                            )}

                            <button
                                onClick={() => {
                                    setMobileMenuOpen(false);
                                    setIsMaterialOrderOpen(true);
                                }}
                                className="w-full flex items-center justify-between p-3 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 rounded-lg hover:bg-amber-100 font-bold text-sm border border-amber-100 dark:border-amber-900/30"
                            >
                                <div className="flex items-center gap-2">
                                    <Boxes className="w-4 h-4" />
                                    Malzemeler Siparişi (Kağıt & Boya)
                                </div>
                                <ChevronRight className="w-4 h-4 opacity-50" />
                            </button>

                            <button
                                onClick={() => {
                                    setMobileMenuOpen(false);
                                    setIsWarehouseStockOpen(true);
                                }}
                                className="w-full flex items-center justify-between p-3 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 rounded-lg hover:bg-emerald-100 font-bold text-sm border border-emerald-100 dark:border-emerald-900/30"
                            >
                                <div className="flex items-center gap-2">
                                    <Package className="w-4 h-4" />
                                    Depo Stokları & İadeler
                                </div>
                                <ChevronRight className="w-4 h-4 opacity-50" />
                            </button>

                            {currentUser.role === 'admin' && (
                                <Link onClick={() => setMobileMenuOpen(false)} href="/admin/settings" className="w-full flex items-center justify-between p-3 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-lg hover:bg-slate-200 font-bold text-sm border border-slate-200 dark:border-slate-700">
                                    <div className="flex items-center gap-2">
                                        <Settings className="w-4 h-4" />
                                        Tüm Panel Ayarları
                                    </div>
                                    <ChevronRight className="w-4 h-4 opacity-50" />
                                </Link>
                            )}
                        </div>

                        <div className="flex items-center justify-between gap-4 pt-2 border-t mt-2">
                            <button
                                onClick={() => {
                                    if (audioRef.current) {
                                        audioRef.current.play().catch(() => { })
                                        toast.success("Ses test edildi")
                                    }
                                }}
                                className="flex items-center gap-2 text-sm text-slate-600 px-2 py-1"
                            >
                                <Volume2 className="w-4 h-4" />
                                Test Ses
                            </button>

                            <form action={async () => { await logoutAction() }} className="ml-auto">
                                <button type="submit" className="flex items-center gap-2 text-sm text-red-600 font-bold px-2 py-1">
                                    <LogOut className="w-4 h-4" />
                                    Çıkış Yap
                                </button>
                            </form>
                        </div>
                    </div>
                )}
                {/* Mobile Search Toolbar (Desktop search is now integrated into Row 1 header) */}
                <div className="md:hidden px-4 py-3 bg-white dark:bg-slate-900 border-b dark:border-slate-800 flex items-center justify-between shrink-0 gap-3 transition-colors">
                    <div className="relative flex-1">
                        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                            <Search className="h-4 w-4 text-slate-400" />
                        </div>
                        <input
                            type="text"
                            placeholder="Sipariş ara (Müşteri, No, Tel, Barkod)..."
                            className="block w-full pl-9 pr-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg leading-5 bg-white dark:bg-slate-800 placeholder-gray-500 dark:placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 text-sm transition text-slate-900 dark:text-slate-100 font-medium"
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                        />
                    </div>
                    <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                        <span className="font-semibold text-slate-900 dark:text-slate-100">{filteredOrders.length}</span>
                        <span>sipariş</span>
                    </div>
                </div>

                {/* Board Area */}
                <div className="flex-1 flex gap-3 md:gap-6 overflow-x-auto p-2 md:p-6 scrollbar-thin scrollbar-thumb-gray-300 scrollbar-track-transparent snap-x snap-mandatory">
                    <Toaster position="top-center" closeButton />
                    <BarcodeScanner onScan={handleBarcodeScan} />

                    <ManualOrderModal
                        isOpen={isManualOrderOpen}
                        initialMode={manualOrderInitialMode}
                        currentUser={currentUser}
                        onClose={() => setIsManualOrderOpen(false)}
                        onCreate={async (data) => {
                            // 1. Optimistic UI Update (Instant feedback)
                            const tempId = -Math.floor(Math.random() * 100000); // Negative integer temp ID
                            const clientBarcode = data.isRoll ? `ROLL-${Date.now()}` : data.isSample ? `SAMPLE-${Date.now()}` : `MANUAL-${Date.now()}`;
                            
                            const labelsList = ['Manuel'];
                            if (data.isRoll) {
                                labelsList.push('Rulo');
                            } else if (data.isSample) {
                                labelsList.push('Numune');
                            }
                            if (data.needsInvoice || data.taxNumber) {
                                labelsList.push('Fatura');
                            }

                            const optimisticOrder = {
                                id: tempId,
                                barcode: clientBarcode,
                                customer: data.customer || "Müşteri",
                                status: data.status || 'pending_woo',
                                assignedTo: data.assignedTo || currentUser?.name || null,
                                date: new Date().toISOString(),
                                createdAt: new Date().toISOString(),
                                updatedAt: new Date().toISOString(),
                                labels: labelsList,
                                items: data.items || [],
                                total: data.total ? `${data.total} ₺` : "0.00 ₺",
                                taxNumber: data.taxNumber || null,
                                taxOffice: data.taxOffice || null,
                                invoiceStatus: (data.needsInvoice || data.taxNumber) ? "pending" : "draft",
                                commentCount: 0,
                                hasNotification: false
                            };

                            setOrders(prev => [optimisticOrder, ...prev] as any);
                            toast.success(data.isRoll ? "Rulo siparişi başarıyla oluşturuldu!" : data.isSample ? "Numune siparişi başarıyla oluşturuldu!" : "Sipariş başarıyla oluşturuldu!");

                            // 2. Actual server upload (Fire and forget!)
                            const payload = { 
                                ...data, 
                                assignedTo: data.assignedTo || currentUser?.name || null,
                                clientBarcode 
                            };
                            
                            submitManualOrder(payload)
                                .then(async (res) => {
                                    if (!res || !res.success) {
                                        setOrders(prev => prev.filter(o => o.id !== tempId) as any);
                                        toast.error("Sipariş yüklenemedi: " + (res?.error || "Sunucu hatası"));
                                        return;
                                    }
                                    if (res.orderId) {
                                        setOrders(prev => prev.map(o => o.id === tempId ? {
                                            ...(res.order || o),
                                            id: res.orderId,
                                            assignedTo: res.order?.assignedTo || data.assignedTo || currentUser?.name || null,
                                            items: res.order?.items || o.items
                                        } : o) as any);

                                        try {
                                            await createDHLShipmentAction(res.orderId, true);
                                        } catch (err) {
                                            console.error("Kargo etiketi hatası:", err);
                                        }
                                    }
                                })
                                .catch((e: any) => {
                                    // Revert optimistic update on failure
                                    setOrders(prev => prev.filter(o => o.id !== tempId) as any);
                                    const errMsg = e?.message?.includes("was not found on the server")
                                        ? "Sipariş yüklenemedi: Sayfa sürümü eski kaldı. Lütfen sayfayı yenileyip (F5) tekrar deneyin."
                                        : "Sipariş yüklenemedi: " + (e?.message || "Bağlantı hatası");
                                    toast.error(errMsg);
                                });
                        }}
                    />

                    <WarehouseStockModal
                        isOpen={isWarehouseStockOpen}
                        onClose={() => setIsWarehouseStockOpen(false)}
                    />

                    <MaterialOrderModal
                        isOpen={isMaterialOrderOpen}
                        onClose={() => setIsMaterialOrderOpen(false)}
                        currentUserName={currentUser?.name || "Atölye"}
                        onCreate={async (data) => {
                            const tempId = -Math.floor(Math.random() * 100000);
                            const clientBarcode = `MLZ-${Date.now()}`;

                            const optimisticOrder = {
                                id: tempId,
                                barcode: clientBarcode,
                                customer: data.customer || `📦 MALZEME SİPARİŞİ\nTalep Eden: ${currentUser?.name || "Atölye"}`,
                                status: 'pending_woo',
                                source: 'malzeme',
                                date: new Date().toISOString(),
                                createdAt: new Date().toISOString(),
                                updatedAt: new Date().toISOString(),
                                labels: ['Malzeme', 'DKM'],
                                items: data.items || [],
                                total: data.total ? `${data.total} ₺` : "0.00 ₺",
                                note: data.note || "",
                                commentCount: 0,
                                hasNotification: true
                            };

                            setOrders(prev => [optimisticOrder, ...prev] as any);
                            toast.success("Malzeme siparişi başarıyla oluşturuldu! Bekliyor (DKM) paneline eklendi.");

                            try {
                                const res = await submitMaterialOrder({
                                    ...data,
                                    requestedBy: currentUser?.name || "Atölye",
                                    clientBarcode
                                });

                                if (!res || !res.success) {
                                    setOrders(prev => prev.filter(o => o.id !== tempId) as any);
                                    toast.error("Malzeme siparişi yüklenemedi: " + (res?.error || "Sunucu hatası"));
                                    return;
                                }

                                if (res.orderId) {
                                    setOrders(prev => prev.map(o => o.id === tempId ? { ...o, id: res.orderId } : o) as any);
                                }
                            } catch (e: any) {
                                setOrders(prev => prev.filter(o => o.id !== tempId) as any);
                                const errMsg = e?.message?.includes("was not found on the server")
                                    ? "Malzeme siparişi yüklenemedi: Sayfa sürümü eski kaldı. Lütfen sayfayı yenileyip (F5) tekrar deneyin."
                                    : "Malzeme siparişi yüklenemedi: " + (e?.message || "Bağlantı hatası");
                                toast.error(errMsg);
                            }
                        }}
                    />

                    <OrderDetailPanel
                        isOpen={isPanelOpen}
                        onClose={() => {
                            setIsPanelOpen(false);
                        }}
                        order={selectedOrder ? orders.find(o => o.id === selectedOrder.id) || selectedOrder : null}
                        onUpdate={handleOrderUpdate}
                        onAddComment={handleAddComment}
                        onCommentDeleted={handleCommentDeleted}
                        currentUser={currentUser}
                        tags={tags}
                        statuses={orderedCols}
                    />

                    <SortableContext items={orderedCols.map(c => c.id)} strategy={horizontalListSortingStrategy}>
                        {orderedCols.map((column) => (
                            <SortableColumn
                                key={column.id}
                                column={column}
                                columnOrders={getOrdersByStatus(column.id, column.title)}
                                isDragDisabled={isDragDisabled}
                                hasMovePermission={hasMovePermission}
                                orders={orders}
                                setOrders={setOrders}
                                tags={tags}
                                selectedOrders={selectedOrders}
                                toggleOrderSelection={toggleOrderSelection}
                                isCollapsed={collapsedIds.includes(column.id) && (!searchTerm || getOrdersByStatus(column.id, column.title).length === 0)}
                                toggleCollapse={() => {
                                    setCollapsedIds(prev => {
                                        const newSet = prev.includes(column.id)
                                            ? prev.filter(id => id !== column.id)
                                            : [...prev, column.id]
                                        localStorage.setItem("collapsedColumns", JSON.stringify(newSet))
                                        return newSet
                                    })
                                }}
                                columnFilters={columnFilters}
                                openFilterId={openFilterId}
                                toggleFilter={toggleFilter}
                                uniqueTextures={uniqueTextures}
                                searchTerm={searchTerm}
                                setColumnFilters={setColumnFilters}
                                setOpenFilterId={setOpenFilterId}
                                setSelectedOrder={setSelectedOrder}
                                setIsPanelOpen={setIsPanelOpen}
                                isDemoMode={isDemoMode}
                                demoDraftsByOrder={demoDraftsByOrder}
                                onDemoAction={handleDemoAction}
                                onSelectAll={() => {
                                    const colOrderIds = getOrdersByStatus(column.id, column.title).map(o => o.id);
                                    const allSelected = colOrderIds.every(id => selectedOrders.includes(id));
                                    if (allSelected) {
                                        // Deselect all in this column
                                        setSelectedOrders(prev => prev.filter(id => !colOrderIds.includes(id)));
                                    } else {
                                        // Select all in this column
                                        setSelectedOrders(prev => {
                                            const newSet = new Set([...prev, ...colOrderIds]);
                                            return Array.from(newSet);
                                        });
                                    }
                                }}
                            />
                        ))}
                    </SortableContext>
                </div>

                <DragOverlay>
                    {activeId ? (() => {
                        if (typeof activeId === 'string') {
                            const column = orderedCols.find(c => c.id === activeId)
                            if (!column) return null
                            return (
                                <div className="opacity-80 scale-105 transition-transform rotate-2 origin-top-left">
                                    <div className={`w-80 h-[80vh] flex flex-col rounded-xl bg-slate-50 border-2 border-blue-500 shadow-2xl overflow-hidden`}>
                                        <div className={`px-3 py-3 border-b ${column.color || 'bg-slate-100'}`}>
                                            <h2 className="font-bold text-slate-800 text-sm">{column.title}</h2>
                                        </div>
                                        <div className="flex-1 bg-slate-50/50 p-4 flex flex-col gap-4">
                                            <div className="h-20 bg-slate-200 rounded-lg animate-pulse" />
                                            <div className="h-32 bg-slate-200 rounded-lg animate-pulse" />
                                        </div>
                                    </div>
                                </div>
                            )
                        }

                        const activeOrder = orders.find(o => o.id === activeId)
                        if (!activeOrder) return null
                        return (
                            <div className="cursor-grabbing shadow-2xl rounded-xl scale-105 transition-transform">
                                <div className="w-80 pointer-events-none">
                                    <OrderCard
                                        order={activeOrder}
                                        onClick={() => { }}
                                        tags={tags}
                                    />
                                </div>
                            </div>
                        )
                    })() : null}
                </DragOverlay>

                {/* BULK ACTION BAR */}
                {selectedOrders.length > 0 && (
                    <div className="fixed bottom-6 left-1/2 transform -translate-x-1/2 z-50 bg-slate-900 text-white px-6 py-3 rounded-xl shadow-2xl flex items-center gap-6 animate-in slide-in-from-bottom-4 border border-slate-700">
                        <div className="flex items-center gap-3 border-r border-slate-700 pr-6">
                            <span className="font-bold text-lg">{selectedOrders.length}</span>
                            <button
                                onClick={() => setSelectedOrders([])}
                                className="ml-2 text-xs hover:text-white text-slate-500 hover:underline"
                            >
                                İptal
                            </button>
                        </div>

                        <div className="flex items-center gap-4">
                            <div className="flex flex-col items-end mr-2">
                                <span className="text-xs text-slate-500 font-medium">
                                    Son: {lastSynced ? lastSynced.toLocaleTimeString('tr-TR') : '...'}
                                </span>
                                <span className="text-[10px] text-slate-400">...</span>
                                <span className="text-[10px] text-emerald-600 font-bold">v3.6.6.65 - WP_PROXY</span>
                            </div>

                            <div className="flex items-center bg-white rounded-lg border border-slate-200 shadow-sm p-1">
                                {orderedCols.map(col => {
                                    const allowed = hasMovePermission(col.id);
                                    return (
                                        <button
                                            key={col.id}
                                            disabled={isBulkProcessing || !allowed}
                                            onClick={() => handleBulkMove(col.id)}
                                            className={`px-3 py-2 rounded-md text-xs font-bold transition-transform whitespace-nowrap border shadow-sm ${
                                                allowed 
                                                    ? `active:scale-95 hover:brightness-95 text-slate-900 border-black/5 ${col.color || 'bg-slate-100 border-slate-200'}` 
                                                    : 'bg-slate-100 border-slate-200 text-slate-400 opacity-50 cursor-not-allowed'
                                            }`}
                                            title={allowed ? undefined : "Bu kolona sipariş taşıma yetkiniz yok!"}
                                        >
                                            {col.title}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                )}
            </div>
            {/* DEMO MODE: Otomatik Taslak Stüdyosu Modalı */}
            {isDemoMode && demoModal && (
                <DemoDraftModal
                    order={demoModal.order}
                    initialTab={demoModal.tab}
                    onClose={() => setDemoModal(null)}
                    onUpdated={() => {
                        loadDemoDrafts()
                    }}
                />
            )}
        </DndContext>
    )
}

function DraggableItem({ id, children, disabled }: { id: number; children: React.ReactNode; disabled?: boolean }) {
    const { attributes, listeners, setNodeRef, transform } = useDraggable({ id: id, disabled })
    const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined

    // Use 'touch-manipulation' to allow native vertical scrolling while DND kit handles drag delay
    const className = "touch-manipulation"

    return (
        <div ref={setNodeRef} style={style} {...listeners} {...attributes} className={className}>
            {children}
        </div>
    )
}

function DroppableId({ id, children, className }: { id: string; children: React.ReactNode, className?: string }) {
    const { setNodeRef } = useDroppable({ id: id })
    return (
        <div ref={setNodeRef} className={className || "h-full"}>
            {children}
        </div>
    )
}

function SortableColumn({
    column,
    columnOrders,
    isCollapsed,
    toggleCollapse,
    columnFilters,
    openFilterId,
    toggleFilter,
    setColumnFilters,
    setOpenFilterId,
    uniqueTextures,
    searchTerm,
    isDragDisabled,
    orders,
    tags,
    selectedOrders,
    toggleOrderSelection,
    setSelectedOrder,
    setIsPanelOpen,
    setOrders,
    onSelectAll,
    hasMovePermission,
    isDemoMode,
    demoDraftsByOrder,
    onDemoAction
}: any) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging
    } = useSortable({ id: column.id })

    const style = {
        transform: CSS.Translate.toString(transform),
        transition,
        opacity: isDragging ? 0 : 1,
    }

    // Helper to get dark mode color
    const getDarkColor = (lightColor: string) => {
        if (lightColor?.includes('slate')) return 'dark:bg-slate-900/50 dark:border-slate-700'
        if (lightColor?.includes('blue')) return 'dark:bg-blue-900/40 dark:border-blue-800'
        if (lightColor?.includes('emerald') || lightColor?.includes('green')) return 'dark:bg-emerald-900/40 dark:border-emerald-800'
        if (lightColor?.includes('amber') || lightColor?.includes('yellow')) return 'dark:bg-amber-900/40 dark:border-amber-800'
        if (lightColor?.includes('purple')) return 'dark:bg-purple-900/40 dark:border-purple-800'
        if (lightColor?.includes('red')) return 'dark:bg-red-900/40 dark:border-red-800'
        return 'dark:bg-slate-900/50 dark:border-slate-800'
    }

    const darkColorClass = getDarkColor(column.color)

    if (isCollapsed) {
        return (
            <div
                ref={setNodeRef}
                style={style}
                key={column.id}
                className="h-full pt-6"
            >
                <div
                    onClick={() => toggleCollapse()}
                    {...attributes}
                    {...listeners}
                    className={`w-12 h-full rounded-full ${column.color || 'bg-slate-100'} ${darkColorClass} border border-slate-200 flex flex-col items-center py-4 gap-4 cursor-grab hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors shadow-sm`}
                >
                    <div className="writing-vertical-lr transform rotate-180 text-sm font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap tracking-wider">
                        {column.title}
                    </div>
                    <div className="flex flex-col h-full">
                        <div className="flex flex-col items-center gap-1 mt-auto pb-4">
                            <span className="bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 text-xs font-bold w-6 h-6 flex items-center justify-center rounded-full shadow-sm">
                                {columnOrders.length}
                            </span>
                            <div className="p-1.5 rounded-full bg-white/40 dark:bg-black/20 hover:bg-white/80 transition-colors backdrop-blur-sm">
                                <ChevronDown className="w-4 h-4 text-slate-700 dark:text-slate-300" />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        )
    }

    return (
        <div
            ref={setNodeRef}
            style={style}
            key={column.id}
            className={`flex-shrink-0 w-80 max-w-[90vw] flex flex-col h-full rounded-xl bg-slate-50 border border-slate-200 transition-all snap-center shadow-sm ${darkColorClass}`}
        >
            <div
                {...attributes}
                {...listeners}
                className={`px-3 py-3 border-b rounded-t-xl relative z-30 flex flex-col gap-2 transition-colors cursor-grab active:cursor-grabbing shadow-sm ${column.color || 'bg-slate-100'} ${darkColorClass} bg-opacity-90 dark:bg-opacity-100`}
            >
                <div className="flex justify-between items-center w-full relative">
                    <div className="flex items-center gap-2">
                        <h2 className="font-bold text-slate-800 dark:text-slate-100 text-sm">{column.title}</h2>
                        <span className="bg-white/80 dark:bg-black/30 text-slate-900 dark:text-slate-100 text-[10px] font-bold px-1.5 py-0.5 rounded-full border border-black/5 dark:border-white/10 shadow-sm">
                            {columnOrders.length}
                        </span>
                    </div>
                    <div className="flex items-center gap-1">
                        <button
                            onClick={(e) => { e.stopPropagation(); if (typeof onSelectAll === 'function') onSelectAll(); }}
                            className="p-1.5 hover:bg-black/5 rounded-md transition-colors text-slate-600"
                            title="Tümünü Seç"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-check-square w-3.5 h-3.5"><polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
                        </button>
                        <div className="relative">
                            <button
                                className={`p-1.5 rounded-md transition-all filter-menu-trigger ${columnFilters && columnFilters[column.id] ? 'bg-blue-100 text-blue-600 ring-1 ring-blue-500' : 'hover:bg-black/5 text-slate-500'}`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    if (typeof toggleFilter === 'function') toggleFilter(column.id);
                                }}
                                title="Filtrele"
                            >
                                <Filter className="w-3.5 h-3.5" strokeWidth={2.5} />
                            </button>

                            {openFilterId === column.id && (
                                <div className="absolute right-0 top-full mt-2 w-48 bg-white rounded-lg shadow-xl border border-slate-200 z-50 filter-menu overflow-hidden animate-in fade-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                                    <div className="p-1 max-h-64 overflow-y-auto">
                                        <button
                                            onClick={() => {
                                                setColumnFilters((prev: any) => { const n = { ...prev }; delete n[column.id]; return n; });
                                                setOpenFilterId(null);
                                            }}
                                            className={`w-full text-left px-3 py-2 text-xs font-medium rounded-md transition-colors ${!columnFilters[column.id] ? 'bg-blue-50 text-blue-700' : 'text-slate-700 hover:bg-slate-50'}`}
                                        >
                                            Tümü
                                        </button>
                                        {uniqueTextures.map((texture: string) => (
                                            <button
                                                key={texture}
                                                onClick={() => {
                                                    setColumnFilters((prev: any) => ({ ...prev, [column.id]: texture }));
                                                    setOpenFilterId(null);
                                                }}
                                                className={`w-full text-left px-3 py-2 text-xs font-medium rounded-md transition-colors ${columnFilters[column.id] === texture ? 'bg-blue-50 text-blue-700' : 'text-slate-700 hover:bg-slate-50'}`}
                                            >
                                                {texture}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        <button
                            onClick={(e) => { e.stopPropagation(); toggleCollapse(); }}
                            className="p-1.5 hover:bg-black/5 rounded-md transition-colors text-slate-600"
                        >
                            <ChevronUp className="w-3.5 h-3.5" strokeWidth={2.5} />
                        </button>
                    </div>
                </div>

                {columnFilters[column.id] && (
                    <div className="flex items-center justify-between bg-blue-50 border border-blue-100 px-2 py-1 rounded text-xs text-blue-700 animate-in slide-in-from-top-1">
                        <span className="font-medium truncate">{columnFilters[column.id]}</span>
                        <button
                            onClick={(e) => { e.stopPropagation(); setColumnFilters((prev: any) => { const n = { ...prev }; delete n[column.id]; return n; }); }}
                            className="ml-1 p-0.5 hover:bg-blue-100 rounded-full"
                        >
                            <X className="w-3 h-3" />
                        </button>
                    </div>
                )}
            </div>

            <div className="flex-1 min-h-0 overflow-hidden relative">
                <DroppableId id={column.id} className="h-full overflow-y-auto p-3 space-y-3 scrollbar-thin scrollbar-thumb-gray-200 dark:scrollbar-thumb-slate-700 hover:scrollbar-thumb-gray-300 dark:hover:scrollbar-thumb-slate-600">
                    {columnOrders.map((order: any) => (
                        <DraggableItem key={order.id} id={order.id} disabled={isDragDisabled || order.id < 0 || !hasMovePermission(column.id)}>
                            <OrderCard
                                order={order}
                                onClick={() => {
                                    if (order.hasNotification) {
                                        setOrders((prev: any) => prev.map((o: any) => o.id === order.id ? { ...o, hasNotification: false } : o));
                                        markOrderAsRead(order.id);
                                        setSelectedOrder({ ...order, hasNotification: false });
                                    } else {
                                        setSelectedOrder(order);
                                    }
                                    setIsPanelOpen(true);
                                }}
                                tags={tags}
                                selected={selectedOrders.includes(order.id)}
                                onSelect={() => toggleOrderSelection(order.id)}
                                selectionMode={selectedOrders.length > 0}
                                isDemoMode={isDemoMode}
                                demoDraft={demoDraftsByOrder?.[order.id]}
                                onDemoAction={onDemoAction}
                            />
                        </DraggableItem>
                    ))}
                    {columnOrders.length === 0 && (
                        <div className="h-24 flex items-center justify-center text-sm text-slate-400 border-2 border-dashed border-slate-200 rounded-lg pointer-events-none">
                            {searchTerm ? "Sonuç yok" : "Sipariş Yok"}
                        </div>
                    )}
                </DroppableId>
            </div>
        </div>
    )
}
