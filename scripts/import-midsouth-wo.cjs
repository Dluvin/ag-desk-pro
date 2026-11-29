/**
 * Import American Irrigation Tennessee / MidSouth service call list into
 * the Midsouth American Irrigation dealership:
 * - create customers (farmers) from CUSTOMER
 * - create site assets (pivots) from SITE NAME + GOOGLE PIN LOCATION
 * - create work orders (tickets) from each service order row
 * - assign TECH. column names onto matching imported staff (lead + helpers)
 * - copy INV AMT onto ticket invoiceAmount when present
 * Closed / COMPLETED only when INVOICE # is present on the Google Sheet row.
 * Green highlighting is ignored (not closed).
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
  return Boolean(row.invoiceNumber);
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

/** Sheet nicknames / first names → imported MidSouth staff full names. */
const TECH_NAME_ALIASES = {
  hunter: "James Cash",
  brian: "Stephen Laster",
  bryan: "Stephen Laster",
  rob: "Robert Owen",
  robert: "Robert Owen",
  rich: "Richard Cash",
  richard: "Richard Cash",
  gabby: "Gabriel Avalos",
  gaby: "Gabriel Avalos",
  gabriel: "Gabriel Avalos",
  joe: "Jose Rodriguez",
  jose: "Jose Rodriguez",
  john: "John Butler",
  justin: "Justin Miller",
  dylan: "Dylan Patterson",
  victor: "Victor Cardoso",
  brad: "Brad Davis",
  jason: "Jason James",
  shawn: "Shawn Foxx",
  sean: "Shawn Foxx",
  clemente: "Clemente Blas",
  clem: "Clemente Blas",
  saul: "Saul Montoya",
  tyler: "Tyler Twitchell",
  randell: "Randell Mask",
  randall: "Randell Mask",
  henry: "Henry Miller",
  nate: "Nathaniel Murphy",
  nathaniel: "Nathaniel Murphy",
  nathanel: "Nathanel Rials",
  michael: "Michael Gee",
  mike: "Michael Gee",
  william: "William Craig",
  bill: "William Craig",
  stephen: "Stephen Laster",
  steve: "Stephen Laster",
  james: "James Cash",
  caren: "Caren Jordan",
};

const TECH_SKIP_TOKENS = new Set([
  "build crew",
  "buildcrew",
  "avs",
  "counter sale",
  "well crew",
  "foremost",
  "others",
  "delete",
  "other",
  "crew",
]);

function normalizePersonKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function serializeHelperTechnicianIds(ids) {
  const unique = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))];
  return unique.length ? JSON.stringify(unique) : null;
}

function parseTechTokens(raw) {
  let text = String(raw || "").trim();
  if (!text) return [];
  if (/^(counter\s*sale|delete|others?)$/i.test(text)) return [];
  text = text.replace(/-/g, "/");
  const parts = text.split(/\s*(?:\/|,|&|\band\b|\bor\b)\s*/i);
  const tokens = [];
  for (let part of parts) {
    part = String(part || "")
      .replace(/[^A-Za-z.\s'-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!part) continue;
    // Drop trailing dispatch notes: "Justin going to look", "Justin will invoice"
    part = part.replace(/\s+(going|will|and)\b.*$/i, "").trim();
    if (!part) continue;
    const key = normalizePersonKey(part);
    if (!key || TECH_SKIP_TOKENS.has(key)) continue;
    // Two nicknames jammed together without a separator ("Gabby John")
    const words = key.split(" ");
    if (
      words.length === 2 &&
      !TECH_NAME_ALIASES[key] &&
      words.every((w) => TECH_NAME_ALIASES[w])
    ) {
      for (const word of words) tokens.push(word);
      continue;
    }
    tokens.push(key);
  }
  return tokens;
}

async function loadTechDirectory(organizationId) {
  const staff = await prisma.user.findMany({
    where: {
      organizationId,
      role: { in: ["TECHNICIAN", "TECH_LEAD", "MANAGER", "SALESPERSON", "CLERICAL", "ADMIN"] },
    },
    select: { id: true, name: true, role: true, email: true },
  });
  const byFull = new Map();
  const byFirst = new Map();
  for (const person of staff) {
    const full = normalizePersonKey(person.name);
    if (!full) continue;
    byFull.set(full, person);
    const first = full.split(" ")[0];
    if (!first) continue;
    if (!byFirst.has(first)) byFirst.set(first, []);
    byFirst.get(first).push(person);
  }
  return { staff, byFull, byFirst };
}

function resolveTechToken(token, directory) {
  const key = normalizePersonKey(token);
  if (!key || TECH_SKIP_TOKENS.has(key)) return null;

  const aliasFull = TECH_NAME_ALIASES[key];
  if (aliasFull) {
    const aliased = directory.byFull.get(normalizePersonKey(aliasFull));
    if (aliased) return aliased;
  }

  const fullHit = directory.byFull.get(key);
  if (fullHit) return fullHit;

  const firstHits = directory.byFirst.get(key) || [];
  if (firstHits.length === 1) return firstHits[0];

  // "James Cash" style already covered; try first word alone via alias
  const firstWord = key.split(" ")[0];
  if (firstWord && firstWord !== key) {
    const aliasFromFirst = TECH_NAME_ALIASES[firstWord];
    if (aliasFromFirst) {
      const aliased = directory.byFull.get(normalizePersonKey(aliasFromFirst));
      if (aliased) return aliased;
    }
    const firstOnly = directory.byFirst.get(firstWord) || [];
    if (firstOnly.length === 1) return firstOnly[0];
  }
  return null;
}

function resolveTechAssignment(rawTech, directory) {
  const tokens = parseTechTokens(rawTech);
  const seen = new Set();
  const matched = [];
  const unresolved = [];
  for (const token of tokens) {
    const person = resolveTechToken(token, directory);
    if (!person) {
      unresolved.push(token);
      continue;
    }
    if (seen.has(person.id)) continue;
    seen.add(person.id);
    matched.push(person);
  }
  const lead = matched[0] || null;
  const helpers = matched.slice(1);
  return {
    technicianId: lead?.id ?? null,
    helperTechnicianId: helpers[0]?.id ?? null,
    helperTechnicianIds: serializeHelperTechnicianIds(helpers.map((p) => p.id)),
    matchedNames: matched.map((p) => p.name),
    unresolved,
  };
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

async function upsertTicket(organizationId, storeId, userId, farmer, pivot, row, assignment) {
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
  // Only a real INVOICE # closes the work order. Green rows stay open.
  const closed = isClosedRow(row);
  const hasTech = Boolean(assignment?.technicianId);
  let status = "OPEN";
  if (closed) status = "COMPLETED";
  else if (hasTech) status = "ASSIGNED";

  const data = {
    farmerId: farmer.id,
    pivotId: pivot?.id ?? null,
    storeId,
    title: buildTitle(row),
    description: buildDescription(row),
    status,
    priority: "NORMAL",
    invoiceNumber: row.invoiceNumber || null,
    // Sheet INV AMT → ticket invoiced amount (optional; keep null when blank).
    invoiceAmount: row.invoiceAmount,
    scheduledAt: when,
    closedAt: closed ? when : null,
    createdAt: when,
    technicianId: assignment?.technicianId ?? null,
    helperTechnicianId: assignment?.helperTechnicianId ?? null,
    helperTechnicianIds: assignment?.helperTechnicianIds ?? null,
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
  const techDirectory = await loadTechDirectory(org.id);
  const stats = {
    customersCreated: 0,
    farmsCreated: 0,
    pivotsCreated: 0,
    ticketsCreated: 0,
    ticketsUpdated: 0,
    ticketsClosed: 0,
    ticketsAssigned: 0,
    amountsSet: 0,
    techUnresolved: 0,
    skipped: 0,
  };
  const unresolvedSamples = new Map();

  if (!techDirectory.staff.length) {
    console.log(
      "Midsouth WO import: no staff users yet — work orders will import without technician assignment. Run staff import first (or redeploy).",
    );
  } else {
    console.log(
      `Midsouth WO import: matching TECH. names against ${techDirectory.staff.length} staff users`,
    );
  }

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

      const assignment = resolveTechAssignment(row.tech, techDirectory);
      if (assignment.technicianId) stats.ticketsAssigned += 1;
      if (row.invoiceAmount != null) stats.amountsSet += 1;
      for (const token of assignment.unresolved) {
        stats.techUnresolved += 1;
        unresolvedSamples.set(token, (unresolvedSamples.get(token) || 0) + 1);
      }

      const result = await upsertTicket(
        org.id,
        store.id,
        admin.id,
        farmerResult.farmer,
        pivotResult.pivot,
        row,
        assignment,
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

  if (unresolvedSamples.size) {
    const top = [...unresolvedSamples.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([name, count]) => `${name}×${count}`)
      .join(", ");
    console.log(`Midsouth WO import: unresolved TECH. tokens (crews/vendors/unknown): ${top}`);
  }

  console.log(
    `Midsouth WO import on ${org.name}/${store.name}: customers+${stats.customersCreated}; farms+${stats.farmsCreated}; pivots+${stats.pivotsCreated}; tickets+${stats.ticketsCreated}/upd ${stats.ticketsUpdated}; assigned=${stats.ticketsAssigned}; amounts=${stats.amountsSet}; closed=${stats.ticketsClosed}; unresolvedTech=${stats.techUnresolved}; skipped=${stats.skipped}; rows=${rows.length}`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
