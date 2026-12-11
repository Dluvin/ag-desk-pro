import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ROLES, vehicleGpsStoreFilter } from "@/lib/roles";
import { getDefaultStoreId } from "@/lib/default-store";
import { getRevealMapSnapshot } from "@/lib/fleet";
import { parseStoreParam } from "@/lib/stores";
import { loadOrgPlan } from "@/lib/org-plan";
import { showVehicleGps } from "@/lib/plans";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }
  if (session.role === ROLES.FARMER) {
    return NextResponse.json({ configured: false, pins: [], error: null });
  }
  const plan = await loadOrgPlan(session.organizationId);
  if (!plan || !showVehicleGps(plan.org)) {
    return NextResponse.json({ configured: false, pins: [], error: null });
  }

  const stores = await prisma.store.findMany({
    where: { organizationId: session.organizationId },
    select: { id: true, name: true },
  });
  const requestedStore = parseStoreParam(new URL(request.url).searchParams.get("store") ?? undefined, stores);
  const ownStoreId = await getDefaultStoreId(session);
  const selectedStore = vehicleGpsStoreFilter(session.role, requestedStore, ownStoreId);
  const snapshot = await getRevealMapSnapshot(session.organizationId, selectedStore);
  return NextResponse.json(snapshot);
}
