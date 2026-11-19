/**
 * The reactive view-model cell.
 *
 * The composition root owns the projection and derives a view model from it;
 * this module is the one place that makes the derived value observable to the
 * render layer. It holds no projection, no socket and no cursor, so a component
 * that reads it still cannot reach the data link.
 */

import type { SearchState, WorkspaceViewModel } from "./link/view-model.ts";

let current: WorkspaceViewModel | undefined = $state(undefined);
let unsaved = $state(false);
let searchViews = $state.raw<ReadonlyMap<string, SearchState>>(new Map());

export function searchViewState(viewId: string): SearchState | undefined { return searchViews.get(viewId); }
export function publishSearchViews(views: ReadonlyMap<string, SearchState>): void { searchViews = views; }

export function workspaceUnsaved(): boolean { return unsaved; }
export function markWorkspaceUnsaved(): void { unsaved = true; }

/** The latest derived view model, or undefined before the first derivation. */
export function viewState(): WorkspaceViewModel | undefined {
  return current;
}

/** Publishes a newly derived view model; only the composition root calls this. */
export function publishViewState(next: WorkspaceViewModel): void {
  current = next;
}
