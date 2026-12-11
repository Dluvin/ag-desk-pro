import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ROLES,
  canViewCrossStoreVehicleLocations,
  vehicleGpsStoreFilter,
} from "./roles";

describe("canViewCrossStoreVehicleLocations", () => {
  it("blocks staff technicians only", () => {
    assert.equal(canViewCrossStoreVehicleLocations(ROLES.TECHNICIAN), false);
    assert.equal(canViewCrossStoreVehicleLocations(ROLES.TECH_LEAD), true);
    assert.equal(canViewCrossStoreVehicleLocations(ROLES.STORE_MANAGER), true);
    assert.equal(canViewCrossStoreVehicleLocations(ROLES.MANAGER), true);
    assert.equal(canViewCrossStoreVehicleLocations(ROLES.ADMIN), true);
    assert.equal(canViewCrossStoreVehicleLocations(ROLES.CLERICAL), true);
  });
});

describe("vehicleGpsStoreFilter", () => {
  it("leaves manager requests unchanged", () => {
    assert.equal(vehicleGpsStoreFilter(ROLES.MANAGER, "all", "s-home"), "all");
    assert.equal(vehicleGpsStoreFilter(ROLES.TECH_LEAD, "s-other", "s-home"), "s-other");
  });

  it("locks technicians to their assigned store", () => {
    assert.equal(vehicleGpsStoreFilter(ROLES.TECHNICIAN, "all", "s-home"), "s-home");
    assert.equal(vehicleGpsStoreFilter(ROLES.TECHNICIAN, "s-other", "s-home"), "s-home");
    assert.equal(vehicleGpsStoreFilter(ROLES.TECHNICIAN, "none", "s-home"), "s-home");
  });

  it("hides all trucks when a technician has no assigned store", () => {
    assert.equal(vehicleGpsStoreFilter(ROLES.TECHNICIAN, "all", null), "__technician_no_store__");
    assert.equal(vehicleGpsStoreFilter(ROLES.TECHNICIAN, "s-home", undefined), "__technician_no_store__");
  });
});
