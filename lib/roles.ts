export const ROLES = {
  ADMIN: "ADMIN",
  MANAGER: "MANAGER",
  STORE_MANAGER: "STORE_MANAGER",
  SERVICE_MANAGER: "SERVICE_MANAGER",
  PARTS_MANAGER: "PARTS_MANAGER",
  SALESPERSON: "SALESPERSON",
  TECH_LEAD: "TECH_LEAD",
  CLERICAL: "CLERICAL",
  TECHNICIAN: "TECHNICIAN",
  FARMER: "FARMER",
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

/** Titled manager permission bits — same desk access as MANAGER for now. */
export const TITLED_MANAGER_ROLES: Role[] = [
  ROLES.STORE_MANAGER,
  ROLES.SERVICE_MANAGER,
  ROLES.PARTS_MANAGER,
];

export const SHOP_STAFF_ROLES: Role[] = [
  ROLES.ADMIN,
  ROLES.MANAGER,
  ...TITLED_MANAGER_ROLES,
  ROLES.SALESPERSON,
  ROLES.TECH_LEAD,
  ROLES.CLERICAL,
  ROLES.TECHNICIAN,
];

/** Roles that can be assigned as lead/helper technicians on work orders. */
export const FIELD_TECH_ROLES: Role[] = [ROLES.TECH_LEAD, ROLES.TECHNICIAN];

/** Manager-family roles share the same desk permissions (including titled managers). */
export function isManagerLevel(role: string) {
  return (
    role === ROLES.MANAGER ||
    role === ROLES.SALESPERSON ||
    role === ROLES.TECH_LEAD ||
    TITLED_MANAGER_ROLES.includes(role as Role)
  );
}

/** Built-in Manager plus titled Store / Service / Parts Manager permissions. */
export function isManagerFamilyRole(role: string) {
  return role === ROLES.MANAGER || TITLED_MANAGER_ROLES.includes(role as Role);
}

export function isFieldTechRole(role: string) {
  return role === ROLES.TECH_LEAD || role === ROLES.TECHNICIAN;
}

export const TICKET_STATUSES = [
  "OPEN",
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_PARTS",
  "REPAIR_DONE",
  "COMPLETED",
  "CANCELLED",
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: "Unassigned",
  ASSIGNED: "Assigned",
  IN_PROGRESS: "In progress",
  WAITING_PARTS: "Waiting on parts",
  REPAIR_DONE: "Repair done",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export const DISPATCH_STATUSES: TicketStatus[] = [
  "OPEN",
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_PARTS",
  "REPAIR_DONE",
];

export const OPEN_TICKET_STATUSES: TicketStatus[] = [
  "OPEN",
  "ASSIGNED",
  "IN_PROGRESS",
  "WAITING_PARTS",
];

export const FINISHED_STATUSES: TicketStatus[] = ["COMPLETED", "CANCELLED"];

export function requiresInvoice(status: string) {
  return status === "COMPLETED";
}

export const PRINTABLE_STATUSES: TicketStatus[] = ["REPAIR_DONE", "COMPLETED"];

export function isPrintableStatus(status: string) {
  return PRINTABLE_STATUSES.includes(status as TicketStatus);
}

export function isFinishedStatus(status: string) {
  return FINISHED_STATUSES.includes(status as TicketStatus);
}

export const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type Priority = (typeof PRIORITIES)[number];

export function isAdmin(role: string) {
  return role === ROLES.ADMIN;
}

export function canViewStaffPresence(role: string) {
  return role === ROLES.ADMIN;
}

/**
 * Live vehicle GPS across stores.
 * Staff technicians only see trucks for their assigned (default) store;
 * managers and higher keep org-wide / filterable visibility.
 */
export function canViewCrossStoreVehicleLocations(role: string) {
  return role !== ROLES.TECHNICIAN;
}

/** Store filter for `/api/reveal/locations`. Technicians are locked to their store. */
export function vehicleGpsStoreFilter(
  role: string,
  requestedStore: string,
  ownStoreId: string | null | undefined,
) {
  if (canViewCrossStoreVehicleLocations(role)) return requestedStore;
  if (ownStoreId) return ownStoreId;
  // No assigned store → match nothing (do not fall back to all stores).
  return "__technician_no_store__";
}

export function canAssignTickets(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role) || role === ROLES.CLERICAL;
}

export function canEditWorkOrder(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role);
}

export function canEditStartupChecklist(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role);
}

export function canAddTechnicians(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role);
}

export function canManageShopStaff(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role);
}

export function canEditDeskSettings(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role) || role === ROLES.CLERICAL;
}

export function canEditStaffMember(actorRole: string, targetRole: string) {
  if (actorRole === ROLES.ADMIN) {
    return SHOP_STAFF_ROLES.includes(targetRole as Role);
  }
  if (isManagerLevel(actorRole)) {
    return (
      targetRole === ROLES.MANAGER ||
      TITLED_MANAGER_ROLES.includes(targetRole as Role) ||
      targetRole === ROLES.SALESPERSON ||
      targetRole === ROLES.TECH_LEAD ||
      targetRole === ROLES.CLERICAL ||
      targetRole === ROLES.TECHNICIAN
    );
  }
  return false;
}

export function staffRolesAssignableBy(actorRole: string) {
  if (actorRole === ROLES.ADMIN) return [...SHOP_STAFF_ROLES];
  if (isManagerLevel(actorRole)) {
    return [
      ROLES.MANAGER,
      ...TITLED_MANAGER_ROLES,
      ROLES.SALESPERSON,
      ROLES.TECH_LEAD,
      ROLES.CLERICAL,
      ROLES.TECHNICIAN,
    ];
  }
  return [];
}

export function canImportPivots(role: string) {
  return role === ROLES.ADMIN;
}

/** Admins can correct a wrong serial/package stamp left on a pivot from an inspection. */
export function canCorrectPivotSerial(role: string) {
  return role === ROLES.ADMIN;
}

export function canImportStaff(role: string) {
  return role === ROLES.ADMIN;
}

export function canManageParts(role: string) {
  return role === ROLES.ADMIN || isManagerLevel(role) || role === ROLES.CLERICAL;
}

export function canDeleteRecords(role: string) {
  return role === ROLES.ADMIN;
}

export function isShopStaff(role: string) {
  return SHOP_STAFF_ROLES.includes(role as Role);
}

export function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 48);
}
