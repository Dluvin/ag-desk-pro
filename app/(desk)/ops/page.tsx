import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAdmin } from "@/lib/roles";
import { selectedStoreFor } from "@/lib/default-store";
import { formatMoney } from "@/lib/money";
import { formatDuration } from "@/lib/onsite";
import { formatHours, loadOpsDashboard } from "@/lib/ops-dashboard";
import { StatusBadge } from "@/components/Badges";
import { ReportDateForm, ReportStoreFilter, Stat, TableCard } from "@/components/ReportUi";
import { getRequestLocale } from "@/lib/user-locale";
import { t } from "@/lib/i18n";

function cycleLabel(ms: number | null) {
  if (ms == null) return "—";
  return formatDuration(ms);
}

export default async function OpsDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ store?: string; from?: string; to?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!isAdmin(session.role)) redirect("/dispatch");

  const query = await searchParams;
  const locale = await getRequestLocale();
  const stores = await prisma.store.findMany({
    where: { organizationId: session.organizationId },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const selectedStore = await selectedStoreFor(session, query.store, stores);
  const ops = await loadOpsDashboard(session, {
    store: selectedStore,
    from: query.from,
    to: query.to,
  });

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl">{t(locale, "ops.title")}</h1>
          <p className="mt-1 text-stone-600">
            {t(locale, "ops.intro", { from: ops.range.from, to: ops.range.to })}
          </p>
        </div>
        <Link
          href="/reports"
          className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-semibold"
        >
          {t(locale, "ops.openReports")}
        </Link>
      </div>

      <ReportDateForm from={ops.range.from} to={ops.range.to} store={selectedStore} />
      <ReportStoreFilter
        stores={stores}
        selected={selectedStore}
        pathname="/ops"
        from={ops.range.from}
        to={ops.range.to}
        show
      />

      <section className="mt-8">
        <h2 className="font-display text-xl">{t(locale, "ops.workOrders")}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t(locale, "ops.openedInRange")} value={String(ops.workOrders.opened)} />
          <Stat label={t(locale, "ops.closedInRange")} value={String(ops.workOrders.closed)} />
          <Stat label={t(locale, "ops.openNow")} value={String(ops.workOrders.openNow)} />
          <Stat label={t(locale, "ops.invoiceTotal")} value={formatMoney(ops.workOrders.invoiceTotal)} />
          <Stat label={t(locale, "ops.partsTotal")} value={formatMoney(ops.workOrders.partsTotal)} />
          <Stat label={t(locale, "ops.laborHoursClosed")} value={formatHours(ops.labor.hoursClosed)} />
          <Stat label={t(locale, "ops.laborMoneyClosed")} value={formatMoney(ops.labor.moneyClosed)} />
          <Stat label={t(locale, "ops.laborLogged")} value={formatHours(ops.labor.hoursLoggedInRange)} />
        </div>
      </section>

      <section className="mt-10">
        <h2 className="font-display text-xl">{t(locale, "ops.cycleTitle")}</h2>
        <p className="mt-1 text-sm text-stone-600">{t(locale, "ops.cycleHelp")}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t(locale, "ops.cycleSample")} value={String(ops.cycle.sampleSize)} />
          <Stat label={t(locale, "ops.cycleAvg")} value={cycleLabel(ops.cycle.avgMs)} />
          <Stat label={t(locale, "ops.cycleMedian")} value={cycleLabel(ops.cycle.medianMs)} />
          <Stat label={t(locale, "ops.cycleP90")} value={cycleLabel(ops.cycle.p90Ms)} />
        </div>
        <TableCard title={t(locale, "ops.cycleBuckets")} className="mt-6">
          <table className="w-full text-left text-sm">
            <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-3 py-2">{t(locale, "ops.bucket")}</th>
                <th className="px-3 py-2">{t(locale, "ops.closedCount")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {ops.cycle.sampleSize === 0 ? (
                <tr>
                  <td colSpan={2} className="px-3 py-4 text-stone-600">
                    {t(locale, "ops.noClosed")}
                  </td>
                </tr>
              ) : (
                ops.cycle.buckets.map((row) => (
                  <tr key={row.label}>
                    <td className="px-3 py-2">{row.label}</td>
                    <td className="px-3 py-2">{row.count}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableCard>
      </section>

      <section className="mt-10 grid gap-6 lg:grid-cols-2">
        <TableCard title={t(locale, "ops.byStatus")}>
          <table className="w-full text-left text-sm">
            <thead className="bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-3 py-2">{t(locale, "dispatch.status")}</th>
                <th className="px-3 py-2">{t(locale, "ops.openNow")}</th>
                <th className="px-3 py-2">{t(locale, "ops.openedInRange")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {ops.workOrders.byStatus.map((row) => (
                <tr key={row.status}>
                  <td className="px-3 py-2">
                    <StatusBadge status={row.status} />
                  </td>
                  <td className="px-3 py-2">{row.openNow}</td>
                  <td className="px-3 py-2">{row.openedInRange}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>

        <TableCard title={t(locale, "ops.byStore")} scroll>
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-3 py-2">{t(locale, "common.store")}</th>
                <th className="px-3 py-2">{t(locale, "common.opened")}</th>
                <th className="px-3 py-2">{t(locale, "common.closed")}</th>
                <th className="px-3 py-2">{t(locale, "common.hours")}</th>
                <th className="px-3 py-2">{t(locale, "common.invoice")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {ops.workOrders.byStore.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-stone-600">
                    {t(locale, "ops.noneInRange")}
                  </td>
                </tr>
              ) : (
                ops.workOrders.byStore.map((row) => (
                  <tr key={row.name}>
                    <td className="px-3 py-2">{row.name}</td>
                    <td className="px-3 py-2">{row.opened}</td>
                    <td className="px-3 py-2">{row.closed}</td>
                    <td className="px-3 py-2">{formatHours(row.laborHours)}</td>
                    <td className="px-3 py-2">{formatMoney(row.invoice)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableCard>
      </section>

      <TableCard title={t(locale, "ops.byTechnician")} className="mt-6" scroll>
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 z-10 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-3 py-2">{t(locale, "common.technician")}</th>
              <th className="px-3 py-2">{t(locale, "common.opened")}</th>
              <th className="px-3 py-2">{t(locale, "common.closed")}</th>
              <th className="px-3 py-2">{t(locale, "common.hours")}</th>
              <th className="px-3 py-2">{t(locale, "common.invoice")}</th>
              <th className="px-3 py-2">{t(locale, "ops.avgCycle")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {ops.workOrders.byTechnician.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-stone-600">
                  {t(locale, "ops.noneInRange")}
                </td>
              </tr>
            ) : (
              ops.workOrders.byTechnician.map((row) => (
                <tr key={row.name}>
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2">{row.opened}</td>
                  <td className="px-3 py-2">{row.closed}</td>
                  <td className="px-3 py-2">{formatHours(row.laborHours)}</td>
                  <td className="px-3 py-2">{formatMoney(row.invoice)}</td>
                  <td className="px-3 py-2">{cycleLabel(row.avgCycleMs)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableCard>

      <section className="mt-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-xl">{t(locale, "ops.onsiteTitle")}</h2>
            <p className="mt-1 text-sm text-stone-600">{t(locale, "ops.onsiteHelp")}</p>
          </div>
          {ops.onsite.revealConfigured ? (
            <Link
              href="/vehicles"
              className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-semibold"
            >
              {t(locale, "ops.vehicles")}
            </Link>
          ) : (
            <Link
              href="/reveal"
              className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-semibold"
            >
              {t(locale, "ops.connectReveal")}
            </Link>
          )}
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label={t(locale, "ops.onsiteNow")} value={String(ops.onsite.activeCount)} />
          <Stat
            label={t(locale, "ops.onsiteHoursRange")}
            value={formatDuration(ops.onsite.minutesInRange * 60_000)}
          />
          <Stat
            label={t(locale, "ops.revealStatus")}
            value={
              ops.onsite.revealConfigured
                ? t(locale, "ops.revealConnected")
                : t(locale, "ops.revealNotConnected")
            }
          />
          <Stat
            label={t(locale, "ops.siteKinds")}
            value={
              ops.onsite.byKind.length
                ? ops.onsite.byKind.map((row) => `${row.kind} ${row.count}`).join(" · ")
                : "—"
            }
          />
        </div>

        {ops.onsite.revealError ? (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            {ops.onsite.revealError}
          </p>
        ) : null}

        <TableCard title={t(locale, "ops.onsiteActive")} className="mt-6" scroll>
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-3 py-2">{t(locale, "ops.vehicle")}</th>
                <th className="px-3 py-2">{t(locale, "common.technician")}</th>
                <th className="px-3 py-2">{t(locale, "ops.site")}</th>
                <th className="px-3 py-2">{t(locale, "ops.kind")}</th>
                <th className="px-3 py-2">{t(locale, "ops.onSiteFor")}</th>
                <th className="px-3 py-2">{t(locale, "tickets.colWo")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {ops.onsite.active.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-stone-600">
                    {ops.onsite.revealConfigured
                      ? t(locale, "ops.noVehiclesOnsite")
                      : t(locale, "ops.onsiteNeedsReveal")}
                  </td>
                </tr>
              ) : (
                ops.onsite.active.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2 font-medium">{row.vehicleNumber}</td>
                    <td className="px-3 py-2">{row.technician}</td>
                    <td className="px-3 py-2">
                      <span className="block">{row.site}</span>
                      <span className="text-stone-500">{row.customer}</span>
                    </td>
                    <td className="px-3 py-2">{row.siteKind}</td>
                    <td className="px-3 py-2">
                      {row.durationLabel}
                      {row.meters != null ? (
                        <span className="block text-xs text-stone-500">
                          {Math.round(row.meters)} m
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <Link
                        href={`/tickets/${row.ticketId}`}
                        className="font-medium text-emerald-900 hover:underline"
                      >
                        #{row.ticketNumber} {row.ticketTitle}
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableCard>
      </section>
    </div>
  );
}
