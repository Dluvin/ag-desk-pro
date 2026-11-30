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

function parseEmails(raw: string | null): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function rewriteHelperIds(json: string | null | undefined, fromIds: Set<string>, keepId: string): string | null {
  if (!json?.trim()) return json ?? null;
  let arr: unknown;
  try {
    arr = JSON.parse(json);
  } catch {
    return json;
  }
  if (!Array.isArray(arr)) return json;
  const next: string[] = [];
  for (const id of arr) {
    if (typeof id !== "string" || !id) continue;
    const mapped = fromIds.has(id) ? keepId : id;
    if (!next.includes(mapped)) next.push(mapped);
  }
  return JSON.stringify(next);
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const orgSlug =
    (typeof body.org === "string" && body.org) ||
    url.searchParams.get("org") ||
    "heartland-irrigation";
  const keepEmail = String(
    body.keepEmail ?? url.searchParams.get("keepEmail") ?? "benpicquet@yahoo.com"
  )
    .trim()
    .toLowerCase();
  const mergeEmails = (() => {
    if (Array.isArray(body.mergeEmails)) {
      return body.mergeEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    }
    const fromQuery = parseEmails(url.searchParams.get("mergeEmails"));
    if (fromQuery.length) return fromQuery;
    return ["ben.americus@heartland.import", "benp.americus@heartland.import"];
  })();
  const keepName = String(body.keepName ?? url.searchParams.get("keepName") ?? "Ben Picquet").trim();
  const dryRun =
    body.dryRun === true ||
    url.searchParams.get("dryRun") === "1" ||
    url.searchParams.get("dryRun") === "true";

  const org = await prisma.organization.findFirst({
    where: {
      OR: [
        { slug: orgSlug },
        { name: { contains: "American Irrigation" } },
        { name: { contains: "Heartland" } },
      ],
    },
    select: { id: true, name: true, slug: true },
  });
  if (!org) return NextResponse.json({ error: "Organization not found." }, { status: 404 });

  const keep = await prisma.user.findFirst({
    where: { organizationId: org.id, email: keepEmail },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      active: true,
      storeId: true,
      phone: true,
      revealVehicleNumber: true,
    },
  });
  if (!keep) {
    return NextResponse.json({ error: `Keep user not found: ${keepEmail}` }, { status: 404 });
  }

  const mergeUsers = await prisma.user.findMany({
    where: {
      organizationId: org.id,
      email: { in: mergeEmails.filter((e) => e !== keepEmail) },
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      active: true,
      storeId: true,
      phone: true,
      revealVehicleNumber: true,
    },
  });
  if (!mergeUsers.length) {
    return NextResponse.json({ error: "No merge users found.", keepEmail, mergeEmails }, { status: 404 });
  }

  const fromIds = mergeUsers.map((u) => u.id);
  const fromIdSet = new Set(fromIds);

  const counts = {
    ticketsAsTech: await prisma.ticket.count({
      where: { organizationId: org.id, technicianId: { in: fromIds } },
    }),
    ticketsAsHelper: await prisma.ticket.count({
      where: { organizationId: org.id, helperTechnicianId: { in: fromIds } },
    }),
    ticketsWithHelperIdsJson: await prisma.ticket.count({
      where: {
        organizationId: org.id,
        OR: fromIds.map((id) => ({ helperTechnicianIds: { contains: id } })),
      },
    }),
    siteVisits: await prisma.siteVisit.count({ where: { technicianId: { in: fromIds } } }),
    ticketUpdates: await prisma.ticketUpdate.count({ where: { userId: { in: fromIds } } }),
    ticketPhotos: await prisma.ticketPhoto.count({ where: { userId: { in: fromIds } } }),
    ticketParts: await prisma.ticketPart.count({ where: { userId: { in: fromIds } } }),
    ticketLabor: await prisma.ticketLabor.count({ where: { userId: { in: fromIds } } }),
    ticketEquipment: await prisma.ticketEquipment.count({ where: { userId: { in: fromIds } } }),
    pivotNotes: await prisma.pivotNote.count({ where: { userId: { in: fromIds } } }),
    pivotDocuments: await prisma.pivotDocument.count({ where: { userId: { in: fromIds } } }),
    inspections: await prisma.startupInspection.count({ where: { inspectorId: { in: fromIds } } }),
    sales: await prisma.sale.count({ where: { salesmanUserId: { in: fromIds } } }),
  };

  const keepPatch: {
    name: string;
    active: boolean;
    storeId?: string | null;
    phone?: string | null;
    revealVehicleNumber?: string | null;
  } = {
    name: keepName,
    active: true,
  };
  if (!keep.storeId) {
    const donorStore = mergeUsers.find((u) => u.storeId)?.storeId;
    if (donorStore) keepPatch.storeId = donorStore;
  }
  if (!keep.phone) {
    const donorPhone = mergeUsers.find((u) => u.phone)?.phone;
    if (donorPhone) keepPatch.phone = donorPhone;
  }
  if (!keep.revealVehicleNumber) {
    const donorVehicle = mergeUsers.find((u) => u.revealVehicleNumber)?.revealVehicleNumber;
    if (donorVehicle) keepPatch.revealVehicleNumber = donorVehicle;
  }

  if (dryRun) {
    return NextResponse.json({
      dryRun: true,
      organization: org.name,
      keep: { ...keep, willBecome: keepPatch },
      merge: mergeUsers,
      counts,
    });
  }

  const result = await prisma.$transaction(async (tx) => {
    const updated = {
      ticketsAsTech: 0,
      ticketsAsHelper: 0,
      helperIdsJson: 0,
      siteVisits: 0,
      ticketUpdates: 0,
      ticketPhotos: 0,
      ticketParts: 0,
      ticketLabor: 0,
      ticketEquipment: 0,
      pivotNotes: 0,
      pivotDocuments: 0,
      inspections: 0,
      sales: 0,
      deactivated: 0,
    };

    updated.ticketsAsTech = (
      await tx.ticket.updateMany({
        where: { organizationId: org.id, technicianId: { in: fromIds } },
        data: { technicianId: keep.id },
      })
    ).count;

    updated.ticketsAsHelper = (
      await tx.ticket.updateMany({
        where: { organizationId: org.id, helperTechnicianId: { in: fromIds } },
        data: { helperTechnicianId: keep.id },
      })
    ).count;

    const helperJsonTickets = await tx.ticket.findMany({
      where: {
        organizationId: org.id,
        OR: fromIds.map((id) => ({ helperTechnicianIds: { contains: id } })),
      },
      select: { id: true, helperTechnicianIds: true },
    });
    for (const t of helperJsonTickets) {
      const next = rewriteHelperIds(t.helperTechnicianIds, fromIdSet, keep.id);
      if (next !== t.helperTechnicianIds) {
        await tx.ticket.update({ where: { id: t.id }, data: { helperTechnicianIds: next } });
        updated.helperIdsJson += 1;
      }
    }

    updated.siteVisits = (
      await tx.siteVisit.updateMany({
        where: { technicianId: { in: fromIds } },
        data: { technicianId: keep.id },
      })
    ).count;

    updated.ticketUpdates = (
      await tx.ticketUpdate.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.ticketPhotos = (
      await tx.ticketPhoto.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.ticketParts = (
      await tx.ticketPart.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.ticketLabor = (
      await tx.ticketLabor.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.ticketEquipment = (
      await tx.ticketEquipment.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.pivotNotes = (
      await tx.pivotNote.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.pivotDocuments = (
      await tx.pivotDocument.updateMany({
        where: { userId: { in: fromIds } },
        data: { userId: keep.id },
      })
    ).count;

    updated.inspections = (
      await tx.startupInspection.updateMany({
        where: { inspectorId: { in: fromIds } },
        data: { inspectorId: keep.id },
      })
    ).count;

    updated.sales = (
      await tx.sale.updateMany({
        where: { salesmanUserId: { in: fromIds } },
        data: { salesmanUserId: keep.id, salesmanName: keepName },
      })
    ).count;

    await tx.passwordResetToken.deleteMany({ where: { userId: { in: fromIds } } });

    await tx.user.update({
      where: { id: keep.id },
      data: keepPatch,
    });

    updated.deactivated = (
      await tx.user.updateMany({
        where: { id: { in: fromIds } },
        data: { active: false },
      })
    ).count;

    return updated;
  });

  const remaining = {
    ticketsAsTech: await prisma.ticket.count({
      where: { organizationId: org.id, technicianId: { in: fromIds } },
    }),
    ticketsAsHelper: await prisma.ticket.count({
      where: { organizationId: org.id, helperTechnicianId: { in: fromIds } },
    }),
  };

  return NextResponse.json({
    dryRun: false,
    organization: org.name,
    keep: { id: keep.id, email: keep.email, name: keepName },
    merged: mergeUsers.map((u) => ({ id: u.id, email: u.email, name: u.name, active: false })),
    before: counts,
    updated: result,
    remaining,
  });
}

export async function GET(request: Request) {
  // Convenience: dry-run preview via GET
  const url = new URL(request.url);
  url.searchParams.set("dryRun", "1");
  const proxied = new Request(url.toString(), {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify({ dryRun: true }),
  });
  return POST(proxied);
}
