import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type CatalogKind = "part" | "labor" | "equipment";

type CatalogRow = {
  id: string;
  name: string;
  sku: string | null;
  source: string;
  active: boolean;
};

function authorized(request: Request) {
  const secret = process.env.INTERNAL_JOB_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const query = new URL(request.url).searchParams.get("secret") || "";
  return bearer === secret || query === secret;
}

async function resolveOrg() {
  return prisma.organization.findFirst({
    where: {
      OR: [
        { slug: "heartland-irrigation" },
        { slug: "demo-irrigation" },
        { name: { contains: "American Irrigation" } },
        { name: { contains: "Heartland" } },
      ],
    },
    select: { id: true, name: true, slug: true },
  });
}

function normalizeSku(sku: string | null | undefined) {
  return (sku ?? "").trim().toLowerCase();
}

async function loadRows(organizationId: string, kind: CatalogKind): Promise<CatalogRow[]> {
  const select = { id: true, name: true, sku: true, source: true, active: true } as const;
  if (kind === "part") {
    return prisma.catalogPart.findMany({ where: { organizationId }, select });
  }
  if (kind === "labor") {
    return prisma.catalogLabor.findMany({ where: { organizationId }, select });
  }
  return prisma.catalogEquipment.findMany({ where: { organizationId }, select });
}

type DedupeScope = "non-qb" | "all";

function pickKeep(group: CatalogRow[]) {
  const ranked = [...group].sort((a, b) => {
    const aQb = a.source === "QUICKBOOKS" ? 1 : 0;
    const bQb = b.source === "QUICKBOOKS" ? 1 : 0;
    if (aQb !== bQb) return bQb - aQb;
    if (a.active !== b.active) return Number(b.active) - Number(a.active);
    return a.name.localeCompare(b.name);
  });
  return ranked[0] ?? null;
}

async function analyzeKind(organizationId: string, kind: CatalogKind, scope: DedupeScope = "non-qb") {
  const rows = await loadRows(organizationId, kind);

  const bySku = new Map<string, CatalogRow[]>();
  for (const row of rows) {
    const key = normalizeSku(row.sku);
    if (!key) continue;
    const list = bySku.get(key) ?? [];
    list.push(row);
    bySku.set(key, list);
  }

  const duplicateSkus: Array<{
    sku: string;
    total: number;
    quickbooks: number;
    other: number;
    keepId: string | null;
    keepName: string | null;
    removeIds: string[];
    samples: Array<{ id: string; name: string; source: string; active: boolean }>;
  }> = [];

  let removable = 0;
  let rawDupeGroups = 0;
  for (const [sku, group] of bySku) {
    if (group.length < 2) continue;
    rawDupeGroups += 1;
    const qb = group.filter((row) => row.source === "QUICKBOOKS");
    const other = group.filter((row) => row.source !== "QUICKBOOKS");

    let keep: CatalogRow | null = null;
    let removeIds: string[] = [];

    if (scope === "non-qb") {
      // Only remove non-QB rows when a QuickBooks-synced item owns the SKU.
      if (qb.length === 0 || other.length === 0) continue;
      keep = pickKeep(qb);
      removeIds = other.map((row) => row.id);
    } else {
      // Collapse every duplicated SKU to a single kept row (prefer QB + active).
      keep = pickKeep(group);
      if (!keep) continue;
      removeIds = group.filter((row) => row.id !== keep!.id).map((row) => row.id);
    }

    if (!keep || removeIds.length === 0) continue;
    removable += removeIds.length;
    duplicateSkus.push({
      sku: group[0]?.sku?.trim() || sku,
      total: group.length,
      quickbooks: qb.length,
      other: other.length,
      keepId: keep.id,
      keepName: keep.name,
      removeIds,
      samples: group.slice(0, 8).map((row) => ({
        id: row.id,
        name: row.name,
        source: row.source,
        active: row.active,
      })),
    });
  }

  duplicateSkus.sort((a, b) => b.removeIds.length - a.removeIds.length || a.sku.localeCompare(b.sku));

  return {
    kind,
    scope,
    totalRows: rows.length,
    rawDupeGroups,
    skuGroupsWithDupes: duplicateSkus.length,
    removableNonQb: removable,
    removable: removable,
    sourceCounts: {
      QUICKBOOKS: rows.filter((row) => row.source === "QUICKBOOKS").length,
      OTHER: rows.filter((row) => row.source !== "QUICKBOOKS").length,
    },
    duplicateSkus,
  };
}

async function cleanupKind(
  organizationId: string,
  kind: CatalogKind,
  dryRun: boolean,
  scope: DedupeScope,
) {
  const report = await analyzeKind(organizationId, kind, scope);
  if (dryRun) return { ...report, deleted: 0, retargeted: 0, dryRun: true };

  let deleted = 0;
  let retargeted = 0;

  for (const group of report.duplicateSkus) {
    if (!group.keepId || group.removeIds.length === 0) continue;

    if (kind === "part") {
      const moved = await prisma.ticketPart.updateMany({
        where: { catalogPartId: { in: group.removeIds } },
        data: { catalogPartId: group.keepId },
      });
      retargeted += moved.count;
      const result = await prisma.catalogPart.deleteMany({
        where: { id: { in: group.removeIds }, organizationId },
      });
      deleted += result.count;
    } else if (kind === "labor") {
      const moved = await prisma.ticketLabor.updateMany({
        where: { catalogLaborId: { in: group.removeIds } },
        data: { catalogLaborId: group.keepId },
      });
      retargeted += moved.count;
      const result = await prisma.catalogLabor.deleteMany({
        where: { id: { in: group.removeIds }, organizationId },
      });
      deleted += result.count;
    } else {
      const moved = await prisma.ticketEquipment.updateMany({
        where: { catalogEquipmentId: { in: group.removeIds } },
        data: { catalogEquipmentId: group.keepId },
      });
      retargeted += moved.count;
      const result = await prisma.catalogEquipment.deleteMany({
        where: { id: { in: group.removeIds }, organizationId },
      });
      deleted += result.count;
    }
  }

  return { ...report, deleted, retargeted, dryRun: false };
}

function parseScope(request: Request, body?: { scope?: string } | null): DedupeScope {
  const fromUrl = new URL(request.url).searchParams.get("scope");
  const raw = (fromUrl || body?.scope || "all").trim().toLowerCase();
  return raw === "non-qb" ? "non-qb" : "all";
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const org = await resolveOrg();
  if (!org) return NextResponse.json({ error: "Organization not found." }, { status: 404 });
  const scope = parseScope(request);

  const [parts, labor, equipment] = await Promise.all([
    analyzeKind(org.id, "part", scope),
    analyzeKind(org.id, "labor", scope),
    analyzeKind(org.id, "equipment", scope),
  ]);

  return NextResponse.json({
    organization: org.name,
    slug: org.slug,
    scope,
    parts: {
      ...parts,
      duplicateSkus: parts.duplicateSkus.slice(0, 40),
      truncated: parts.duplicateSkus.length > 40,
    },
    labor: {
      ...labor,
      duplicateSkus: labor.duplicateSkus.slice(0, 20),
      truncated: labor.duplicateSkus.length > 20,
    },
    equipment: {
      ...equipment,
      duplicateSkus: equipment.duplicateSkus.slice(0, 20),
      truncated: equipment.duplicateSkus.length > 20,
    },
  });
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const org = await resolveOrg();
  if (!org) return NextResponse.json({ error: "Organization not found." }, { status: 404 });

  const url = new URL(request.url);
  const dryRun = url.searchParams.get("dryRun") === "1";
  const body = (await request.json().catch(() => null)) as { dryRun?: boolean; scope?: string } | null;
  const isDry = dryRun || Boolean(body?.dryRun);
  const scope = parseScope(request, body);

  const [parts, labor, equipment] = await Promise.all([
    cleanupKind(org.id, "part", isDry, scope),
    cleanupKind(org.id, "labor", isDry, scope),
    cleanupKind(org.id, "equipment", isDry, scope),
  ]);

  return NextResponse.json({
    organization: org.name,
    slug: org.slug,
    dryRun: isDry,
    scope,
    summary: {
      partsDeleted: parts.deleted,
      laborDeleted: labor.deleted,
      equipmentDeleted: equipment.deleted,
      ticketLinesRetargeted: parts.retargeted + labor.retargeted + equipment.retargeted,
      partSkuGroups: parts.skuGroupsWithDupes,
      laborSkuGroups: labor.skuGroupsWithDupes,
      equipmentSkuGroups: equipment.skuGroupsWithDupes,
      partsRemovable: parts.removable,
      laborRemovable: labor.removable,
      equipmentRemovable: equipment.removable,
    },
    parts: { ...parts, duplicateSkus: parts.duplicateSkus.slice(0, 15) },
    labor: { ...labor, duplicateSkus: labor.duplicateSkus.slice(0, 10) },
    equipment: { ...equipment, duplicateSkus: equipment.duplicateSkus.slice(0, 10) },
  });
}
