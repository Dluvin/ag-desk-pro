/**
 * Backfill SiteVisit on-site time from Reveal GPS history.
 *
 * Usage:
 *   npx tsx scripts/backfill-reveal-onsite.ts
 *   npx tsx scripts/backfill-reveal-onsite.ts --days=90
 *   npx tsx scripts/backfill-reveal-onsite.ts --days=30 --store=Americus
 */
import { PrismaClient } from "@prisma/client";
import { backfillOnsiteFromRevealHistory } from "../lib/onsite-history";

const daysArg = process.argv.find((arg) => arg.startsWith("--days="));
const storeArg = process.argv.find((arg) => arg.startsWith("--store="));
const sinceDays = Number(daysArg?.slice("--days=".length) || "90");
const storeName = storeArg?.slice("--store=".length) || "";

const prisma = new PrismaClient();

async function main() {
  const org = await prisma.organization.findFirst({
    where: {
      OR: [
        { slug: "heartland-irrigation" },
        { name: { contains: "Heartland" } },
        { name: { contains: "American Irrigation" } },
      ],
    },
  });
  if (!org) throw new Error("Heartland / American Irrigation org not found.");

  let storeId: string | null = null;
  if (storeName) {
    const store = await prisma.store.findFirst({
      where: { organizationId: org.id, name: { equals: storeName } },
    });
    if (!store) throw new Error(`Store not found: ${storeName}`);
    storeId = store.id;
  }

  console.log(
    `Backfilling Reveal onsite for ${org.name}${storeName ? ` / ${storeName}` : ""} · last ${sinceDays} days…`,
  );
  const result = await backfillOnsiteFromRevealHistory(org.id, {
    sinceDays,
    storeId,
    concurrency: 2,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) {
    console.log("Sample errors:");
    for (const err of result.errors.slice(0, 15)) console.log(" -", err);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
