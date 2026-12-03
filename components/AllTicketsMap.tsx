"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import type { MapPin } from "@/lib/map-pins";
import { storeQuery } from "@/lib/stores";
import { useRevealVehiclePins } from "./useRevealVehiclePins";
import { PlanLimitNote } from "./PlanLimitNote";
import { usePlan } from "./PlanProvider";
import { useT } from "./I18nProvider";

function MapLoading() {
  const t = useT();
  return (
    <div className="flex h-[28rem] items-center justify-center bg-stone-100 text-sm text-stone-600">
      {t("map.loading")}
    </div>
  );
}

const Canvas = dynamic(() => import("./AllTicketsMapCanvas"), {
  ssr: false,
  loading: () => <MapLoading />,
});

export function AllTicketsMap({
  pins,
  vehiclePins,
  revealSetupHref,
  store,
  showOpenMapLink = true,
  openMapInNewTab = false,
}: {
  pins: MapPin[];
  vehiclePins?: MapPin[];
  revealSetupHref?: string;
  store?: string | null;
  showOpenMapLink?: boolean;
  openMapInNewTab?: boolean;
}) {
  const t = useT();
  const plan = usePlan();
  const showMap = plan.mapsEnabled;
  const showGps = plan.gpsEnabled;
  const fetched = useRevealVehiclePins(showGps && vehiclePins === undefined && showMap, store);
  if (!showMap) {
    return <PlanLimitNote title={t("nav.workOrderMap")} why={t("map.planOff")} />;
  }
  const trucks = showGps
    ? [...new Map((vehiclePins ?? fetched.vehicles).map((truck) => [truck.id, truck])).values()]
    : [];
  const onSiteTickets = new Set(
    trucks.map((truck) => truck.onSiteTicketId).filter((id): id is string => Boolean(id)),
  );
  const onSiteCount = trucks.filter((truck) => truck.onSite).length;
  const ticketPins = pins.map((pin) => ({
    ...pin,
    kind: pin.kind ?? ("ticket" as const),
    onSite: pin.onSite || onSiteTickets.has(pin.id),
  }));
  const all = [...ticketPins, ...trucks];

  if (all.length === 0) {
    return (
      <div className="rounded-xl border border-stone-200 bg-white p-6 text-stone-600">
        {t("map.empty")}
      </div>
    );
  }

  const openMapHref = `/map${store ? storeQuery(store) : ""}`;

  return (
    <div className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm">
      {showGps && fetched.configured === false && revealSetupHref ? (
        <p className="border-b border-stone-200 px-4 py-3 text-sm text-stone-600">
          {t("map.gpsOff")}{" "}
          <Link href={revealSetupHref} className="font-medium text-emerald-800 hover:underline">
            {t("map.openConnectors")}
          </Link>
          .
        </p>
      ) : null}
      {showGps && fetched.error ? (
        <p className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          Reveal: {fetched.error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-4 py-3">
        <p className="text-sm font-semibold text-stone-900">
          {t(ticketPins.length === 1 ? "map.openCount" : "map.openCountPlural", {
            count: ticketPins.length,
          })}
          {trucks.length > 0
            ? t(trucks.length === 1 ? "map.trucks" : "map.trucksPlural", { count: trucks.length })
            : ""}
          {onSiteCount > 0 ? t("map.onSite", { count: onSiteCount }) : ""}
          {t("map.onTheMap")}
        </p>
        {showOpenMapLink ? (
          <Link
            href={openMapHref}
            className="text-sm font-medium text-emerald-800 hover:underline"
            target={openMapInNewTab ? "_blank" : undefined}
            rel={openMapInNewTab ? "noopener noreferrer" : undefined}
          >
            {t("map.openLink")}
          </Link>
        ) : null}
      </div>
      {showMap ? (
        <>
          <p className="border-b border-stone-200 px-4 py-2 text-xs text-stone-500">
            {t("map.legend")}
          </p>
          <Canvas pins={all} />
        </>
      ) : (
        <p className="px-4 py-3 text-sm text-stone-600">
          {t("map.planOff")}
        </p>
      )}
    </div>
  );
}
