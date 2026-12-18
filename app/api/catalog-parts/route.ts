import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findCatalogPartByExactSku, searchCatalogParts } from "@/lib/catalog";
import { ROLES } from "@/lib/roles";

function mapPart(part: { id: string; name: string; sku: string | null; price: number | null }) {
  return {
    id: part.id,
    name: part.name,
    sku: part.sku,
    price: part.price,
  };
}

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }
  if (session.role === ROLES.FARMER) {
    return NextResponse.json({ total: 0, parts: [] });
  }

  const params = new URL(request.url).searchParams;
  const skuExact = params.get("sku") ?? "";
  const q = params.get("q") ?? "";

  const total = await prisma.catalogPart.count({
    where: { organizationId: session.organizationId, active: true },
  });

  if (skuExact.trim()) {
    const match = await findCatalogPartByExactSku(session.organizationId, skuExact);
    return NextResponse.json({
      total,
      exact: true,
      parts: match ? [mapPart(match)] : [],
    });
  }

  const parts = q.trim()
    ? await searchCatalogParts({
        organizationId: session.organizationId,
        query: q,
        take: 40,
        activeOnly: true,
      })
    : [];

  return NextResponse.json({
    total,
    parts: parts.map(mapPart),
  });
}
