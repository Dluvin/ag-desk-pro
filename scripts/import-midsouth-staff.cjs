/**
 * Import MidSouth American Irrigation staff into Ag Desk Pro.
 * Source: employees workbook → data/midsouth-staff.csv
 *
 * Login email preference:
 *   1. @americanirrigation.com (work or personal column)
 *   2. other work email
 *   3. personal email
 *
 * Job titles map onto desk roles (created/assigned as needed):
 *   Office                         → CLERICAL
 *   Service Tech / Well Operator /
 *   Well Service                   → TECHNICIAN
 *   MANAGER / Parts Manager /
 *   Service Manager / Well Driller
 *   Operations Manager             → MANAGER
 *   Sales Representative           → SALESPERSON
 */
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();
const CSV_PATH = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, "..", "data", "midsouth-staff.csv");
const STORE_NAME = "Tennessee";
const DEFAULT_PASSWORD = process.env.MIDSOUTH_STAFF_PASSWORD || "ChangeMe123!";

function isMidsouthOrg(org) {
  const hay = `${org.name} ${org.slug}`.toLowerCase();
  return /midsouth/.test(hay) || /mid[\s-]?south/.test(hay) || /tennessee/.test(hay);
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

const ALLOWED_ROLES = new Set([
  "ADMIN",
  "MANAGER",
  "SALESPERSON",
  "TECH_LEAD",
  "CLERICAL",
  "TECHNICIAN",
]);

function mapJobTitleToRole(title) {
  const v = String(title || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (!v) return null;
  if (["office", "office/clerical", "clerical", "clerk", "office clerical"].includes(v)) {
    return "CLERICAL";
  }
  if (
    [
      "service tech",
      "technician",
      "tech",
      "techs",
      "well driller operator",
      "well operator",
      "well service",
      "well tech",
    ].includes(v)
  ) {
    return "TECHNICIAN";
  }
  if (
    [
      "manager",
      "mgr",
      "parts manager",
      "service manager",
      "well driller operations manager",
      "operations manager",
      "office manager",
    ].includes(v)
  ) {
    return "MANAGER";
  }
  if (
    [
      "salesperson",
      "sales person",
      "sales",
      "salesman",
      "saleswoman",
      "sales rep",
      "sales representative",
    ].includes(v)
  ) {
    return "SALESPERSON";
  }
  if (
    ["tech lead", "techlead", "tech-lead", "lead tech", "lead technician", "technician lead"].includes(
      v,
    )
  ) {
    return "TECH_LEAD";
  }
  if (["admin", "administrator", "company admin", "owner"].includes(v)) return "ADMIN";
  return null;
}

function isAmericanIrrigationEmail(email) {
  return /@americanirrigation\.com$/i.test(String(email || "").trim());
}

/** Prefer @americanirrigation.com, then work email, then personal / generic email. */
function pickStaffEmail(workEmail, personalEmail) {
  const work = String(workEmail || "")
    .trim()
    .toLowerCase();
  const personal = String(personalEmail || "")
    .trim()
    .toLowerCase();
  for (const candidate of [work, personal]) {
    if (candidate.includes("@") && isAmericanIrrigationEmail(candidate)) return candidate;
  }
  if (work.includes("@")) return work;
  if (personal.includes("@")) return personal;
  return "";
}

function loadStaff(csvPath) {
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Staff CSV not found: ${csvPath}`);
  }
  const rows = parseCsv(fs.readFileSync(csvPath, "utf8"));
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => String(h || "").trim().toLowerCase());
  const idx = (name) => headers.indexOf(name);
  const iName = idx("name");
  const iEmail = idx("email");
  const iWork = idx("work_email");
  const iPersonal = idx("personal_email");
  const iRole = idx("role");
  const iTitle = idx("job_title");
  const iPhone = idx("phone");
  const staff = [];
  for (const row of rows.slice(1)) {
    const name = String(row[iName] || "").trim();
    const workEmail = iWork >= 0 ? row[iWork] : "";
    const personalEmail =
      iPersonal >= 0 ? row[iPersonal] : iEmail >= 0 ? row[iEmail] : "";
    const email =
      pickStaffEmail(workEmail, personalEmail) ||
      String(row[iEmail] || "")
        .trim()
        .toLowerCase();
    const jobTitle = iTitle >= 0 ? String(row[iTitle] || "").trim() : "";
    let role = String(row[iRole] || "")
      .trim()
      .toUpperCase();
    if (!ALLOWED_ROLES.has(role)) {
      role = mapJobTitleToRole(jobTitle || role) || "";
    }
    if (!name || !email.includes("@") || !ALLOWED_ROLES.has(role)) continue;
    staff.push({
      name,
      email,
      role,
      jobTitle,
      phone: iPhone >= 0 ? String(row[iPhone] || "").trim() || null : null,
    });
  }
  return staff;
}

async function main() {
  const staff = loadStaff(CSV_PATH);
  if (staff.length === 0) {
    console.log("MidSouth staff import: no rows — skipping");
    return;
  }

  const orgs = await prisma.organization.findMany();
  const org = orgs.find(isMidsouthOrg);
  if (!org) {
    console.log("MidSouth staff import: org not found — skipping");
    return;
  }

  let store = await prisma.store.findFirst({
    where: { organizationId: org.id, name: STORE_NAME },
  });
  if (!store) {
    store = await prisma.store.create({
      data: { organizationId: org.id, name: STORE_NAME },
    });
    console.log(`Created store ${STORE_NAME}`);
  }

  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
  const stats = { created: 0, updated: 0, skipped: 0, byRole: {} };

  for (const person of staff) {
    stats.byRole[person.role] = (stats.byRole[person.role] || 0) + 1;
    const existing = await prisma.user.findFirst({
      where: { organizationId: org.id, email: person.email },
    });
    if (existing) {
      // Do not overwrite farmer / non-staff accounts.
      if (existing.role === "FARMER") {
        stats.skipped += 1;
        continue;
      }
      await prisma.user.update({
        where: { id: existing.id },
        data: {
          name: person.name,
          role: person.role,
          phone: person.phone || existing.phone,
          storeId: store.id,
        },
      });
      stats.updated += 1;
      continue;
    }
    await prisma.user.create({
      data: {
        organizationId: org.id,
        storeId: store.id,
        name: person.name,
        email: person.email,
        role: person.role,
        phone: person.phone,
        passwordHash,
      },
    });
    stats.created += 1;
  }

  console.log(
    `MidSouth staff import: ${stats.created} created, ${stats.updated} updated, ${stats.skipped} skipped (${staff.length} rows) roles=${JSON.stringify(stats.byRole)} org=${org.name}`,
  );
}

main()
  .catch((err) => {
    console.error("MidSouth staff import failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
