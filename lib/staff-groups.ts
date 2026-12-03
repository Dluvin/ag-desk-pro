import { ROLES, canEditStaffMember, type Role } from "./roles";

export const STAFF_GROUPS = [
  { slug: "admin", role: ROLES.ADMIN, navKey: "nav.admin" },
  { slug: "managers", role: ROLES.MANAGER, navKey: "nav.managers" },
  { slug: "office", role: ROLES.CLERICAL, navKey: "nav.office" },
  { slug: "lead-tech", role: ROLES.TECH_LEAD, navKey: "nav.leadTech" },
  { slug: "staff-tech", role: ROLES.TECHNICIAN, navKey: "nav.staffTech" },
] as const satisfies readonly { slug: string; role: Role; navKey: string }[];

export type StaffGroupSlug = (typeof STAFF_GROUPS)[number]["slug"];

export function staffGroupRole(slug: string | undefined | null): Role | null {
  const group = STAFF_GROUPS.find((entry) => entry.slug === slug);
  return group ? group.role : null;
}

export function staffGroupHref(slug?: StaffGroupSlug) {
  return slug ? `/staff?group=${slug}` : "/staff";
}

export function staffGroupsFor(actorRole: string) {
  return STAFF_GROUPS.filter((group) => canEditStaffMember(actorRole, group.role));
}
