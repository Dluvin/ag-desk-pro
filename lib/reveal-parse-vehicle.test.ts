import assert from "node:assert/strict";
import { describe, it } from "node:test";

// Mirror parseCmdVehicle gps id / number preference without exporting internals.
function parseLikeReveal(item: Record<string, unknown>) {
  const name = String(
    item.VehicleName || item.vehicleName || item.Name || item.name || "",
  ).trim();
  const vehicleNumber = String(item.VehicleNumber || item.vehicleNumber || "").trim();
  const registration = String(item.RegistrationNumber || item.registrationNumber || "").trim();
  const otherId = String(item.Number || item.number || item.VehicleId || item.vehicleId || "").trim();
  const ids = vehicleNumber ? [vehicleNumber, registration] : [name, otherId, registration];
  const seen = new Set<string>();
  const gpsIds: string[] = [];
  for (const value of ids) {
    const key = value.trim().toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    gpsIds.push(value);
  }
  const number = vehicleNumber || name || registration || otherId;
  if (!number) return null;
  return { number, name: name || number, gpsIds };
}

describe("Reveal vehicle number vs name preference", () => {
  it("keeps Vehicle # as canonical and GPS key when present", () => {
    const parsed = parseLikeReveal({
      VehicleNumber: "T-12",
      VehicleName: "Unit 12",
      VehicleId: "263890643_abc",
    });
    assert.deepEqual(parsed, {
      number: "T-12",
      name: "Unit 12",
      gpsIds: ["T-12"],
    });
  });

  it("prefers name over opaque VehicleId when Vehicle # is blank", () => {
    const parsed = parseLikeReveal({
      VehicleName: "Moultrie 3",
      VehicleId: "263890643_abc",
    });
    assert.deepEqual(parsed, {
      number: "Moultrie 3",
      name: "Moultrie 3",
      gpsIds: ["Moultrie 3", "263890643_abc"],
    });
  });

  it("still tries VehicleId for GPS when name is also blank", () => {
    const parsed = parseLikeReveal({
      VehicleId: "263890643_abc",
    });
    assert.deepEqual(parsed, {
      number: "263890643_abc",
      name: "263890643_abc",
      gpsIds: ["263890643_abc"],
    });
  });
});
