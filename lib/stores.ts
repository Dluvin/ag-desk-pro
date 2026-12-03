import type { Prisma } from "@prisma/client";

export const STORE_ALL = "all";
export const STORE_NONE = "none";

export type StoreOption = { id: string; name: string };

export function parseStoreParam(value: string | undefined, stores: StoreOption[]) {
  const selected = (value ?? STORE_ALL).trim() || STORE_ALL;
  if (selected === STORE_ALL || selected === STORE_NONE) return selected;
  return stores.some((store) => store.id === selected) ? selected : STORE_ALL;
}

/**
 * Pick the store filter for a page.
 * 1. Any `store` query param (all, none, or a store id) is an explicit choice and wins.
 * 2. With no param, use the staff member's default store when it is one of `stores`.
 * 3. Otherwise show all stores.
 */
export function resolveStoreSelection(
  param: string | string[] | undefined,
  stores: StoreOption[],
  defaultStoreId: string | null | undefined,
) {
  const raw = (Array.isArray(param) ? param[0] : param)?.trim();
  if (raw) return parseStoreParam(raw, stores);
  if (defaultStoreId && stores.some((store) => store.id === defaultStoreId)) return defaultStoreId;
  return STORE_ALL;
}

export function storeFarmerWhere(selected: string): Prisma.FarmerWhereInput {
  if (selected === STORE_ALL) return {};
  if (selected === STORE_NONE) return { storeId: null };
  return { storeId: selected };
}

export function storeFarmWhere(selected: string): Prisma.FarmWhereInput {
  return { farmer: storeFarmerWhere(selected) };
}

export function storeTicketWhere(selected: string): Prisma.TicketWhereInput {
  if (selected === STORE_ALL) return {};
  if (selected === STORE_NONE) {
    return { storeId: null, farmer: { storeId: null } };
  }
  return {
    OR: [{ storeId: selected }, { storeId: null, farmer: { storeId: selected } }],
  };
}

export function ticketStoreName(ticket: {
  store?: { name: string } | null;
  farmer?: { store?: { name: string } | null } | null;
}) {
  return ticket.store?.name ?? ticket.farmer?.store?.name ?? null;
}

export function storePivotWhere(selected: string): Prisma.PivotWhereInput {
  if (selected === STORE_ALL) return {};
  if (selected === STORE_NONE) return { farmer: { storeId: null } };
  return { farmer: { storeId: selected } };
}

export function storeAssetWhere(selected: string): Prisma.AssetWhereInput {
  if (selected === STORE_ALL) return {};
  if (selected === STORE_NONE) return { farmer: { storeId: null } };
  return { farmer: { storeId: selected } };
}

export function vehicleEffectiveStoreId(
  vehicleStoreId: string | null | undefined,
  staffStoreId: string | null | undefined,
) {
  return vehicleStoreId ?? staffStoreId ?? null;
}

export function matchesSelectedStore(effectiveStoreId: string | null, selected: string) {
  if (selected === STORE_ALL) return true;
  if (selected === STORE_NONE) return effectiveStoreId == null;
  return effectiveStoreId === selected;
}

export function resolvedTicketStoreId(ticket: {
  storeId?: string | null;
  farmer?: { storeId?: string | null } | null;
}) {
  return ticket.storeId ?? ticket.farmer?.storeId ?? null;
}

export function storeQuery(selected: string) {
  return `?store=${encodeURIComponent(selected)}`;
}
