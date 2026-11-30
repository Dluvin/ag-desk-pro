import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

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

type CatalogKind = "part" | "labor" | "equipment";

function normalizeSku(sku: string | null | undefined) {
  return (sku ?? "").trim().toLowerCase();
}

async function analyzeKind(organizationId: string, kind: CatalogKind) {
  const rows =
    kind === "part"
      ? await prisma.catalogPart.findMany({
          where: { organizationId },
          select: {
            id: true,
            name: true,
            sku: true,
            source: true,
            active: true,
            _count: { select: { ticketParts: true } },
          },
        })
      : kind === "labor"
        ? await prisma.catalogLabor.findMany({
            where: { organizationId },
            select: {
              id: true,
              name: true,
              sku: true,
              source: true,
              active: true,
              _count: { select: { ticketLabor: true } },
            },
          })
        : await prisma.catalogEquipment.findMany({
            where: { organizationId },
            select: {
              id: true,
              name: true,
              sku: true,
              source: true,
              active: true,
              _count: { select: { ticketEquipment: true } },
            },
          });

  const bySku = new Map<string, typeof rows>();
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
    removeIds: string[];
    samples: Array<{ id: string; name: string; source: string; active: boolean }>;
  }> = [];

  let removable = 0;
  for (const [sku, group] of bySku) {
    if (group.length < 2) continue;
    const qb = group.filter((row) => row.source === "QUICKBOOKS");
    const other = group.filter((row) => row.source !== "QUICKBOOKS");
    // Only remove non-QB rows when a QuickBooks-synced item owns the SKU.
    if (qb.length === 0 || other.length === 0) continue;
    const keep =
      qb.find((row) => row.active) ??
      [...qb].sort((a, b) => a.name.localeCompare(b.name))[0] ??
      null;
    const removeIds = other.map((row) => row.id);
    removable += removeIds.length;
    duplicateSkus.push({
      sku: group[0]?.sku?.trim() || sku,
      total: group.length,
      quickbooks: qb.length,
      other: other.length,
      keepId: keep?.id ?? null,
      removeIds,
      samples: group.slice(0, 8).map((row) => ({
        id: row.id,
        name: row.name,
        source: row.source,
        active: row.active,
      })),
    });
  }

  duplicateSkus.sort((a, b) => b.other - a.other || a.sku.localeCompare(b.sku));

  return {
    kind,
    totalRows: rows.length,
    skuGroupsWithDupes: duplicateSkus.length,
    removableNonQb: removable,
    sourceCounts: {
      QUICKBOOKS: rows.filter((row) => row.source === "QUICKBOOKS").length,
      OTHER: rows.filter((row) => row.source !== "QUICKBOOKS").length,
    },
    duplicateSkus,
  };
}

async function cleanupKind(organizationId: string, kind: CatalogKind, dryRun: boolean) {
  const report = await analyzeKind(organizationId, kind);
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

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const org = await resolveOrg();
  if (!org) return NextResponse.json({ error: "Organization not found." }, { status: 404 });

  const [parts, labor, equipment] = await Promise.all([
    analyzeKind(org.id, "part"),
    analyzeKind(org.id, "labor"),
    analyzeKind(org.id, "equipment"),
  ]);

  return NextResponse.json({
    organization: org.name,
    slug: org.slug,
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
  const body = (await request.json().catch(() => null)) as { dryRun?: boolean } | null;
  const isDry = dryRun || Boolean(body?.dryRun);

  const [parts, labor, equipment] = await Promise.all([
    cleanupKind(org.id, "part", isDry),
    cleanupKind(org.id, "labor", isDry),
    cleanupKind(org.id, "equipment", isDry),
  ]);

  return NextResponse.json({
    organization: org.name,
    slug: org.slug,
    dryRun: isDry,
    summary: {
      partsDeleted: parts.deleted,
      laborDeleted: labor.deleted,
      equipmentDeleted: equipment.deleted,
      ticketLinesRetargeted: parts.retargeted + labor.retargeted + equipment.retargeted,
      partSkuGroups: parts.skuGroupsWithDupes,
      laborSkuGroups: labor.skuGroupsWithDupes,
      equipmentSkuGroups: equipment.skuGroupsWithDupes,
    },
    parts: { ...parts, duplicateSkus: parts.duplicateSkus.slice(0, 15) },
    labor: { ...labor, duplicateSkus: labor.duplicateSkus.slice(0, 10) },
    equipment: { ...equipment, duplicateSkus: equipment.duplicateSkus.slice(0, 10) },
  });
}
