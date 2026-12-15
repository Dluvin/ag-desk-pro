/**
 * Boot probe: count RevealVehicle rows for the Moultrie store vs unassigned.
 * Does not call Verizon or change credentials.
 */
"use strict";

const { PrismaClient } = require("@prisma/client");

async function main() {
  const prisma = new PrismaClient();
  try {
    const orgs = await prisma.organization.findMany({
      select: { id: true, name: true, slug: true },
    });
    const org = orgs.find((row) =>
      /americus|american irrigation|heartland|demo-irrigation/i.test(`${row.name} ${row.slug}`),
    );
    if (!org) {
      console.log("moultrie-vehicle-store-probe skip: American Irrigation org not found");
      return;
    }

    const stores = await prisma.store.findMany({
      where: { organizationId: org.id },
      select: { id: true, name: true, revealConnectionKey: true },
    });
    const moultrie =
      stores.find((s) => (s.revealConnectionKey || "").toLowerCase() === "moultrie") ||
      stores.find((s) => s.name.trim().toLowerCase() === "moultrie");

    const total = await prisma.revealVehicle.count({
      where: { organizationId: org.id, active: true },
    });
    const unassigned = await prisma.revealVehicle.count({
      where: { organizationId: org.id, active: true, storeId: null },
    });

    if (!moultrie) {
      console.log(
        `moultrie-vehicle-store-probe: org=${org.name} activeVehicles=${total} unassigned=${unassigned} moultrieStore=missing`,
      );
      return;
    }

    const moultrieCount = await prisma.revealVehicle.count({
      where: { organizationId: org.id, active: true, storeId: moultrie.id },
    });
    const sample = await prisma.revealVehicle.findMany({
      where: { organizationId: org.id, active: true, storeId: moultrie.id },
      orderBy: { name: "asc" },
      take: 12,
      select: { number: true, name: true },
    });
    const sampleText = sample
      .map((v) => `${v.name || "?"}#${String(v.number || "").slice(0, 24)}`)
      .join("; ");

    console.log(
      `moultrie-vehicle-store-probe: org=${org.name} activeVehicles=${total} moultrieStore=${moultrie.name} connectionKey=${moultrie.revealConnectionKey || "null"} moultrieAssigned=${moultrieCount} unassigned=${unassigned} sample=[${sampleText}]`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`moultrie-vehicle-store-probe error: ${error instanceof Error ? error.message : String(error)}`);
});
