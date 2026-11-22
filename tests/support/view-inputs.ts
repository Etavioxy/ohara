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

export function viewInputs(overrides: Partial<ViewInputs> = {}): ViewInputs {
  return {
    bodies: new Map(),
    unreadable: new Set(),
    selectedExecutionId: undefined,
    heldExecutionId: undefined,
    workspace: undefined,
    executions: undefined,
    hostId: "host-test",
    simulated: undefined,
    pending: [],
    usage: [],
    overlay: undefined,
    ...overrides,
  };
}
