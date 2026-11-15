/**
 * The composition root.
 *
 * This is the only file that wires the data link to the render layer: it owns
 * the socket, the projection store, the workspace arrangement and the record
 * cache, derives a view model on every change and hands that view model to the
 * shell. The components below it never see a socket, a store or a cursor.
 */

import { mount } from "svelte";
import App from "./render/App.svelte";
import { ObservationSocket, type ServerFrame } from "./link/observation-socket.ts";
import { InMemoryProjectionStore } from "./link/projection-store.ts";
import {
  ReaderSelection,
  RunObservationInterestTracker,
  type RunObservationAttachmentEffect,
} from "./link/observation-interests.ts";
import { deriveViewModel, type ViewInputs } from "./link/view-model.ts";
import { PendingRequests } from "./link/pending-requests.ts";
import { publishViewState, viewState } from "./app-state.svelte.ts";
import { QueryCache } from "./link/query-cache.ts";
import { DevelopmentClient, type DevelopmentState, type ScenarioDevelopmentCommand } from "./link/development.ts";
import { ControlClient, type ControlOutcome } from "./link/control.ts";
import { applyAppearance, readAppearance, writeAppearance, type Appearance } from "./link/appearance.ts";
import {
  applyIntent, emptyWorkspace, openView,
  type OpenPlacement, type ViewDescriptor, type WorkspaceIntent, type WorkspaceSnapshot,
} from "./link/workspace.ts";
import "./render/app.css";

const store = new InMemoryProjectionStore();
const bodies = new Map<string, string>();
/** Entries whose read failed, so the row says so rather than reading as empty. */
const unreadable = new Set<string>();

/**
 * The host this document was loaded from.
 *
 * The enrollment identity is not carried by this build: the workspace snapshot's
 * `hostId` is an enrolled identity per
 * [app-workspace](../../docs/app-workspace.md), and no enrollment record exists
 * yet. The origin is what the socket, the pairing exchange and the record reads
 * are all addressed to, so it is the identity this client can actually state —
 * and it is named once here rather than repeated, so the day an enrollment
 * identity arrives there is one place to change.
 */
function servingHost(): string {
  return window.location.origin;
}

let workspace: WorkspaceSnapshot = emptyWorkspace("local-profile");
let trajectoryOpen = false;
let paletteOpen = false;
let sessionToken: string | undefined;
let operationCount = 0;
let simulated: DevelopmentState | undefined;
/** Submissions whose outcome the host has not yet reported, keyed by host and request. */
const pendingRequests = new PendingRequests();

/** The device-local appearance, applied before the first render. */
let appearance: Appearance = readAppearance();
applyAppearance(appearance);
let scenarioError: string | undefined;

const observationInterests = new RunObservationInterestTracker();
/** What this reader is observing, so moving it withdraws the interest it leaves. */
const readerSelection = new ReaderSelection();
const socket = new ObservationSocket({
  open(origin, token) {
    const url = new URL("/api/observe", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    // Frames sent before the socket opens are queued rather than dropped: the
    // socket authenticates immediately after `open` returns, when the transport
    // is still connecting, and a dropped authenticate frame would leave the
    // workspace in `connecting` forever.
    const pending: string[] = [];
    ws.addEventListener("open", () => {
      for (const frame of pending.splice(0)) ws.send(frame);
    });
    return {
      send(frame) {
        const encoded = JSON.stringify(frame);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encoded);
          return;
        }
        if (ws.readyState === WebSocket.CONNECTING) pending.push(encoded);
      },
      close() {
        ws.close();
      },
      onMessage(listener) {
        ws.addEventListener("message", (event) => {
          listener(JSON.parse(String(event.data)) as ServerFrame);
        });
      },
      onClose(listener) {
        ws.addEventListener("close", () => listener());
      },
      onError(listener) {
        ws.addEventListener("error", () => listener(new Error("the observation link failed")));
      },
    };
  },
  reconnectDelayMs: 1_000,
});

/** The run this workspace is attached to, from the view's own query string. */
const runId = new URLSearchParams(window.location.search).get("run") ?? undefined;

/**
 * Reads a confirmed record body at a concrete revision.
 *
 * The cache is keyed by reference and revision, so a superseded revision is
 * never served from memory.
 */
const records = new QueryCache({
  async fetch(key) {
    const reference = new URL(key.recordRef);
    const id = decodeURIComponent(reference.pathname.slice(1));
    const response = await fetch(`/api/records/${encodeURIComponent(id)}?revision=${encodeURIComponent(key.revision)}`, {
      headers: sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` },
    });
    if (!response.ok) throw new Error("record_unavailable");
    const body = (await response.json()) as { body?: string };
    if (typeof body.body !== "string") throw new Error("record_unavailable");
    return body.body;
  },
});

/**
 * Exchanges the pairing token in the fragment for a browser session token.
 *
 * The token is removed from the address bar before the exchange, so it never
 * reaches history or a referrer.
 */
async function exchangePairingToken(): Promise<string | undefined> {
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const pairing = fragment.get("pair");
  if (pairing === null) {
    return sessionStorage.getItem("ohara.session") ?? undefined;
  }
  window.history.replaceState(null, "", window.location.pathname + window.location.search);

  const response = await fetch("/auth/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: pairing }),
  });
  if (!response.ok) return undefined;
  const body = (await response.json()) as { token?: string };
  if (typeof body.token !== "string") return undefined;
  sessionStorage.setItem("ohara.session", body.token);
  return body.token;
}

/**
 * The inputs the view derivation needs, assembled once.
 *
 * Both the published cell and the shell's fallback read the same inputs, so
 * building the literal twice would let one of them drift: a field added to one
 * call site and not the other is exactly the omission the required fields are
 * meant to catch.
 */
function viewInputs(): ViewInputs {
  return {
    bodies,
    unreadable,
    workspace,
    selectedExecutionId: readerSelection.selected(),
    simulated,
    pending: pendingRequests.entries(),
    overlay: paletteOpen ? "palette" : trajectoryOpen ? "trajectory" : undefined,
  };
}

/** Re-derives the view model and publishes it to the reactive cell. */
function refresh(): void {
  publishViewState(deriveViewModel(store.state(), viewInputs()));
}

function observedRunIdOfView(view: ViewDescriptor | undefined): string | undefined {
  if (view === undefined || (view.kind !== "run" && view.kind !== "fork") || view.hostId !== servingHost()) {
    return undefined;
  }
  const reference = view.target.recordRef;
  if (reference === undefined) return undefined;
  try {
    const parsed = new URL(reference);
    if (parsed.protocol !== "ohara:" || parsed.hostname !== "execution") return undefined;
    return decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    return undefined;
  }
}

function applyObservationEffects(effects: RunObservationAttachmentEffect[]): void {
  for (const effect of effects) {
    if (effect.kind === "attach") socket.attach(effect.runId);
    else socket.detach(effect.runId);
  }
}

/** Applies one workspace intent and re-renders through the projection change. */
function dispatch(intent: WorkspaceIntent): void {
  operationCount += 1;
  const result = applyIntent(workspace, intent, {
    at: new Date().toISOString(),
    operationId: `op-${operationCount}`,
  });
  // Attachment follows the view an operation names, not the intent that named
  // it: opening, moving a view to another run, restoring a closed one and
  // closing a view all change which run a view reads, and one rule reads the
  // answer off the operation the reducer wrote. Deciding per intent would let a
  // newly added intent change a view's run without touching the attachment.
  const namedViewId = result.operation?.viewId;
  const previousRunId = observedRunIdOfView(workspace.views.find((view) => view.viewId === namedViewId));
  workspace = result.snapshot;
  if (namedViewId !== undefined) {
    const nextRunId = observedRunIdOfView(workspace.views.find((view) => view.viewId === namedViewId));
    if (previousRunId !== nextRunId) {
      applyObservationEffects(observationInterests.release(namedViewId));
      if (nextRunId !== undefined) {
        applyObservationEffects(observationInterests.retain(namedViewId, nextRunId));
      }
    }
  }
  if (result.unsupported !== undefined) {
    console.warn(`unsupported workspace capability: ${result.unsupported}`);
  }
  refresh();
}

function openRunView(placement: OpenPlacement = "tab"): void {
  if (runId === undefined) return;
  dispatch({
    kind: "open",
    viewId: `view-run-${runId}`,
    // The target names the execution, not a record revision: a run view follows
    // the execution's current state, so pinning a revision here would freeze it
    // at a position the client never confirmed.
    view: { hostId: servingHost(), kind: "run", target: { recordRef: `ohara://execution/${runId}` }, viewState: {} },
    placement,
  });
}

/**
 * Reads the bodies of the entries the projection knows about.
 *
 * A body is read only for a confirmed entry reference, and a failed read leaves
 * the row without text rather than substituting a placeholder. The revision
 * comes from the reference the host published: inventing one would ask for a
 * revision the client never confirmed.
 */
async function loadBodies(): Promise<void> {
  for (const entry of store.state().entries.values()) {
    if (bodies.has(entry.entryRef)) continue;
    const revision = revisionOf(entry.entryRef);
    if (revision === undefined) continue;
    try {
      bodies.set(entry.entryRef, await records.read({
        hostId: servingHost(),
        recordRef: entry.entryRef,
        revision,
        // The authority the read is made under. The host binds a cursor to the
        // authorization revision it was issued under, so the cursor is the
        // client's only evidence of that revision; a revocation invalidates the
        // cursor, and the cache entry with it.
        authorizationRevision: authorizationRevision(),
      }));
    } catch {
      // A read that failed is not a read that has not happened. Recording the
      // failure keeps the row from reading as an empty turn the agent produced.
      unreadable.add(entry.entryRef);
    }
  }
  refresh();
}

/**
 * The authority the client's reads are made under.
 *
 * A cursor is bound to the authorization revision it was issued under, so a
 * cursor that the host still accepts is evidence that the authority has not
 * changed. Without one the client has no evidence, and says so rather than
 * claiming an authority it cannot name.
 */
function authorizationRevision(): string {
  return store.state().cursor ?? "unattached";
}

/** Reads the concrete revision a published reference names. */
function revisionOf(recordRef: string): string | undefined {
  try {
    const revision = new URL(recordRef).searchParams.get("revision");
    return revision === null || revision.length === 0 ? undefined : revision;
  } catch {
    return undefined;
  }
}

/**
 * Drops every body read under authority or a dataset that no longer holds.
 *
 * Two paths need this and they are the same operation: a reset means the
 * authority the reads were made under is gone, and a dataset replacement means
 * the references name content in a run that no longer exists. Keeping either
 * would serve text the client can no longer justify.
 */
function forgetReadBodies(): void {
  records.clearHost(servingHost());
  bodies.clear();
  unreadable.clear();
}

// The socket emits its own state as a frame, so the projection has one entry
// point and a recorded sequence replays the same connection state.
void (async () => {
  for await (const frame of socket.frames()) {
    const outcome = store.apply(frame);
    if (outcome.kind === "reset_required") {
      // The socket reattaches its current run without a cursor. The cursor was
      // bound to the authority the reads were made under, so every body read
      // under that authority is dropped rather than revalidated. What the reader
      // is reading is not authority-dependent, so the selection stays and the
      // socket restates it with the subscription it renews.
      forgetReadBodies();
    }
    if (frame.type === "snapshot") {
      // Opening a run is looking at it: the workspace displays the run's main
      // execution, so a reader that has clicked nothing is already reading one.
      // The claim names that execution rather than the run, because the run
      // identity is not an execution identity — a child or fork link displays an
      // execution of its own.
      const main = [...store.state().executions.values()].find((row) => row.role === "main");
      const attachedRunId = store.state().runId;
      if (main !== undefined && attachedRunId !== undefined) {
        for (const claim of readerSelection.observeDefault(main.id)) {
          socket.select(attachedRunId, claim.executionId, claim.presentationInterest);
        }
      }
      // A snapshot is the one moment this client learns that a reattach has
      // succeeded, so it is where an unanswered submission is read again: the
      // host kept the answer while the link was down, and the reader is still
      // owed it. Asking on the same tick would repeat a question already
      // answered; asking nowhere would leave the action pending forever.
      void reconcileOutstanding();
    }
    // Every applied frame publishes a new view model; without this the shell
    // would keep rendering the state it saw at mount.
    refresh();
    if (frame.type === "snapshot" || frame.type === "event") void loadBodies();
  }
})();

/**
 * The development surface, when this host exposes one.
 *
 * The client is created unconditionally; `describe` reports an absent surface as
 * undefined, so an ordinary host simply never shows the indicator. The token is
 * read at call time because it arrives after the first render.
 */
/**
 * The one HTTP transport both clients share.
 *
 * The token is read at call time because it arrives after the first render, and
 * a request made before it would be rejected as unauthenticated.
 */
const http: { request(path: string, init: { method: string; body?: string }): Promise<{ status: number; body: unknown }> } = {
  async request(path, init) {
    const response = await fetch(path, {
      method: init.method,
      headers: {
        ...(sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` }),
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  },
};

const development = new DevelopmentClient(http);
const controls = new ControlClient(http);

/**
 * States what this reader is reading, to the tracker and to the host.
 *
 * One function because both halves are one fact: the tracker decides which
 * frames the move produces, and the socket is the only thing that can send them.
 * Stating it in two places would let the two disagree about what the reader
 * reads.
 */
function stateSelection(executionId: string, attachedRunId: string): void {
  for (const frame of readerSelection.observe(executionId)) {
    socket.select(attachedRunId, frame.executionId, frame.presentationInterest);
  }
}

/** The revision the user is looking at, which a control submission must match. */
function selectedRevision(): number | undefined {
  const state = store.state();
  const id = readerSelection.selected() ?? [...state.executions.values()].find((row) => row.role === "main")?.id;
  return id === undefined ? undefined : state.executions.get(id)?.revision;
}

/**
 * Submits one control action and reports a rejection rather than swallowing it.
 *
 * A fork carries the question the user is asking, so it is submitted only when
 * there is one. Submitting an empty question would create an execution with no
 * direction and present it as a Fork the user asked for.
 */
async function submitControl(action: "stop" | "resume" | "fork", question?: string): Promise<void> {
  const state = store.state();
  const id = readerSelection.selected() ?? [...state.executions.values()].find((row) => row.role === "main")?.id;
  const revision = selectedRevision();
  if (id === undefined || revision === undefined) return;
  try {
    let outcome: ControlOutcome;
    if (action === "stop") {
      outcome = await controls.stop({ executionId: id, expectedRevision: revision });
    } else {
      // A checkpoint belongs to the execution it was captured from. Taking the
      // first resumable one would submit this execution with another's
      // checkpoint, which resumes the wrong work.
      const checkpoint = [...state.checkpoints.values()]
        .find((row) => row.resumable && row.executionId === id);
      if (checkpoint === undefined) return;
      if (action === "resume") {
        outcome = await controls.resume({ executionId: id, expectedRevision: revision, checkpointId: checkpoint.id });
      } else {
        if (question === undefined || question.trim().length === 0) {
          // The control is disabled without a question; reaching here means the
          // caller asked for a fork it cannot describe.
          scenarioError = "a fork needs a question";
          refresh();
          return;
        }
        outcome = await controls.fork({ executionId: id, expectedRevision: revision, checkpointId: checkpoint.id, question });
      }
    }
    // Acceptance is not completion, so the request identity is kept until the
    // host reports what became of it. The reducer records it in the workspace
    // snapshot, which is the structure a device profile persists; this build has
    // no local persistence yet, so within one session the reference is in the
    // snapshot and nothing more. Storing it there rather than only in a map
    // beside the snapshot is what makes adding persistence a change of storage
    // rather than a change of what is retained.
    dispatch({ kind: "request_submitted", hostId: servingHost(), requestId: outcome.requestId });
    pendingRequests.submit({
      hostId: servingHost(), requestId: outcome.requestId, executionId: id, acceptedState: outcome.state,
    });
    scenarioError = undefined;
    void reconcile(servingHost(), outcome.requestId);
  } catch (error) {
    scenarioError = error instanceof Error ? error.message : "control_failed";
  }
  refresh();
}

/**
 * Reads what became of a submitted action.
 *
 * The host records the request before it acts, so a submission whose response
 * was lost is reconciled by the identity the client chose. The action is never
 * resubmitted: a second submission would be a second action.
 *
 * The host is part of the question, not context around it: a request id belongs
 * to the host that issued it, and asking the wrong host about it would read
 * another host's answer as this one's.
 */
async function reconcile(hostId: string, requestId: string): Promise<void> {
  try {
    const outcome = await controls.reconcile(requestId);
    if (outcome.state === "stopped" || outcome.state === "completed" || outcome.state === "failed") {
      // The journal's copy is dropped by the same answer, so an action that has
      // settled is not presented as outstanding. It is dropped whether or not
      // this session still remembers the submission: the journal outlives the
      // session, and an answer that arrived after a reload is exactly the answer
      // it is waiting for. The reducer reports an unknown reference rather than
      // inventing one.
      pendingRequests.settle({ hostId, requestId });
      dispatch({ kind: "request_settled", hostId, requestId });
    } else {
      pendingRequests.accept({ hostId, requestId }, outcome.state);
    }
  } catch {
    // The request stays pending; a later read reconciles it.
  }
  refresh();
}

/**
 * Reads every submission this client still holds an answer for.
 *
 * `docs/views/run-workspace.md` §Controls and view forms: "A control is visibly
 * pending until durable acceptance; after network loss it reconciles by request
 * ID." The loss is what makes this a sweep rather than a follow-up: the answer
 * that was lost is exactly the one no local callback will ever see, so nothing
 * else asks again.
 *
 * The client only knows about the submissions it recorded. A reference the
 * snapshot kept but this session never saw — a reload — is not read here,
 * because there is no execution to report it against; the workspace journal
 * keeps it, which is what makes it durable rather than remembered.
 */
async function reconcileOutstanding(): Promise<void> {
  for (const entry of pendingRequests.entries()) {
    await reconcile(entry.hostId, entry.requestId);
  }
}

/** Runs one development command and republishes what it produced. */
async function runScenario(command: ScenarioDevelopmentCommand): Promise<void> {
  const previousRunId = simulated?.runId;
  try {
    simulated = await development.execute(command);
    scenarioError = undefined;
    // A reset or load replaces the dataset and gives it a new run identity.
    // Keeping the old one would leave the socket attached to a run that no
    // longer exists, so the client reattaches to the one now being served. The
    // bodies read under the previous dataset are dropped first: a reference
    // from the replaced run does not name content in the new one.
    if (simulated.runId !== previousRunId) {
      forgetReadBodies();
      // The reader now reads a different run, so the selection it stated
      // against the old one does not apply: the next snapshot claims again.
      readerSelection.forget();
      // The views keep their identity and reading state; only the resource they
      // read moved. Going through the reducer keeps that operation in the record
      // the workspace already keeps, rather than rewriting the snapshot here,
      // and the attachment follows from the operation like every other move.
      const replacedViews = workspace.views.filter((view) => observedRunIdOfView(view) === previousRunId);
      const replacementRunId = simulated.runId;
      for (const view of replacedViews) {
        dispatch({ kind: "retarget", viewId: view.viewId, recordRef: `ohara://execution/${replacementRunId}` });
      }
    }
  } catch (error) {
    // A rejected command is shown, not swallowed: a control that silently does
    // nothing is indistinguishable from a broken one.
    scenarioError = error instanceof Error ? error.message : "scenario_control_failed";
  }
  refresh();
}

const app = mount(App, {
  target: document.getElementById("app")!,
  props: {
    // The shell reads the reactive cell, so publishing a newly derived view model
    // is what re-renders it. Reading the projection directly here would be
    // invisible to Svelte: `store.state()` is a plain function, not a signal.
    view: () => viewState() ?? deriveViewModel(store.state(), viewInputs()),
    onOpenTrajectory: () => {
      trajectoryOpen = true;
      refresh();
    },
    onCloseTrajectory: () => {
      trajectoryOpen = false;
      refresh();
    },
    get trajectoryOpen() { return trajectoryOpen; },
    onOpenPalette: () => {
      paletteOpen = true;
      refresh();
    },
    onClosePalette: () => {
      paletteOpen = false;
      refresh();
    },
    get paletteOpen() { return paletteOpen; },
    onClearSelection: () => {
      // Clearing the selection ends the reader's interest in what it was
      // watching. The connection keeps its selection — there is no frame that
      // says "nothing is selected" — but `presentationInterest` is what says
      // whether this reader is observing it, so it is set to false on the
      // selection the reader held. Sending nothing would leave the host
      // addressing presentations to a reader that stopped reading.
      const attachedRunId = store.state().runId;
      const withdrawn = readerSelection.withdraw();
      if (attachedRunId !== undefined) {
        for (const frame of withdrawn) socket.select(attachedRunId, frame.executionId, frame.presentationInterest);
      }
      refresh();
    },
    onSelectExecution: (executionId: string) => {
      const attachedRunId = store.state().runId;
      // Stating one claim is what ends interest in the previous one: a
      // connection holds one selection, so naming the new execution moves it.
      if (attachedRunId !== undefined) stateSelection(executionId, attachedRunId);
      refresh();
    },
    onSelectView: (viewId: string) => dispatch({ kind: "activate", viewId }),
    onNewTab: () => dispatch({
      kind: "open",
      viewId: `view-home-`,
      view: { hostId: null, kind: "home", target: {}, viewState: {} },
      placement: "tab",
    }),
    onCloseView: (viewId: string) => dispatch({ kind: "close", viewId }),
    onSplit: (viewId: string, placement: "split-right" | "split-down") => {
      const view = workspace.views.find((candidate) => candidate.viewId === viewId);
      if (view === undefined) return;
      dispatch({
        kind: "open",
        viewId: `${view.viewId}-split`,
        view: { hostId: view.hostId, kind: view.kind, target: view.target, viewState: view.viewState },
        placement,
        duplicateView: true,
      });
    },
    onFocusGroup: (groupId: string) => {
      const window = workspace.windows[0];
      if (window === undefined || window.focusedGroupId === groupId) return;
      workspace = { ...workspace, windows: [{ ...window, focusedGroupId: groupId }] };
      refresh();
    },
    onStop: () => void submitControl("stop"),
    onResume: () => void submitControl("resume"),
    onFork: (question: string) => void submitControl("fork", question),
    get appearance() { return appearance; },
    onAppearance: (next: Appearance) => {
      appearance = next;
      writeAppearance(next);
      applyAppearance(next);
      refresh();
    },
    onScenarioStep: () => void runScenario({ kind: "step" }),
    onScenarioRunUntil: (gate: string) => void runScenario({ kind: "run_until", gate }),
    onScenarioRelease: (gate: string) => void runScenario({ kind: "release", gate }),
    onScenarioReset: () => void runScenario({ kind: "reset" }),
    onScenarioLoad: (packId: string) => void runScenario({ kind: "load", packId, seed: simulated?.seed ?? "fixed" }),
    get scenarioError() { return scenarioError; },
  },
});

void (async () => {
  const token = await exchangePairingToken();
  if (token === undefined) return;
  sessionToken = token;
  socket.connect(servingHost(), token);
  if (runId !== undefined) openRunView("tab");
  // The development surface is read after authentication: it uses the same
  // bearer token as every other host call, so an unauthenticated read would
  // report an absent surface for a host that has one.
  simulated = await development.describe();
  refresh();
})();

export default app;
