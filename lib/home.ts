import { ROLES, isManagerLevel } from "./roles";

export function homePath(role: string) {
  if (role === ROLES.TECHNICIAN) return "/tickets";
  if (role === ROLES.ADMIN || isManagerLevel(role) || role === ROLES.CLERICAL) {
    return "/dispatch";
  }
  return "/dashboard";
}
