import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STORE_ALL, STORE_NONE, resolveStoreSelection, storeQuery } from "./stores";

const stores = [
  { id: "s-unadilla", name: "Unadilla" },
  { id: "s-americus", name: "Americus" },
];

describe("resolveStoreSelection", () => {
  it("uses the default store when there is no store param", () => {
    assert.equal(resolveStoreSelection(undefined, stores, "s-unadilla"), "s-unadilla");
    assert.equal(resolveStoreSelection("", stores, "s-unadilla"), "s-unadilla");
  });

  it("keeps all stores when the user has no default", () => {
    assert.equal(resolveStoreSelection(undefined, stores, null), STORE_ALL);
    assert.equal(resolveStoreSelection(undefined, stores, undefined), STORE_ALL);
  });

  it("lets an explicit store param win over the default", () => {
    assert.equal(resolveStoreSelection("s-americus", stores, "s-unadilla"), "s-americus");
    assert.equal(resolveStoreSelection("none", stores, "s-unadilla"), STORE_NONE);
  });

  it("lets an explicit All stores choice stick", () => {
    assert.equal(resolveStoreSelection("all", stores, "s-unadilla"), STORE_ALL);
    assert.equal(resolveStoreSelection(["all"], stores, "s-unadilla"), STORE_ALL);
  });

  it("falls back to all stores when the default is not a visible store", () => {
    assert.equal(resolveStoreSelection(undefined, stores, "other-org-store"), STORE_ALL);
    assert.equal(resolveStoreSelection(undefined, [], "s-unadilla"), STORE_ALL);
  });

  it("treats an unknown explicit store as all stores, not the default", () => {
    assert.equal(resolveStoreSelection("bogus", stores, "s-unadilla"), STORE_ALL);
  });
});

describe("storeQuery", () => {
  it("always carries the selection so All stores is not replaced by the default", () => {
    assert.equal(storeQuery(STORE_ALL), "?store=all");
    assert.equal(storeQuery("s-unadilla"), "?store=s-unadilla");
  });
});
