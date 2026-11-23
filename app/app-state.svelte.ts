/**
 * The reactive view-model cell.
 *
 * The composition root owns the projection and derives a view model from it;
 * this module is the one place that makes the derived value observable to the
 * render layer. It holds no projection, no socket and no cursor, so a component
 * that reads it still cannot reach the data link.
 */

import type { Appearance, Overlay, SearchState, WorkspaceViewModel } from "./link/view-model.ts";
import type { ConfigurationParseError, ConfigurationSectionId } from "./link/configuration-view.ts";

/**
 * The shell's own state, as the shell renders it.
 *
 * These are the facts the composition root owns but no projection holds: which overlay is open,
 * what the New Run dialog says, the device's appearance and the results of the two local-state
 * actions. They are not part of `WorkspaceViewModel` because that is one page's contract — a run
 * workspace — and a dialog's draft belongs to no page.
 *
 * They live in a cell rather than as mount props because a prop is read once: a plain `let` in the
 * composition root is invisible to Svelte, so `Mod+K` set the flag and the dialog never opened.
 * Publishing beside the view model is what makes the shell re-read them.
 */
export interface ShellUiState {
  /** Which overlay is open, when one is. */
  overlay?: Overlay;
  /** The New Run dialog's state, which outlives the dialog closing so a refusal keeps its prompt. */
  newRun: { open: boolean; prompt: string; refusal?: string; pending: boolean };
  /** The device-local appearance the toolbar and the theme panel show. */
  appearance?: Appearance;
  /** How many draft bodies the last Clear drafts removed, for the report the contract requires. */
  draftsCleared: number;
  /** Whether a follow-up this client sent has not been answered yet. */
  followUpPending: boolean;
  /** Why the simulated-source controls failed, when they did. */
  scenarioError?: string;
}

/**
 * What the shell shows before the composition root has published anything.
 *
 * A value rather than `undefined` so a component reads one shape everywhere: a dialog that is not
 * open is not a dialog whose state is unknown, and making every reader spell the difference
 * would put the same fallback in eleven places.
 */
const EMPTY_SHELL_UI: ShellUiState = {
  newRun: { open: false, prompt: "", pending: false },
  draftsCleared: 0,
  followUpPending: false,
};

let shell: ShellUiState = $state(EMPTY_SHELL_UI);

/** The shell facts the composition root last published. */
export function shellUiState(): ShellUiState {
  return shell;
}

/** Publishes the shell facts beside the view model; only the composition root calls this. */
export function publishShellUiState(next: ShellUiState): void {
  shell = next;
}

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
