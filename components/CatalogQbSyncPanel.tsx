import { ActionForm } from "@/components/ActionForm";
import { requestQbCatalogSyncAction } from "@/lib/qbwc-actions";

type CatalogQbSyncPanelProps = {
  kind: "parts" | "labor" | "equipment";
  syncEnabled: boolean;
  syncReady: boolean;
  syncPending: boolean;
  syncedAtLabel: string | null;
  lastError: string | null;
  qbCounts: { parts: number; labor: number; equipment: number };
};

/** Optional live Web Connector sync — sits beside the existing CSV import. */
export function CatalogQbSyncPanel({
  kind,
  syncEnabled,
  syncReady,
  syncPending,
  syncedAtLabel,
  lastError,
  qbCounts,
}: CatalogQbSyncPanelProps) {
  if (!syncEnabled) return null;

  const count =
    kind === "parts" ? qbCounts.parts : kind === "labor" ? qbCounts.labor : qbCounts.equipment;

  return (
    <section>
      <h2 className="font-display text-xl">Sync from QuickBooks Desktop</h2>
      <p className="mt-2 text-sm text-stone-600">
        Optional: pull the live item list through Web Connector. Inventory → parts; Service items → labor and
        equipment. If this company has never synced items, the next AGDESKPRO Web Connector update will start
        automatically. You can still use the CSV import below.
      </p>
      <div className="mt-3 space-y-3 rounded-xl border border-stone-200 bg-white p-4">
        <p className="text-sm text-stone-700">
          QuickBooks-sourced {kind}: {count.toLocaleString()} on file
          {syncedAtLabel ? ` · last sync ${syncedAtLabel}` : " · not synced yet"}
          {syncPending ? " · sync waiting for Web Connector" : ""}
        </p>
        {lastError ? <p className="text-sm text-red-700">{lastError}</p> : null}
        {!syncReady ? (
          <p className="text-sm text-amber-900">
            Set the Web Connector password under{" "}
            <a href="/reveal" className="font-semibold text-emerald-800 hover:underline">
              Connectors
            </a>{" "}
            and add AGDESKPRO.qwc first.
          </p>
        ) : (
          <ActionForm action={requestQbCatalogSyncAction}>
            <button className="rounded-lg border border-emerald-800 px-4 py-2 text-sm font-semibold text-emerald-900 hover:bg-emerald-50">
              Queue live sync
            </button>
            <p className="mt-2 text-xs text-stone-500">
              Then run <strong>Update Selected</strong> on <span className="font-mono">AGDESKPRO</span> (not the
              American Irrigation calendar app). An empty request in the log means nothing was queued yet.
            </p>
          </ActionForm>
        )}
      </div>
    </section>
  );
}
