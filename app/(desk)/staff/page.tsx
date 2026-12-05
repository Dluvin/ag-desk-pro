import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ROLES, canDeleteRecords, canEditStaffMember, canImportStaff, canManageShopStaff, staffRolesAssignableBy } from "@/lib/roles";
import { createStaffAction, deleteStaffAction } from "@/lib/actions";
import { ActionForm } from "@/components/ActionForm";
import { DeleteButton } from "@/components/DeleteButton";
import { StaffImportForm } from "@/components/StaffImportForm";
import { StoreSelect } from "@/components/StoreSelect";
import { StaffEditForm } from "@/components/StaffEditForm";
import { WelcomeMailNotice } from "@/components/WelcomeMailNotice";
import { VehicleSelect } from "@/components/VehicleSelect";
import { storedRevealVehicles } from "@/lib/reveal";
import { PLAN, extraStaffSeats } from "@/lib/plan";
import { loadOrgPlan, shopStaffUsers } from "@/lib/org-plan";
import {
  contactSalesUserMessage,
  extraStaffSeatsFor,
  formatPlanCents,
  resolveEntitlements,
} from "@/lib/plans";
import { FREE_HELPERS_PER_LEAD, staffSeatBreakdown } from "@/lib/staff-seats";
import { ContactSalesNote } from "@/components/ContactSalesNote";
import { getRequestLocale } from "@/lib/user-locale";
import { t } from "@/lib/i18n";
import { staffGroupRole } from "@/lib/staff-groups";
import {
  displayStaffRole,
  ensureOrgRoleSchema,
  listOrgRoles,
  staffRoleSelectOptions,
} from "@/lib/org-roles";

export default async function StaffPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string; imported?: string; updated?: string; skipped?: string; welcome?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canManageShopStaff(session.role)) redirect("/dashboard");
  const query = await searchParams;
  const assignableBaseRoles = staffRolesAssignableBy(session.role);
  const canImport = canImportStaff(session.role);
  const locale = await getRequestLocale();
  await ensureOrgRoleSchema();

  const { ensureUserActiveColumn } = await import("@/lib/user-active");
  await ensureUserActiveColumn();

  const [staff, stores, vehicles, allSeatUsers, plan, orgRoles] = await Promise.all([
    prisma.user.findMany({
      where: {
        organizationId: session.organizationId,
        active: true,
        role: { in: assignableBaseRoles },
      },
      include: { store: true, orgRole: true },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    }),
    prisma.store.findMany({
      where: { organizationId: session.organizationId },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    storedRevealVehicles(session.organizationId),
    shopStaffUsers(session.organizationId),
    loadOrgPlan(session.organizationId),
    listOrgRoles(session.organizationId, { activeOnly: true }),
  ]);
  const roleOptions = staffRoleSelectOptions({
    actorRole: session.role,
    assignableBaseRoles,
    orgRoles,
    locale,
  });
  const entitlements = plan?.entitlements;
  const includedSeats = entitlements?.includedUsers ?? PLAN.includedSeats;
  const seats = staffSeatBreakdown(allSeatUsers);
  const billable = seats.billable;
  const extraSeats = plan ? extraStaffSeatsFor(plan.org, billable) : extraStaffSeats(billable);
  const maxUsers = plan ? resolveEntitlements(plan.org).maxUsers : null;
  const allowUser = maxUsers == null || billable < maxUsers || seats.freeHelpers < seats.freeAllowance;
  const showGps = entitlements?.gpsEnabled ?? true;

  const groups = [
    { role: ROLES.ADMIN, title: t(locale, "staff.admins"), matchRoles: [ROLES.ADMIN] },
    {
      role: ROLES.MANAGER,
      title: t(locale, "staff.managers"),
      matchRoles: [
        ROLES.MANAGER,
        ROLES.STORE_MANAGER,
        ROLES.SERVICE_MANAGER,
        ROLES.PARTS_MANAGER,
      ],
    },
    { role: ROLES.SALESPERSON, title: t(locale, "staff.salespeople"), matchRoles: [ROLES.SALESPERSON] },
    { role: ROLES.TECH_LEAD, title: t(locale, "staff.techLeads"), matchRoles: [ROLES.TECH_LEAD] },
    { role: ROLES.CLERICAL, title: t(locale, "staff.clerical"), matchRoles: [ROLES.CLERICAL] },
    { role: ROLES.TECHNICIAN, title: t(locale, "staff.technicians"), matchRoles: [ROLES.TECHNICIAN] },
  ].filter((group) => canEditStaffMember(session.role, group.role));
  const groupRole = staffGroupRole(query.group);
  const filteredGroups = groupRole ? groups.filter((group) => group.role === groupRole) : groups;
  const visibleGroups = filteredGroups.length ? filteredGroups : groups;

  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <div className="lg:col-span-3">
        <h1 className="font-display text-3xl">{t(locale, "staff.title")}</h1>
        {session.role === ROLES.ADMIN ? (
          <p className="mt-1 text-sm text-stone-600">
            {t(locale, "staff.onlineHint")}{" "}
            <Link href="/online" className="font-medium text-emerald-800 hover:underline">
              {t(locale, "nav.online")}
            </Link>
            .
          </p>
        ) : null}
        <p className="mt-1 text-sm text-stone-600">
          {session.role === ROLES.ADMIN
            ? "Add and edit company admins, managers, sales people, lead technicians, office/clerical, and technicians. Assign a default store so new work orders they open start at that shop."
            : "Add and edit managers, sales people, lead technicians, office/clerical, and technicians. Assign a default store so new work orders they open start at that shop."}{" "}
          Customer logins stay on the Customers page.{" "}
          <Link href="/roles" className="font-medium text-emerald-800 hover:underline">
            Create and edit custom roles
          </Link>
          .
        </p>
        <WelcomeMailNotice status={query.welcome} />
        {query.imported || query.updated || query.skipped ? (
          <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
            Import finished: {query.imported ?? "0"} added, {query.updated ?? "0"} updated
            {query.skipped && query.skipped !== "0" ? `, ${query.skipped} skipped` : ""}.
          </p>
        ) : null}
        {visibleGroups.map((group) => {
          const people = staff.filter((person) =>
            (group.matchRoles as string[]).includes(person.role),
          );
          return (
            <section key={group.role} className="mt-8">
              <h2 className="font-display text-xl">{group.title}</h2>
              <ul className="mt-3 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white">
                {people.length === 0 ? (
                  <li className="px-4 py-3 text-sm text-stone-600">None yet.</li>
                ) : (
                  people.map((person) => (
                    <li key={person.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="font-semibold">{person.name}</p>
                          <p className="text-sm text-stone-600">
                            {person.email}
                            {person.phone ? ` · ${person.phone}` : ""}
                            {` · ${displayStaffRole(person, locale)}`}
                            {person.store ? ` · ${person.store.name}` : ""}
                          </p>
                        </div>
                        {canDeleteRecords(session.role) && person.id !== session.userId ? (
                          <DeleteButton
                            action={deleteStaffAction}
                            name="userId"
                            value={person.id}
                            label="Remove"
                            confirmText={`Remove ${person.name} from staff? They lose login access and disappear from this directory. Their name stays on past work orders. Open work orders they are on will be unassigned.`}
                            typedMatch={[person.name, person.email]}
                            hiddenFields={{ next: "/staff" }}
                          />
                        ) : null}
                      </div>
                      <StaffEditForm person={person} stores={stores} next="/staff" roleOptions={roleOptions} vehicles={showGps ? vehicles : []} showGps={showGps} />
                    </li>
                  ))
                )}
              </ul>
            </section>
          );
        })}
        <p className="mt-6 text-sm text-stone-600">
          <Link href="/managers" className="text-emerald-800 hover:underline">
            Managers
          </Link>
          {" · "}
          <Link href="/technicians" className="text-emerald-800 hover:underline">
            Technicians
          </Link>
          {" · "}
          <Link href="/roles" className="text-emerald-800 hover:underline">
            Roles
          </Link>
        </p>
      </div>
      <div className="lg:col-span-2">
        <h2 className="font-display text-xl">Add staff</h2>
        {allowUser ? (
        <ActionForm action={createStaffAction} className="mt-3 space-y-3 rounded-xl border border-stone-200 bg-white p-4">
          <label className="block text-sm font-medium">
            Name
            <input name="name" required className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" />
          </label>
          <label className="block text-sm font-medium">
            Email
            <input name="email" type="email" required className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" />
          </label>
          <label className="block text-sm font-medium">
            Role
            <select name="role" defaultValue={ROLES.TECHNICIAN} className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2">
              {roleOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium">
            Password
            <input name="password" type="password" minLength={8} className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" />
            <span className="mt-1 block text-xs font-normal text-stone-500">
              Optional. Leave blank to let them choose one from the welcome email. If you set one, the
              email will ask them to change it.
            </span>
          </label>
          <label className="block text-sm font-medium">
            Mobile for SMS
            <input name="phone" className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2" placeholder="Optional" />
          </label>
          <StoreSelect stores={stores} label="Default store" />
          {showGps ? <VehicleSelect vehicles={vehicles} /> : null}
          <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white">Save staff</button>
        </ActionForm>
        ) : (
          <div className="mt-3">
            <ContactSalesNote>{contactSalesUserMessage(plan?.org)}</ContactSalesNote>
          </div>
        )}

        <section className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="font-display text-lg text-stone-900">Increase staff seats</h2>
          <p className="mt-2 text-sm text-stone-700">
            This {entitlements?.label ?? "Shop"} plan
            {includedSeats != null ? (
              <>
                {" "}
                includes <span className="font-semibold">{includedSeats} billable staff logins</span>
              </>
            ) : (
              " has unlimited billable staff logins"
            )}{" "}
            {entitlements?.perUser
              ? `at ${formatPlanCents(entitlements.extraSeatCents)}/user/month`
              : `for ${formatPlanCents(entitlements?.monthlyCents ?? PLAN.monthlyDollars * 100)}/month`}
            . Each Lead Technician includes {FREE_HELPERS_PER_LEAD} Staff Technicians free. Staff Technicians can
            only be helpers on a work order with a Lead Technician. Customer logins are separate.
            {entitlements?.extraSeatCents && includedSeats != null
              ? ` Extra billable seats are ${formatPlanCents(entitlements.extraSeatCents)}/month each.`
              : ""}{" "}
            New companies get a {PLAN.trialDays}-day trial after approval.
          </p>
          <p className="mt-2 text-sm text-stone-700">
            {seats.leadCount} lead · {seats.helperCount} staff tech ({seats.freeHelpers}/{seats.freeAllowance} free)
            {" · "}
            {includedSeats != null
              ? `${billable} of ${includedSeats} billable seats in use`
              : `${billable} billable seats in use`}
            {extraSeats > 0 && entitlements?.extraSeatCents
              ? ` · ${extraSeats} extra seat${extraSeats === 1 ? "" : "s"} at ${formatPlanCents(entitlements.extraSeatCents)}/month`
              : ""}
            .
          </p>
          <Link
            href="/contact"
            className="mt-3 inline-block text-sm font-semibold text-emerald-800 hover:underline"
          >
            Request more seats
          </Link>
        </section>

        {canImport && allowUser ? (
          <div className="mt-8">
            <StaffImportForm />
          </div>
        ) : null}
      </div>
    </div>
  );
}
