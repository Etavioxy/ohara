/**
 * The inputs a test derives with when it is not exercising one of them.
 *
 * `deriveViewModel` requires every input so that a caller cannot silently omit
 * one; a test that only cares about the projection still has to say what the
 * other inputs are, and this is that statement in one place.
 */

import type { ViewInputs } from "../../../app/link/view-model.js";

export function viewInputs(overrides: Partial<ViewInputs> = {}): ViewInputs {
  return {
    bodies: new Map(),
    unreadable: new Set(),
    selectedExecutionId: undefined,
    workspace: undefined,
    simulated: undefined,
    pending: [],
    ...overrides,
  };
}
