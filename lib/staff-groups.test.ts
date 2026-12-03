import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ROLES } from "./roles";
import { staffGroupHref, staffGroupRole, staffGroupsFor } from "./staff-groups";

describe("staffGroupRole", () => {
  it("maps each group slug to its base role", () => {
    assert.equal(staffGroupRole("admin"), ROLES.ADMIN);
    assert.equal(staffGroupRole("managers"), ROLES.MANAGER);
    assert.equal(staffGroupRole("office"), ROLES.CLERICAL);
    assert.equal(staffGroupRole("lead-tech"), ROLES.TECH_LEAD);
    assert.equal(staffGroupRole("staff-tech"), ROLES.TECHNICIAN);
  });

  it("returns null (no filter) for missing or unknown groups", () => {
    assert.equal(staffGroupRole(undefined), null);
    assert.equal(staffGroupRole(""), null);
    assert.equal(staffGroupRole("all"), null);
    assert.equal(staffGroupRole("bogus"), null);
  });
});

describe("staffGroupsFor", () => {
  it("shows every group to admins", () => {
    assert.deepEqual(
      staffGroupsFor(ROLES.ADMIN).map((group) => group.slug),
      ["admin", "managers", "office", "lead-tech", "staff-tech"],
    );
  });

  it("hides the admin group from managers", () => {
    assert.deepEqual(
      staffGroupsFor(ROLES.MANAGER).map((group) => group.slug),
      ["managers", "office", "lead-tech", "staff-tech"],
    );
  });

  it("shows nothing to roles that cannot manage staff", () => {
    assert.deepEqual(staffGroupsFor(ROLES.CLERICAL), []);
    assert.deepEqual(staffGroupsFor(ROLES.TECHNICIAN), []);
  });
});

describe("staffGroupHref", () => {
  it("builds shareable URLs", () => {
    assert.equal(staffGroupHref(), "/staff");
    assert.equal(staffGroupHref("lead-tech"), "/staff?group=lead-tech");
  });
});
