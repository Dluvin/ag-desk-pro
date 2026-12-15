import { prisma } from "./prisma";
import { REVEAL_PLACE_CATEGORIES } from "./reveal-place-categories";
import {
  connectionForVehicleStore,
  listOrgRevealConnections,
  storeIdsWithRevealConnection,
  type RevealConnection,
} from "./reveal-connections";
import {
  REVEAL_EU,
  REVEAL_US,
  normalizeRevealAppId,
  revealCredsCacheKey,
  type RevealCreds,
} from "./reveal-creds";

export { REVEAL_EU, REVEAL_US, normalizeRevealAppId };
export type { RevealCreds };

export type RevealVehicleInfo = {
  number: string;
  name: string;
};

type CmdVehicle = RevealVehicleInfo & { gpsIds: string[] };

export type RevealLocation = {
  vehicleNumber: string;
  name?: string;
  lat: number;
  lng: number;
  updatedAt?: string;
  displayState?: string;
  address?: string;
};

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asList(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const record = asRecord(item);
      return record ? [record] : asList(item);
    });
  }
  const record = asRecord(value);
  if (!record) return [];
  for (const key of [
    "Vehicles",
    "vehicles",
    "Items",
    "items",
    "Results",
    "results",
    "Data",
    "data",
    "Locations",
    "locations",
    "VehicleLocations",
    "vehicleLocations",
    "Places",
    "places",
    "Geofences",
    "geofences",
    "ContentResource",
    "contentResource",
    "Value",
    "value",
    "_embedded",
    "d",
  ]) {
    const nested = record[key];
    if (nested != null) {
      const list = asList(nested);
      if (list.length > 0) return list;
    }
  }
  const wrappedPlace = asRecord(record.place) ?? asRecord(record.Place);
  if (wrappedPlace) {
    const list = asList(wrappedPlace);
    if (list.length > 0) return list;
  }
  if (
    pickString(record, ["VehicleNumber", "vehicleNumber", "Name", "name", "VehicleName"]) ||
    pickNumber(record, ["Latitude", "latitude", "Lat", "lat"]) != null
  ) {
    return [record];
  }
  return [];
}

function pickString(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = record[key];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
}

function pickNumber(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = record[key];
    const n = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function deepPickNumber(record: Record<string, unknown>, keys: string[], depth = 0): number | null {
  const direct = pickNumber(record, keys);
  if (direct != null) return direct;
  if (depth > 6) return null;
  for (const nested of Object.values(record)) {
    const child = asRecord(nested);
    if (!child) continue;
    const found = deepPickNumber(child, keys, depth + 1);
    if (found != null) return found;
  }
  return null;
}

function flattenRevealItem(record: Record<string, unknown>): Record<string, unknown> {
  const vehicle = asRecord(record.Vehicle) ?? asRecord(record.vehicle);
  const place = asRecord(record.Place) ?? asRecord(record.place);
  const content = asRecord(record.ContentResource) ?? asRecord(record.contentResource);
  const value = content ? asRecord(content.Value) ?? asRecord(content.value) : null;
  return { ...record, ...vehicle, ...place, ...content, ...value };
}

function formatRevealAddress(record: Record<string, unknown>) {
  const formatted = pickString(record, ["FormattedAddress", "formattedAddress"]);
  if (formatted) return formatted;
  const address = asRecord(record.Address) ?? asRecord(record.address);
  if (!address) {
    const asText = record.Address ?? record.address;
    return typeof asText === "string" ? asText.trim() : "";
  }
  return [
    pickString(address, ["AddressLine1", "addressLine1"]),
    pickString(address, ["Locality", "locality", "City", "city"]),
    pickString(address, ["AdministrativeArea", "administrativeArea", "Region", "region"]),
    pickString(address, ["PostalCode", "postalCode"]),
  ]
    .filter(Boolean)
    .join(", ");
}

function locationFromRecord(record: Record<string, unknown>, fallbackNumber = ""): RevealLocation | null {
  const item = flattenRevealItem(record);
  const lat = deepPickNumber(item, ["Latitude", "latitude", "Lat", "lat"]);
  const lng = deepPickNumber(item, ["Longitude", "longitude", "Lng", "lng", "Lon", "lon"]);
  if (lat == null || lng == null) return null;
  const parsedNumber =
    pickString(item, ["VehicleNumber", "vehicleNumber"]) ||
    pickString(item, ["Number", "number", "VehicleId", "vehicleId"]);
  if (parsedNumber && fallbackNumber && locationKey(parsedNumber) !== locationKey(fallbackNumber)) {
    return null;
  }
  const vehicleNumber = parsedNumber || fallbackNumber || `${lat.toFixed(5)},${lng.toFixed(5)}`;
  return {
    vehicleNumber,
    name: pickString(item, ["Name", "name", "VehicleName", "vehicleName"]) || undefined,
    lat,
    lng,
    updatedAt: pickString(item, ["UpdateUTC", "updateUTC", "UpdatedAt", "updatedAt"]) || undefined,
    displayState: pickString(item, ["DisplayState", "displayState"]) || undefined,
    address: formatRevealAddress(item) || undefined,
  };
}

function collectGpsRecords(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 10) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectGpsRecords(item, depth + 1));
  const record = asRecord(value);
  if (!record) return [];
  const rows: Record<string, unknown>[] = [];
  if (locationFromRecord(record)) rows.push(record);
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === "object") rows.push(...collectGpsRecords(nested, depth + 1));
  }
  return rows;
}

function locationsFromPayload(json: unknown, allowedNumbers: string[] = []): RevealLocation[] {
  const allowed = new Set(allowedNumbers.map(locationKey).filter(Boolean));
  const found: RevealLocation[] = [];
  const seen = new Set<string>();
  const rows = collectGpsRecords(json);
  const source = rows.length > 0 ? rows : asList(json);
  for (const row of source) {
    const parsedId =
      pickString(flattenRevealItem(row), ["VehicleNumber", "vehicleNumber"]) ||
      pickString(flattenRevealItem(row), ["Number", "number", "VehicleId", "vehicleId"]);
    const fallback = parsedId ? "" : allowedNumbers.length === 1 ? allowedNumbers[0] : "";
    const location = locationFromRecord(row, fallback);
    if (!location) continue;
    const point = `${location.lat.toFixed(5)},${location.lng.toFixed(5)}:${locationKey(location.vehicleNumber)}`;
    if (seen.has(point)) continue;
    seen.add(point);
    found.push(location);
  }
  if (allowed.size === 0) return found;
  const matched = found.filter((location) => allowed.has(locationKey(location.vehicleNumber)));
  return matched.length > 0 ? matched : found;
}

function matchLocationsToCatalog(
  parsed: RevealLocation[],
  catalog: { number: string; name: string }[],
): RevealLocation[] {
  const result = new Map<string, RevealLocation>();
  const usedPoints = new Set<string>();
  const point = (location: RevealLocation) => `${location.lat.toFixed(5)},${location.lng.toFixed(5)}`;
  const take = (number: string, location: RevealLocation, name?: string) => {
    result.set(locationKey(number), { ...location, vehicleNumber: number, name: location.name || name });
    usedPoints.add(point(location));
  };
  for (const location of parsed) {
    const hit = catalog.find((vehicle) => locationKey(vehicle.number) === locationKey(location.vehicleNumber));
    if (hit) take(hit.number, location, hit.name);
  }
  for (const location of parsed) {
    if (!location.name) continue;
    const hit = catalog.find((vehicle) => locationKey(vehicle.name) === locationKey(location.name || ""));
    if (hit && !result.has(locationKey(hit.number))) take(hit.number, location, hit.name);
  }
  for (const location of parsed) {
    if (usedPoints.has(point(location))) continue;
    take(location.vehicleNumber, location, location.name);
  }
  return [...result.values()];
}

export function orgHasRevealCreds(org: {
  revealAppId: string | null;
  revealUsername: string | null;
  revealPassword: string | null;
}) {
  return Boolean(org.revealAppId && org.revealUsername && org.revealPassword);
}

export async function loadRevealCreds(organizationId: string): Promise<RevealCreds | null> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId } });
  if (!org) return null;
  const appId = normalizeRevealAppId(org.revealAppId || process.env.REVEAL_APP_ID || "");
  const username = (org.revealUsername || process.env.REVEAL_USERNAME || "").trim();
  const password = org.revealPassword || process.env.REVEAL_PASSWORD || "";
  const baseUrl = (org.revealBaseUrl || process.env.REVEAL_BASE_URL || REVEAL_US).replace(/\/$/, "");
  if (!appId || !username || !password) return null;
  return { mode: "legacy", appId, username, password, baseUrl };
}

/** True when the org default and/or any store-scoped REVEAL_CONN_* login is configured. */
export async function orgHasAnyRevealConnection(organizationId: string) {
  const connections = await listOrgRevealConnections(organizationId, loadRevealCreds);
  return connections.length > 0;
}

export async function listRevealConnectionsForOrg(organizationId: string) {
  return listOrgRevealConnections(organizationId, loadRevealCreds);
}

function atmosphere(appId: string, token: string) {
  return `Atmosphere atmosphere_app_id=${normalizeRevealAppId(appId)}, Bearer ${token}`;
}

async function readBody(res: Response) {
  const text = await res.text();
  if (!text) return { raw: "", json: null as unknown };
  try {
    return { raw: text, json: JSON.parse(text) as unknown };
  } catch {
    return { raw: text, json: null as unknown };
  }
}

function parseToken(raw: string, json: unknown) {
  if (typeof json === "string" && json.trim()) return json.trim().replace(/^"|"$/g, "");
  const record = asRecord(json);
  if (record) {
    const token = pickString(record, ["Token", "token", "access_token", "AccessToken"]);
    if (token) return token;
  }
  const stripped = raw.trim().replace(/^"|"$/g, "");
  return stripped || null;
}

async function getLegacyToken(creds: Extract<RevealCreds, { mode: "legacy" }>) {
  const cacheKey = revealCredsCacheKey(creds);
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const attempts: { Accept: string }[] = [{ Accept: "application/json" }, { Accept: "text/plain" }];
  let lastError = "Reveal token request failed.";
  for (const headers of attempts) {
    const res = await fetch(`${creds.baseUrl}/token`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString("base64")}`,
        ...headers,
      },
      cache: "no-store",
    });
    const { raw, json } = await readBody(res);
    if (!res.ok) {
      lastError = `Reveal token failed (${res.status}): ${raw.slice(0, 280) || res.statusText}`;
      continue;
    }
    const token = parseToken(raw, json);
    if (token) {
      tokenCache.set(cacheKey, { token, expiresAt: Date.now() + 18 * 60_000 });
      return token;
    }
    lastError = "Reveal token response was empty.";
  }
  throw new Error(lastError);
}

async function getClientCredentialsToken(creds: Extract<RevealCreds, { mode: "client_credentials" }>) {
  const cacheKey = revealCredsCacheKey(creds);
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    audience: creds.audience,
  });
  const res = await fetch(creds.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
  });
  const { raw, json } = await readBody(res);
  if (!res.ok) {
    throw new Error(`Reveal OAuth token failed (${res.status}): ${raw.slice(0, 280) || res.statusText}`);
  }
  const token = parseToken(raw, json);
  if (!token) throw new Error("Reveal OAuth token response was empty.");
  const record = asRecord(json);
  const expiresIn = record ? pickNumber(record, ["expires_in", "expiresIn"]) : null;
  const ttlMs = expiresIn && expiresIn > 120 ? (expiresIn - 60) * 1000 : 18 * 60_000;
  tokenCache.set(cacheKey, { token, expiresAt: Date.now() + ttlMs });
  return token;
}

async function getToken(creds: RevealCreds) {
  return creds.mode === "client_credentials" ? getClientCredentialsToken(creds) : getLegacyToken(creds);
}

function authorizationHeader(creds: RevealCreds, token: string) {
  if (creds.mode === "client_credentials") return `Bearer ${token}`;
  return atmosphere(creds.appId, token);
}

async function revealFetch(creds: RevealCreds, path: string, init?: RequestInit) {
  const token = await getToken(creds);
  const res = await fetch(`${creds.baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: authorizationHeader(creds, token),
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  const { raw, json } = await readBody(res);
  if (!res.ok) {
    throw new Error(`Reveal ${path} failed (${res.status}): ${raw.slice(0, 280) || res.statusText}`);
  }
  return json;
}

function uniqueIds(values: string[]) {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(locationKey(trimmed))) continue;
    seen.add(locationKey(trimmed));
    ids.push(trimmed);
  }
  return ids;
}

async function mapPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let index = 0;
  const run = async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  };
  const size = Math.min(Math.max(limit, 1), Math.max(items.length, 1));
  await Promise.all(Array.from({ length: size }, run));
}

/** Fleetmatics FleetItemId values look like `263890643_20261204T19:15:44` — not list titles. */
function isOpaqueRevealLabel(value: string, fleetItemId = "") {
  const text = value.trim();
  if (!text) return true;
  if (fleetItemId && locationKey(text) === locationKey(fleetItemId)) return true;
  if (/^\d{6,}_\d{8}T\d{2}:\d{2}:\d{2}/.test(text)) return true;
  return false;
}

function humanCmdVehicleName(row: Record<string, unknown>) {
  const fleetItemId = pickString(row, ["FleetItemId", "fleetItemId"]);
  const vehicleNumber = pickString(row, ["VehicleNumber", "vehicleNumber"]);
  const vehicleId = pickString(row, ["VehicleId", "vehicleId"]);
  const registration = pickString(row, ["RegistrationNumber", "registrationNumber"]);

  for (const candidate of [
    pickString(row, ["Name", "name", "VehicleName", "vehicleName", "DisplayName", "displayName"]),
    pickString(row, ["Description", "description"]),
  ]) {
    if (candidate && !isOpaqueRevealLabel(candidate, fleetItemId)) return candidate;
  }

  // Prefer a Vehicle # that is not just the numeric VehicleId (e.g. "20-17", "JOSIAIS").
  if (
    vehicleNumber &&
    !isOpaqueRevealLabel(vehicleNumber, fleetItemId) &&
    locationKey(vehicleNumber) !== locationKey(vehicleId)
  ) {
    return vehicleNumber;
  }

  const makeModel = [
    pickString(row, ["Year", "year"]),
    pickString(row, ["Make", "make"]),
    pickString(row, ["Model", "model"]),
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (makeModel) return makeModel;

  if (vehicleNumber && !isOpaqueRevealLabel(vehicleNumber, fleetItemId)) return vehicleNumber;
  if (registration && !isOpaqueRevealLabel(registration, fleetItemId)) return registration;
  if (vehicleId) return `Vehicle ${vehicleId}`;
  return "";
}

function parseCmdVehicle(item: Record<string, unknown>): CmdVehicle | null {
  const row = flattenRevealItem(item);
  // CMD Name is the human label when set; some fleets leave Name equal to FleetItemId.
  const name = humanCmdVehicleName(row);
  const vehicleNumber = pickString(row, ["VehicleNumber", "vehicleNumber"]);
  const registration = pickString(row, ["RegistrationNumber", "registrationNumber"]);
  const vehicleId = pickString(row, ["VehicleId", "vehicleId"]);
  // Vehicle Update `/vehicles/{id}/location` accepts VehicleNumber when set. Free-text Name
  // 404s; when VehicleNumber is blank, fall back to VehicleId (and registration), not Name.
  const gpsIds = uniqueIds(
    vehicleNumber ? [vehicleNumber, registration] : [vehicleId, registration],
  );
  // Stable stored id for tech assignment / GPS: VehicleNumber, else VehicleId.
  const number = vehicleNumber || vehicleId || registration || name;
  if (!number) return null;
  return { number, name: name || number, gpsIds };
}

export async function listRevealVehicles(organizationId: string): Promise<RevealVehicleInfo[]> {
  const connections = await listRevealConnectionsForOrg(organizationId);
  if (connections.length === 0) throw new Error("Verizon Connect Reveal is not configured.");
  const byNumber = new Map<string, RevealVehicleInfo>();
  for (const conn of connections) {
    for (const vehicle of await listRevealVehicleRecords(conn.creds)) {
      byNumber.set(locationKey(vehicle.number), { number: vehicle.number, name: vehicle.name });
    }
  }
  return [...byNumber.values()];
}

async function listRevealVehicleRecords(creds: RevealCreds) {
  const json = await revealFetch(creds, "/cmd/v1/vehicles");
  const fromList = asList(json).map(parseCmdVehicle).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const byNumber = new Map(fromList.map((vehicle) => [locationKey(vehicle.number), vehicle]));
  try {
    const groupsJson = await revealFetch(creds, "/cmd/v1/groups");
    const groups = asList(groupsJson);
    for (const group of groups) {
      const groupId =
        pickString(flattenRevealItem(group), ["GroupId", "groupId", "Id", "id", "GroupNumber", "groupNumber"]);
      if (!groupId) continue;
      for (const path of [`/cmd/v1/groups/${encodeURIComponent(groupId)}/vehicles`, `/cmd/v1/vehicles?groupid=${encodeURIComponent(groupId)}`]) {
        try {
          const vehiclesJson = await revealFetch(creds, path);
          for (const item of asList(vehiclesJson)) {
            const parsed = parseCmdVehicle(item);
            if (!parsed) continue;
            const existing = byNumber.get(locationKey(parsed.number));
            if (existing) {
              existing.gpsIds = uniqueIds([...existing.gpsIds, ...parsed.gpsIds]);
            } else {
              byNumber.set(locationKey(parsed.number), parsed);
            }
          }
          break;
        } catch {
          continue;
        }
      }
    }
  } catch {
    // Vehicle Update GPS does not require groups; ignore if CMD groups are unavailable.
  }
  return [...byNumber.values()];
}

export async function storedRevealVehicles(organizationId: string): Promise<RevealVehicleInfo[]> {
  try {
    return await prisma.revealVehicle.findMany({
      where: { organizationId, active: true },
      orderBy: { name: "asc" },
      select: { number: true, name: true },
    });
  } catch (error) {
    console.error("storedRevealVehicles failed", error);
    return [];
  }
}

function dedupeLiveVehicles(live: CmdVehicle[]) {
  const byName = new Map<string, CmdVehicle>();
  for (const vehicle of live) {
    const key = locationKey(vehicle.name || vehicle.number);
    const previous = byName.get(key);
    if (!previous || vehicle.gpsIds.length > previous.gpsIds.length) byName.set(key, vehicle);
  }
  return [...byName.values()];
}

function vehicleOwnedByConnection(
  row: { storeId: string | null },
  conn: RevealConnection,
  scopedStoreIds: Set<string>,
) {
  if (conn.storeId) return row.storeId === conn.storeId;
  // Default org connection owns unassigned trucks and stores without their own Reveal login.
  return !row.storeId || !scopedStoreIds.has(row.storeId);
}

export async function syncRevealVehicles(organizationId: string): Promise<RevealVehicleInfo[]> {
  const connections = await listRevealConnectionsForOrg(organizationId);
  if (connections.length === 0) throw new Error("Verizon Connect Reveal is not configured.");

  const scopedStoreIds = storeIdsWithRevealConnection(connections);
  const syncedAt = new Date();
  const keepIds = new Set<string>();

  await prisma.$transaction(async (tx) => {
    let existing = await tx.revealVehicle.findMany({ where: { organizationId } });

    for (const conn of connections) {
      const unique = dedupeLiveVehicles(await listRevealVehicleRecords(conn.creds));
      const owned = existing.filter((row) => vehicleOwnedByConnection(row, conn, scopedStoreIds));

      for (const vehicle of unique) {
        const byNumber = owned.find(
          (row) => !keepIds.has(row.id) && locationKey(row.number) === locationKey(vehicle.number),
        );
        const byExistingName = owned.find(
          (row) => !keepIds.has(row.id) && locationKey(row.name) === locationKey(vehicle.name),
        );
        // Never steal a truck that belongs to another Reveal connection.
        const clashOther = existing.find(
          (row) =>
            !vehicleOwnedByConnection(row, conn, scopedStoreIds) &&
            locationKey(row.number) === locationKey(vehicle.number),
        );
        if (clashOther) continue;

        const row = byNumber ?? byExistingName;
        if (!row) {
          const created = await tx.revealVehicle.create({
            data: {
              organizationId,
              number: vehicle.number,
              name: vehicle.name,
              active: true,
              syncedAt,
              storeId: conn.storeId,
            },
          });
          keepIds.add(created.id);
          existing = [...existing, created];
          continue;
        }

        keepIds.add(row.id);
        const oldNumber = row.number;
        const nextStoreId = conn.storeId ?? row.storeId;
        if (oldNumber !== vehicle.number) {
          const clash = owned.find(
            (other) => other.id !== row.id && locationKey(other.number) === locationKey(vehicle.number),
          );
          if (clash) {
            keepIds.add(clash.id);
            keepIds.delete(row.id);
            await tx.revealVehicle.delete({ where: { id: row.id } });
            existing = existing.filter((item) => item.id !== row.id);
            await tx.revealVehicle.update({
              where: { id: clash.id },
              data: {
                number: vehicle.number,
                name: vehicle.name,
                active: true,
                syncedAt,
                showOnMap: row.showOnMap,
                storeId: conn.storeId ?? clash.storeId ?? row.storeId,
              },
            });
          } else {
            await tx.revealVehicle.update({
              where: { id: row.id },
              data: {
                number: vehicle.number,
                name: vehicle.name,
                active: true,
                syncedAt,
                storeId: nextStoreId,
              },
            });
          }
          await tx.user.updateMany({
            where: { organizationId, revealVehicleNumber: oldNumber },
            data: { revealVehicleNumber: vehicle.number },
          });
          await tx.siteVisit.updateMany({
            where: { vehicleNumber: oldNumber, ticket: { organizationId } },
            data: { vehicleNumber: vehicle.number },
          });
        } else {
          await tx.revealVehicle.update({
            where: { id: row.id },
            data: {
              name: vehicle.name,
              active: true,
              syncedAt,
              ...(conn.storeId ? { storeId: conn.storeId } : {}),
            },
          });
        }
      }
    }

    // Drop only trucks that still belong to a configured connection but were missing from that login's list.
    const removable = existing.filter((row) => {
      if (keepIds.has(row.id)) return false;
      if (row.storeId && scopedStoreIds.has(row.storeId)) {
        return connections.some((conn) => conn.storeId === row.storeId);
      }
      return connections.some((conn) => conn.key === "default");
    });
    if (removable.length > 0) {
      await tx.revealVehicle.deleteMany({
        where: { organizationId, id: { in: removable.map((row) => row.id) } },
      });
    }
  });
  return storedRevealVehicles(organizationId);
}

function locationKey(value: string) {
  return value.trim().toLowerCase();
}

function locationForVehicle(json: unknown, number: string): RevealLocation | null {
  const parsed = locationsFromPayload(json, [number]);
  const match = parsed.find((location) => locationKey(location.vehicleNumber) === locationKey(number));
  if (match) return { ...match, vehicleNumber: number };
  if (parsed.length === 1 && !pickString(flattenRevealItem(asRecord(json) ?? {}), ["VehicleNumber", "vehicleNumber"])) {
    return { ...parsed[0], vehicleNumber: number };
  }
  const rows = collectGpsRecords(json);
  if (rows.length === 1) {
    const only = locationFromRecord(rows[0], number);
    if (only) return { ...only, vehicleNumber: number };
  }
  return null;
}

async function fetchCmdVehicleAliases(creds: RevealCreds, id: string) {
  try {
    const json = await revealFetch(creds, `/cmd/v1/vehicles/${encodeURIComponent(id)}`);
    const record = asRecord(json) ?? asList(json)[0];
    if (!record) return [];
    return parseCmdVehicle(record)?.gpsIds ?? [];
  } catch {
    return [];
  }
}

async function fetchGetLocation(creds: RevealCreds, gpsIds: string[], canonicalNumber: string) {
  const queue = uniqueIds(gpsIds);
  const seen = new Set(queue.map(locationKey));
  let lastError = "";
  let notFound = 0;
  let expanded = false;
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    const path = `/rad/v1/vehicles/${encodeURIComponent(id)}/location`;
    try {
      const json = await revealFetch(creds, path);
      const location = locationForVehicle(json, id) ?? locationForVehicle(json, canonicalNumber);
      if (location) {
        return { location: { ...location, vehicleNumber: canonicalNumber }, error: null as string | null, notFound: false };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : `${id}: Vehicle Update API v1 location failed`;
      lastError = message;
      if (/\(404\)|Unable to locate vehicle/i.test(message)) {
        notFound += 1;
        if (!expanded) {
          expanded = true;
          for (const extra of await fetchCmdVehicleAliases(creds, id)) {
            if (seen.has(locationKey(extra))) continue;
            seen.add(locationKey(extra));
            queue.push(extra);
          }
        }
      }
    }
  }
  return {
    location: null as RevealLocation | null,
    error: lastError || null,
    notFound: notFound > 0 && notFound >= queue.length,
  };
}

export async function fetchRevealLocations(
  organizationId: string,
  vehicleNumbers?: string[],
): Promise<RevealLocation[]> {
  return (await fetchRevealLocationReport(organizationId, vehicleNumbers)).locations;
}

async function fetchRevealLocationReportForCreds(
  creds: RevealCreds,
  numbers: string[],
  catalog: { number: string; name: string }[],
): Promise<{
  locations: RevealLocation[];
  errors: string[];
  requested: number;
  withoutVehicleNumber: string[];
}> {
  if (numbers.length === 0) return { locations: [], errors: [], requested: 0, withoutVehicleNumber: [] };

  let live: CmdVehicle[] = [];
  try {
    live = await listRevealVehicleRecords(creds);
  } catch {
    live = [];
  }
  const wanted = new Set(numbers.map(locationKey));
  const fromLive = live.filter(
    (vehicle) =>
      wanted.size === 0 ||
      wanted.has(locationKey(vehicle.number)) ||
      wanted.has(locationKey(vehicle.name)) ||
      vehicle.gpsIds.some((id) => wanted.has(locationKey(id))),
  );
  const jobs: CmdVehicle[] =
    live.length > 0
      ? fromLive.length > 0
        ? fromLive
        : live.filter((vehicle) => wanted.has(locationKey(vehicle.number)) || wanted.has(locationKey(vehicle.name)))
      : numbers.map((number) => {
          const hit = catalog.find((vehicle) => locationKey(vehicle.number) === locationKey(number));
          return { number, name: hit?.name || number, gpsIds: uniqueIds([number]) };
        });

  const withGpsId = jobs.filter((job) => job.gpsIds.length > 0);
  const withoutGpsId = jobs.filter((job) => job.gpsIds.length === 0);

  const parsed: RevealLocation[] = [];
  const errors: string[] = [];
  let notFoundCount = 0;

  try {
    const ids = uniqueIds(withGpsId.flatMap((job) => job.gpsIds)).slice(0, 100);
    if (ids.length > 0) {
      for (const path of ["/rad/v1/vehicles/locations", "/rad/v1/vehicles/statuses"] as const) {
        try {
          const json = await revealFetch(creds, path, {
            method: "POST",
            body: JSON.stringify(ids),
          });
          const bulk = locationsFromPayload(json, []);
          if (bulk.length > 0) parsed.push(...bulk);
        } catch {
          continue;
        }
      }
    }
  } catch {
    // Per-truck GET /vehicles/{vehicleNumber}/location still runs below.
  }

  const foundKeys = new Set(parsed.flatMap((location) => [locationKey(location.vehicleNumber), locationKey(location.name || "")]));
  const remaining = withGpsId.filter(
    (job) =>
      !foundKeys.has(locationKey(job.number)) &&
      !foundKeys.has(locationKey(job.name)) &&
      !job.gpsIds.some((id) => foundKeys.has(locationKey(id))),
  );

  for (let i = 0; i < remaining.length; i += 4) {
    const chunk = remaining.slice(i, i + 4);
    const got = await Promise.all(
      chunk.map((job) => fetchGetLocation(creds, job.gpsIds, job.number)),
    );
    got.forEach((result) => {
      if (result.location) {
        parsed.push(result.location);
      } else if (result.notFound) {
        notFoundCount += 1;
      } else if (result.error && errors.length < 2) {
        errors.push(result.error.slice(0, 220));
      }
    });
  }

  const locations = matchLocationsToCatalog(parsed, catalog);

  const summary: string[] = [];
  if (withoutGpsId.length > 0) {
    summary.push(
      `${withoutGpsId.length} truck${withoutGpsId.length === 1 ? "" : "s"} ${withoutGpsId.length === 1 ? "has" : "have"} no Vehicle #, name, or id Reveal can use for GPS. Fill Vehicle Number in Reveal, then Refresh from Verizon.`,
    );
  }
  if (withGpsId.length > 0 && locations.length < withGpsId.length) {
    summary.push(
      `GPS for ${locations.length} of ${withGpsId.length} trucks with a Reveal lookup id.${
        notFoundCount ? ` ${notFoundCount} still returned 404.` : ""
      }`,
    );
  } else if (withGpsId.length === 0 && locations.length === 0 && withoutGpsId.length === 0) {
    summary.push("Vehicle Update API v1 did not return GPS.");
  }

  return {
    locations,
    errors: summary,
    requested: jobs.length,
    withoutVehicleNumber: withoutGpsId.map((job) => job.name || job.number),
  };
}

export async function fetchRevealLocationReport(
  organizationId: string,
  vehicleNumbers?: string[],
): Promise<{
  locations: RevealLocation[];
  errors: string[];
  requested: number;
  withoutVehicleNumber: string[];
}> {
  const connections = await listRevealConnectionsForOrg(organizationId);
  if (connections.length === 0) throw new Error("Verizon Connect Reveal is not configured.");

  let numbers = (vehicleNumbers ?? []).filter(Boolean);
  const storedRows = await prisma.revealVehicle.findMany({
    where: { organizationId, active: true },
    select: { number: true, name: true, storeId: true },
    orderBy: { name: "asc" },
  });
  if (numbers.length === 0) {
    if (storedRows.length > 0) {
      numbers = storedRows.map((vehicle) => vehicle.number);
    } else {
      try {
        numbers = (await listRevealVehicles(organizationId)).map((vehicle) => vehicle.number);
      } catch (error) {
        const mapped = await prisma.user.findMany({
          where: { organizationId, revealVehicleNumber: { not: null } },
          select: { revealVehicleNumber: true },
        });
        numbers = mapped.map((user) => user.revealVehicleNumber).filter((value): value is string => Boolean(value));
        if (numbers.length === 0) throw error;
      }
    }
  }
  if (numbers.length === 0) return { locations: [], errors: [], requested: 0, withoutVehicleNumber: [] };

  const catalog = storedRows.length > 0
    ? storedRows.map(({ number, name }) => ({ number, name }))
    : numbers.map((number) => ({ number, name: number }));
  const scopedStoreIds = storeIdsWithRevealConnection(connections);
  const wanted = new Set(numbers.map(locationKey));
  const rowsForNumbers = storedRows.filter((row) => wanted.has(locationKey(row.number)));

  const groups = new Map<string, { conn: RevealConnection; numbers: string[] }>();
  for (const conn of connections) {
    groups.set(conn.key, { conn, numbers: [] });
  }
  const defaultGroup = groups.get("default") ?? (connections[0] ? groups.get(connections[0].key) : null);

  for (const number of numbers) {
    const row = rowsForNumbers.find((item) => locationKey(item.number) === locationKey(number));
    const conn = connectionForVehicleStore(connections, row?.storeId) ?? defaultGroup?.conn;
    if (!conn) continue;
    // If stored row points at a scoped store but that connection is missing, skip rather than hitting the wrong account.
    if (row?.storeId && scopedStoreIds.has(row.storeId) && conn.storeId !== row.storeId) continue;
    groups.get(conn.key)?.numbers.push(number);
  }

  // Numbers with no stored row go to the default connection when present.
  for (const number of numbers) {
    const already = [...groups.values()].some((group) =>
      group.numbers.some((item) => locationKey(item) === locationKey(number)),
    );
    if (already) continue;
    if (defaultGroup) defaultGroup.numbers.push(number);
  }

  const locations: RevealLocation[] = [];
  const errors: string[] = [];
  const withoutVehicleNumber: string[] = [];
  let requested = 0;

  for (const group of groups.values()) {
    if (group.numbers.length === 0) continue;
    const report = await fetchRevealLocationReportForCreds(group.conn.creds, group.numbers, catalog);
    locations.push(...report.locations);
    requested += report.requested;
    withoutVehicleNumber.push(...report.withoutVehicleNumber);
    for (const line of report.errors) {
      const label = group.conn.key === "default" ? "" : `[${group.conn.storeName || group.conn.key}] `;
      errors.push(`${label}${line}`);
    }
  }

  const deduped = matchLocationsToCatalog(locations, catalog);
  return {
    locations: deduped,
    errors,
    requested,
    withoutVehicleNumber: [...new Set(withoutVehicleNumber)],
  };
}

export type RevealPlace = {
  placeId: string;
  name: string;
  category: string;
  address: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  lat: string;
  lng: string;
  shape: string;
  phone: string;
  note: string;
};

function collectPlaceRecords(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 12) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectPlaceRecords(item, depth + 1));
  const record = asRecord(value);
  if (!record) return [];
  const item = flattenRevealItem(record);
  const isPlace = Boolean(
    pickString(item, ["GeoFenceName", "geofenceName", "PlaceName", "PlaceId", "placeId", "PlaceID"]) ||
      (pickString(item, ["CategoryName", "categoryName"]) &&
        pickString(item, ["Name", "name", "GeoFenceName", "geofenceName"])),
  );
  const rows = isPlace ? [record] : [];
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === "object") rows.push(...collectPlaceRecords(nested, depth + 1));
  }
  return rows;
}

function parseRevealPlace(item: Record<string, unknown>): RevealPlace | null {
  const row = flattenRevealItem(item);
  const name = pickString(row, ["GeoFenceName", "geofenceName", "PlaceName", "Name", "name"]);
  const placeId = pickString(row, ["PlaceId", "placeId", "PlaceID"]);
  const lat = deepPickNumber(row, ["Latitude", "latitude", "Lat", "lat"]);
  const lng = deepPickNumber(row, ["Longitude", "longitude", "Lng", "lng", "Lon", "lon"]);
  if (!name && !placeId && lat == null && lng == null) return null;
  const address = asRecord(row.Address) ?? asRecord(row.address);
  return {
    placeId,
    name,
    category: pickString(row, ["CategoryName", "categoryName", "Category"]),
    address:
      pickString(row, ["AddressLine1", "addressLine1"]) ||
      (address ? pickString(address, ["AddressLine1", "addressLine1"]) : "") ||
      formatRevealAddress(row),
    city:
      pickString(row, ["Locality", "locality", "City", "city"]) ||
      (address ? pickString(address, ["Locality", "locality", "City"]) : ""),
    region:
      pickString(row, ["AdministrativeArea", "administrativeArea", "Region"]) ||
      (address ? pickString(address, ["AdministrativeArea", "administrativeArea"]) : ""),
    postalCode:
      pickString(row, ["PostalCode", "postalCode"]) ||
      (address ? pickString(address, ["PostalCode", "postalCode"]) : ""),
    country: pickString(row, ["Country", "country"]) || (address ? pickString(address, ["Country"]) : ""),
    lat: lat == null ? "" : String(lat),
    lng: lng == null ? "" : String(lng),
    shape: pickString(row, ["GeoShapeType", "geoShapeType", "Shape"]),
    phone: pickString(row, ["PhoneNumber", "phoneNumber", "Phone"]),
    note: pickString(row, ["Note", "note", "Notes"]),
  };
}

function placesFromPayload(json: unknown) {
  const rows = collectPlaceRecords(json);
  const source = rows.length > 0 ? rows : asList(json);
  const found: RevealPlace[] = [];
  const seen = new Set<string>();
  for (const row of source) {
    const place = parseRevealPlace(row);
    if (!place) continue;
    const key = locationKey(place.placeId || `${place.name}|${place.lat}|${place.lng}`);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    found.push(place);
  }
  return found;
}

function nextRevealPath(json: unknown, baseUrl: string) {
  const record = asRecord(json);
  const links = asRecord(record?._links) ?? asRecord(record?.links);
  if (!links) return "";
  const next = asRecord(links.next) ?? asRecord(links.Next);
  const href =
    (next ? pickString(next, ["href", "Href"]) : "") ||
    (typeof links.next === "string" ? links.next.trim() : "");
  if (!href) return "";
  try {
    const url = new URL(href, `${baseUrl}/`);
    return `${url.pathname}${url.search}`;
  } catch {
    return href.startsWith("/") ? href : "";
  }
}

export function parsePlaceCategoryInput(raw: string) {
  const tokens = raw
    .split(/[\n,;]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  const named = tokens.filter((value) => !/^(all|\*)$/i.test(value));
  const wantsAll = tokens.length === 0 || tokens.some((value) => /^(all|\*)$/i.test(value));
  return { named, wantsAll };
}

export async function listRevealPlaces(
  organizationId: string,
  extraCategories: string[] = [],
  wantsAll = extraCategories.length === 0,
): Promise<RevealPlace[]> {
  const creds = await loadRevealCreds(organizationId);
  if (!creds) throw new Error("Verizon Connect Reveal is not configured.");

  const found = new Map<string, RevealPlace>();
  const errors: string[] = [];
  const add = (places: RevealPlace[]) => {
    for (const place of places) {
      const key = locationKey(place.placeId || `${place.name}|${place.lat}|${place.lng}`);
      if (!key || found.has(key)) continue;
      found.set(key, place);
    }
  };

  const fetchPages = async (path: string) => {
    let next = path;
    for (let page = 0; page < 40 && next; page += 1) {
      const json = await revealFetch(creds, next);
      add(placesFromPayload(json));
      const following = nextRevealPath(json, creds.baseUrl);
      next = following && following !== next ? following : "";
    }
  };

  const tryPath = async (path: string) => {
    try {
      await fetchPages(path);
      return true;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  const geoRoots = ["/geo/v1", "/gsm/v1", "/GSM/v1"] as const;
  let geoRoot: string = geoRoots[0];
  const tryGeo = async (query: string) => {
    const roots = [geoRoot, ...geoRoots.filter((root) => root !== geoRoot)];
    for (const root of roots) {
      if (await tryPath(`${root}/geofences?${query}`)) {
        geoRoot = root;
        return;
      }
    }
  };

  const queriedCategories = new Set<string>();
  const queryCategories = async (names: string[]) => {
    const pending = uniqueIds(names).filter((category) => {
      const key = locationKey(category);
      if (!key || queriedCategories.has(key)) return false;
      queriedCategories.add(key);
      return true;
    });
    await mapPool(pending, 8, async (category) => {
      await tryGeo(`categoryName=${encodeURIComponent(category)}`);
    });
  };

  await queryCategories(extraCategories);
  if (wantsAll) {
    await queryCategories([...REVEAL_PLACE_CATEGORIES]);
  }

  if (found.size === 0) {
    const verizon =
      errors.find((line) => /categoryName=/.test(line) && !/\(404\)/.test(line)) ||
      errors.find((line) => /categoryName=/.test(line)) ||
      errors.find((line) => /groupId=/.test(line) && !/\(404\)/.test(line)) ||
      errors[0];
    if (extraCategories.length === 0) {
      throw new Error(
        "Verizon returned no Places for ALL categories. Check Geofence API access, then try one known category.",
      );
    }
    throw new Error(
      verizon
        ? `No Places in ${extraCategories.map((name) => `"${name}"`).join(", ")}. Spelling must match Reveal → Places. Verizon: ${verizon}`
        : `No Places in ${extraCategories.map((name) => `"${name}"`).join(", ")}. Spelling must match Reveal → Places.`,
    );
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.placeId.localeCompare(b.placeId));
}

export function revealPlacesToCsv(places: RevealPlace[]) {
  const header = [
    "PlaceId",
    "Name",
    "Category",
    "Address",
    "City",
    "State",
    "PostalCode",
    "Country",
    "Latitude",
    "Longitude",
    "Shape",
    "Phone",
    "Note",
  ];
  const cell = (value: string) => {
    const text = value.replaceAll("\r\n", " ").replaceAll("\n", " ");
    if (/[",]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
    return text;
  };
  const lines = [
    header.join(","),
    ...places.map((place) =>
      [
        place.placeId,
        place.name,
        place.category,
        place.address,
        place.city,
        place.region,
        place.postalCode,
        place.country,
        place.lat,
        place.lng,
        place.shape,
        place.phone,
        place.note,
      ]
        .map(cell)
        .join(","),
    ),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export type RevealHistoryPoint = {
  vehicleNumber: string;
  lat: number;
  lng: number;
  at: Date;
  isPrivate?: boolean;
};

function toUtcParam(date: Date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "");
}

/**
 * Pull plot-level GPS history for one vehicle.
 * Reveal limits: window ≤ 30 days, start within the last 365 days.
 */
export async function fetchRevealGpsHistory(
  organizationId: string,
  vehicleNumber: string,
  start: Date,
  end: Date,
): Promise<RevealHistoryPoint[]> {
  const connections = await listRevealConnectionsForOrg(organizationId);
  if (connections.length === 0) throw new Error("Verizon Connect Reveal is not configured.");
  const stored = await prisma.revealVehicle.findFirst({
    where: { organizationId, number: vehicleNumber },
    select: { storeId: true },
  });
  const conn = connectionForVehicleStore(connections, stored?.storeId);
  if (!conn) throw new Error("Verizon Connect Reveal is not configured.");
  const creds = conn.creds;
  if (!(start instanceof Date) || !(end instanceof Date) || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error("GPS history needs a valid start and end time.");
  }
  if (end.getTime() <= start.getTime()) return [];
  const maxSpanMs = 30 * 24 * 60 * 60 * 1000;
  if (end.getTime() - start.getTime() > maxSpanMs) {
    throw new Error("GPS history window cannot exceed 30 days per request.");
  }
  const oldest = Date.now() - 365 * 24 * 60 * 60 * 1000;
  if (start.getTime() < oldest) {
    throw new Error("GPS history cannot start more than 365 days ago.");
  }

  const path =
    `/rad/v1/vehicles/${encodeURIComponent(vehicleNumber)}/status/history` +
    `?startdatetimeutc=${encodeURIComponent(toUtcParam(start))}` +
    `&enddatetimeutc=${encodeURIComponent(toUtcParam(end))}`;

  let json: unknown;
  try {
    json = await revealFetch(creds, path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Some vehicles have no history in-window; treat as empty.
    if (/\(404\)|Unable to locate|no data|not found/i.test(message)) return [];
    throw error;
  }

  const rows = asList(json);
  const points: RevealHistoryPoint[] = [];
  for (const row of rows) {
    const flat = flattenRevealItem(row);
    const address = asRecord(flat.Address) ?? asRecord(flat.address);
    const merged = address ? { ...flat, ...address } : flat;
    const isPrivate = Boolean(merged.IsPrivate ?? merged.isPrivate);
    const lat = deepPickNumber(merged, ["Latitude", "latitude", "Lat", "lat"]);
    const lng = deepPickNumber(merged, ["Longitude", "longitude", "Lng", "lng", "Lon", "lon"]);
    const whenRaw = pickString(merged, ["UpdateUTC", "updateUTC", "UpdateUtc", "TimestampUTC", "timestampUTC", "DateTimeUTC"]);
    const at = whenRaw ? new Date(whenRaw.endsWith("Z") ? whenRaw : `${whenRaw}Z`) : null;
    if (lat == null || lng == null || !at || Number.isNaN(at.getTime())) continue;
    if (isPrivate) continue;
    points.push({
      vehicleNumber: pickString(merged, ["VehicleNumber", "vehicleNumber"]) || vehicleNumber,
      lat,
      lng,
      at,
      isPrivate,
    });
  }
  points.sort((a, b) => a.at.getTime() - b.at.getTime());
  return points;
}

export function clearRevealTokenCache() {
  tokenCache.clear();
}
