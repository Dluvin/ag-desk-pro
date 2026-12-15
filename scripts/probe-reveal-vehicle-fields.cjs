/**
 * Boot probe: sample Reveal vehicle field names/values for default + Moultrie logins.
 * Does not print client secrets or tokens.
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

function summarizeVehicle(raw) {
  const row = raw && typeof raw === "object" ? raw : {};
  const flat = { ...row, ...(row.Vehicle || {}), ...(row.vehicle || {}) };
  const keys = Object.keys(flat).sort();
  const pick = {};
  for (const key of [
    "VehicleNumber",
    "vehicleNumber",
    "VehicleName",
    "vehicleName",
    "Name",
    "name",
    "Description",
    "description",
    "DisplayName",
    "displayName",
    "RegistrationNumber",
    "registrationNumber",
    "VehicleId",
    "vehicleId",
    "Number",
    "number",
    "Vin",
    "VIN",
    "vin",
  ]) {
    if (flat[key] != null && String(flat[key]).trim()) pick[key] = String(flat[key]).trim().slice(0, 80);
  }
  return { keys: keys.slice(0, 40), pick };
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

function logSample(label, list) {
  const sample = list.slice(0, 3).map(summarizeVehicle);
  const blankNumber = list.filter((item) => {
    const flat = { ...(item || {}), ...((item && item.Vehicle) || {}), ...((item && item.vehicle) || {}) };
    return !String(flat.VehicleNumber || flat.vehicleNumber || "").trim();
  }).length;
  console.log(
    `reveal-fields-probe ${label}: count=${list.length} blankVehicleNumber=${blankNumber} sample=${JSON.stringify(sample)}`,
  );
}

async function main() {
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient();
  try {
    // Moultrie client-credentials sample
    const clientId = (process.env.REVEAL_CONN_MOULTRIE_CLIENT_ID || "").trim();
    const clientSecret = process.env.REVEAL_CONN_MOULTRIE_CLIENT_SECRET || "";
    if (clientId && clientSecret) {
      try {
        const token = await clientToken(clientId, clientSecret);
        const list = await fetchVehicles(API_US, `Bearer ${token}`);
        logSample("moultrie", list);
      } catch (error) {
        console.error(`reveal-fields-probe moultrie error: ${redact(error instanceof Error ? error.message : String(error))}`);
      }
    } else {
      console.log("reveal-fields-probe moultrie skip: no client creds");
    }

    // Legacy org sample from DB (American Irrigation)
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
      console.log("reveal-fields-probe legacy skip: org creds missing");
      return;
    }
    const baseUrl = (org.revealBaseUrl || LEGACY_US).replace(/\/$/, "");
    try {
      const token = await legacyToken(org.revealAppId, org.revealUsername, org.revealPassword, baseUrl);
      const list = await fetchVehicles(
        baseUrl,
        `Atmosphere atmosphere_app_id=${org.revealAppId}, Bearer ${token}`,
      );
      logSample("legacy", list);

      // Also dump DB rows that look like opaque ids
      const opaque = await prisma.revealVehicle.findMany({
        where: {
          organizationId: org.id,
          active: true,
          OR: [{ number: { contains: "_" } }, { name: { contains: "_" } }],
        },
        take: 5,
        select: { number: true, name: true, storeId: true },
      });
      console.log(`reveal-fields-probe db-opaque-sample=${JSON.stringify(opaque)}`);
    } catch (error) {
      console.error(`reveal-fields-probe legacy error: ${redact(error instanceof Error ? error.message : String(error))}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`reveal-fields-probe error: ${redact(error instanceof Error ? error.message : String(error))}`);
});
