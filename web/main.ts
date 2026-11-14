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
import { deriveViewModel } from "./link/view-model.ts";
import { publishViewState, viewState } from "./app-state.svelte.ts";
import { QueryCache } from "./link/query-cache.ts";
import {
  applyIntent, emptyWorkspace, openPage,
  type OpenPlacement, type WorkspaceIntent, type WorkspaceSnapshot,
} from "./link/workspace.ts";
import "./render/app.css";

const store = new InMemoryProjectionStore();
const bodies = new Map<string, string>();
let workspace: WorkspaceSnapshot = emptyWorkspace("local-profile");
let selectedExecutionId: string | undefined;
let sessionToken: string | undefined;
let operationCount = 0;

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
  heartbeatMs: 15_000,
});

/** The run this workspace is attached to, from the page's own query string. */
const runId = new URLSearchParams(window.location.search).get("run") ?? undefined;

/**
 * Reads a confirmed record body at a concrete revision.
 *
 * The cache is keyed by reference and revision, so a superseded revision is
 * never served from memory.
 */
const records = new QueryCache({
  async fetch(recordRef, revision) {
    const reference = new URL(recordRef);
    const id = decodeURIComponent(reference.pathname.slice(1));
    const response = await fetch(`/api/records/${encodeURIComponent(id)}?revision=${encodeURIComponent(revision)}`, {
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

/** Re-derives the view model and publishes it to the reactive cell. */
function refresh(): void {
  publishViewState(deriveViewModel(store.state(), {
    bodies,
    workspace,
    ...(selectedExecutionId === undefined ? {} : { selectedExecutionId }),
  }));
}

/** Applies one workspace intent and re-renders through the projection change. */
function dispatch(intent: WorkspaceIntent): void {
  operationCount += 1;
  const result = applyIntent(workspace, intent, {
    at: new Date().toISOString(),
    operationId: `op-${operationCount}`,
  });
  workspace = result.snapshot;
  if (result.unsupported !== undefined) {
    console.warn(`unsupported workspace capability: ${result.unsupported}`);
  }
  refresh();
}

function openRunPage(placement: OpenPlacement = "tab"): void {
  if (runId === undefined) return;
  dispatch({
    kind: "open",
    pageId: `page-run-${runId}`,
    page: { hostId: window.location.origin, kind: "run", target: { recordRef: `ohara://execution/${runId}?revision=1` }, viewState: {} },
    placement,
  });
}

/**
 * Reads the bodies of the entries the projection knows about.
 *
 * A body is read only for a confirmed entry reference, and a failed read leaves
 * the row without text rather than substituting a placeholder.
 */
async function loadBodies(): Promise<void> {
  for (const entry of store.state().entries.values()) {
    if (bodies.has(entry.entryRef)) continue;
    try {
      bodies.set(entry.entryRef, await records.read(entry.entryRef, "1"));
    } catch {
      // The row stays visible without a body; the failure is not hidden as text.
    }
  }
  store.apply({ type: "connection", state: store.state().connection });
  refresh();
}

// The socket emits its own state as a frame, so the projection has one entry
// point and a recorded sequence replays the same connection state.
void (async () => {
  for await (const frame of socket.frames()) {
    const outcome = store.apply(frame);
    if (outcome.kind === "reset_required" && runId !== undefined) {
      // The durable projection is gone; reattach without a cursor.
      socket.attach(runId);
    }
    if (frame.type === "snapshot" || frame.type === "event") void loadBodies();
  }
})();

const app = mount(App, {
  target: document.getElementById("app")!,
  props: {
    // The shell reads the view model through this getter, so a projection change
    // is what re-renders it. There is no second path that pushes a value in.
    view: () => deriveViewModel(store.state(), {
      bodies,
      workspace,
      ...(selectedExecutionId === undefined ? {} : { selectedExecutionId }),
    }),
    onSelectExecution: (executionId: string) => {
      selectedExecutionId = executionId;
      store.apply({ type: "connection", state: store.state().connection });
    },
    onSelectPage: (pageId: string) => {
      const window = workspace.windows[0];
      if (window === undefined) return;
      dispatch({ kind: "move", pageId, destinationId: window.focusedGroupId, index: 0 });
    },
    onClosePage: (pageId: string) => dispatch({ kind: "close", pageId }),
    onSplit: (pageId: string, placement: "split-right" | "split-down") => {
      const page = workspace.pages.find((candidate) => candidate.pageId === pageId);
      if (page === undefined) return;
      dispatch({
        kind: "open",
        pageId: `${page.pageId}-split`,
        page: { hostId: page.hostId, kind: page.kind, target: page.target, viewState: page.viewState },
        placement,
        duplicateView: true,
      });
    },
    onFocusGroup: (groupId: string) => {
      const window = workspace.windows[0];
      if (window === undefined || window.focusedGroupId === groupId) return;
      workspace = { ...workspace, windows: [{ ...window, focusedGroupId: groupId }] };
      store.apply({ type: "connection", state: store.state().connection });
    },
  },
});

void (async () => {
  const token = await exchangePairingToken();
  if (token === undefined) return;
  sessionToken = token;
  socket.connect(window.location.origin, token);
  if (runId !== undefined) {
    openRunPage("tab");
    socket.attach(runId);
  }
})();

export default app;
