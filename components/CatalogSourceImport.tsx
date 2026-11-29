"use client";

import { useState } from "react";
import { ActionForm } from "@/components/ActionForm";
import { requestQbCatalogSyncAction } from "@/lib/qbwc-actions";

type Mode = "sync" | "csv";

type CatalogSourceImportProps = {
  kind: "parts" | "labor" | "equipment";
  syncEnabled: boolean;
  syncReady: boolean;
  syncPending: boolean;
  syncedAtLabel: string | null;
  lastError: string | null;
  qbCounts: { parts: number; labor: number; equipment: number };
  csvTemplateHref: string;
  csvTitle: string;
  csvHelp: React.ReactNode;
  csvForm: React.ReactNode;
};

export function CatalogSourceImport({
  kind,
  syncEnabled,
  syncReady,
  syncPending,
  syncedAtLabel,
  lastError,
  qbCounts,
  csvTemplateHref,
  csvTitle,
  csvHelp,
  csvForm,
}: CatalogSourceImportProps) {
  const [mode, setMode] = useState<Mode>(syncEnabled ? "sync" : "csv");

  return (
    <section>
      <h2 className="font-display text-xl">Add from QuickBooks</h2>
      <p className="mt-1 text-sm text-stone-600">
        Sync the live item list through Web Connector, or import a CSV / IIF export.
      </p>
      <div className="mt-3 inline-flex rounded-lg border border-stone-300 bg-stone-50 p-0.5 text-sm">
        <button
          type="button"
          onClick={() => setMode("sync")}
          className={`rounded-md px-3 py-1.5 font-medium ${
            mode === "sync" ? "bg-white text-emerald-900 shadow-sm" : "text-stone-600 hover:text-stone-900"
          }`}
        >
          Sync live
        </button>
        <button
          type="button"
          onClick={() => setMode("csv")}
          className={`rounded-md px-3 py-1.5 font-medium ${
            mode === "csv" ? "bg-white text-emerald-900 shadow-sm" : "text-stone-600 hover:text-stone-900"
          }`}
        >
          Import CSV
        </button>
      </div>

      {mode === "sync" ? (
        <div className="mt-3 space-y-3 rounded-xl border border-stone-200 bg-white p-4">
          {!syncEnabled ? (
            <p className="text-sm text-amber-900">
              QuickBooks Desktop is not on for this company. Ask platform to enable it under connectors, or use Import
              CSV.
            </p>
          ) : (
            <>
              <p className="text-sm text-stone-700">
                Pulls Products and Services from the open QuickBooks company file into Ag Desk:
              </p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-stone-600">
                <li>Inventory / non-inventory → Parts</li>
                <li>Service items → Labor</li>
                <li>Other charge / fixed asset → Equipment</li>
              </ul>
              <p className="text-sm text-stone-700">
                QuickBooks-sourced {kind}:{" "}
                {kind === "parts"
                  ? qbCounts.parts.toLocaleString()
                  : kind === "labor"
                    ? qbCounts.labor.toLocaleString()
                    : qbCounts.equipment.toLocaleString()}{" "}
                on file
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
                  <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white">
                    Queue live sync
                  </button>
                  <p className="mt-2 text-xs text-stone-500">
                    Then run <strong>Update Selected</strong> on AGDESKPRO in QuickBooks Web Connector. Matching names
                    update; new names are added. Manual catalog rows are left alone.
                  </p>
                </ActionForm>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="mt-3">
          <h3 className="text-sm font-semibold text-stone-800">{csvTitle}</h3>
          {csvHelp}
          <p className="mt-2 text-sm">
            <a href={csvTemplateHref} className="text-emerald-800 hover:underline">
              Download a sample CSV
            </a>
          </p>
          {csvForm}
        </div>
      )}
    </section>
  );
}
