import { prisma } from "./prisma";
import {
  ROLES,
  TITLED_MANAGER_ROLES,
  canEditStaffMember,
  canManageShopStaff,
  isShopStaff,
  type Role,
} from "./roles";
import { roleLabel } from "./scope";
import type { Locale } from "./i18n";

const ORG_ROLE_PREFIX = "orgrole:";

/** Permission templates a dealership can attach to a custom role (not Admin). */
export const ORG_ROLE_BASE_OPTIONS: Role[] = [
  ROLES.MANAGER,
  ROLES.STORE_MANAGER,
  ROLES.SERVICE_MANAGER,
  ROLES.PARTS_MANAGER,
  ROLES.SALESPERSON,
  ROLES.TECH_LEAD,
  ROLES.CLERICAL,
  ROLES.TECHNICIAN,
];

/** Built-in titled manager roles seeded for every dealership. */
export const DEFAULT_ORG_ROLES: ReadonlyArray<{
  name: string;
  baseRole: Role;
  description: string;
  sortOrder: number;
}> = [
  {
    name: "Store Manager",
    baseRole: ROLES.STORE_MANAGER,
    description: "Store-level oversight — same access as Manager for now",
    sortOrder: 10,
  },
  {
    name: "Service Manager",
    baseRole: ROLES.SERVICE_MANAGER,
    description: "Service desk and dispatch — same access as Manager for now",
    sortOrder: 11,
  },
  {
    name: "Parts Manager",
    baseRole: ROLES.PARTS_MANAGER,
    description: "Parts and catalog — same access as Manager for now",
    sortOrder: 12,
  },
];

export type OrgRoleRow = {
  id: string;
  name: string;
  baseRole: string;
  description: string | null;
  active: boolean;
  sortOrder: number;
};

let schemaReady: Promise<void> | null = null;

export async function ensureOrgRoleSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "OrgRole" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "organizationId" TEXT NOT NULL,
          "name" TEXT NOT NULL,
          "baseRole" TEXT NOT NULL,
          "description" TEXT,
          "active" BOOLEAN NOT NULL DEFAULT 1,
          "sortOrder" INTEGER NOT NULL DEFAULT 0,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "OrgRole_organizationId_fkey"
            FOREIGN KEY ("organizationId") REFERENCES "Organization" ("id")
            ON DELETE CASCADE ON UPDATE CASCADE
        )
      `);
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX IF NOT EXISTS "OrgRole_organizationId_name_key" ON "OrgRole"("organizationId", "name")`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "OrgRole_organizationId_active_idx" ON "OrgRole"("organizationId", "active")`,
      );
      try {
        await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN "orgRoleId" TEXT`);
      } catch {
        // column already exists
      }
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

export function isOrgRoleBase(baseRole: string): baseRole is Role {
  return ORG_ROLE_BASE_OPTIONS.includes(baseRole as Role);
}

export function encodeOrgRoleAssignment(orgRoleId: string) {
  return `${ORG_ROLE_PREFIX}${orgRoleId}`;
}

export function parseRoleAssignment(raw: string): {
  role: string;
  orgRoleId: string | null;
} {
  const value = (raw || "").trim();
  if (value.startsWith(ORG_ROLE_PREFIX)) {
    return { role: "", orgRoleId: value.slice(ORG_ROLE_PREFIX.length) };
  }
  return { role: value, orgRoleId: null };
}

export async function resolveStaffRoleAssignment(
  organizationId: string,
  actorRole: string,
  rawAssignment: string,
): Promise<{ role: Role; orgRoleId: string | null } | { error: string }> {
  await ensureOrgRoleSchema();
  const parsed = parseRoleAssignment(rawAssignment);
  if (parsed.orgRoleId) {
    const orgRole = await prisma.orgRole.findFirst({
      where: {
        id: parsed.orgRoleId,
        organizationId,
        active: true,
      },
    });
    if (!orgRole || !isOrgRoleBase(orgRole.baseRole)) {
      return { error: "That custom role was not found." };
    }
    if (!canEditStaffMember(actorRole, orgRole.baseRole)) {
      return { error: "You cannot assign that role." };
    }
    return { role: orgRole.baseRole as Role, orgRoleId: orgRole.id };
  }
  if (!isShopStaff(parsed.role)) {
    return { error: "Pick a valid staff role." };
  }
  if (!canEditStaffMember(actorRole, parsed.role)) {
    return { error: "You cannot assign that role." };
  }
  return { role: parsed.role as Role, orgRoleId: null };
}

/** Ensure Store / Service / Parts Manager roles exist and stay wired to their permissions. */
export async function ensureDefaultOrgRoles(organizationId: string) {
  await ensureOrgRoleSchema();
  for (const role of DEFAULT_ORG_ROLES) {
    const existing = await prisma.orgRole.findFirst({
      where: { organizationId, name: role.name },
      select: { id: true, baseRole: true, active: true },
    });
    if (!existing) {
      await prisma.orgRole.create({
        data: {
          organizationId,
          name: role.name,
          baseRole: role.baseRole,
          description: role.description,
          sortOrder: role.sortOrder,
          active: true,
        },
      });
      continue;
    }
    if (existing.baseRole !== role.baseRole || !existing.active) {
      await prisma.orgRole.update({
        where: { id: existing.id },
        data: {
          baseRole: role.baseRole,
          active: true,
        },
      });
      if (existing.baseRole !== role.baseRole) {
        await prisma.user.updateMany({
          where: { organizationId, orgRoleId: existing.id },
          data: { role: role.baseRole },
        });
      }
    }
  }
}

export async function listOrgRoles(organizationId: string, opts?: { activeOnly?: boolean }) {
  await ensureDefaultOrgRoles(organizationId);
  return prisma.orgRole.findMany({
    where: {
      organizationId,
      ...(opts?.activeOnly ? { active: true } : {}),
    },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

export type StaffRoleOption = {
  value: string;
  label: string;
  baseRole: string;
  kind: "system" | "custom";
};

export function staffRoleSelectOptions(args: {
  actorRole: string;
  assignableBaseRoles: string[];
  orgRoles: OrgRoleRow[];
  locale?: Locale;
}): StaffRoleOption[] {
  const { actorRole, assignableBaseRoles, orgRoles, locale = "en" } = args;
  // Titled manager permissions are assigned via seeded OrgRoles, not bare system values.
  const titled = new Set<string>(TITLED_MANAGER_ROLES);
  const system = assignableBaseRoles
    .filter((role) => !titled.has(role))
    .map((role) => ({
      value: role,
      label: roleLabel(role, locale),
      baseRole: role,
      kind: "system" as const,
    }));
  const custom = orgRoles
    .filter((role) => role.active && canEditStaffMember(actorRole, role.baseRole))
    .map((role) => ({
      value: encodeOrgRoleAssignment(role.id),
      label: titled.has(role.baseRole)
        ? role.name
        : `${role.name} (${roleLabel(role.baseRole, locale)})`,
      baseRole: role.baseRole,
      kind: "custom" as const,
    }));
  return [...system, ...custom];
}

export function assignmentValueForUser(user: {
  role: string;
  orgRoleId?: string | null;
}) {
  return user.orgRoleId ? encodeOrgRoleAssignment(user.orgRoleId) : user.role;
}

export function displayStaffRole(
  user: {
    role: string;
    orgRole?: { name: string } | null;
  },
  locale: Locale = "en",
) {
  if (user.orgRole?.name) return user.orgRole.name;
  return roleLabel(user.role, locale);
}

export function canManageOrgRoles(role: string) {
  return canManageShopStaff(role);
}
