import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  discoverRevealConnectionKeysFromEnv,
  expectedStoreNameForConnection,
  loadRevealConnectionCredsFromEnv,
  revealConnectionEnvNames,
} from "./reveal-connections";

describe("revealConnectionEnvNames", () => {
  it("builds Moultrie client-credential secret names distinct from org REVEAL_*", () => {
    const names = revealConnectionEnvNames("moultrie");
    assert.equal(names.clientId, "REVEAL_CONN_MOULTRIE_CLIENT_ID");
    assert.equal(names.clientSecret, "REVEAL_CONN_MOULTRIE_CLIENT_SECRET");
    assert.equal(names.appId, "REVEAL_CONN_MOULTRIE_APP_ID");
  });
});

describe("loadRevealConnectionCredsFromEnv", () => {
  it("prefers Marketplace client id/secret and does not need App ID", () => {
    const env = {
      REVEAL_APP_ID: "org-app",
      REVEAL_USERNAME: "org-user",
      REVEAL_PASSWORD: "org-pass",
      REVEAL_CONN_MOULTRIE_CLIENT_ID: "moultrie-client-id",
      REVEAL_CONN_MOULTRIE_CLIENT_SECRET: "moultrie-client-secret",
    };
    const creds = loadRevealConnectionCredsFromEnv("moultrie", env);
    assert.deepEqual(creds, {
      mode: "client_credentials",
      clientId: "moultrie-client-id",
      clientSecret: "moultrie-client-secret",
      tokenUrl: "https://login.us.vzconnect.com/oauth/token",
      audience: "https://api.us.vzconnect.com/integration",
      baseUrl: "https://api.us.vzconnect.com",
    });
  });

  it("falls back to legacy App ID credentials when client id/secret are absent", () => {
    const creds = loadRevealConnectionCredsFromEnv("moultrie", {
      REVEAL_CONN_MOULTRIE_APP_ID: "fleetmatics-p-us-moultrie",
      REVEAL_CONN_MOULTRIE_USERNAME: "moultrie-user",
      REVEAL_CONN_MOULTRIE_PASSWORD: "moultrie-secret",
    });
    assert.deepEqual(creds, {
      mode: "legacy",
      appId: "fleetmatics-p-us-moultrie",
      username: "moultrie-user",
      password: "moultrie-secret",
      baseUrl: "https://fim.api.us.fleetmatics.com",
    });
  });

  it("returns null when secrets are incomplete", () => {
    assert.equal(
      loadRevealConnectionCredsFromEnv("moultrie", {
        REVEAL_CONN_MOULTRIE_CLIENT_ID: "only-id",
      }),
      null,
    );
  });
});

describe("discoverRevealConnectionKeysFromEnv", () => {
  it("finds client-credential connection keys", () => {
    const keys = discoverRevealConnectionKeysFromEnv({
      REVEAL_CONN_MOULTRIE_CLIENT_ID: "moultrie-client-id",
      REVEAL_CONN_MOULTRIE_CLIENT_SECRET: "moultrie-client-secret",
      REVEAL_CONN_OTHER_CLIENT_ID: "incomplete",
    });
    assert.deepEqual(keys, ["moultrie"]);
  });
});

describe("expectedStoreNameForConnection", () => {
  it("defaults moultrie to Moultrie and honors STORE_NAME override", () => {
    assert.equal(expectedStoreNameForConnection("moultrie", {}), "Moultrie");
    assert.equal(
      expectedStoreNameForConnection("moultrie", { REVEAL_CONN_MOULTRIE_STORE_NAME: "Moultrie GA" }),
      "Moultrie GA",
    );
  });
});
