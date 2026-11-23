/**
 * The inputs a test derives with when it is not exercising one of them.
 *
 * `deriveViewModel` requires every input so that a caller cannot silently omit
 * one; a test that only cares about the projection still has to say what the
 * other inputs are, and this is that statement in one place.
 *
 * It lives under `tests/support/` rather than in a lane: both the unit and the
 * integration lanes derive a view model, and a fixture that one lane owns would
 * make the other lane depend on it.
 */

import type { ViewInputs } from "../../app/link/view-model.js";
import { SessionQueries } from "../../app/link/session-query.js";

export function viewInputs(overrides: Partial<ViewInputs> = {}): ViewInputs {
  return {
    bodies: new Map(),
    unreadable: new Set(),
    selectedExecutionId: undefined,
    heldExecutionId: undefined,
    workspace: undefined,
    executions: undefined,
    // A mode no host has answered for. A fixture defaulting to `ready` would let a test assert rows
    // it never asked any host for.
    sessionQueries: new SessionQueries({
      hostId: "host-test", timeZone: "UTC",
      request: () => Promise.reject(new Error("no host is attached in this fixture")),
    }).states(),
    sessionList: "default",
    // Nothing can be started from a fixture that attached no host, which is what a test asserting a
    // dialog state overrides.
    newRun: {
      kind: "unavailable",
      reason: "No host is configured, so there is nowhere to start a run.",
      next: "Connect a host first.",
    },
    hostId: "host-test",
    simulated: undefined,
    pending: [],
    usage: [],
    overlay: undefined,
    ...overrides,
  };
}
