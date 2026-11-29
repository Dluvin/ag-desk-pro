import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionForm } from "@/components/ActionForm";
import { DeleteButton } from "@/components/DeleteButton";
import { getSession } from "@/lib/auth";
import {
  createOrgRoleAction,
  deleteOrgRoleAction,
  updateOrgRoleAction,
} from "@/lib/org-role-actions";
import {
  ORG_ROLE_BASE_OPTIONS,
  canManageOrgRoles,
  listOrgRoles,
} from "@/lib/org-roles";
import { roleLabel } from "@/lib/scope";
import { getRequestLocale } from "@/lib/user-locale";
import { t } from "@/lib/i18n";

export default async function RolesPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canManageOrgRoles(session.role)) redirect("/dashboard");

  const locale = await getRequestLocale();
  const roles = await listOrgRoles(session.organizationId);

  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <div className="lg:col-span-3">
        <h1 className="font-display text-3xl">{t(locale, "roles.title")}</h1>
        <p className="mt-2 text-sm text-stone-600">{t(locale, "roles.intro")}</p>
        <p className="mt-2 text-sm text-stone-600">
          <Link href="/staff" className="text-emerald-800 hover:underline">
            {t(locale, "nav.staff")}
          </Link>
        </p>

        <ul className="mt-6 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white">
          {roles.length === 0 ? (
            <li className="px-4 py-4 text-sm text-stone-600">{t(locale, "roles.empty")}</li>
          ) : (
            roles.map((role) => (
              <li key={role.id} className="px-4 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-semibold">
                      {role.name}
                      {!role.active ? (
                        <span className="ml-2 text-xs font-medium text-amber-800">
                          {t(locale, "roles.inactive")}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-sm text-stone-600">
                      {t(locale, "roles.permissions")}: {roleLabel(role.baseRole, locale)}
                      {role.description ? ` · ${role.description}` : ""}
                    </p>
                  </div>
                  <DeleteButton
                    action={deleteOrgRoleAction}
                    name="roleId"
                    value={role.id}
                    label={t(locale, "common.delete")}
                    confirmText={`Delete role “${role.name}”? Staff keep their permission level but lose this custom title.`}
                    typedMatch={[role.name]}
                  />
                </div>
                <ActionForm
                  action={updateOrgRoleAction}
                  className="mt-3 grid gap-2 sm:grid-cols-2"
                >
                  <input type="hidden" name="roleId" value={role.id} />
                  <label className="block text-xs font-medium">
                    {t(locale, "roles.name")}
                    <input
                      name="name"
                      required
                      defaultValue={role.name}
                      className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1 text-sm"
                    />
                  </label>
                  <label className="block text-xs font-medium">
                    {t(locale, "roles.permissions")}
                    <select
                      name="baseRole"
                      defaultValue={role.baseRole}
                      className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1 text-sm"
                    >
                      {ORG_ROLE_BASE_OPTIONS.map((base) => (
                        <option key={base} value={base}>
                          {roleLabel(base, locale)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs font-medium sm:col-span-2">
                    {t(locale, "roles.description")}
                    <input
                      name="description"
                      defaultValue={role.description ?? ""}
                      placeholder={t(locale, "roles.descriptionHint")}
                      className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1 text-sm"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium sm:col-span-2">
                    <input
                      type="checkbox"
                      name="active"
                      value="1"
                      defaultChecked={role.active}
                      className="size-4 rounded border-stone-300 text-emerald-800"
                    />
                    {t(locale, "roles.active")}
                  </label>
                  <div className="sm:col-span-2">
                    <button className="rounded-md bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white">
                      {t(locale, "common.save")}
                    </button>
                  </div>
                </ActionForm>
              </li>
            ))
          )}
        </ul>
      </div>

      <div className="lg:col-span-2">
        <h2 className="font-display text-xl">{t(locale, "roles.create")}</h2>
        <ActionForm
          action={createOrgRoleAction}
          className="mt-3 space-y-3 rounded-xl border border-stone-200 bg-white p-4"
        >
          <label className="block text-sm font-medium">
            {t(locale, "roles.name")}
            <input
              name="name"
              required
              placeholder="Parts Manager"
              className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
            />
          </label>
          <label className="block text-sm font-medium">
            {t(locale, "roles.permissions")}
            <select
              name="baseRole"
              defaultValue="MANAGER"
              className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
            >
              {ORG_ROLE_BASE_OPTIONS.map((base) => (
                <option key={base} value={base}>
                  {roleLabel(base, locale)}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs font-normal text-stone-500">
              {t(locale, "roles.permissionsHelp")}
            </span>
          </label>
          <label className="block text-sm font-medium">
            {t(locale, "roles.description")}
            <input
              name="description"
              placeholder={t(locale, "roles.descriptionHint")}
              className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
            />
          </label>
          <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white">
            {t(locale, "roles.saveNew")}
          </button>
        </ActionForm>
      </div>
    </div>
  );
}
