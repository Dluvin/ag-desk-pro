/**
 * Boot probe: find CMD vehicles whose Name looks like FleetItemId / opaque id,
 * and count matching rows already stored in revealVehicle.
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

function isOpaqueName(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  return /^\d{6,}_\d{8}T\d{2}:\d{2}:\d{2}/.test(text) || /^\d{9,}(_|$)/.test(text);
}

function flatVehicle(raw) {
  const row = raw && typeof raw === "object" ? raw : {};
  return { ...row, ...(row.Vehicle || {}), ...(row.vehicle || {}) };
}

function summarize(raw) {
  const flat = flatVehicle(raw);
  return {
    Name: String(flat.Name || flat.name || "").trim().slice(0, 80),
    FleetItemId: String(flat.FleetItemId || flat.fleetItemId || "").trim().slice(0, 80),
    VehicleNumber: String(flat.VehicleNumber || flat.vehicleNumber || "").trim().slice(0, 40),
    VehicleId: String(flat.VehicleId || flat.vehicleId || "").trim().slice(0, 40),
    RegistrationNumber: String(flat.RegistrationNumber || flat.registrationNumber || "").trim().slice(0, 40),
    Make: String(flat.Make || flat.make || "").trim().slice(0, 40),
    Model: String(flat.Model || flat.model || "").trim().slice(0, 40),
    Year: String(flat.Year || flat.year || "").trim().slice(0, 10),
    Description: String(flat.Description || flat.description || "").trim().slice(0, 80),
  };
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

function logOpaque(label, list) {
  const rows = list.map(summarize);
  const opaque = rows.filter(
    (row) =>
      isOpaqueName(row.Name) ||
      (row.FleetItemId && row.Name && row.Name === row.FleetItemId) ||
      isOpaqueName(row.Description),
  );
  console.log(
    `reveal-opaque-probe ${label}: count=${rows.length} opaqueName=${opaque.length} sample=${JSON.stringify(opaque.slice(0, 5))}`,
  );
  const nameEqFleet = rows.filter((row) => row.Name && row.FleetItemId && row.Name === row.FleetItemId).length;
  const humanWithFleet = rows.filter((row) => row.Name && row.FleetItemId && row.Name !== row.FleetItemId && !isOpaqueName(row.Name)).length;
  console.log(
    `reveal-opaque-probe ${label}-stats: nameEqualsFleetItemId=${nameEqFleet} humanNameWithFleetItemId=${humanWithFleet} fleetItemIdSample=${JSON.stringify(rows.slice(0, 3).map((r) => r.FleetItemId))}`,
  );
}

async function main() {
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient();
  try {
    const clientId = (process.env.REVEAL_CONN_MOULTRIE_CLIENT_ID || "").trim();
    const clientSecret = process.env.REVEAL_CONN_MOULTRIE_CLIENT_SECRET || "";
    if (clientId && clientSecret) {
      try {
        const token = await clientToken(clientId, clientSecret);
        logOpaque("moultrie", await fetchVehicles(API_US, `Bearer ${token}`));
      } catch (error) {
        console.error(`reveal-opaque-probe moultrie error: ${redact(error instanceof Error ? error.message : String(error))}`);
      }
    } else {
      console.log("reveal-opaque-probe moultrie skip: no client creds");
    }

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
    if (!org?.revealAppId || !org.revealUsername || !org.revealPassword) {
      console.log("reveal-opaque-probe legacy skip: org creds missing");
      return;
    }
    const baseUrl = (org.revealBaseUrl || LEGACY_US).replace(/\/$/, "");
    try {
      const token = await legacyToken(org.revealAppId, org.revealUsername, org.revealPassword, baseUrl);
      logOpaque(
        "legacy",
        await fetchVehicles(baseUrl, `Atmosphere atmosphere_app_id=${org.revealAppId}, Bearer ${token}`),
      );
    } catch (error) {
      console.error(`reveal-opaque-probe legacy error: ${redact(error instanceof Error ? error.message : String(error))}`);
    }

    const dbRows = await prisma.revealVehicle.findMany({
      where: { organizationId: org.id, active: true },
      select: { number: true, name: true, storeId: true },
    });
    const dbOpaque = dbRows.filter((row) => isOpaqueName(row.name) || isOpaqueName(row.number));
    console.log(
      `reveal-opaque-probe db: active=${dbRows.length} opaque=${dbOpaque.length} sample=${JSON.stringify(dbOpaque.slice(0, 8))}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`reveal-opaque-probe error: ${redact(error instanceof Error ? error.message : String(error))}`);
});
