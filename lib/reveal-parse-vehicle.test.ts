import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** Mirror parseCmdVehicle / humanCmdVehicleName from lib/reveal.ts. */
function isOpaqueRevealLabel(value: string, fleetItemId = "") {
  const text = value.trim();
  if (!text) return true;
  if (fleetItemId && text.toLowerCase() === fleetItemId.trim().toLowerCase()) return true;
  if (/^\d{6,}_\d{8}T\d{2}:\d{2}:\d{2}/.test(text)) return true;
  return false;
}

function parseLikeReveal(item: Record<string, unknown>) {
  const fleetItemId = String(item.FleetItemId || item.fleetItemId || "").trim();
  const vehicleNumber = String(item.VehicleNumber || item.vehicleNumber || "").trim();
  const registration = String(item.RegistrationNumber || item.registrationNumber || "").trim();
  const vehicleId = String(item.VehicleId || item.vehicleId || "").trim();

  let name = "";
  for (const candidate of [
    String(item.Name || item.name || item.VehicleName || item.vehicleName || item.DisplayName || "").trim(),
    String(item.Description || item.description || "").trim(),
  ]) {
    if (candidate && !isOpaqueRevealLabel(candidate, fleetItemId)) {
      name = candidate;
      break;
    }
  }
  if (
    !name &&
    vehicleNumber &&
    !isOpaqueRevealLabel(vehicleNumber, fleetItemId) &&
    vehicleNumber.toLowerCase() !== vehicleId.toLowerCase()
  ) {
    name = vehicleNumber;
  }
  if (!name) {
    const makeModel = [item.Year, item.Make, item.Model]
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .join(" ")
      .trim();
    if (makeModel) name = makeModel;
  }
  if (!name && vehicleNumber && !isOpaqueRevealLabel(vehicleNumber, fleetItemId)) name = vehicleNumber;
  if (!name && registration && !isOpaqueRevealLabel(registration, fleetItemId)) name = registration;
  if (!name && vehicleId) name = `Vehicle ${vehicleId}`;

  const ids = vehicleNumber ? [vehicleNumber, registration] : [vehicleId, registration];
  const seen = new Set<string>();
  const gpsIds: string[] = [];
  for (const value of ids) {
    const key = value.trim().toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    gpsIds.push(value);
  }
  const number = vehicleNumber || vehicleId || registration || name;
  if (!number) return null;
  return { number, name: name || number, gpsIds };
}

describe("Reveal CMD Name vs VehicleNumber vs VehicleId", () => {
  it("keeps VehicleNumber for GPS and Name for display (Moultrie shape)", () => {
    const parsed = parseLikeReveal({
      VehicleNumber: "3664922",
      Name: "Tilt Bed",
      VehicleId: "3664922",
      RegistrationNumber: "JN8V00",
      FleetItemId: "263890643_20261204T19:15:44",
    });
    assert.deepEqual(parsed, {
      number: "3664922",
      name: "Tilt Bed",
      gpsIds: ["3664922", "JN8V00"],
    });
  });

  it("uses Name for display and VehicleId for GPS when VehicleNumber is blank", () => {
    const parsed = parseLikeReveal({
      Name: "LO WADE WORK TRUCK",
      RegistrationNumber: "DX04EF",
      VehicleId: "6451253",
      FleetItemId: "111222333_20260101T12:00:00",
    });
    assert.deepEqual(parsed, {
      number: "6451253",
      name: "LO WADE WORK TRUCK",
      gpsIds: ["6451253", "DX04EF"],
    });
  });

  it("does not put free-text Name into GPS ids when VehicleNumber is set", () => {
    const parsed = parseLikeReveal({
      VehicleNumber: "20-17",
      Name: "KENWORTH",
      VehicleId: "4934467",
    });
    assert.equal(parsed?.number, "20-17");
    assert.equal(parsed?.name, "KENWORTH");
    assert.deepEqual(parsed?.gpsIds, ["20-17"]);
  });

  it("rejects FleetItemId-shaped Name and falls back to Make/Model", () => {
    const parsed = parseLikeReveal({
      Name: "263890643_20261204T19:15:44",
      FleetItemId: "263890643_20261204T19:15:44",
      VehicleId: "6735669",
      Make: "Ford",
      Model: "F350",
      Year: "2022",
    });
    assert.equal(parsed?.number, "6735669");
    assert.equal(parsed?.name, "2022 Ford F350");
    assert.deepEqual(parsed?.gpsIds, ["6735669"]);
  });

  it("rejects Name equal to FleetItemId even without timestamp shape", () => {
    const parsed = parseLikeReveal({
      Name: "999888777",
      FleetItemId: "999888777",
      VehicleNumber: "SHOP-12",
      VehicleId: "555",
    });
    assert.equal(parsed?.name, "SHOP-12");
    assert.equal(parsed?.number, "SHOP-12");
  });
});
