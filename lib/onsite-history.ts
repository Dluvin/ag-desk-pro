import { prisma } from "./prisma";
import { metersBetween } from "./geo";
import { fetchRevealGpsHistory, listRevealVehicles, type RevealHistoryPoint } from "./reveal";

const MIN_VISIT_MS = 2 * 60 * 1000;
const GAP_MS = 15 * 60 * 1000;
const CHUNK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_HISTORY_MS = 365 * 24 * 60 * 60 * 1000;
const OVERLAP_SLACK_MS = 5 * 60 * 1000;

export type OnsiteHistoryBackfillResult = {
  vehiclesScanned: number;
  historyChunks: number;
  pointsRead: number;
  ticketsConsidered: number;
  visitsCreated: number;
  visitsSkipped: number;
  errors: string[];
};

type LocatedTicket = {
  id: string;
  number: number;
  lat: number;
  lng: number;
  technicianId: string | null;
  windowStart: number;
  windowEnd: number;
};

function dayBounds(date: Date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function ticketWindow(ticket: {
  scheduledAt: Date | null;
  createdAt: Date;
  closedAt: Date | null;
}) {
  const anchor = ticket.scheduledAt ?? ticket.createdAt;
  const { start } = dayBounds(anchor);
  const end = ticket.closedAt
    ? new Date(Math.max(ticket.closedAt.getTime(), start.getTime() + 60 * 60 * 1000))
    : new Date(start.getTime() + 36 * 60 * 60 * 1000);
  // Give a little morning/evening slack for early/late arrivals.
  return {
    windowStart: start.getTime() - 6 * 60 * 60 * 1000,
    windowEnd: end.getTime() + 6 * 60 * 60 * 1000,
  };
}

function clusterVisits(points: RevealHistoryPoint[], radiusMeters: number, ticket: LocatedTicket) {
  const onsite = points.filter((point) => {
    const t = point.at.getTime();
    if (t < ticket.windowStart || t > ticket.windowEnd) return false;
    return metersBetween(point.lat, point.lng, ticket.lat, ticket.lng) <= radiusMeters;
  });
  if (!onsite.length) return [] as { startedAt: Date; endedAt: Date; meters: number }[];

  const clusters: { startedAt: Date; endedAt: Date; meters: number }[] = [];
  let startedAt = onsite[0].at;
  let endedAt = onsite[0].at;
  let nearest = metersBetween(onsite[0].lat, onsite[0].lng, ticket.lat, ticket.lng);

  for (let i = 1; i < onsite.length; i += 1) {
    const point = onsite[i];
    const gap = point.at.getTime() - endedAt.getTime();
    const meters = metersBetween(point.lat, point.lng, ticket.lat, ticket.lng);
    if (gap <= GAP_MS) {
      endedAt = point.at;
      nearest = Math.min(nearest, meters);
      continue;
    }
    if (endedAt.getTime() - startedAt.getTime() >= MIN_VISIT_MS) {
      clusters.push({ startedAt, endedAt, meters: nearest });
    }
    startedAt = point.at;
    endedAt = point.at;
    nearest = meters;
  }
  if (endedAt.getTime() - startedAt.getTime() >= MIN_VISIT_MS) {
    clusters.push({ startedAt, endedAt, meters: nearest });
  }
  return clusters;
}

async function loadLocatedTickets(organizationId: string, options?: { storeId?: string | null; since?: Date }) {
  const tickets = await prisma.ticket.findMany({
    where: {
      organizationId,
      ...(options?.storeId ? { storeId: options.storeId } : {}),
      ...(options?.since
        ? {
            OR: [
              { scheduledAt: { gte: options.since } },
              { createdAt: { gte: options.since } },
              { closedAt: { gte: options.since } },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      number: true,
      technicianId: true,
      scheduledAt: true,
      createdAt: true,
      closedAt: true,
      pivot: { select: { latitude: true, longitude: true } },
      asset: { select: { latitude: true, longitude: true } },
    },
  });

  const located: LocatedTicket[] = [];
  for (const ticket of tickets) {
    const lat = ticket.pivot?.latitude ?? ticket.asset?.latitude;
    const lng = ticket.pivot?.longitude ?? ticket.asset?.longitude;
    if (lat == null || lng == null) continue;
    const window = ticketWindow(ticket);
    located.push({
      id: ticket.id,
      number: ticket.number,
      lat,
      lng,
      technicianId: ticket.technicianId,
      windowStart: window.windowStart,
      windowEnd: window.windowEnd,
    });
  }
  return located;
}

/**
 * Pull Reveal GPS history and write SiteVisit rows for open and closed work orders
 * whose pivot/asset pin was within the onsite radius while a truck was there.
 */
export async function backfillOnsiteFromRevealHistory(
  organizationId: string,
  options?: {
    sinceDays?: number;
    storeId?: string | null;
    vehicleNumbers?: string[];
    concurrency?: number;
  },
): Promise<OnsiteHistoryBackfillResult> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) throw new Error("Company not found.");
  const radiusMeters = org.revealOnsiteMeters || 400;
  const sinceDays = Math.min(Math.max(options?.sinceDays ?? 180, 1), 365);
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
  const oldestAllowed = new Date(Date.now() - MAX_HISTORY_MS + 60_000);
  const effectiveSince = since.getTime() < oldestAllowed.getTime() ? oldestAllowed : since;

  const tickets = await loadLocatedTickets(organizationId, {
    storeId: options?.storeId,
    since: effectiveSince,
  });

  const result: OnsiteHistoryBackfillResult = {
    vehiclesScanned: 0,
    historyChunks: 0,
    pointsRead: 0,
    ticketsConsidered: tickets.length,
    visitsCreated: 0,
    visitsSkipped: 0,
    errors: [],
  };
  if (!tickets.length) return result;

  const techByVehicle = new Map(
    (
      await prisma.user.findMany({
        where: { organizationId, revealVehicleNumber: { not: null } },
        select: { id: true, revealVehicleNumber: true },
      })
    )
      .filter((row) => row.revealVehicleNumber)
      .map((row) => [row.revealVehicleNumber as string, row.id]),
  );

  let vehicles = options?.vehicleNumbers?.length
    ? options.vehicleNumbers.map((number) => ({ number, name: number }))
    : [];
  if (!vehicles.length) {
    try {
      vehicles = await listRevealVehicles(organizationId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(`Vehicle list: ${message.slice(0, 180)}`);
    }
  }
  if (!vehicles.length) {
    vehicles = await prisma.revealVehicle.findMany({
      where: { organizationId, active: true },
      select: { number: true, name: true },
    });
  }
  if (!vehicles.length) {
    result.errors.push("No Reveal vehicles available to scan.");
    return result;
  }
  // Prefer trucks linked to technicians first (more relevant), then the rest.
  vehicles = [...vehicles].sort((a, b) => {
    const aLinked = techByVehicle.has(a.number) ? 0 : 1;
    const bLinked = techByVehicle.has(b.number) ? 0 : 1;
    return aLinked - bLinked || a.number.localeCompare(b.number);
  });

  const rangeStart = Math.min(...tickets.map((t) => t.windowStart), effectiveSince.getTime());
  const rangeEnd = Math.min(Date.now(), Math.max(...tickets.map((t) => t.windowEnd)));

  const existing = await prisma.siteVisit.findMany({
    where: { ticketId: { in: tickets.map((t) => t.id) } },
    select: { ticketId: true, vehicleNumber: true, startedAt: true, endedAt: true },
  });
  const existingKeys = new Set(
    existing.map(
      (visit) =>
        `${visit.ticketId}|${visit.vehicleNumber}|${visit.startedAt.getTime()}|${visit.endedAt?.getTime() ?? 0}`,
    ),
  );

  function overlapsExisting(ticketId: string, vehicleNumber: string, startedAt: Date, endedAt: Date) {
    for (const visit of existing) {
      if (visit.ticketId !== ticketId || visit.vehicleNumber !== vehicleNumber) continue;
      const vStart = visit.startedAt.getTime();
      const vEnd = (visit.endedAt ?? visit.startedAt).getTime();
      if (
        Math.abs(vStart - startedAt.getTime()) <= OVERLAP_SLACK_MS ||
        Math.abs(vEnd - endedAt.getTime()) <= OVERLAP_SLACK_MS ||
        (startedAt.getTime() <= vEnd && endedAt.getTime() >= vStart)
      ) {
        return true;
      }
    }
    return existingKeys.has(`${ticketId}|${vehicleNumber}|${startedAt.getTime()}|${endedAt.getTime()}`);
  }

  const concurrency = Math.min(Math.max(options?.concurrency ?? 2, 1), 4);
  let vehicleIndex = 0;

  async function processVehicle(vehicleNumber: string) {
    result.vehiclesScanned += 1;
    const technicianId = techByVehicle.get(vehicleNumber) ?? null;
    for (let cursor = rangeStart; cursor < rangeEnd; cursor += CHUNK_MS) {
      const chunkStart = new Date(cursor);
      const chunkEnd = new Date(Math.min(cursor + CHUNK_MS, rangeEnd));
      if (chunkEnd.getTime() <= chunkStart.getTime()) continue;
      let points: RevealHistoryPoint[] = [];
      try {
        points = await fetchRevealGpsHistory(organizationId, vehicleNumber, chunkStart, chunkEnd);
        result.historyChunks += 1;
        result.pointsRead += points.length;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.errors.push(`${vehicleNumber}: ${message.slice(0, 180)}`);
        continue;
      }
      if (!points.length) continue;

      const candidates = tickets.filter(
        (ticket) => ticket.windowEnd >= chunkStart.getTime() && ticket.windowStart <= chunkEnd.getTime(),
      );
      for (const ticket of candidates) {
        // Prefer the assigned tech's truck when the ticket has a lead tech.
        if (ticket.technicianId && technicianId && ticket.technicianId !== technicianId) {
          // Still allow other trucks — skip this preference filter so helpers' trucks count too.
        }
        const clusters = clusterVisits(points, radiusMeters, ticket);
        for (const cluster of clusters) {
          if (overlapsExisting(ticket.id, vehicleNumber, cluster.startedAt, cluster.endedAt)) {
            result.visitsSkipped += 1;
            continue;
          }
          await prisma.siteVisit.create({
            data: {
              ticketId: ticket.id,
              technicianId: technicianId ?? ticket.technicianId,
              vehicleNumber,
              startedAt: cluster.startedAt,
              endedAt: cluster.endedAt,
              lastSeenAt: cluster.endedAt,
              metersFromPivot: cluster.meters,
            },
          });
          existing.push({
            ticketId: ticket.id,
            vehicleNumber,
            startedAt: cluster.startedAt,
            endedAt: cluster.endedAt,
          });
          existingKeys.add(
            `${ticket.id}|${vehicleNumber}|${cluster.startedAt.getTime()}|${cluster.endedAt.getTime()}`,
          );
          result.visitsCreated += 1;
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(vehicles.length, 1)) }, async () => {
    while (vehicleIndex < vehicles.length) {
      const current = vehicles[vehicleIndex];
      vehicleIndex += 1;
      await processVehicle(current.number);
    }
  });
  await Promise.all(workers);
  return result;
}
