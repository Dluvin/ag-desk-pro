import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { assetWhere, pivotWhere } from "@/lib/scope";
import { isShopStaff, ROLES } from "@/lib/roles";
import {
  assetToUnifiedRow,
  assetTypeNewHref,
  assetTypeSingular,
  ensureAssetTypes,
  isPivotAssetType,
  pivotToUnifiedRow,
} from "@/lib/assets";
import { ChooseAssetTypeButton } from "@/components/ChooseAssetTypeButton";
import { AssetDirectory } from "@/components/AssetDirectory";
import { StoreFilter } from "@/components/StoreFilter";
import { storeAssetWhere, storePivotWhere } from "@/lib/stores";
import { selectedStoreFor } from "@/lib/default-store";
import { getRequestLocale } from "@/lib/user-locale";
import { t } from "@/lib/i18n";

function assetsHref(opts: { type?: string; store?: string }) {
  const params = new URLSearchParams();
  if (opts.type) params.set("type", opts.type);
  if (opts.store) params.set("store", opts.store);
  const query = params.toString();
  return query ? `/assets?${query}` : "/assets";
}

export default async function AssetsPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; store?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const query = await searchParams;
  const locale = await getRequestLocale();
  const types = await ensureAssetTypes(session.organizationId);
  const filterSlug = query.type?.trim() || "";
  const selected = filterSlug ? types.find((type) => type.slug === filterSlug) : null;
  if (filterSlug && !selected) notFound();

  const stores = await prisma.store.findMany({
    where: { organizationId: session.organizationId },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  const selectedStore = await selectedStoreFor(session, query.store, stores);
  const storePivots = session.role === ROLES.FARMER ? {} : storePivotWhere(selectedStore);
  const storeAssets = session.role === ROLES.FARMER ? {} : storeAssetWhere(selectedStore);

  const pivotType = types.find(isPivotAssetType);
  const includePivots = !selected || (pivotType != null && selected.slug === pivotType.slug);
  const includeGeneric = !selected || !isPivotAssetType(selected);

  const [pivots, assets] = await Promise.all([
    includePivots
      ? prisma.pivot.findMany({
          where: { ...pivotWhere(session), ...storePivots },
          include: { farmer: true, farm: true },
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),
    includeGeneric
      ? prisma.asset.findMany({
          where: {
            ...assetWhere(session),
            ...storeAssets,
            ...(selected && !isPivotAssetType(selected) ? { assetTypeId: selected.id } : {}),
          },
          include: { farmer: true, farm: true, assetType: true },
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),
  ]);

  const rows = [
    ...pivots.map((pivot) => pivotToUnifiedRow(pivot, pivotType ?? { name: "Pivots", slug: "pivots" })),
    ...assets.map(assetToUnifiedRow),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const canAdd = isShopStaff(session.role);
  const title = selected ? selected.name : t(locale, "assets.titleAll");
  const storeExtra = { type: selected?.slug };

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {selected ? (
            <p className="text-sm text-stone-500">
              <Link href={assetsHref({ store: selectedStore })} className="text-emerald-800 hover:underline">
                {t(locale, "nav.assets")}
              </Link>
            </p>
          ) : null}
          <h1 className="font-display text-3xl">{title}</h1>
          <p className="mt-1 text-sm text-stone-600">
            {selected
              ? selected.kind === "PIVOT"
                ? t(locale, "assets.pivotFilterHelp")
                : t(locale, "assets.typeHelp", { name: selected.name })
              : t(locale, "assets.typeHelp", { name: t(locale, "nav.assets") })}
          </p>
        </div>
        {canAdd ? (
          selected ? (
            <Link
              href={assetTypeNewHref(selected)}
              className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white"
            >
              Add {assetTypeSingular(selected.name).toLowerCase()}
            </Link>
          ) : (
            <div className="flex flex-wrap gap-2">
              <ChooseAssetTypeButton types={types} />
              <Link href="/assets/types" className="rounded-lg border border-stone-300 px-4 py-2 text-sm font-semibold text-stone-800">
                Manage types
              </Link>
            </div>
          )
        ) : null}
      </div>

      <div className="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Asset type">
        <Link
          href={assetsHref({ store: selectedStore })}
          role="tab"
          aria-selected={!selected}
          className={`rounded-full px-3 py-1.5 text-sm ${
            selected ? "border border-stone-300 bg-white text-stone-700" : "bg-emerald-800 text-white"
          }`}
        >
          All
        </Link>
        {types.map((type) => {
          const active = selected?.slug === type.slug;
          return (
            <Link
              key={type.id}
              href={assetsHref({ type: type.slug, store: selectedStore })}
              role="tab"
              aria-selected={active}
              className={`rounded-full px-3 py-1.5 text-sm ${
                active ? "bg-emerald-800 text-white" : "border border-stone-300 bg-white text-stone-700"
              }`}
            >
              {type.name}
            </Link>
          );
        })}
      </div>

      {session.role !== ROLES.FARMER ? (
        <StoreFilter
          stores={stores}
          selected={selectedStore}
          pathname="/assets"
          extra={storeExtra}
        />
      ) : null}

      {selected && isPivotAssetType(selected) ? (
        <p className="mt-4 text-sm">
          <Link href="/pivots" className="font-semibold text-emerald-800 hover:underline">
            Pivot directory and import
          </Link>
        </p>
      ) : null}

      {!selected && canAdd ? (
        <p className="mt-4 text-sm text-stone-600">
          Use Add asset to choose a type, then fill in the location.
        </p>
      ) : null}

      <AssetDirectory assets={rows} />
    </div>
  );
}
