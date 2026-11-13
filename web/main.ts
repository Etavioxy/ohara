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
import { deriveViewModel } from "./link/view-model.ts";
import "./render/app.css";

const store = new InMemoryProjectionStore();

const socket = new ObservationSocket({
  open(origin, token) {
    const url = new URL("/api/observe", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    return {
      send(frame) {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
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

socket.onStateChange((state) => store.setConnection(state));

void (async () => {
  for await (const frame of socket.frames()) {
    store.apply(frame);
  }
})();

const app = mount(App, {
  target: document.getElementById("app")!,
  props: {
    get view() {
      return deriveViewModel(store.state());
    },
  },
});

export default app;
