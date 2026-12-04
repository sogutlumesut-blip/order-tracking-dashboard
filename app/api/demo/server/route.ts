import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import path from "node:path";
import { getSession } from "@/lib/auth";
import { isDemoMode } from "@/lib/prisma";
import {
  DEMO_ROOT,
  getDemoDb,
  getDemoPaths,
  getDemoSettingsMap,
  indexServerDesigns,
  searchDesignBySkuOnServer,
  testServerConnection,
} from "@/lib/demo-engine";
import { validateOutputPath } from "@/dkm-demo/src/paths.ts";
import { dispatchToOfficeAgent, getOfficeAgentStatus, getOrCreateAgentToken } from "@/lib/office-agent-bridge";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Oturum gerekli" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const sku = searchParams.get("sku");
  if (sku) {
    try {
      const res = await searchDesignBySkuOnServer(sku);
      if (res.ok && res.matches?.length) return NextResponse.json(res);
      const agent = await getOfficeAgentStatus();
      if (agent.online) {
        const remote = await dispatchToOfficeAgent("search_sku", { sku }, { timeoutMs: 45_000 });
        return NextResponse.json(remote);
      }
      return NextResponse.json(res);
    } catch (e: any) {
      return NextResponse.json({ ok: false, error: e?.message || "Arama hatası" }, { status: 400 });
    }
  }

  const s = await getDemoSettingsMap();
  const paths = await getDemoPaths();
  const ddb = getDemoDb();
  const indexedCount = await ddb.designIndexEntry.count();
  const agentStatus = await getOfficeAgentStatus();
  const agentToken = session.user.role === "admin" ? await getOrCreateAgentToken() : undefined;
  const autoDraftEnabled = isDemoMode()
    ? s.auto_draft_enabled !== "false"
    : s.auto_draft_enabled === "true";
  return NextResponse.json({
    ok: true,
    autoDraftEnabled,
    serverPath: s.demo_server_designs_path || agentStatus.agentServerPath || "",
    lastIndexedAt: s.demo_server_last_indexed_at || null,
    indexedCount,
    paths,
    agentStatus,
    agentToken,
    settings: {
      minPpi: s.demo_min_ppi || "45",
      warnPpi: s.demo_warn_ppi || "72",
      printPpiMax: s.demo_print_ppi_max || "150",
      maxFileGb: s.demo_max_file_gb || "12",
      livePromotionStatus: s.demo_live_promotion_status || "locked",
      livePromotionNote: s.demo_live_promotion_note || "",
      livePromotionBy: s.demo_live_promotion_by || "",
      livePromotionAt: s.demo_live_promotion_at || "",
    },
  });
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Oturum gerekli" }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const action = String(body.action || "");

  if (action === "toggle_auto_draft") {
    if (session.user.role !== "admin") {
      return NextResponse.json({ error: "Yalnızca yönetici bu ayarı değiştirebilir" }, { status: 403 });
    }
    const enabled = Boolean(body.enabled);
    const ddb = getDemoDb();
    await ddb.systemSetting.upsert({
      where: { key: "auto_draft_enabled" },
      update: { value: enabled ? "true" : "false" },
      create: { key: "auto_draft_enabled", value: enabled ? "true" : "false" },
    });
    revalidatePath("/");
    return NextResponse.json({
      ok: true,
      autoDraftEnabled: enabled,
      message: enabled
        ? "Otomatik Taslak modülü etkinleştirildi. Sipariş kartlarında görünecektir."
        : "Otomatik Taslak modülü devre dışı bırakıldı. Sipariş kartlarından gizlendi.",
    });
  }

  if (action === "test") {
    const agent = await getOfficeAgentStatus();
    if (agent.online) {
      try {
        const res = await dispatchToOfficeAgent("test_connection", { serverPath: String(body.serverPath || "") }, { timeoutMs: 25_000 });
        return NextResponse.json(res, { status: res.ok ? 200 : 400 });
      } catch (e: any) {
        return NextResponse.json({ ok: false, error: e?.message || "Ofis ajanı bağlantı testi başarısız" }, { status: 400 });
      }
    }
    const res = await testServerConnection(String(body.serverPath || ""));
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  }

  if (action === "index") {
    if (session.user.role !== "admin") return NextResponse.json({ error: "Yalnızca yönetici indeksleme başlatabilir" }, { status: 403 });
    try {
      if (body.serverPath !== undefined) {
        const ddb = getDemoDb();
        await ddb.systemSetting.upsert({
          where: { key: "demo_server_designs_path" },
          update: { value: String(body.serverPath).trim() },
          create: { key: "demo_server_designs_path", value: String(body.serverPath).trim() },
        });
      }
      const agent = await getOfficeAgentStatus();
      const targetPath = String(body.serverPath || "").trim();
      if (agent.online) {
        const res = await dispatchToOfficeAgent("index_server", { serverPath: targetPath }, { wait: false });
        return NextResponse.json({
          ok: true,
          queued: true,
          jobId: res.jobId,
          message: "İndeksleme işi Ofis Ajanına gönderildi! İlerlemeyi ofis Terminal ekranından izleyebilirsiniz; bittiğinde dosya sayısı otomatik güncellenecektir.",
        });
      }
      if (/^(\/Volumes\/|\\\\|[A-Za-z]:\\)/.test(targetPath)) {
        return NextResponse.json(
          { ok: false, error: "Bu klasör ofis içi yerel bir yoldur; indekslemek için Ofis Ajanı'nın çevrimiçi olması gerekir. Lütfen Terminal'de ofis ajanının çalıştığını kontrol edin." },
          { status: 400 },
        );
      }
      const res = await indexServerDesigns(targetPath);
      return NextResponse.json(res);
    } catch (e: any) {
      return NextResponse.json({ ok: false, error: e?.message || "İndeksleme hatası" }, { status: 400 });
    }
  }

  if (action === "save") {
    if (session.user.role !== "admin") return NextResponse.json({ error: "Yalnızca yönetici ayarları değiştirebilir" }, { status: 403 });
    const ddb = getDemoDb();
    const serverPath = String(body.serverPath ?? "").trim();
    const updates: Record<string, string> = {
      demo_server_designs_path: serverPath,
    };

    const outputKeys: [string, string][] = [
      ["previews", "demo_path_previews"],
      ["details", "demo_path_details"],
      ["approved", "demo_path_approved"],
      ["printReady", "demo_path_print_ready"],
      ["cache", "demo_path_cache"],
      ["logs", "demo_path_logs"],
    ];
    for (const [field, settingKey] of outputKeys) {
      if (body.paths?.[field]) {
        const rawOut = path.resolve(String(body.paths[field]));
        const validated = isDemoMode()
          ? validateOutputPath(rawOut, serverPath || path.join(DEMO_ROOT, "DESIGNS"), DEMO_ROOT)
          : rawOut;
        updates[settingKey] = validated;
      }
    }
    if (body.minPpi) updates.demo_min_ppi = String(body.minPpi);
    if (body.warnPpi) updates.demo_warn_ppi = String(body.warnPpi);
    if (body.printPpiMax) updates.demo_print_ppi_max = String(body.printPpiMax);
    if (body.maxFileGb) updates.demo_max_file_gb = String(body.maxFileGb);

    for (const [key, value] of Object.entries(updates)) {
      await ddb.systemSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
    }
    return NextResponse.json({ ok: true, message: "Server ve demo klasör ayarları kaydedildi." });
  }

  return NextResponse.json({ error: "Geçersiz işlem" }, { status: 400 });
}
