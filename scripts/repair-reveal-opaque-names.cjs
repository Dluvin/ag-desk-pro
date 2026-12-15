/**
 * Boot repair: rewrite revealVehicle.name when it still stores a FleetItemId-shaped label.
 * GPS keys (number) stay VehicleNumber/VehicleId — display only.
 */
"use strict";

const TOKEN_US = process.env.REVEAL_CONN_MOULTRIE_TOKEN_URL || "https://login.us.vzconnect.com/oauth/token";
const AUDIENCE = process.env.REVEAL_CONN_MOULTRIE_AUDIENCE || "https://api.us.vzconnect.com/integration";
const API_US = (process.env.REVEAL_CONN_MOULTRIE_BASE_URL || "https://api.us.vzconnect.com").replace(/\/$/, "");
const LEGACY_US = (process.env.REVEAL_BASE_URL || "https://fim.api.us.fleetmatics.com").replace(/\/$/, "");

function redact(text) {
  return String(text || "")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+/g, "[jwt]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 400);
}

function keyOf(value) {
  return String(value || "").trim().toLowerCase();
}

function isOpaqueRevealLabel(value, fleetItemId = "") {
  const text = String(value || "").trim();
  if (!text) return true;
  if (fleetItemId && keyOf(text) === keyOf(fleetItemId)) return true;
  if (/^\d{6,}_\d{8}T\d{2}:\d{2}:\d{2}/.test(text)) return true;
  return false;
}

function pick(flat, keys) {
  for (const key of keys) {
    const value = flat[key];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return "";
}

function flatVehicle(raw) {
  const row = raw && typeof raw === "object" ? raw : {};
  return { ...row, ...(row.Vehicle || {}), ...(row.vehicle || {}) };
}

function humanName(raw) {
  const flat = flatVehicle(raw);
  const fleetItemId = pick(flat, ["FleetItemId", "fleetItemId"]);
  const vehicleNumber = pick(flat, ["VehicleNumber", "vehicleNumber"]);
  const vehicleId = pick(flat, ["VehicleId", "vehicleId"]);
  const registration = pick(flat, ["RegistrationNumber", "registrationNumber"]);

  for (const candidate of [
    pick(flat, ["Name", "name", "VehicleName", "vehicleName", "DisplayName", "displayName"]),
    pick(flat, ["Description", "description"]),
  ]) {
    if (candidate && !isOpaqueRevealLabel(candidate, fleetItemId)) return candidate;
  }
  if (
    vehicleNumber &&
    !isOpaqueRevealLabel(vehicleNumber, fleetItemId) &&
    keyOf(vehicleNumber) !== keyOf(vehicleId)
  ) {
    return vehicleNumber;
  }
  const makeModel = [pick(flat, ["Year", "year"]), pick(flat, ["Make", "make"]), pick(flat, ["Model", "model"])]
    .filter(Boolean)
    .join(" ")
    .trim();
  if (makeModel) return makeModel;
  if (vehicleNumber && !isOpaqueRevealLabel(vehicleNumber, fleetItemId)) return vehicleNumber;
  if (registration && !isOpaqueRevealLabel(registration, fleetItemId)) return registration;
  if (vehicleId) return `Vehicle ${vehicleId}`;
  return "";
}

function vehicleNumberKey(raw) {
  const flat = flatVehicle(raw);
  return (
    pick(flat, ["VehicleNumber", "vehicleNumber"]) ||
    pick(flat, ["VehicleId", "vehicleId"]) ||
    pick(flat, ["RegistrationNumber", "registrationNumber"])
  );
}

async function legacyToken(appId, username, password, baseUrl) {
  const res = await fetch(`${baseUrl}/token`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      Accept: "application/json",
    },
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`legacy token ${res.status}: ${redact(raw)}`);
  let token = raw.trim().replace(/^"|"$/g, "");
  try {
    const json = JSON.parse(raw);
    token = String(json.Token || json.token || json.access_token || token).trim();
  } catch {
    // plain token
  }
  if (!token) throw new Error("legacy token empty");
  return token;
}

async function clientToken(clientId, clientSecret) {
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    audience: AUDIENCE,
  });
  const res = await fetch(TOKEN_US, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`oauth token ${res.status}: ${redact(raw)}`);
  const json = JSON.parse(raw);
  const token = String(json.access_token || "").trim();
  if (!token) throw new Error("oauth token empty");
  return token;
}

async function fetchVehicles(baseUrl, authHeader) {
  const res = await fetch(`${baseUrl}/cmd/v1/vehicles`, {
    headers: { Authorization: authHeader, Accept: "application/json" },
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`vehicles ${res.status}: ${redact(raw)}`);
  const json = JSON.parse(raw);
  if (Array.isArray(json)) return json;
  for (const key of ["Vehicles", "vehicles", "Items", "items", "Results", "results", "Data", "data"]) {
    if (Array.isArray(json?.[key])) return json[key];
  }
  return [];
}

async function main() {
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const orgs = await prisma.organization.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        revealAppId: true,
        revealUsername: true,
        revealPassword: true,
        revealBaseUrl: true,
      },
    });
    const org = orgs.find((row) =>
      /americus|american irrigation|heartland|demo-irrigation/i.test(`${row.name} ${row.slug}`),
    );
    if (!org) {
      console.log("reveal-opaque-repair skip: org not found");
      return;
    }

    const live = [];
    if (org.revealAppId && org.revealUsername && org.revealPassword) {
      const baseUrl = (org.revealBaseUrl || LEGACY_US).replace(/\/$/, "");
      const token = await legacyToken(org.revealAppId, org.revealUsername, org.revealPassword, baseUrl);
      live.push(
        ...(await fetchVehicles(
          baseUrl,
          `Atmosphere atmosphere_app_id=${org.revealAppId}, Bearer ${token}`,
        )),
      );
    }
    const clientId = (process.env.REVEAL_CONN_MOULTRIE_CLIENT_ID || "").trim();
    const clientSecret = process.env.REVEAL_CONN_MOULTRIE_CLIENT_SECRET || "";
    if (clientId && clientSecret) {
      const token = await clientToken(clientId, clientSecret);
      live.push(...(await fetchVehicles(API_US, `Bearer ${token}`)));
    }

    const byNumber = new Map();
    for (const item of live) {
      const number = vehicleNumberKey(item);
      const name = humanName(item);
      if (!number || !name) continue;
      byNumber.set(keyOf(number), name);
      const flat = flatVehicle(item);
      const fleetItemId = pick(flat, ["FleetItemId", "fleetItemId"]);
      if (fleetItemId) byNumber.set(keyOf(fleetItemId), name);
    }

    const rows = await prisma.revealVehicle.findMany({
      where: { organizationId: org.id, active: true },
      select: { id: true, number: true, name: true },
    });
    let repaired = 0;
    const samples = [];
    for (const row of rows) {
      if (!isOpaqueRevealLabel(row.name) && !isOpaqueRevealLabel(row.number)) continue;
      const nextName =
        byNumber.get(keyOf(row.number)) ||
        byNumber.get(keyOf(row.name)) ||
        (!isOpaqueRevealLabel(row.number) ? row.number : "");
      if (!nextName || nextName === row.name || isOpaqueRevealLabel(nextName)) continue;
      await prisma.revealVehicle.update({
        where: { id: row.id },
        data: { name: nextName },
      });
      repaired += 1;
      if (samples.length < 5) samples.push({ from: row.name, to: nextName, number: row.number });
    }

    const remaining = (
      await prisma.revealVehicle.findMany({
        where: { organizationId: org.id, active: true },
        select: { name: true, number: true },
      })
    ).filter((row) => isOpaqueRevealLabel(row.name));

    console.log(
      `reveal-opaque-repair ok: live=${live.length} repaired=${repaired} remainingOpaque=${remaining.length} sample=${JSON.stringify(samples)}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`reveal-opaque-repair error: ${redact(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 1;
});
