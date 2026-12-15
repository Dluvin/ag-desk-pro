import { prisma } from "./prisma";
import {
  REVEAL_API_US,
  REVEAL_AUDIENCE_US,
  REVEAL_TOKEN_US,
  REVEAL_US,
  normalizeRevealAppId,
  type RevealCreds,
} from "./reveal-creds";

export type RevealConnection = {
  /** Stable key: "default" for org login, or e.g. "moultrie" for a store-scoped login. */
  key: string;
  /** When set, vehicles synced from this connection are pinned to this store. */
  storeId: string | null;
  storeName: string | null;
  creds: RevealCreds;
};

const CONN_CLIENT_ID_RE = /^REVEAL_CONN_([A-Z0-9_]+)_CLIENT_ID$/;
const CONN_APP_ID_RE = /^REVEAL_CONN_([A-Z0-9_]+)_APP_ID$/;

/** Normalize a connection key for env var suffixes (MOULTRIE). */
export function revealConnectionEnvKey(key: string) {
  return key
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function revealConnectionEnvNames(key: string) {
  const suffix = revealConnectionEnvKey(key);
  return {
    // Preferred for new Marketplace integrations (no App ID).
    clientId: `REVEAL_CONN_${suffix}_CLIENT_ID`,
    clientSecret: `REVEAL_CONN_${suffix}_CLIENT_SECRET`,
    tokenUrl: `REVEAL_CONN_${suffix}_TOKEN_URL`,
    audience: `REVEAL_CONN_${suffix}_AUDIENCE`,
    // Optional legacy fallback for a second App ID login (rare).
    appId: `REVEAL_CONN_${suffix}_APP_ID`,
    username: `REVEAL_CONN_${suffix}_USERNAME`,
    password: `REVEAL_CONN_${suffix}_PASSWORD`,
    baseUrl: `REVEAL_CONN_${suffix}_BASE_URL`,
    storeName: `REVEAL_CONN_${suffix}_STORE_NAME`,
  };
}

export function loadRevealConnectionCredsFromEnv(
  key: string,
  env: NodeJS.Dict<string | undefined> = process.env,
): RevealCreds | null {
  const names = revealConnectionEnvNames(key);
  const clientId = (env[names.clientId] || "").trim();
  const clientSecret = env[names.clientSecret] || "";
  if (clientId && clientSecret) {
    return {
      mode: "client_credentials",
      clientId,
      clientSecret,
      tokenUrl: (env[names.tokenUrl] || REVEAL_TOKEN_US).trim(),
      audience: (env[names.audience] || REVEAL_AUDIENCE_US).trim(),
      baseUrl: (env[names.baseUrl] || REVEAL_API_US).replace(/\/$/, ""),
    };
  }

  // Legacy second connection (App ID + REST user/pass) — only if explicitly provided.
  const appId = normalizeRevealAppId(env[names.appId] || "");
  const username = (env[names.username] || "").trim();
  const password = env[names.password] || "";
  const baseUrl = (env[names.baseUrl] || env.REVEAL_BASE_URL || REVEAL_US).replace(/\/$/, "");
  if (!appId || !username || !password) return null;
  return { mode: "legacy", appId, username, password, baseUrl };
}

/** Keys that have a complete client-credentials or legacy env set. */
export function discoverRevealConnectionKeysFromEnv(
  env: NodeJS.Dict<string | undefined> = process.env,
): string[] {
  const keys = new Set<string>();
  for (const name of Object.keys(env)) {
    const match = name.match(CONN_CLIENT_ID_RE) || name.match(CONN_APP_ID_RE);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (loadRevealConnectionCredsFromEnv(key, env)) keys.add(key);
  }
  return [...keys].sort();
}

export function expectedStoreNameForConnection(
  key: string,
  env: NodeJS.Dict<string | undefined> = process.env,
) {
  const names = revealConnectionEnvNames(key);
  const fromEnv = (env[names.storeName] || "").trim();
  if (fromEnv) return fromEnv;
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

type ColumnInfo = { name: string };
let ensuredStoreConnCol: Promise<void> | null = null;

export async function ensureStoreRevealConnectionColumn() {
  if (!ensuredStoreConnCol) {
    ensuredStoreConnCol = (async () => {
      const cols = (await prisma.$queryRawUnsafe("PRAGMA table_info(Store)")) as ColumnInfo[];
      const names = new Set(cols.map((col) => col.name));
      if (!names.has("revealConnectionKey")) {
        await prisma.$executeRawUnsafe("ALTER TABLE Store ADD COLUMN revealConnectionKey TEXT");
      }
    })();
  }
  await ensuredStoreConnCol;
}

type StoreRow = { id: string; name: string; revealConnectionKey: string | null };

async function loadOrgStores(organizationId: string): Promise<StoreRow[]> {
  await ensureStoreRevealConnectionColumn();
  return (await prisma.$queryRaw`
    SELECT id, name, revealConnectionKey
    FROM Store
    WHERE organizationId = ${organizationId}
  `) as StoreRow[];
}

async function persistStoreConnectionKey(storeId: string, key: string) {
  await ensureStoreRevealConnectionColumn();
  await prisma.$executeRaw`
    UPDATE Store SET revealConnectionKey = ${key} WHERE id = ${storeId}
  `;
}

/**
 * Org default (Organization.reveal* / REVEAL_*) plus any store-scoped REVEAL_CONN_<KEY>_* logins.
 * Does not overwrite or read the default credentials when resolving extras.
 */
export async function listOrgRevealConnections(
  organizationId: string,
  loadDefault: (organizationId: string) => Promise<RevealCreds | null>,
  env: NodeJS.Dict<string | undefined> = process.env,
): Promise<RevealConnection[]> {
  const connections: RevealConnection[] = [];
  const defaultCreds = await loadDefault(organizationId);
  if (defaultCreds) {
    connections.push({
      key: "default",
      storeId: null,
      storeName: null,
      creds: defaultCreds,
    });
  }

  const stores = await loadOrgStores(organizationId);
  const byKey = new Map<string, StoreRow>();
  for (const store of stores) {
    const key = (store.revealConnectionKey || "").trim().toLowerCase();
    if (key) byKey.set(key, store);
  }

  const envKeys = discoverRevealConnectionKeysFromEnv(env);
  for (const key of envKeys) {
    if (connections.some((conn) => conn.key === key)) continue;
    const creds = loadRevealConnectionCredsFromEnv(key, env);
    if (!creds) continue;

    let store = byKey.get(key) ?? null;
    if (!store) {
      const wantName = expectedStoreNameForConnection(key, env).toLowerCase();
      store = stores.find((row) => row.name.trim().toLowerCase() === wantName) ?? null;
      if (store) {
        try {
          await persistStoreConnectionKey(store.id, key);
          store = { ...store, revealConnectionKey: key };
          byKey.set(key, store);
        } catch {
          // Column write is best-effort; connection still works via env + store name match.
        }
      }
    }
    if (!store) continue;

    connections.push({
      key,
      storeId: store.id,
      storeName: store.name,
      creds,
    });
  }

  for (const store of stores) {
    const key = (store.revealConnectionKey || "").trim().toLowerCase();
    if (!key || connections.some((conn) => conn.key === key)) continue;
    const creds = loadRevealConnectionCredsFromEnv(key, env);
    if (!creds) continue;
    connections.push({
      key,
      storeId: store.id,
      storeName: store.name,
      creds,
    });
  }

  return connections;
}

export function storeIdsWithRevealConnection(connections: RevealConnection[]) {
  return new Set(
    connections
      .map((conn) => conn.storeId)
      .filter((id): id is string => Boolean(id)),
  );
}

export function connectionForVehicleStore(
  connections: RevealConnection[],
  storeId: string | null | undefined,
): RevealConnection | null {
  if (storeId) {
    const hit = connections.find((conn) => conn.storeId === storeId);
    if (hit) return hit;
  }
  return connections.find((conn) => conn.key === "default") ?? connections[0] ?? null;
}
