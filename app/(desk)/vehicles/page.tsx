import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ROLES, canAddTechnicians, isAdmin } from "@/lib/roles";
import { syncRevealVehiclesAction } from "@/lib/actions";
import { ActionForm } from "@/components/ActionForm";
import { VehicleMapToggle } from "@/components/VehicleMapToggle";
import { VehicleStoreSelect } from "@/components/VehicleStoreSelect";
import { googleMapsPlaceUrl } from "@/lib/maps";
import { fetchRevealLocationReport, orgHasAnyRevealConnection, type RevealLocation } from "@/lib/reveal";
import { loadStoredRevealLocations, withDemoRevealMotion } from "@/lib/reveal-locations";
import { loadOrgPlan } from "@/lib/org-plan";
import { lockedPlanNotes, showVehicleGps } from "@/lib/plans";
import { PlanLimitNote } from "@/components/PlanLimitNote";

function formatLocationTime(value?: string) {
  if (!value) return "";
  const date = new Date(value.endsWith("Z") || value.includes("+") ? value : `${value}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export default async function VehiclesPage({
  searchParams,
}: {
  searchParams: Promise<{ synced?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!canAddTechnicians(session.role)) redirect("/dashboard");
  const plan = await loadOrgPlan(session.organizationId);
  if (!plan || !showVehicleGps(plan.org)) {
    const gpsNote = lockedPlanNotes(plan?.org).find((note) => note.id === "gps");
    return (
      <div className="max-w-xl">
        <PlanLimitNote
          title={gpsNote?.title ?? "Live truck GPS"}
          why={gpsNote?.why ?? "Live vehicle GPS is not on this plan."}
        />
      </div>
    );
  }
  const query = await searchParams;

  const [vehicles, technicians, stores, configured] = await Promise.all([
    prisma.revealVehicle.findMany({
      where: { organizationId: session.organizationId, active: true },
      orderBy: { name: "asc" },
    }),
    prisma.user.findMany({
      where: {
        organizationId: session.organizationId,
        active: true,
        role: ROLES.TECHNICIAN,
        revealVehicleNumber: { not: null },
      },
      select: { name: true, revealVehicleNumber: true, store: { select: { name: true } } },
    }),
    prisma.store.findMany({
      where: { organizationId: session.organizationId },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    orgHasAnyRevealConnection(session.organizationId),
  ]);

  const techByVehicle = new Map(
    technicians
      .filter((tech) => tech.revealVehicleNumber)
      .map((tech) => [tech.revealVehicleNumber as string, tech]),
  );

  let locationsByNumber = new Map<string, RevealLocation>();
  let locationError: string | null = null;
  let gpsFound = 0;
  const missingVehicleNumber = new Set<string>();
  if (configured && vehicles.length > 0) {
    try {
      const report = await fetchRevealLocationReport(
        session.organizationId,
        vehicles.map((vehicle) => vehicle.number),
      );
      gpsFound = report.locations.length;
      locationsByNumber = new Map(
        report.locations.map((location) => [location.vehicleNumber.trim().toLowerCase(), location]),
      );
      report.withoutVehicleNumber.forEach((name) => missingVehicleNumber.add(name.trim().toLowerCase()));
      if (report.errors.length > 0) {
        locationError = report.errors.join(" ");
      }
    } catch (error) {
      locationError = error instanceof Error ? error.message : "Could not load current locations.";
    }
  } else if (vehicles.length > 0) {
    const demo = withDemoRevealMotion(await loadStoredRevealLocations(session.organizationId));
    gpsFound = demo.length;
    locationsByNumber = new Map(
      demo.map((location) => [location.vehicleNumber.trim().toLowerCase(), location]),
    );
  }

  return (
    <div className="max-w-3xl">
      <h1 className="font-display text-3xl">Verizon vehicles</h1>
      <p className="mt-2 text-stone-600">
        These trucks come from Reveal. Vehicle Update GPS needs a Vehicle # in Verizon. If that
        field is blank, fill it in Reveal, then Refresh from Verizon. Uncheck Show on maps to hide
        a truck from Dispatch and work order maps. Assign a numbered truck to each technician so
        Dispatch pins match. Pick a store on the truck, or leave Use staff store so maps follow
        the assigned technician&apos;s shop.{" "}
        <Link href="/reveal" className="text-emerald-800 hover:underline">
          Connectors
        </Link>
      </p>

      {query.synced ? (
        <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
          Synced {query.synced} vehicle{query.synced === "1" ? "" : "s"} from Verizon.
        </p>
      ) : null}
      {locationError ? (
        <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          {locationError}
        </p>
      ) : null}

      {gpsFound > 0 ? (
        <p className="mt-3 text-sm text-stone-600">
          GPS loaded for {gpsFound} of {vehicles.length} trucks.
        </p>
      ) : null}

      {isAdmin(session.role) ? (
        <ActionForm action={syncRevealVehiclesAction} className="mt-6">
          <button
            disabled={!configured}
            className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Refresh from Verizon
          </button>
          {!configured ? (
            <p className="mt-2 text-sm text-stone-600">Save connector credentials first.</p>
          ) : null}
        </ActionForm>
      ) : null}

      <ul className="mt-6 divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200 bg-white">
        {vehicles.length === 0 ? (
          <li className="px-4 py-3 text-sm text-stone-600">
            No vehicles saved yet. {isAdmin(session.role) ? "Refresh from Verizon after Reveal is connected." : "Ask an admin to refresh the Verizon list."}
          </li>
        ) : (
          vehicles.map((vehicle) => {
            const location = locationsByNumber.get(vehicle.number.trim().toLowerCase());
            const tech = techByVehicle.get(vehicle.number);
            const when = formatLocationTime(location?.updatedAt);
            return (
              <li key={vehicle.id} className={`px-4 py-3 text-sm ${vehicle.active ? "" : "text-stone-400"}`}>
                <div className="flex items-start justify-between gap-4">
                  <div>
                <p className="font-medium text-stone-900">
                  {vehicle.name}
                  {!vehicle.active ? <span className="ml-2 text-xs font-normal text-stone-500">Inactive</span> : null}
                </p>
                <p className="text-stone-600">
                  {vehicle.number}
                  {tech ? ` · ${tech.name}` : " · not assigned"}
                  {location?.displayState ? ` · ${location.displayState}` : ""}
                </p>
                {location ? (
                  <p className="mt-1 text-stone-600">
                    {location.address || `${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}`}
                    {when ? ` · ${when}` : ""}
                    {" · "}
                    <a
                      href={googleMapsPlaceUrl(location.lat, location.lng)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-emerald-800 hover:underline"
                    >
                      Map
                    </a>
                  </p>
                ) : configured &&
                  (missingVehicleNumber.has(vehicle.name.trim().toLowerCase()) ||
                    missingVehicleNumber.has(vehicle.number.trim().toLowerCase())) ? (
                  <p className="mt-1 text-xs text-stone-500">
                    No GPS id from Reveal yet (no Vehicle # / usable name). Add a Vehicle Number in Reveal, then Refresh from Verizon.
                  </p>
                ) : configured ? (
                  <p className="mt-1 text-xs text-stone-500">No current location from Verizon.</p>
                ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <VehicleMapToggle vehicleId={vehicle.id} showOnMap={vehicle.showOnMap} />
                    <VehicleStoreSelect
                      vehicleId={vehicle.id}
                      storeId={vehicle.storeId}
                      stores={stores}
                      staffStoreName={tech?.store?.name}
                    />
                  </div>
                </div>
              </li>
            );
          })
        )}
      </ul>
    </div>
  );
}
