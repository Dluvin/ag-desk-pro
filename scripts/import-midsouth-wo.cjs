/**
 * Import American Irrigation Tennessee / MidSouth service call list into
 * the Midsouth American Irrigation dealership:
 * - create customers (farmers) from CUSTOMER
 * - create site assets (pivots) from SITE NAME + GOOGLE PIN LOCATION
 * - create work orders (tickets) from each service order row
 * Closed / COMPLETED when:
 * - INVOICE # is present on the Google Sheet row, or
 * - the row is green-highlighted (closed_green=1)
 *
 * CSV: data/midsouth-wo.csv
 * Source sheet: https://docs.google.com/spreadsheets/d/1HWfIjPqARGR8UqUEtKlO5YZ_9_QyE6vjcSU4P4Fd3rM
 */
const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const CSV_PATH = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, "..", "data", "midsouth-wo.csv");
const STORE_NAME = "Tennessee";
/** Jackson, TN — MidSouth / West Tennessee default when no Maps pin. */
const DEFAULT_COORDS = { latitude: 35.6145, longitude: -88.8139 };
const MAPS_CACHE = new Map();
const DEFAULT_YEAR = 2026;

function isMidsouthOrg(org) {
  const hay = `${org.name} ${org.slug}`.toLowerCase();
  return (
    /midsouth/.test(hay) ||
    /mid[\s-]?south/.test(hay) ||
    /tennessee/.test(hay)
  );
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const src = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === "," || ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function parseMapsLocation(raw) {
  const text = String(raw || "").trim();
  const at = text.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (at) return { latitude: Number(at[1]), longitude: Number(at[2]) };
  const q = text.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (q) return { latitude: Number(q[1]), longitude: Number(q[2]) };
  const search = text.match(/\/search\/(-?\d+\.\d+)\s*,\s*\+?(-?\d+\.\d+)/);
  if (search) return { latitude: Number(search[1]), longitude: Number(search[2]) };
  const ll = text.match(/[?&](?:ll|center)=(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (ll) return { latitude: Number(ll[1]), longitude: Number(ll[2]) };
  const bang = text.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (bang) return { latitude: Number(bang[1]), longitude: Number(bang[2]) };
  const pair = text.match(/^(-?\d+\.\d+)\s*,\s*\+?(-?\d+\.\d+)$/);
  if (pair) return { latitude: Number(pair[1]), longitude: Number(pair[2]) };
  return null;
}

async function resolveMapsUrl(url) {
  const key = String(url || "").trim();
  if (!key) return null;
  if (MAPS_CACHE.has(key)) return MAPS_CACHE.get(key);
  let coords = parseMapsLocation(key);
  if (!coords && /maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.com/i.test(key)) {
    try {
      const response = await fetch(key, { redirect: "manual" });
      const location = response.headers.get("location") || "";
      coords = parseMapsLocation(location);
      if (!coords && location) {
        const second = await fetch(location, { redirect: "manual" });
        coords = parseMapsLocation(second.headers.get("location") || "") || parseMapsLocation(location);
      }
    } catch {
      coords = null;
    }
  }
  MAPS_CACHE.set(key, coords);
  return coords;
}

function parseSheetDate(raw) {
  const text = String(raw || "").trim();
  if (!text) return new Date(`${DEFAULT_YEAR}-01-01T12:00:00`);

  let m = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (m) {
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    const month = Number(m[1]);
    const day = Number(m[2]);
    return new Date(year, month - 1, day, 12, 0, 0);
  }

  m = text.match(/^(\d{1,2})[\/\-](\d{1,2})$/);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    return new Date(DEFAULT_YEAR, month - 1, day, 12, 0, 0);
  }

  const fallback = new Date(text);
  if (!Number.isNaN(fallback.getTime())) return fallback;
  return new Date(`${DEFAULT_YEAR}-01-01T12:00:00`);
}

function parseMoney(raw) {
  const text = String(raw || "").replace(/[$,\s]/g, "").trim();
  if (!text || text === "-") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** Sheet INVOICE # → closed work order. Ignores blank / void / placeholder values. */
function normalizeInvoiceNumber(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (/^(void|n\/?a|none|-|—|–)$/i.test(value)) return "";
  return value;
}

function isClosedRow(row) {
  return Boolean(row.invoiceNumber) || Boolean(row.closedGreen);
}

function readRows() {
  if (!fs.existsSync(CSV_PATH)) throw new Error(`Missing ${CSV_PATH}`);
  const table = parseCsv(fs.readFileSync(CSV_PATH, "utf8"));
  if (table.length < 2) return [];
  const headers = table[0].map((h) => h.trim().toLowerCase());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  const rows = [];
  for (const cells of table.slice(1)) {
    const get = (name) => String(cells[idx[name]] || "").trim();
    const customer = get("customer");
    if (!customer) continue;
    if (/^\d{1,2}[\/\-]\d{1,2}/.test(customer)) continue;
    rows.push({
      date: get("date"),
      customer,
      site: get("site"),
      work: get("work"),
      orderNumber: get("order_number"),
      googleLocation: get("google_location"),
      tech: get("tech"),
      est: get("est"),
      comments: get("comments"),
      invoiceNumber: normalizeInvoiceNumber(get("invoice_number")),
      invoiceAmount: parseMoney(get("invoice_amount")),
      closedGreen: get("closed_green") === "1",
    });
  }
  return rows;
}

async function ensureTennesseeStore(organizationId) {
  const existing = await prisma.store.findFirst({
    where: { organizationId, name: { equals: STORE_NAME } },
  });
  if (existing) return existing;
  return prisma.store.create({
    data: {
      organizationId,
      name: STORE_NAME,
      address: "Tennessee",
    },
  });
}

async function loadFarmerCache(organizationId) {
  const farmers = await prisma.farmer.findMany({ where: { organizationId } });
  const cache = new Map();
  for (const farmer of farmers) {
    cache.set(farmer.name.trim().toLowerCase(), farmer);
  }
  return cache;
}

async function ensureFarmer(organizationId, storeId, name, cache) {
  const key = name.toLowerCase();
  let farmer = cache.get(key);
  if (farmer) {
    if (farmer.storeId !== storeId) {
      farmer = await prisma.farmer.update({
        where: { id: farmer.id },
        data: { storeId },
      });
      cache.set(key, farmer);
    }
    return { farmer, created: false };
  }
  farmer = await prisma.farmer.create({
    data: {
      organizationId,
      storeId,
      name,
      contacts: { create: { name } },
    },
  });
  cache.set(key, farmer);
  return { farmer, created: true };
}

async function ensureFarm(organizationId, farmer, siteName) {
  const farmName = siteName || farmer.name;
  let farm = await prisma.farm.findFirst({
    where: { organizationId, farmerId: farmer.id, name: farmName },
  });
  if (farm) return { farm, created: false };
  farm = await prisma.farm.create({
    data: {
      organizationId,
      farmerId: farmer.id,
      name: farmName,
      assignments: { create: { farmerId: farmer.id, startYear: new Date().getFullYear() } },
    },
  });
  return { farm, created: true };
}

async function findExistingPivot(organizationId, farmer, siteName, googleLocation) {
  if (googleLocation) {
    const byNote = await prisma.pivot.findFirst({
      where: { organizationId, farmerId: farmer.id, locationNote: googleLocation },
    });
    if (byNote) return byNote;
  }
  if (siteName) {
    return prisma.pivot.findFirst({
      where: { organizationId, farmerId: farmer.id, name: siteName },
    });
  }
  return null;
}

function isMapsPin(value) {
  return /maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.com|google\.com\/maps/i.test(
    String(value || ""),
  );
}

async function ensurePivotFromSite(organizationId, farmer, farm, row) {
  const siteName =
    row.site ||
    (row.orderNumber ? `Order ${row.orderNumber}` : `Call ${row.date || "unknown"}`);
  const location = row.googleLocation || "";

  let pivot = await findExistingPivot(organizationId, farmer, siteName, location);
  if (pivot) {
    if (location && isMapsPin(location)) {
      const coords = (await resolveMapsUrl(location)) || null;
      if (coords) {
        const needsUpdate =
          !pivot.locationNote ||
          pivot.latitude === DEFAULT_COORDS.latitude ||
          !parseMapsLocation(pivot.locationNote || "");
        if (needsUpdate) {
          pivot = await prisma.pivot.update({
            where: { id: pivot.id },
            data: {
              latitude: coords.latitude,
              longitude: coords.longitude,
              locationNote: location,
            },
          });
        }
      }
    }
    return { pivot, created: false };
  }

  let coords = DEFAULT_COORDS;
  if (location && isMapsPin(location)) {
    coords = (await resolveMapsUrl(location)) || DEFAULT_COORDS;
  }

  pivot = await prisma.pivot.create({
    data: {
      organizationId,
      farmerId: farmer.id,
      farmId: farm.id,
      name: siteName,
      latitude: coords.latitude,
      longitude: coords.longitude,
      locationNote: location || null,
    },
  });
  return { pivot, created: true };
}

function ticketMarker(row) {
  if (row.orderNumber) return `Midsouth order #${row.orderNumber}`;
  return `Midsouth ${row.date} ${row.customer} ${row.site}`.slice(0, 120);
}

function buildTitle(row) {
  const site = row.site || "site";
  const work = row.work || "Service";
  const title = `${site}: ${work}`;
  return title.length > 140 ? `${title.slice(0, 137)}...` : title;
}

function buildDescription(row) {
  return [
    row.work || "Imported from MidSouth Tennessee service call list.",
    row.site ? `Site: ${row.site}` : "",
    row.orderNumber ? `Service order #: ${row.orderNumber}` : "",
    row.tech ? `Tech: ${row.tech}` : "",
    row.est ? `Estimate #: ${row.est}` : "",
    row.comments ? `Comments: ${row.comments}` : "",
    row.googleLocation ? `Location: ${row.googleLocation}` : "",
    row.invoiceNumber ? `Invoice #: ${row.invoiceNumber}` : "",
    ticketMarker(row),
  ]
    .filter(Boolean)
    .join("\n");
}

async function nextTicketNumber(organizationId) {
  const last = await prisma.ticket.aggregate({
    where: { organizationId },
    _max: { number: true },
  });
  return (last._max.number ?? 1000) + 1;
}

async function upsertTicket(organizationId, storeId, userId, farmer, pivot, row) {
  const marker = ticketMarker(row);
  let existing = null;
  if (row.orderNumber) {
    existing = await prisma.ticket.findFirst({
      where: {
        organizationId,
        farmerId: farmer.id,
        description: { contains: `Midsouth order #${row.orderNumber}` },
      },
    });
  }
  if (!existing) {
    existing = await prisma.ticket.findFirst({
      where: {
        organizationId,
        farmerId: farmer.id,
        description: { contains: marker },
      },
    });
  }

  const when = parseSheetDate(row.date);
  // Any real INVOICE # (or green row) closes the work order in Ag Desk.
  const closed = isClosedRow(row);
  const data = {
    farmerId: farmer.id,
    pivotId: pivot?.id ?? null,
    storeId,
    title: buildTitle(row),
    description: buildDescription(row),
    status: closed ? "COMPLETED" : "OPEN",
    priority: "NORMAL",
    invoiceNumber:
      row.invoiceNumber ||
      (row.closedGreen ? `GREEN-${row.orderNumber || row.date}` : null),
    invoiceAmount: closed ? row.invoiceAmount ?? 0 : row.invoiceAmount,
    scheduledAt: when,
    closedAt: closed ? when : null,
    createdAt: when,
  };

  if (existing) {
    await prisma.ticket.update({
      where: { id: existing.id },
      data,
    });
    return "updated";
  }

  const number = await nextTicketNumber(organizationId);
  await prisma.ticket.create({
    data: {
      organizationId,
      number,
      ...data,
      updates: {
        create: {
          userId,
          message: `Imported from MidSouth Tennessee service call list · ${marker}`,
          status: data.status,
        },
      },
    },
  });
  return "created";
}

async function main() {
  const rows = readRows();
  if (!rows.length) {
    console.log("Midsouth WO import: no rows in CSV.");
    return;
  }

  const orgs = await prisma.organization.findMany({
    select: { id: true, name: true, slug: true },
  });
  const org = orgs.find(isMidsouthOrg);
  if (!org) {
    console.log(
      "Midsouth WO import: Midsouth American Irrigation organization not found; skipped.",
    );
    console.log(
      "Orgs present:",
      orgs.map((o) => `${o.name} (${o.slug})`).join("; ") || "(none)",
    );
    return;
  }

  const store = await ensureTennesseeStore(org.id);
  const admin =
    (await prisma.user.findFirst({
      where: { organizationId: org.id, role: "ADMIN" },
      select: { id: true },
    })) ||
    (await prisma.user.findFirst({
      where: { organizationId: org.id },
      select: { id: true },
    }));
  if (!admin) throw new Error("No staff user to attach ticket updates.");

  const farmerCache = await loadFarmerCache(org.id);
  const stats = {
    customersCreated: 0,
    farmsCreated: 0,
    pivotsCreated: 0,
    ticketsCreated: 0,
    ticketsUpdated: 0,
    ticketsClosed: 0,
    skipped: 0,
  };

  const uniqueLinks = [...new Set(rows.map((row) => row.googleLocation).filter(isMapsPin))];
  console.log(`Midsouth WO import: resolving ${uniqueLinks.length} LOCATION pins...`);
  const concurrency = 8;
  for (let i = 0; i < uniqueLinks.length; i += concurrency) {
    await Promise.all(uniqueLinks.slice(i, i + concurrency).map((url) => resolveMapsUrl(url)));
  }

  for (const row of rows) {
    try {
      const farmerResult = await ensureFarmer(org.id, store.id, row.customer, farmerCache);
      if (farmerResult.created) stats.customersCreated += 1;
      const farmResult = await ensureFarm(org.id, farmerResult.farmer, row.site);
      if (farmResult.created) stats.farmsCreated += 1;

      const pivotResult = await ensurePivotFromSite(
        org.id,
        farmerResult.farmer,
        farmResult.farm,
        row,
      );
      if (pivotResult.created) stats.pivotsCreated += 1;

      const result = await upsertTicket(
        org.id,
        store.id,
        admin.id,
        farmerResult.farmer,
        pivotResult.pivot,
        row,
      );
      if (result === "created") stats.ticketsCreated += 1;
      else stats.ticketsUpdated += 1;
      if (isClosedRow(row)) stats.ticketsClosed += 1;
    } catch (error) {
      stats.skipped += 1;
      console.error(
        `Midsouth WO row failed (${row.date} ${row.customer}):`,
        error.message || error,
      );
    }
  }

  console.log(
    `Midsouth WO import on ${org.name}/${store.name}: customers+${stats.customersCreated}; farms+${stats.farmsCreated}; pivots+${stats.pivotsCreated}; tickets+${stats.ticketsCreated}/upd ${stats.ticketsUpdated}; closed=${stats.ticketsClosed}; skipped=${stats.skipped}; rows=${rows.length}`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
