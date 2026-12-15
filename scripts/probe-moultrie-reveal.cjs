/**
 * Best-effort boot probe for the Moultrie Marketplace Reveal login.
 * Does not read or change org/legacy Reveal credentials or the vehicle DB.
 */
"use strict";

const TOKEN_URL =
  process.env.REVEAL_CONN_MOULTRIE_TOKEN_URL || "https://login.us.vzconnect.com/oauth/token";
const AUDIENCE =
  process.env.REVEAL_CONN_MOULTRIE_AUDIENCE || "https://api.us.vzconnect.com/integration";
const BASE_URL = (process.env.REVEAL_CONN_MOULTRIE_BASE_URL || "https://api.us.vzconnect.com").replace(
  /\/$/,
  "",
);

function redact(text) {
  return String(text || "")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+/g, "[redacted-jwt]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 280);
}

async function main() {
  const clientId = (process.env.REVEAL_CONN_MOULTRIE_CLIENT_ID || "").trim();
  const clientSecret = process.env.REVEAL_CONN_MOULTRIE_CLIENT_SECRET || "";
  if (!clientId || !clientSecret) {
    console.log("moultrie-reveal-probe skip: REVEAL_CONN_MOULTRIE_CLIENT_ID/SECRET not set");
    return;
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    audience: AUDIENCE,
  });

  const tokenRes = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  const tokenRaw = await tokenRes.text();
  if (!tokenRes.ok) {
    console.error(
      `moultrie-reveal-probe token failed (${tokenRes.status}): ${redact(tokenRaw) || tokenRes.statusText}`,
    );
    return;
  }

  let accessToken = "";
  try {
    const json = JSON.parse(tokenRaw);
    accessToken = String(json.access_token || json.Token || json.token || "").trim();
  } catch {
    accessToken = tokenRaw.trim().replace(/^"|"$/g, "");
  }
  if (!accessToken) {
    console.error("moultrie-reveal-probe token failed: empty access_token");
    return;
  }

  const vehiclesRes = await fetch(`${BASE_URL}/cmd/v1/vehicles`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  const vehiclesRaw = await vehiclesRes.text();
  if (!vehiclesRes.ok) {
    console.error(
      `moultrie-reveal-probe vehicles failed (${vehiclesRes.status}): ${redact(vehiclesRaw) || vehiclesRes.statusText}`,
    );
    return;
  }

  let count = 0;
  try {
    const json = JSON.parse(vehiclesRaw);
    if (Array.isArray(json)) count = json.length;
    else if (json && typeof json === "object") {
      for (const key of ["Vehicles", "vehicles", "Items", "items", "Results", "results", "Data", "data"]) {
        if (Array.isArray(json[key])) {
          count = json[key].length;
          break;
        }
      }
      if (!count && Array.isArray(json._embedded?.vehicles)) count = json._embedded.vehicles.length;
    }
  } catch {
    count = -1;
  }

  console.log(
    `moultrie-reveal-probe ok: token acquired; vehicles endpoint reachable${
      count >= 0 ? ` (parsed ${count} vehicle row(s))` : ""
    }`,
  );
}

main().catch((error) => {
  console.error(`moultrie-reveal-probe error: ${redact(error instanceof Error ? error.message : String(error))}`);
});
