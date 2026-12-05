import { normalizeHeader, parseCsv } from "./csv";
import { ROLES, SHOP_STAFF_ROLES, type Role } from "./roles";

export type ImportedStaff = {
  name: string;
  email: string;
  role: (typeof SHOP_STAFF_ROLES)[number];
  phone: string | null;
  password: string | null;
  revealVehicleNumber: string | null;
};

type Mapped = {
  name?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  workEmail?: string;
  personalEmail?: string;
  phone?: string;
  password?: string;
  vehicle?: string;
  role?: string;
};

const HEADER_ALIASES: Record<string, keyof Mapped> = {
  name: "name",
  technician: "name",
  "tech name": "name",
  staff: "name",
  "first name": "firstName",
  first: "firstName",
  "last name": "lastName",
  last: "lastName",
  email: "email",
  "e-mail": "email",
  "email address": "email",
  "work email": "workEmail",
  "work e-mail": "workEmail",
  "company email": "workEmail",
  "personal email": "personalEmail",
  "personal e-mail": "personalEmail",
  phone: "phone",
  mobile: "phone",
  cell: "phone",
  "cell phone": "phone",
  password: "password",
  "temp password": "password",
  vehicle: "vehicle",
  "vehicle number": "vehicle",
  "reveal vehicle": "vehicle",
  "reveal vehicle number": "vehicle",
  role: "role",
  title: "role",
  position: "role",
  "job title": "role",
};

const AMERICAN_IRRIGATION_EMAIL = /@americanirrigation\.com$/i;

/** Prefer @americanirrigation.com, then work email, then personal / generic email. */
export function pickStaffEmail(workEmail?: string | null, personalEmail?: string | null) {
  const work = (workEmail ?? "").trim().toLowerCase();
  const personal = (personalEmail ?? "").trim().toLowerCase();
  for (const candidate of [work, personal]) {
    if (candidate.includes("@") && AMERICAN_IRRIGATION_EMAIL.test(candidate)) return candidate;
  }
  if (work.includes("@")) return work;
  if (personal.includes("@")) return personal;
  return "";
}

export function parseStaffRole(value: string | undefined) {
  const v = (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (
    !v ||
    v === "technician" ||
    v === "tech" ||
    v === "techs" ||
    v === "service tech" ||
    v === "well driller operator" ||
    v === "well operator" ||
    v === "well service" ||
    v === "well tech"
  ) {
    return ROLES.TECHNICIAN;
  }
  if (v === "store manager") {
    return ROLES.STORE_MANAGER;
  }
  if (v === "service manager") {
    return ROLES.SERVICE_MANAGER;
  }
  if (v === "parts manager") {
    return ROLES.PARTS_MANAGER;
  }
  if (
    v === "manager" ||
    v === "mgr" ||
    v === "office manager" ||
    v === "well driller operations manager" ||
    v === "operations manager"
  ) {
    return ROLES.MANAGER;
  }
  if (
    v === "salesperson" ||
    v === "sales person" ||
    v === "sales" ||
    v === "salesman" ||
    v === "saleswoman" ||
    v === "sales rep" ||
    v === "sales representative"
  ) {
    return ROLES.SALESPERSON;
  }
  if (
    v === "tech lead" ||
    v === "techlead" ||
    v === "tech-lead" ||
    v === "lead tech" ||
    v === "lead technician" ||
    v === "technician lead"
  ) {
    return ROLES.TECH_LEAD;
  }
  if (
    v === "clerical" ||
    v === "office" ||
    v === "office/clerical" ||
    v === "office clerical" ||
    v === "clerk"
  ) {
    return ROLES.CLERICAL;
  }
  if (v === "admin" || v === "administrator" || v === "company admin" || v === "owner") {
    return ROLES.ADMIN;
  }
  return null;
}

export function parseStaffImport(text: string): ImportedStaff[] {
  const rows = parseCsv(text.trim());
  if (rows.length < 2) return [];
  const headers = rows[0].map(normalizeHeader);
  const indexes = headers.map((header) => HEADER_ALIASES[header] ?? null);
  if (
    !indexes.includes("email") &&
    !indexes.includes("workEmail") &&
    !indexes.includes("personalEmail") &&
    !indexes.includes("name")
  ) {
    return [];
  }

  const staff: ImportedStaff[] = [];
  for (const row of rows.slice(1)) {
    const raw: Mapped = {};
    indexes.forEach((field, i) => {
      if (!field) return;
      raw[field] = (row[i] ?? "").trim();
    });
    const name =
      (raw.name ?? "").trim() ||
      [raw.firstName, raw.lastName].filter(Boolean).join(" ").trim();
    // Generic "email" column is treated as personal/fallback when work/personal are separate.
    const email = pickStaffEmail(
      raw.workEmail,
      raw.personalEmail || raw.email,
    );
    const role = parseStaffRole(raw.role);
    if (!name || !email || !role) continue;
    staff.push({
      name,
      email,
      role,
      phone: raw.phone?.trim() || null,
      password: raw.password?.trim() || null,
      revealVehicleNumber: role === ROLES.TECHNICIAN ? raw.vehicle?.trim() || null : null,
    });
  }
  return staff;
}

export function parseTechnicianImport(text: string) {
  return parseStaffImport(text).filter((row) => row.role === ROLES.TECHNICIAN);
}

export function isShopStaffRole(role: string): role is Role {
  return SHOP_STAFF_ROLES.includes(role as Role);
}
