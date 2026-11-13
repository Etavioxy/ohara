/**
 * The composition root.
 *
 * This is the only file that wires the data link to the render layer: it owns
 * the socket and the projection store, derives a view model on every change and
 * hands that view model to the shell. The components below it never see a
 * socket, a store or a cursor.
 */

import { mount } from "svelte";
import App from "./render/App.svelte";
import { ObservationSocket, type ServerFrame } from "./link/observation-socket.ts";
import { InMemoryProjectionStore } from "./link/projection-store.ts";
import { deriveViewModel, type WorkspaceViewModel } from "./link/view-model.ts";
import "./render/app.css";

const store = new InMemoryProjectionStore();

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

// The socket emits its own state as a frame, so the projection has one entry
// point and a recorded sequence replays the same connection state.
void (async () => {
  for await (const frame of socket.frames()) {
    const outcome = store.apply(frame);
    if (outcome.kind === "reset_required" && runId !== undefined) {
      // The durable projection is gone; reattach without a cursor.
      socket.attach(runId);
    }
  }
})();

const app = mount(App, {
  target: document.getElementById("app")!,
  props: {
    // The shell reads the view model through this getter, so a projection change
    // is what re-renders it. There is no second path that pushes a value in.
    view: () => deriveViewModel(store.state()),
  },
});

void (async () => {
  const token = await exchangePairingToken();
  if (token === undefined) return;
  socket.connect(window.location.origin, token);
  if (runId !== undefined) socket.attach(runId);
})();

export default app;
