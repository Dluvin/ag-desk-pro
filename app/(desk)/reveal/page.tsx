import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ROLES } from "@/lib/roles";
import {
  REVEAL_EU,
  listRevealConnectionsForOrg,
  loadRevealCreds,
  orgHasAnyRevealConnection,
  storedRevealVehicles,
} from "@/lib/reveal";
import { revealConnectionEnvNames } from "@/lib/reveal-connections";
import { backfillRevealOnsiteHistoryAction, saveRevealSettingsAction } from "@/lib/actions";
import { ActionForm } from "@/components/ActionForm";
import { RevealTestForm } from "@/components/RevealTestForm";
import Link from "next/link";
import { loadOrgPlan } from "@/lib/org-plan";
import { loadOrgPlanFlagOverrides } from "@/lib/ocr-samples";
import {
  contactSalesGpsMessage,
  contactSalesQbwcMessage,
  lockedPlanNotes,
  resolveEntitlements,
  showVehicleGps,
} from "@/lib/plans";
import { PlanLimitNote } from "@/components/PlanLimitNote";
import { ensureQbwcConfig } from "@/lib/qbwc";
import { catalogSyncStatus, ensureQbItemSchema } from "@/lib/qb-items";
import { QbwcSetup } from "@/components/QbwcSetup";

export default async function RevealSettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== ROLES.ADMIN) redirect("/dashboard");

  const org = await prisma.organization.findUnique({ where: { id: session.organizationId } });
  if (!org) redirect("/dashboard");
  const plan = await loadOrgPlan(session.organizationId);
  const flags = await loadOrgPlanFlagOverrides(session.organizationId);
  const entitlements = resolveEntitlements({ ...plan?.org, ...flags });
  const gpsOn = showVehicleGps({ ...plan?.org, ...flags });
  const qbOn = entitlements.qbwcEnabled;
  const qbCustomersOn = entitlements.qbCustomerListEnabled;
  const qbConnectorOn = qbOn || qbCustomersOn;
  const qbwc = qbConnectorOn ? await ensureQbwcConfig(session.organizationId) : null;
  const queuedCount = qbwc && qbOn
    ? await prisma.qbEstimateJob.count({
        where: { organizationId: session.organizationId, status: "QUEUED" },
      })
    : 0;
  const customerCount =
    qbwc && qbCustomersOn
      ? await prisma.qbCustomer.count({ where: { organizationId: session.organizationId } })
      : 0;
  if (qbConnectorOn) await ensureQbItemSchema();
  const catalog = qbConnectorOn ? await catalogSyncStatus(session.organizationId) : null;

  const configured = gpsOn ? await orgHasAnyRevealConnection(session.organizationId) : false;
  const defaultConfigured = gpsOn ? Boolean(await loadRevealCreds(session.organizationId)) : false;
  const connections = gpsOn ? await listRevealConnectionsForOrg(session.organizationId) : [];
  const storeConnections = connections.filter((conn) => conn.key !== "default");
  const vehicles = configured ? await storedRevealVehicles(session.organizationId) : [];
  const moultrieEnv = revealConnectionEnvNames("moultrie");

  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-3xl">Connectors</h1>
      {qbConnectorOn || gpsOn ? (
        <p className="mt-2 text-stone-600">
          Connect QuickBooks Desktop and fleet GPS. Company admins set these up here; platform turns
          each connector on per dealer under upgrade options.
        </p>
      ) : null}

      {qbConnectorOn && qbwc ? (
        <div className="mt-6">
          <QbwcSetup
            username={qbwc.username}
            hasPassword={Boolean(qbwc.passwordHash)}
            companyName={qbwc.companyName}
            lastError={qbwc.lastError}
            lastSyncAt={qbwc.lastSyncAt}
            queuedCount={queuedCount}
            estimatesEnabled={qbOn}
            customersEnabled={qbCustomersOn}
            customerCount={customerCount}
            customersSyncedAt={qbwc.customersSyncedAt}
            customersSyncRequested={qbwc.customersSyncRequested}
            catalogEnabled={qbConnectorOn}
            catalogSyncedAt={catalog?.itemsSyncedAt ?? null}
            catalogSyncRequested={Boolean(catalog?.itemsSyncRequested)}
            catalogCounts={catalog?.counts}
          />
        </div>
      ) : (
        <div className="mt-6">
          <PlanLimitNote
            title="QuickBooks Desktop"
            why={lockedPlanNotes({ ...plan?.org, ...flags }).find((note) => note.id === "qb")?.why ?? contactSalesQbwcMessage({ ...plan?.org, ...flags })}
          />
        </div>
      )}

      {gpsOn ? (
        <section className="mt-8 rounded-xl border border-stone-200 bg-white p-4">
          <h2 className="font-display text-xl">Verizon Connect Reveal</h2>
          <p className="mt-2 text-sm text-stone-600">
            Use the Reveal REST integration username and password (not the everyday portal login), plus
            the App ID from Integration Manager. Live map pins use Vehicle Update API v1:{" "}
            {`POST /vehicles/locations`}, {`POST /vehicles/statuses`}, and{" "}
            {`GET /vehicles/{vehicleNumber}/location`}. On-site time on work orders also uses GPS
            history ({`GET /vehicles/{number}/status/history`}) matched to pivot/asset pins. The
            identifier is Vehicle Number, not the name on the live map.
          </p>

          <p className="mt-3 text-sm text-stone-600">
            Default login below is for Unadilla and other stores that share one Reveal account. A second
            Reveal account for one store (for example Moultrie) uses separate env secrets and does not
            replace these values.
          </p>
          {storeConnections.length > 0 ? (
            <ul className="mt-3 space-y-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
              {storeConnections.map((conn) => (
                <li key={conn.key}>
                  Extra connection <span className="font-medium">{conn.key}</span>
                  {conn.storeName ? ` → ${conn.storeName}` : ""} is configured.
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-700">
              Moultrie second login (optional): set{" "}
              <code className="text-xs">{moultrieEnv.clientId}</code> and{" "}
              <code className="text-xs">{moultrieEnv.clientSecret}</code> on Render (or Cursor app
              secrets). Those are the Marketplace Client ID and Client Secret — no App ID for this
              path. Leave the default form below unchanged for Unadilla and other stores.
            </p>
          )}

          <ActionForm action={saveRevealSettingsAction} className="mt-6 space-y-3 rounded-xl border border-stone-200 bg-white p-4">
            <label className="block text-sm font-medium">
              App ID
              <input
                name="revealAppId"
                required
                defaultValue={org.revealAppId ?? ""}
                placeholder="fleetmatics-p-us-…"
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
              />
              <span className="mt-1 block text-xs font-normal text-stone-500">
                Only the App ID, like fleetmatics-p-us-…. Do not paste Atmosphere, Bearer, or the whole
                Authorization header from Integration Manager.
              </span>
            </label>
            <label className="block text-sm font-medium">
              Integration username
              <input
                name="revealUsername"
                required
                defaultValue={org.revealUsername ?? ""}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
              />
            </label>
            <label className="block text-sm font-medium">
              Integration password
              <input
                name="revealPassword"
                type="password"
                placeholder={org.revealPassword ? "Saved — leave blank to keep" : ""}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
              />
            </label>
            <label className="block text-sm font-medium">
              Region
              <select
                name="revealRegion"
                defaultValue={org.revealBaseUrl === REVEAL_EU ? "EU" : "US"}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
              >
                <option value="US">United States</option>
                <option value="EU">Europe</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              On-site radius (meters)
              <input
                name="revealOnsiteMeters"
                type="number"
                min={50}
                max={2000}
                defaultValue={org.revealOnsiteMeters}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
              />
              <span className="mt-1 block text-xs font-normal text-stone-500">
                Truck GPS within this distance of the pivot pin counts as on site. 400m is a typical
                starting point for a center pivot.
              </span>
            </label>
            <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white">
              Save Reveal login
            </button>
          </ActionForm>

          {defaultConfigured ? (
            <form method="get" action="/api/reveal/places.csv" className="mt-4 space-y-2">
              <label className="block text-sm font-medium">
                Place categories
                <textarea
                  name="category"
                  rows={4}
                  className="mt-1 w-full max-w-md rounded-lg border border-stone-300 px-3 py-2"
                  placeholder={"ALL\nor Customer, Yard, Shop"}
                />
              </label>
              <p className="text-xs text-stone-500">
                Type ALL (or leave blank) to download all 326 Places categories in one sheet. Or paste
                extra category names to include with that list.
              </p>
              <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
                Download Places (Excel)
              </button>
            </form>
          ) : null}

          {configured ? <RevealTestForm /> : null}

          {configured ? (
            <ActionForm
              action={backfillRevealOnsiteHistoryAction}
              className="mt-4 space-y-3 rounded-xl border border-stone-200 bg-stone-50 p-4"
            >
              <h3 className="font-display text-lg">Fill on-site time from GPS history</h3>
              <p className="text-sm text-stone-600">
                Pull Reveal history for each truck, find time spent inside the on-site radius of open
                or closed work-order pins, and write those visits onto the work orders. Overlapping
                visits already recorded are skipped. Large windows can take several minutes.
              </p>
              <label className="block text-sm font-medium">
                Look back (days)
                <input
                  name="sinceDays"
                  type="number"
                  min={1}
                  max={365}
                  defaultValue={90}
                  className="mt-1 w-40 rounded-lg border border-stone-300 px-3 py-2"
                />
              </label>
              <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white">
                Backfill on-site time
              </button>
            </ActionForm>
          ) : null}

          {vehicles.length > 0 ? (
            <div className="mt-8">
              <h3 className="font-display text-lg">Saved Verizon vehicles</h3>
              <p className="mt-1 text-sm text-stone-600">
                Full list is under{" "}
                <Link href="/vehicles" className="text-emerald-800 hover:underline">
                  Settings → Vehicles
                </Link>
                . Assign a truck to each technician on{" "}
                <Link href="/technicians" className="text-emerald-800 hover:underline">
                  technicians
                </Link>
                .
              </p>
              <p className="mt-3 text-sm text-stone-700">{vehicles.length} vehicle(s) saved.</p>
            </div>
          ) : configured ? (
            <p className="mt-6 text-sm text-stone-600">
              Test the connection or{" "}
              <Link href="/vehicles" className="text-emerald-800 hover:underline">
                refresh vehicles
              </Link>{" "}
              to save the Verizon truck list.
            </p>
          ) : null}
        </section>
      ) : (
        <section className="mt-8">
          <PlanLimitNote
            title="Live truck GPS"
            why={lockedPlanNotes({ ...plan?.org, ...flags }).find((note) => note.id === "gps")?.why ?? contactSalesGpsMessage({ ...plan?.org, ...flags })}
          />
        </section>
      )}

      {gpsOn ? (
        <section className="mt-8 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="font-display text-xl text-stone-900">Other GPS connectors</h2>
          <p className="mt-2 text-sm text-stone-700">
            Need Samsara, Motive, Geotab, or another GPS system? Enterprise can use another provider
            with no development fee. Contact sales and we will set gpsProvider to Other.
          </p>
          <Link href="/contact" className="mt-3 inline-block text-sm font-semibold text-emerald-800 hover:underline">
            Request feature
          </Link>
        </section>
      ) : null}
    </div>
  );
}