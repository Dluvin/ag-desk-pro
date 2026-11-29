import { prisma } from "./prisma";
import type { SessionUser } from "./auth";
import { ticketWhere } from "./scope";
import { storeTicketWhere, ticketStoreName } from "./stores";
import { parseReportRange } from "./reports";
import { formatDuration, visitMinutes } from "./onsite";
import { getRevealMapSnapshot } from "./fleet";
import { ticketSiteName } from "./ticket-site";
import { STATUS_LABELS, TICKET_STATUSES } from "./roles";

function moneyTotal(
  rows: { quantity?: number; hours?: number; unitPrice?: number | null; unitRate?: number | null }[],
  kind: "parts" | "labor",
) {
  return rows.reduce((sum, row) => {
    const qty = kind === "parts" ? (row.quantity ?? 0) : (row.hours ?? 0);
    const rate = kind === "parts" ? (row.unitPrice ?? 0) : (row.unitRate ?? 0);
    return sum + qty * rate;
  }, 0);
}

function inRange(value: Date | string | null | undefined, start: Date, end: Date) {
  if (!value) return false;
  const date = value instanceof Date ? value : new Date(value);
  return date >= start && date <= end;
}

function ticketServiceAt(ticket: {
  scheduledAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
}) {
  return ticket.scheduledAt ?? ticket.closedAt ?? ticket.createdAt;
}

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  const weight = index - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function cycleBucketLabel(ms: number) {
  const days = ms / (24 * 60 * 60 * 1000);
  if (days < 1) return "Under 1 day";
  if (days < 3) return "1–3 days";
  if (days < 7) return "3–7 days";
  if (days < 14) return "1–2 weeks";
  if (days < 30) return "2–4 weeks";
  return "Over 4 weeks";
}

const CYCLE_BUCKETS = [
  "Under 1 day",
  "1–3 days",
  "3–7 days",
  "1–2 weeks",
  "2–4 weeks",
  "Over 4 weeks",
] as const;

function siteKind(ticket: {
  pivot: { name: string } | null;
  asset: { name: string; assetType: { name: string } } | null;
}) {
  if (ticket.pivot) return "Pivot";
  if (ticket.asset?.assetType?.name) return ticket.asset.assetType.name;
  if (ticket.asset) return "Asset";
  return "Unlocated";
}

export async function loadOpsDashboard(
  session: SessionUser,
  options: { store: string; from?: string; to?: string },
) {
  const range = parseReportRange(options.from, options.to);
  const storeFilter = storeTicketWhere(options.store);

  const tickets = await prisma.ticket.findMany({
    where: { ...ticketWhere(session), ...storeFilter },
    include: {
      farmer: { include: { store: true } },
      store: true,
      pivot: { select: { id: true, name: true } },
      asset: { include: { assetType: { select: { name: true } } } },
      technician: { select: { id: true, name: true } },
      parts: { select: { quantity: true, unitPrice: true } },
      labor: { select: { hours: true, unitRate: true, createdAt: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  const opened = tickets.filter((ticket) => inRange(ticketServiceAt(ticket), range.start, range.end));
  const closed = tickets.filter(
    (ticket) =>
      ticket.status === "COMPLETED" &&
      inRange(ticket.closedAt ?? ticket.scheduledAt ?? ticket.updatedAt, range.start, range.end),
  );
  const openNow = tickets.filter(
    (ticket) => ticket.status !== "COMPLETED" && ticket.status !== "CANCELLED",
  );

  const invoiceTotal = closed.reduce((sum, ticket) => sum + (ticket.invoiceAmount ?? 0), 0);
  const partsTotal = closed.reduce((sum, ticket) => sum + moneyTotal(ticket.parts, "parts"), 0);
  const laborHoursClosed = closed.reduce(
    (sum, ticket) => sum + ticket.labor.reduce((hrs, item) => hrs + item.hours, 0),
    0,
  );
  const laborMoneyClosed = closed.reduce((sum, ticket) => sum + moneyTotal(ticket.labor, "labor"), 0);

  const laborLoggedInRange = tickets.reduce((sum, ticket) => {
    return (
      sum +
      ticket.labor
        .filter((item) => inRange(item.createdAt, range.start, range.end))
        .reduce((hrs, item) => hrs + item.hours, 0)
    );
  }, 0);

  const cycleMs = closed
    .map((ticket) => {
      const start = ticket.createdAt.getTime();
      const end = (ticket.closedAt ?? ticket.updatedAt).getTime();
      return end >= start ? end - start : null;
    })
    .filter((value): value is number => value != null)
    .sort((a, b) => a - b);

  const cycleAvgMs = cycleMs.length
    ? cycleMs.reduce((sum, value) => sum + value, 0) / cycleMs.length
    : null;
  const cycleMedianMs = percentile(cycleMs, 0.5);
  const cycleP90Ms = percentile(cycleMs, 0.9);

  const cycleBuckets = CYCLE_BUCKETS.map((label) => ({
    label,
    count: cycleMs.filter((ms) => cycleBucketLabel(ms) === label).length,
  }));

  const byStatus = TICKET_STATUSES.map((status) => ({
    status,
    label: STATUS_LABELS[status],
    openNow: openNow.filter((ticket) => ticket.status === status).length,
    openedInRange: opened.filter((ticket) => ticket.status === status).length,
    closedInRange: closed.filter((ticket) => ticket.status === status).length,
  }));

  const techKeys = new Map<string, string>();
  for (const ticket of [...opened, ...closed]) {
    techKeys.set(ticket.technicianId ?? "unassigned", ticket.technician?.name ?? "Unassigned");
  }
  const byTechnician = [...techKeys.entries()]
    .map(([id, name]) => {
      const techClosed = closed.filter((ticket) => (ticket.technicianId ?? "unassigned") === id);
      const techOpened = opened.filter((ticket) => (ticket.technicianId ?? "unassigned") === id);
      const hours = techClosed.reduce(
        (sum, ticket) => sum + ticket.labor.reduce((hrs, item) => hrs + item.hours, 0),
        0,
      );
      const invoice = techClosed.reduce((sum, ticket) => sum + (ticket.invoiceAmount ?? 0), 0);
      const techCycles = techClosed
        .map((ticket) => {
          const start = ticket.createdAt.getTime();
          const end = (ticket.closedAt ?? ticket.updatedAt).getTime();
          return end >= start ? end - start : null;
        })
        .filter((value): value is number => value != null);
      const avgCycle =
        techCycles.length > 0
          ? techCycles.reduce((sum, value) => sum + value, 0) / techCycles.length
          : null;
      return {
        name,
        opened: techOpened.length,
        closed: techClosed.length,
        laborHours: hours,
        invoice,
        avgCycleMs: avgCycle,
      };
    })
    .sort((a, b) => b.closed - a.closed || b.opened - a.opened);

  const storeKeys = new Set<string>();
  for (const ticket of [...opened, ...closed]) {
    storeKeys.add(ticketStoreName(ticket) ?? "No store");
  }
  const byStore = [...storeKeys]
    .map((name) => {
      const storeClosed = closed.filter((ticket) => (ticketStoreName(ticket) ?? "No store") === name);
      const storeOpened = opened.filter((ticket) => (ticketStoreName(ticket) ?? "No store") === name);
      return {
        name,
        opened: storeOpened.length,
        closed: storeClosed.length,
        invoice: storeClosed.reduce((sum, ticket) => sum + (ticket.invoiceAmount ?? 0), 0),
        laborHours: storeClosed.reduce(
          (sum, ticket) => sum + ticket.labor.reduce((hrs, item) => hrs + item.hours, 0),
          0,
        ),
      };
    })
    .sort((a, b) => b.invoice - a.invoice || b.opened - a.opened);

  // Refresh Reveal → SiteVisit matching when possible (best-effort).
  let revealConfigured = false;
  let revealError: string | null = null;
  try {
    const snapshot = await getRevealMapSnapshot(session.organizationId, options.store);
    revealConfigured = snapshot.configured;
    revealError = snapshot.error;
  } catch (error) {
    revealError = error instanceof Error ? error.message : "Could not refresh Reveal GPS.";
  }

  const openVisits = await prisma.siteVisit.findMany({
    where: {
      endedAt: null,
      ticket: { organizationId: session.organizationId, ...storeFilter },
    },
    include: {
      technician: { select: { name: true } },
      ticket: {
        include: {
          farmer: { select: { name: true } },
          pivot: { select: { name: true } },
          asset: { include: { assetType: { select: { name: true } } } },
          store: true,
        },
      },
    },
    orderBy: { startedAt: "asc" },
  });

  const now = new Date();
  const onsiteNow = openVisits.map((visit) => {
    const kind = siteKind(visit.ticket);
    const minutes = visitMinutes(
      [{ startedAt: visit.startedAt, endedAt: visit.endedAt }],
      now,
    );
    return {
      id: visit.id,
      vehicleNumber: visit.vehicleNumber,
      technician: visit.technician?.name ?? "Unassigned",
      ticketId: visit.ticket.id,
      ticketNumber: visit.ticket.number,
      ticketTitle: visit.ticket.title,
      customer: visit.ticket.farmer.name,
      site: ticketSiteName(visit.ticket),
      siteKind: kind,
      meters: visit.metersFromPivot,
      startedAt: visit.startedAt,
      minutesOnSite: minutes,
      durationLabel: formatDuration(minutes * 60_000),
    };
  });

  const onsiteByKindMap = new Map<string, number>();
  for (const row of onsiteNow) {
    onsiteByKindMap.set(row.siteKind, (onsiteByKindMap.get(row.siteKind) || 0) + 1);
  }
  const onsiteByKind = [...onsiteByKindMap.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

  const visitsInRange = await prisma.siteVisit.findMany({
    where: {
      startedAt: { lte: range.end },
      OR: [{ endedAt: null }, { endedAt: { gte: range.start } }],
      ticket: { organizationId: session.organizationId, ...storeFilter },
    },
    select: { startedAt: true, endedAt: true },
  });

  const onsiteMinutesInRange = visitsInRange.reduce((sum, visit) => {
    const start = visit.startedAt < range.start ? range.start : visit.startedAt;
    const end = visit.endedAt && visit.endedAt < range.end ? visit.endedAt : range.end;
    if (end <= start) return sum;
    // Cap open visits at "now" when still open past range end? range.end is end of selected day.
    const cappedEnd = !visit.endedAt && end > now ? now : end;
    if (cappedEnd <= start) return sum;
    return sum + Math.round((cappedEnd.getTime() - start.getTime()) / 60_000);
  }, 0);

  return {
    range,
    workOrders: {
      opened: opened.length,
      closed: closed.length,
      openNow: openNow.length,
      invoiceTotal,
      partsTotal,
      byStatus,
      byStore,
      byTechnician,
    },
    labor: {
      hoursClosed: laborHoursClosed,
      moneyClosed: laborMoneyClosed,
      hoursLoggedInRange: laborLoggedInRange,
    },
    cycle: {
      sampleSize: cycleMs.length,
      avgMs: cycleAvgMs,
      medianMs: cycleMedianMs,
      p90Ms: cycleP90Ms,
      buckets: cycleBuckets,
    },
    onsite: {
      revealConfigured,
      revealError,
      activeCount: onsiteNow.length,
      minutesInRange: onsiteMinutesInRange,
      byKind: onsiteByKind,
      active: onsiteNow,
    },
  };
}

export function formatHours(value: number) {
  if (!Number.isFinite(value)) return "0";
  return value % 1 === 0 ? String(value) : value.toFixed(1);
}
