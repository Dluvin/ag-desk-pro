import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { SHOP_STAFF_ROLES } from "@/lib/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request: Request) {
  const secret = process.env.INTERNAL_JOB_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const query = new URL(request.url).searchParams.get("secret") || "";
  return bearer === secret || query === secret;
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const orgSlug = new URL(request.url).searchParams.get("org") || "heartland-irrigation";
  const org = await prisma.organization.findFirst({
    where: {
      OR: [
        { slug: orgSlug },
        { name: { contains: "Heartland" } },
        { name: { contains: "American Irrigation" } },
      ],
    },
    select: { id: true, name: true, slug: true },
  });
  if (!org) return NextResponse.json({ error: "Organization not found." }, { status: 404 });

  // active column may not exist until soft-remove ships; try active-only then fall back.
  let staff;
  try {
    staff = await prisma.user.findMany({
      where: {
        organizationId: org.id,
        active: true,
        role: { in: [...SHOP_STAFF_ROLES] },
      },
      include: { store: { select: { name: true } }, orgRole: { select: { name: true } } },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    });
  } catch {
    staff = await prisma.user.findMany({
      where: {
        organizationId: org.id,
        role: { in: [...SHOP_STAFF_ROLES] },
      },
      include: { store: { select: { name: true } }, orgRole: { select: { name: true } } },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    });
  }

  return NextResponse.json({
    organization: org.name,
    slug: org.slug,
    exportedAt: new Date().toISOString(),
    count: staff.length,
    rows: staff.map((u) => ({
      name: u.name,
      email: u.email,
      role: u.role,
      customRole: u.orgRole?.name ?? "",
      phone: u.phone ?? "",
      store: u.store?.name ?? "",
      vehicle: u.revealVehicleNumber ?? "",
    })),
  });
}
