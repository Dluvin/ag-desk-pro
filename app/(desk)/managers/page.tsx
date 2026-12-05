import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  ROLES,
  TITLED_MANAGER_ROLES,
  canDeleteRecords,
  canEditStaffMember,
  canImportStaff,
  staffRolesAssignableBy,
} from "@/lib/roles";
import { createManagerAction, deleteStaffAction } from "@/lib/actions";
import { ActionForm } from "@/components/ActionForm";
import { DeleteButton } from "@/components/DeleteButton";
import { StaffImportForm } from "@/components/StaffImportForm";
import { StoreSelect } from "@/components/StoreSelect";
import { StaffEditForm } from "@/components/StaffEditForm";
import { WelcomeMailNotice } from "@/components/WelcomeMailNotice";
import { storedRevealVehicles } from "@/lib/reveal";
import { loadOrgPlan, shopStaffCount } from "@/lib/org-plan";
import { canAddUser, contactSalesUserMessage } from "@/lib/plans";
import { ContactSalesNote } from "@/components/ContactSalesNote";
import { ensureOrgRoleSchema, listOrgRoles, staffRoleSelectOptions } from "@/lib/org-roles";
import { getRequestLocale } from "@/lib/user-locale";

export default async function ManagersPage({
  searchParams,
}: {
  searchParams: Promise<{ welcome?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canEditStaffMember(session.role, ROLES.MANAGER)) redirect("/dashboard");
  const query = await searchParams;

  const locale = await getRequestLocale();
  await ensureOrgRoleSchema();
  const { ensureUserActiveColumn } = await import("@/lib/user-active");
  await ensureUserActiveColumn();
  const [managers, stores, vehicles, plan, seatCount, orgRoles] = await Promise.all([
    prisma.user.findMany({
      where: {
        organizationId: session.organizationId,
        active: true,
        role: { in: [ROLES.MANAGER, ...TITLED_MANAGER_ROLES] },
      },
      include: { store: true, orgRole: true },
      orderBy: { name: "asc" },
    }),
    prisma.store.findMany({
      where: { organizationId: session.organizationId },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    storedRevealVehicles(session.organizationId),
    loadOrgPlan(session.organizationId),
    shopStaffCount(session.organizationId),
    listOrgRoles(session.organizationId, { activeOnly: true }),
  ]);
  const allowUser = plan ? canAddUser(plan.org, seatCount) : true;
  const showGps = plan?.entitlements.gpsEnabled ?? true;
  const roleOptions = staffRoleSelectOptions({
    actorRole: session.role,
    assignableBaseRoles: staffRolesAssignableBy(session.role),
    orgRoles,
    locale,
  });
  const canImport = canImportStaff(session.role);
  const canDelete = canDeleteRecords(session.role);

  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <div className="lg:col-span-3">
        <h1 className="font-display text-3xl">Managers</h1>
        <p className="mt-1 text-sm text-stone-600">
          Managers can assign and edit work orders, add customers, and edit managers, office/clerical, and technicians. Only
          admins can edit other admins, delete records, or import pivots and staff.
        </p>
        <WelcomeMailNotice status={query.welcome} />
        <ul className="mt-6 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white">
          {managers.length === 0 ? (
            <li className="px-4 py-3 text-sm text-stone-600">No managers yet.</li>
          ) : (
            managers.map((manager) => (
              <li key={manager.id} className="px-4 py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">{manager.name}</p>
                    <p className="text-sm text-stone-600">
                      {manager.email}
                      {manager.phone ? ` · ${manager.phone}` : " · no SMS phone"}
                      {manager.store ? ` · ${manager.store.name}` : ""}
                    </p>
                  </div>
                  {canDelete && manager.id !== session.userId ? (
                    <DeleteButton
                      action={deleteStaffAction}
                      name="userId"
                      value={manager.id}
                      label="Remove"
                      confirmText={`Remove manager ${manager.name}? They lose login access and leave this list. Their name stays on past work orders.`}
                      typedMatch={[manager.name, manager.email]}
                      hiddenFields={{ next: "/managers" }}
                    />
                  ) : null}
                </div>
                <StaffEditForm person={manager} stores={stores} next="/managers" roleOptions={roleOptions} vehicles={showGps ? vehicles : []} showGps={showGps} />
              </li>
            ))
          )}
        </ul>
      </div>
      <div className="lg:col-span-2">
        <h2 className="font-display text-xl">Add manager</h2>
        {allowUser ? (
        <ActionForm action={createManagerAction} className="mt-3 space-y-3 rounded-xl border border-stone-200 bg-white p-4">
          <label className="block text-sm font-medium">
            Name
            <input name="name" required className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" />
          </label>
          <label className="block text-sm font-medium">
            Email
            <input name="email" type="email" required className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" />
          </label>
          <label className="block text-sm font-medium">
            Password
            <input name="password" type="password" minLength={8} className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" />
            <span className="mt-1 block text-xs font-normal text-stone-500">
              Optional. Leave blank to let them choose one from the welcome email.
            </span>
          </label>
          <label className="block text-sm font-medium">
            Mobile for SMS
            <input name="phone" className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" placeholder="Optional" />
          </label>
          <StoreSelect stores={stores} label="Default store" />
          <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white">Save manager</button>
        </ActionForm>
        ) : (
          <div className="mt-3">
            <ContactSalesNote>{contactSalesUserMessage(plan?.org)}</ContactSalesNote>
          </div>
        )}
        {canImport && allowUser ? (
          <div className="mt-8">
            <StaffImportForm />
          </div>
        ) : null}
      </div>
    </div>
  );
}
