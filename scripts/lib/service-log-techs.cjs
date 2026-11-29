/**
 * Match / create technicians from service-log "tech" / "employee" cells
 * and build Ticket technicianId + helper fields.
 */
const bcrypt = require("bcryptjs");

const SKIP_KEYS = new Set([
  "empty",
  "empty5",
  "americus",
  "unadilla",
  "unadillacrew",
  "liveoak",
  "customerfixed",
  "allourguys",
  "10ammeetguy",
  "twiggsliveoak",
  "crew",
  "void",
  "na",
  "n/a",
  "none",
  "billedonanotherinvoice",
  "bencalledagsense",
  "2026ben",
]);

const SKIP_WORD = /\b(billed|invoice|called|agsense|another|customer|fixed|meet|empty|crew|void|http|maps)\b/i;

/** Prefer fuller sheet names when the same person appears multiple ways. */
const NAME_ALIASES = {
  saulvargus: "Saul Vargas",
  saulvargas: "Saul Vargas",
  saul: "Saul Vargas",
  ethanandres: "Ethan Andres",
  ethan: "Ethan Andres",
  andrescharles: "Andres Charles",
  desilott: "Desi Lott",
  desi: "Desi Lott",
  kalebadams: "Kaleb Adams",
  tylerwells: "Tyler Wells",
  jamestaylor: "James Taylor",
  jesusaraiza: "Jesus Araiza",
  kaletwiggs: "Kale Twiggs",
  twiggs: "Kale Twiggs",
  wadetwiggs: "Wade",
  avery: "Avery",
  chrish: "Chris H",
};

let sharedPasswordHash = null;

async function passwordHash() {
  if (!sharedPasswordHash) {
    sharedPasswordHash = await bcrypt.hash("Welcome1!", 10);
  }
  return sharedPasswordHash;
}

function normKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function titleCase(value) {
  return String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

function emailLocal(name, storeName) {
  const base = normKey(name) || "tech";
  const store = normKey(storeName) || "shop";
  return `${base}.${store}@heartland.import`;
}

/**
 * Parse a raw sheet tech/employee cell into ordered person display names.
 */
function parseTechNames(raw) {
  let text = String(raw || "").trim();
  if (!text) return [];
  if (/^https?:\/\//i.test(text) || /maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google/i.test(text)) {
    return [];
  }
  if (/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i.test(text) && /GMT/i.test(text)) return [];

  text = text
    .replace(/\b20\d{2}\b/g, " ")
    .replace(/\b\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (SKIP_WORD.test(text)) return [];

  const parts = text
    .split(/\s*(?:\/|&|,|\band\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);

  const seen = new Set();
  const names = [];
  for (const part of parts) {
    let cleaned = part.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    cleaned = cleaned
      .replace(/\b20\d{2}\b/g, " ")
      .replace(/\b\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\b/g, " ")
      .replace(/\d+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || SKIP_WORD.test(cleaned)) continue;
    const wordCount = cleaned.split(/\s+/).length;
    if (wordCount > 3) continue;
    let key = normKey(cleaned);
    if (!key || key.length < 2 || SKIP_KEYS.has(key) || /^\d+$/.test(key) || /\d/.test(key)) continue;
    if (NAME_ALIASES[key]) {
      cleaned = NAME_ALIASES[key];
      key = normKey(cleaned);
    } else {
      cleaned = titleCase(cleaned);
      key = normKey(cleaned);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(cleaned);
  }
  return names;
}

function serializeHelperTechnicianIds(ids) {
  const unique = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))];
  return unique.length ? JSON.stringify(unique) : null;
}

/**
 * Load org technicians once, then resolve sheet names to user IDs (create if missing).
 */
function createTechResolver(prisma, { organizationId, storeId, storeName }) {
  const cache = {
    byKey: new Map(),
    created: 0,
    matched: 0,
  };

  async function warm() {
    const users = await prisma.user.findMany({
      where: {
        organizationId,
        role: { in: ["TECHNICIAN", "TECH_LEAD", "MANAGER", "ADMIN"] },
      },
      select: { id: true, name: true, storeId: true, role: true },
    });
    for (const user of users) {
      const key = normKey(user.name);
      if (!key) continue;
      const first = normKey(String(user.name).split(/\s+/)[0] || "");
      const entry = { id: user.id, name: user.name, storeId: user.storeId };
      if (!cache.byKey.has(key)) cache.byKey.set(key, []);
      cache.byKey.get(key).push(entry);
      if (first && first !== key) {
        if (!cache.byKey.has(first)) cache.byKey.set(first, []);
        cache.byKey.get(first).push(entry);
      }
    }
  }

  function pickExisting(key) {
    const list = cache.byKey.get(key) || [];
    if (!list.length) return null;
    const storeHit = list.find((u) => u.storeId === storeId);
    return storeHit || list[0];
  }

  async function ensureUser(displayName) {
    const key = normKey(displayName);
    if (!key) return null;
    const existing = pickExisting(key);
    if (existing) {
      cache.matched += 1;
      return existing.id;
    }

    const hash = await passwordHash();
    const email = emailLocal(displayName, storeName);
    let user = await prisma.user.findFirst({
      where: { organizationId, email },
      select: { id: true, name: true, storeId: true },
    });
    if (!user) {
      user = await prisma.user.create({
        data: {
          organizationId,
          storeId,
          name: displayName,
          email,
          role: "TECHNICIAN",
          passwordHash: hash,
        },
        select: { id: true, name: true, storeId: true },
      });
      cache.created += 1;
    } else {
      cache.matched += 1;
    }
    const entry = { id: user.id, name: user.name, storeId: user.storeId };
    if (!cache.byKey.has(key)) cache.byKey.set(key, []);
    cache.byKey.get(key).push(entry);
    const first = normKey(String(displayName).split(/\s+/)[0] || "");
    if (first && first !== key) {
      if (!cache.byKey.has(first)) cache.byKey.set(first, []);
      cache.byKey.get(first).push(entry);
    }
    return user.id;
  }

  async function assignmentFromRaw(raw) {
    const names = parseTechNames(raw);
    if (!names.length) {
      return {
        technicianId: null,
        helperTechnicianId: null,
        helperTechnicianIds: null,
        names: [],
      };
    }
    const ids = [];
    for (const name of names) {
      const id = await ensureUser(name);
      if (id && !ids.includes(id)) ids.push(id);
    }
    if (!ids.length) {
      return {
        technicianId: null,
        helperTechnicianId: null,
        helperTechnicianIds: null,
        names,
      };
    }
    const helpers = ids.slice(1);
    return {
      technicianId: ids[0],
      helperTechnicianId: helpers[0] || null,
      helperTechnicianIds: serializeHelperTechnicianIds(helpers),
      names,
    };
  }

  return { warm, assignmentFromRaw, stats: () => ({ created: cache.created, matched: cache.matched }) };
}

module.exports = {
  parseTechNames,
  createTechResolver,
  serializeHelperTechnicianIds,
  normKey,
};
