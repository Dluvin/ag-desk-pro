/** Legacy Reveal US host (App ID + REST username/password). */
export const REVEAL_US = "https://fim.api.us.fleetmatics.com";
export const REVEAL_EU = "https://fim.api.eu.fleetmatics.com";

/** Modern Verizon Connect API host (Client ID + Client Secret). */
export const REVEAL_API_US = "https://api.us.vzconnect.com";
export const REVEAL_TOKEN_US = "https://login.us.vzconnect.com/oauth/token";
export const REVEAL_AUDIENCE_US = "https://api.us.vzconnect.com/integration";

/** Org/default connection: legacy Integration Manager credentials. */
export type RevealLegacyCreds = {
  mode: "legacy";
  appId: string;
  username: string;
  password: string;
  baseUrl: string;
};

/**
 * Store-scoped (or new) connection: Marketplace client credentials.
 * No App ID — Bearer access_token only.
 */
export type RevealClientCreds = {
  mode: "client_credentials";
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
  audience: string;
  baseUrl: string;
};

export type RevealCreds = RevealLegacyCreds | RevealClientCreds;

export function normalizeRevealAppId(raw: string) {
  let value = raw.trim().replace(/^["']+|["']+$/g, "");
  const fromHeader = value.match(/atmosphere_app_id\s*=\s*([^,]+)/i);
  if (fromHeader) value = fromHeader[1].trim();
  value = value.replace(/,?\s*Bearer\s+\S[\s\S]*$/i, "").trim();
  return value;
}

export function revealCredsCacheKey(creds: RevealCreds) {
  return creds.mode === "legacy" ? `legacy:${creds.username}` : `cc:${creds.clientId}`;
}
