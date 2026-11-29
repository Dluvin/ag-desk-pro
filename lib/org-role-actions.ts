"use server";

import { redirect } from "next/navigation";
import { prisma } from "./prisma";
import { requireSession } from "./auth";
import {
  ORG_ROLE_BASE_OPTIONS,
  canManageOrgRoles,
  ensureOrgRoleSchema,
  isOrgRoleBase,
} from "./org-roles";

function formString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export async function createOrgRoleAction(formData: FormData) {
  const session = await requireSession();
  if (!canManageOrgRoles(session.role)) {
    return { error: "Only managers and admins can create roles." };
  }
  await ensureOrgRoleSchema();

  const name = formString(formData, "name");
  const baseRole = formString(formData, "baseRole");
  const description = formString(formData, "description");
  if (!name) return { error: "Role name is required." };
  if (!isOrgRoleBase(baseRole)) {
    return { error: "Pick a valid permission template." };
  }

  const taken = await prisma.orgRole.findFirst({
    where: {
      organizationId: session.organizationId,
      name: { equals: name },
    },
    select: { id: true },
  });
  if (taken) return { error: "A role with that name already exists." };

  const maxSort = await prisma.orgRole.aggregate({
    where: { organizationId: session.organizationId },
    _max: { sortOrder: true },
  });

  await prisma.orgRole.create({
    data: {
      organizationId: session.organizationId,
      name,
      baseRole,
      description: description || null,
      sortOrder: (maxSort._max.sortOrder ?? 0) + 1,
    },
  });
  redirect("/roles");
}

export async function updateOrgRoleAction(formData: FormData) {
  const session = await requireSession();
  if (!canManageOrgRoles(session.role)) {
    return { error: "Only managers and admins can edit roles." };
  }
  await ensureOrgRoleSchema();

  const roleId = formString(formData, "roleId");
  const name = formString(formData, "name");
  const baseRole = formString(formData, "baseRole");
  const description = formString(formData, "description");
  const active = formString(formData, "active") === "1";
  if (!roleId || !name) return { error: "Role name is required." };
  if (!isOrgRoleBase(baseRole)) {
    return { error: "Pick a valid permission template." };
  }

  const existing = await prisma.orgRole.findFirst({
    where: { id: roleId, organizationId: session.organizationId },
  });
  if (!existing) return { error: "Role not found." };

  const taken = await prisma.orgRole.findFirst({
    where: {
      organizationId: session.organizationId,
      name: { equals: name },
      NOT: { id: roleId },
    },
    select: { id: true },
  });
  if (taken) return { error: "A role with that name already exists." };

  await prisma.$transaction(async (tx) => {
    await tx.orgRole.update({
      where: { id: roleId },
      data: {
        name,
        baseRole,
        description: description || null,
        active,
      },
    });
    // Keep assigned staff permission bit in sync with the template.
    await tx.user.updateMany({
      where: { organizationId: session.organizationId, orgRoleId: roleId },
      data: { role: baseRole },
    });
    if (!active) {
      await tx.user.updateMany({
        where: { organizationId: session.organizationId, orgRoleId: roleId },
        data: { orgRoleId: null },
      });
    }
  });
  redirect("/roles");
}

export async function deleteOrgRoleAction(formData: FormData) {
  const session = await requireSession();
  if (!canManageOrgRoles(session.role)) {
    return { error: "Only managers and admins can delete roles." };
  }
  await ensureOrgRoleSchema();

  const roleId = formString(formData, "roleId");
  const existing = await prisma.orgRole.findFirst({
    where: { id: roleId, organizationId: session.organizationId },
    include: { _count: { select: { users: true } } },
  });
  if (!existing) return { error: "Role not found." };

  await prisma.$transaction(async (tx) => {
    await tx.user.updateMany({
      where: { organizationId: session.organizationId, orgRoleId: roleId },
      data: { orgRoleId: null },
    });
    await tx.orgRole.delete({ where: { id: roleId } });
  });
  redirect("/roles");
}

export { ORG_ROLE_BASE_OPTIONS };
