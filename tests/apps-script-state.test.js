const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "apps-script", "Code.gs"), "utf8");
const context = {
  PropertiesService: {
    getScriptProperties: () => ({ getProperty: () => null }),
  },
};
vm.runInNewContext(`${source}\nthis.testAssertStateTransition = assertStateTransition_;`, context);

function stateWithWorkspace(workspace) {
  return {
    resources: {},
    workspaces: [workspace],
    sessions: [],
  };
}

function workspace({ activeSession, startedAt = "", scheduleOwnerUserId = "staff-1", products = [] }) {
  return {
    id: "workspace-1",
    name: "Brand",
    picNames: ["PIC 1", "PIC 2"],
    month: "2026-12",
    period: "1",
    startedAt,
    scheduleOwnerUserId,
    scheduleOwnerUsername: "staff",
    data: {
      activeSession,
      products,
      scanEvents: [],
      manualEntries: [],
      workbookFiles: [],
    },
  };
}

const staff = { id: "staff-1", role: "staff" };

test("Apps Script allows the schedule owner to start their unstarted workspace", () => {
  const previous = stateWithWorkspace(workspace({
    activeSession: { id: "placeholder", createdByUserId: "", status: "active" },
  }));
  const next = stateWithWorkspace(workspace({
    activeSession: { id: "session-1", createdByUserId: "staff-1", status: "active" },
    startedAt: "2026-12-09T01:00:00.000Z",
  }));

  assert.doesNotThrow(() => context.testAssertStateTransition(previous, next, staff));
});

test("Apps Script allows the schedule owner to activate an unstarted workspace", () => {
  const previous = stateWithWorkspace(workspace({
    activeSession: { id: "placeholder", createdByUserId: "", status: "idle" },
  }));
  const next = stateWithWorkspace(workspace({
    activeSession: { id: "session-1", createdByUserId: "staff-1", status: "active" },
    startedAt: "2026-12-09T01:00:00.000Z",
  }));

  assert.doesNotThrow(() => context.testAssertStateTransition(previous, next, staff));
});

test("Apps Script still rejects a staff member starting another user's schedule", () => {
  const previous = stateWithWorkspace(workspace({
    activeSession: { id: "placeholder", createdByUserId: "", status: "idle" },
    scheduleOwnerUserId: "staff-2",
  }));
  const next = stateWithWorkspace(workspace({
    activeSession: { id: "session-1", createdByUserId: "staff-1", status: "active" },
    startedAt: "2026-12-09T01:00:00.000Z",
    scheduleOwnerUserId: "staff-2",
  }));

  assert.throws(
    () => context.testAssertStateTransition(previous, next, staff),
    (error) => error.code === "FORBIDDEN",
  );
});
