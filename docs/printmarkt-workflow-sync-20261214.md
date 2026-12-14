# PrintMarkt workflow sync

Release source: branch codex/pm-status-sync-current-20261214 (base 13a1908). User authorized GitHub publication and DKM production deployment on 2026-12-14. PrintMarkt receiver is already live as dkm-status-20261214.

When a placed PrintMarkt order is moved in DKM, queue the status atomically and send it to PrintMarkt using existing server-side credentials. Taslak and Onay Beklemede both map to awaiting_approval, as explicitly chosen by the user. Onaylandı maps to approved, printing stages to production, Paketlendi to packed, Kargolandı to shipped and Tamamlandı to completed. Cancellation/deletion/payment stages are excluded. Proof requests and non-PrintMarkt orders are excluded.

The exact externalId pm_<PrintMarkt order ID> is authoritative; DKM's own numeric order ID never identifies the PrintMarkt order. New moves after release synchronize; no historical backfill runs on startup.

Durable pending records, monotonic revision counters and blocked review records use existing SystemSetting rows, with parameterized batched PostgreSQL writes. Local status and queue commit/roll back together. Immediate delivery has a two-second deadline for one queued order; normal cron flushes remaining bulk events and retries outages. Existing server cron runs every ten minutes; visible client PM cron runs every sixty seconds. Demo mode cannot transmit. Redirects and non-PrintMarkt hosts cannot receive the API key. Fresh user move permissions are enforced before generating an event. No tracking/label/refund/payment requests are sent.

17 offline tests passed, including actual canonical status API handlers. PostgreSQL statement and rollback test passed on isolated tmpfs PostgreSQL. Cross-system JSON contract passed against actual PrintMarkt TestClient in an isolated in-memory environment. Sync/permissions modules pass strict TypeScript checks. Whole-tree TypeScript has 147 unchanged baseline diagnostics, zero added by this change; ignoreBuildErrors was not altered. Production build is not claimed tested.

Publish PrintMarkt's receiver before this sender. PrintMarkt endpoint: POST /api/admin/integrations/dkm/orders/{id}/status, with active admin X-API-Key and body {source_order_id,revision,event_id,status}. PM receiver excludes financial fields, rejects stale/mapping conflicts and protects terminal orders.

Changed production files: lib/printmarkt-status-sync.ts; app/actions.ts; app/api/update-status/route.ts; app/api/cron/sync/route.ts; components/kanban-board.tsx. Includes offline tests and this release note. No credentials, environment files, user uploads or database files are part of the release.

DKM hosting: DigitalOcean App Platform, app clownfish-app, component order-tracking-dashboard; GitHub main with autodeploy enabled. Active source before release is 13a1908, matching this branch's base. Publish with a normal non-force fast-forward; verify the resulting deployment is healthy before claiming completion. No live order needs to be moved for publication checks.

PrintMarkt production verification passed: schema ready, authentication enforced, admin receiver returned Order not found for a nonexistent order, financial fields rejected, public pages and previous PID/tracking/PDF features preserved. Automatic status propagation begins with new DKM workflow changes after the paired DKM deployment; no historical backfill runs.
