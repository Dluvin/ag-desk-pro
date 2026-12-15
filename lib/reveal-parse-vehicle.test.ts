import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** Mirror parseCmdVehicle field preference from live Reveal CMD samples. */
function parseLikeReveal(item: Record<string, unknown>) {
  const name = String(
    item.Name || item.name || item.VehicleName || item.vehicleName || item.DisplayName || "",
  ).trim();
  const vehicleNumber = String(item.VehicleNumber || item.vehicleNumber || "").trim();
  const registration = String(item.RegistrationNumber || item.registrationNumber || "").trim();
  const vehicleId = String(item.VehicleId || item.vehicleId || "").trim();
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
});
