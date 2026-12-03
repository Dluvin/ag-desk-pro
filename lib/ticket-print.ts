import type { Prisma } from "@prisma/client";
import { PRINTABLE_STATUSES, type TicketStatus } from "@/lib/roles";

export const closedTicketPrintInclude = {
  organization: true,
  farmer: { include: { contacts: { orderBy: { name: "asc" as const } } } },
  pivot: true,
  asset: { include: { assetType: true } },
  technician: true,
  updates: { include: { user: true, photos: true }, orderBy: { createdAt: "asc" as const } },
  parts: { orderBy: { createdAt: "asc" as const } },
  labor: { orderBy: { createdAt: "asc" as const } },
  equipment: { orderBy: { createdAt: "asc" as const } },
  siteVisits: { orderBy: { startedAt: "asc" as const } },
  photos: { orderBy: { createdAt: "desc" as const } },
} satisfies Prisma.TicketInclude;

export const MAX_BATCH_PRINT = 75;

export function parseTicketIdList(value: string | string[] | undefined) {
  const raw = Array.isArray(value) ? value.join(",") : (value ?? "");
  const ids = raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return [...new Set(ids)].slice(0, MAX_BATCH_PRINT);
}

export function parsePrintableStatusParam(value: string | string[] | undefined): TicketStatus | undefined {
  const raw = (Array.isArray(value) ? value[0] : value)?.trim().toUpperCase();
  if (raw && PRINTABLE_STATUSES.includes(raw as TicketStatus)) return raw as TicketStatus;
  return undefined;
}

/** Repair done is the print-page default. `ALL` is the explicit all-printable filter. */
export function printListStatus(value: string | string[] | undefined): TicketStatus | "ALL" {
  const raw = (Array.isArray(value) ? value[0] : value)?.trim().toUpperCase();
  if (raw === "ALL") return "ALL";
  return parsePrintableStatusParam(value) ?? "REPAIR_DONE";
}

export function firstQueryValue(value: string | string[] | undefined) {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.trim() || undefined;
}

export function printSelectHref(opts?: { status?: TicketStatus | "ALL"; store?: string }) {
  const params = new URLSearchParams();
  if (opts?.status) params.set("status", opts.status);
  if (opts?.store) params.set("store", opts.store);
  const query = params.toString();
  return query ? `/tickets/print?${query}` : "/tickets/print";
}

export function printBatchHref(ids: string[], opts?: { status?: TicketStatus | "ALL"; store?: string }) {
  const params = new URLSearchParams();
  params.set("ids", ids.join(","));
  if (opts?.status) params.set("status", opts.status);
  if (opts?.store) params.set("store", opts.store);
  return `/tickets/print/batch?${params.toString()}`;
}
