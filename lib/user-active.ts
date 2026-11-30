import { prisma } from "./prisma";

type ColumnInfo = { name: string };

let ensured: Promise<void> | null = null;

export type StaffUpsertInput = {
  organizationId: string;
  email: string;
  name: string;
  role: string;
  passwordHash: string;
  phone?: string | null;
  storeId?: string | null;
  orgRoleId?: string | null;
  revealVehicleNumber?: string | null;
};

/** Create staff, or restore a soft-removed login with the same email (keeps ticket history). */
export async function createOrRestoreStaffUser(input: StaffUpsertInput) {
  await ensureUserActiveColumn();
  const former = await prisma.user.findFirst({
    where: { organizationId: input.organizationId, email: input.email, active: false },
  });
  if (former) {
    return prisma.user.update({
      where: { id: former.id },
      data: {
        active: true,
        name: input.name,
        role: input.role,
        orgRoleId: input.orgRoleId ?? null,
        passwordHash: input.passwordHash,
        phone: input.phone ?? null,
        storeId: input.storeId ?? null,
        revealVehicleNumber: input.revealVehicleNumber ?? null,
      },
    });
  }
  return prisma.user.create({
    data: {
      organizationId: input.organizationId,
      email: input.email,
      name: input.name,
      role: input.role,
      orgRoleId: input.orgRoleId ?? null,
      passwordHash: input.passwordHash,
      phone: input.phone ?? null,
      storeId: input.storeId ?? null,
      revealVehicleNumber: input.revealVehicleNumber ?? null,
      active: true,
    },
  });
}

/** Ensure User.active exists (SQLite deploys that only db-push on boot still need this for old disks). */
export async function ensureUserActiveColumn() {
  if (!ensured) {
    ensured = (async () => {
      const cols = await prisma.$queryRawUnsafe<ColumnInfo[]>("PRAGMA table_info(User)");
      const names = new Set(cols.map((col) => col.name));
      if (!names.has("active")) {
        await prisma.$executeRawUnsafe(
          `ALTER TABLE "User" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT 1`,
        );
      }
    })();
  }
  await ensured;
}

/**
 * Soft-remove a staff login: revoke access, hide from directories, keep ticket history.
 * Open (non-closed) work orders are unassigned so work is not stuck on a former employee.
 */
export async function deactivateStaffUser(userId: string, organizationId: string) {
  await ensureUserActiveColumn();

  const openWhere = {
    organizationId,
    status: { notIn: ["COMPLETED", "CANCELLED"] as string[] },
  };

  const openAsHelper = await prisma.ticket.findMany({
    where: {
      ...openWhere,
      OR: [
        { helperTechnicianId: userId },
        { helperTechnicianIds: { contains: `"${userId}"` } },
      ],
    },
    select: { id: true, helperTechnicianId: true, helperTechnicianIds: true },
  });

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: {
        active: false,
        revealVehicleNumber: null,
        // Scramble password so stored credentials cannot be reused.
        passwordHash: `disabled:${userId}:${Date.now()}`,
      },
    });

    await tx.passwordResetToken.deleteMany({ where: { userId } });

    await tx.ticket.updateMany({
      where: { ...openWhere, technicianId: userId },
      data: { technicianId: null },
    });

    for (const ticket of openAsHelper) {
      let helpers: string[] = [];
      if (ticket.helperTechnicianIds) {
        try {
          const parsed = JSON.parse(ticket.helperTechnicianIds) as unknown;
          if (Array.isArray(parsed)) helpers = parsed.map(String);
        } catch {
          helpers = [];
        }
      } else if (ticket.helperTechnicianId) {
        helpers = [ticket.helperTechnicianId];
      }
      helpers = helpers.filter((id) => id !== userId);
      await tx.ticket.update({
        where: { id: ticket.id },
        data: {
          helperTechnicianId: helpers[0] ?? null,
          helperTechnicianIds: helpers.length ? JSON.stringify(helpers) : null,
        },
      });
    }
  });
}
