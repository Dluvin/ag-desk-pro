import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { ROLES } from "@/lib/roles";
import type { SessionUser } from "@/lib/auth";
import { resolveStoreSelection, type StoreOption } from "@/lib/stores";

const loadUserStoreId = cache(async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { storeId: true } });
  return user?.storeId ?? null;
});

/** Signed-in staff member's default (home) store, read fresh so edits apply without re-login. */
export async function getDefaultStoreId(session: SessionUser) {
  if (session.role === ROLES.FARMER) return null;
  return loadUserStoreId(session.userId);
}

/**
 * Store filter for a page: explicit `?store=` wins, else the staff member's default store
 * (only if it is among the `stores` they can see), else all stores.
 */
export async function selectedStoreFor(
  session: SessionUser,
  param: string | string[] | undefined,
  stores: StoreOption[],
) {
  const raw = (Array.isArray(param) ? param[0] : param)?.trim();
  const defaultStoreId = raw ? null : await getDefaultStoreId(session);
  return resolveStoreSelection(param, stores, defaultStoreId);
}
