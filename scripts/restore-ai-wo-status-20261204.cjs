/**
 * One-time restore (marker-guarded) for American Irrigation work orders that the boot-time
 * CSV imports reset to OPEN (Unassigned) on 2026-12-03 ET.
 *
 * For each OPEN ticket with updatedAt >= 2026-12-03 16:43 ET whose most recent TicketUpdate
 * with a non-null status was set by a person to a non-OPEN status, put that status back.
 * Tickets whose latest status update is OPEN (deliberate), importer-created, or ambiguous
 * are left OPEN and logged.
 */
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const CUTOFF = new Date("2026-12-03T21:43:00.000Z"); // 2026-12-03 16:43 ET
const RESTORABLE = new Set(["ASSIGNED", "IN_PROGRESS", "WAITING_PARTS", "REPAIR_DONE", "COMPLETED", "CANCELLED"]);
const MARKER_NAME = ".restore-ai-wo-status-20261204.done";

function isAmericanIrrigationOrg(org) {
  return /americus|american irrigation|heartland|demo-irrigation/i.test(`${org.name} ${org.slug}`);
}

function markerPath() {
  const url = process.env.DATABASE_URL || "";
  const dbFile = url.startsWith("file:") ? url.slice("file:".length) : "";
  const dir = dbFile && path.isAbsolute(dbFile) ? path.dirname(dbFile) : process.cwd();
  return path.join(dir, MARKER_NAME);
}

async function main() {
  const marker = markerPath();
  if (fs.existsSync(marker)) {
    console.log(`AI WO status restore: marker ${marker} exists; skipped.`);
    return;
  }

  const orgs = await prisma.organization.findMany({ select: { id: true, name: true, slug: true } });
  const org = orgs.find(isAmericanIrrigationOrg);
  if (!org) {
    console.log("AI WO status restore: American Irrigation organization not found; skipped.");
    return;
  }

  const tickets = await prisma.ticket.findMany({
    where: { organizationId: org.id, status: "OPEN", updatedAt: { gte: CUTOFF } },
    select: {
      id: true,
      number: true,
      technicianId: true,
      store: { select: { name: true } },
      updates: {
        where: { status: { not: null } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { status: true, message: true, createdAt: true },
      },
    },
    orderBy: { number: "asc" },
  });

  const restored = [];
  const left = [];
  for (const ticket of tickets) {
    const last = ticket.updates[0];
    if (!last) continue;
    const prior = last.status;
    const label = `WO ${ticket.number}${ticket.store ? ` (${ticket.store.name})` : ""}`;
    if (prior === "OPEN") continue;
    if (/^Imported from /i.test(last.message || "")) {
      left.push(`${label}: latest status update is importer-created (${prior}); left OPEN`);
      continue;
    }
    if (!RESTORABLE.has(prior)) {
      left.push(`${label}: unrecognised prior status ${prior}; left OPEN`);
      continue;
    }
    if (prior === "ASSIGNED" && !ticket.technicianId) {
      left.push(`${label}: prior ASSIGNED but no technician on ticket; left OPEN`);
      continue;
    }
    const data = { status: prior };
    if (prior === "COMPLETED") data.closedAt = last.createdAt;
    await prisma.ticket.update({ where: { id: ticket.id }, data });
    restored.push({ number: ticket.number, from: "OPEN", to: prior });
    console.log(`AI WO status restore: ${label} OPEN -> ${prior} (set ${last.createdAt.toISOString()})`);
  }

  for (const line of left) console.log(`AI WO status restore: ${line}`);
  console.log(
    `AI WO status restore on ${org.name}: scanned ${tickets.length} OPEN tickets since ${CUTOFF.toISOString()}; restored ${restored.length} [${restored.map((r) => `${r.number}:${r.to}`).join(", ")}]; left OPEN ${left.length}`,
  );

  fs.writeFileSync(marker, `${new Date().toISOString()} restored=${restored.length}\n`);
}

main()
  .catch((error) => {
    console.error("AI WO status restore failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
