/**
 * The reactive view-model cell.
 *
 * The composition root owns the projection and derives a view model from it;
 * this module is the one place that makes the derived value observable to the
 * render layer. It holds no projection, no socket and no cursor, so a component
 * that reads it still cannot reach the data link.
 */

import type { SearchState, WorkspaceViewModel } from "./link/view-model.ts";
import type { ConfigurationParseError, ConfigurationSectionId } from "./link/configuration-view.ts";

/**
 * What one configuration panel shows.
 *
 * The panel's draft and the host's verdict are not projection facts: the projection
 * carries what a run recorded, while a draft is text the reader is still typing and
 * a conflict names a revision the host refused. They live in their own cell for the
 * same reason search state does — a component reads a value the composition root
 * published, and neither reaches for the transport.
 */
export interface ConfigurationPanelState {
  section: ConfigurationSectionId;
  state:
    | { kind: "loading" }
    | { kind: "unavailable"; reason: string }
    | {
        kind: "ready";
        document: { path: string; revision: string; text: string; parseErrors: ConfigurationParseError[] };
      };
  text: string;
  edited: boolean;
  baseRevision?: string;
  lastError?: { kind: "conflict" | "invalid" | "failed"; message: string };
  /** The current file, kept beside a conflicted draft so the panel can show the comparison. */
  conflictBase?: string;
  saving?: boolean;
}

let current: WorkspaceViewModel | undefined = $state(undefined);
let unsaved = $state(false);
let searchViews = $state.raw<ReadonlyMap<string, SearchState>>(new Map());
let configurationViews = $state.raw<ReadonlyMap<string, ConfigurationPanelState>>(new Map());

export function searchViewState(viewId: string): SearchState | undefined { return searchViews.get(viewId); }
export function publishSearchViews(views: ReadonlyMap<string, SearchState>): void { searchViews = views; }

export function configurationViewState(viewId: string): ConfigurationPanelState | undefined {
  return configurationViews.get(viewId);
}
export function publishConfigurationViews(views: ReadonlyMap<string, ConfigurationPanelState>): void {
  configurationViews = views;
}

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
