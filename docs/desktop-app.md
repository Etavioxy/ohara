# Desktop App

> - **Document scope** — Defines the Electron shell: its process boundaries, workspace origin, native capabilities and lifecycle. The shared view layer belongs to [app-workspace](app-workspace.md), host authentication to [host-connection-protocol](host-connection-protocol.md), and the packaged bundle's membership to [build-and-distribution](build-and-distribution.md).
> - **Shell, not a second application** — The desktop build loads the same Svelte workspace as the web build; only native capabilities differ.
> - **Remote is data** — A remote host is a data connection, never a page loaded into the shell.
> - **Narrow bridge** — The preload exposes named capabilities, not filesystem, shell or arbitrary network access.

Terminology follows [concepts.md §Desktop Shell](../concepts.md). The renderer runs with `sandbox: true`, `contextIsolation: true` and `nodeIntegration: false`. No renderer loads remote HTML as its main document.

## Process boundaries

```text
main process ── owns windows, host discovery, lifecycle
     │
     ├─ preload (isolated) ── narrow typed bridge
     │
     └─ renderer ── Svelte workspace, no Node access
```

The renderer receives data through the same HTTP and WebSocket contracts as the web build. It does not read files, spawn processes or fetch arbitrary URLs.

## Workspace origin

The shell loads the workspace from a fixed application origin, not from the host origin. A host port that advances because the default one is taken would otherwise move the page origin with it, and `localStorage` and IndexedDB are scoped to the origin, so appearance, layout and drafts would vanish silently; a fixed origin decouples all three from the host's actual port.

The scheme is registered as `standard` and `secure` before any window is created. These are not optional decorations: web storage is unavailable to the render layer under a non-standard scheme in Electron, and registering after a window exists is equally ineffective. Assets are served by that scheme from the resource directory inside the bundle, whose level belongs to [build-and-distribution §Desktop bundle](build-and-distribution.md#desktop-bundle).

A fixed origin costs a cross-origin request every time, so the shell has to make the host recognize its own origin; see §Credentials below.

Because the document and the data are different origins, a request addressed by a path resolves against the scheme that serves documents and answers no API. The renderer therefore builds no addresses at its call sites: `hostRequest(input, path, init)` in `app/link/host-request.ts` is the only module that calls `fetch`, and it takes its address from `hostUrlOf` in `app/link/host-address.ts` — the one place the origin decision and the URL builder are joined. A call site holds a path and nothing else.

## Preload capabilities

The bridge exposes exactly these named operations and nothing else:

```typescript
interface DesktopBridge {
  viewState: {
    read(scope: string): Promise<unknown>;
    write(scope: string, value: unknown): Promise<void>;
  };
  window: {
    openView(intent: ViewIntent): Promise<string>;
    focus(windowId: string): Promise<void>;
    close(windowId: string): Promise<void>;
  };
  external: { open(url: string): Promise<void> };
  host: {
    discover(): Promise<{ origin: string; instanceId: string } | null>;
    start(): Promise<{ origin: string; instanceId: string }>;
    ownedLifecycle(): Promise<"owned" | "attached" | "none">;
  };
  files: { pickOpen(options: { extensions: string[] }): Promise<string[]> };
  notifications: { publish(input: { title: string; body: string }): Promise<void> };
}
```

`ViewIntent` and `OpenPlacement` are the types owned by [app-workspace](app-workspace.md); the bridge does not define a second view model, and `openView` accepts the same intent the web build dispatches. `external.open` accepts `http` and `https` only and rejects other schemes. No operation accepts a filesystem path for reading or writing, a shell command, or an arbitrary URL fetch.

## Host discovery and ownership

Discovery reads the private runtime directory and returns the published origin; it never assumes `4511` and never starts a second host while a live lease exists. A host started by this application is `owned`; a host discovered already running is `attached`.

The bridge answers `owned` only for a host this application started, and `attached` only for one it found already running. A launch that found no host and started none answers `none` rather than borrowing either word: `attached` would say another client's host is running, and `owned` would offer to stop a host that does not exist. Neither word may be used for the third case, because both are read as facts about a host.

Establishing `owned` needs two answers, not one. The publication names the process that wrote it, and this application recognises its own child by that pid; the host answering at the published origin then reports the `instanceId` the record names, which is what [storage §Runtime directory](storage.md#runtime-directory) means by identity coming from an authenticated handshake rather than from the record. Either alone is satisfiable without a host: a record outlives a killed host, and a pid can be inherited.

| State | Closing the window | Quitting the application |
| --- | --- | --- |
| `owned` | Execution continues | Execution continues; the host is stopped only by an explicit action |
| `attached` | Execution continues | Execution continues; the host is untouched |

Quitting the application and stopping the host are separate actions. The quit path never stops a host implicitly, and the stop-host action names the executions it will interrupt before it runs.

## Remote hosts

A remote host is configured by the user with TLS or a tunnel and is reached through the connection contract in [host-connection-protocol](host-connection-protocol.md). The shell does not load the remote host's HTML as its main document, does not grant a remote origin desktop capabilities, and does not treat a page's self-declared host as authoritative. A remote path is never resolved as a local path: file picking and external opening apply to the local machine only, and a remote record reference is opened through the host that owns it.

## Windows and layout

Each native workspace window is a container for an independent tiled layout of tabs. A window can be empty, contain one tab group, or split horizontally or vertically into several tab groups. Each visible group shows its active tab alongside the other groups' active tabs. All workspace tab types, including Run and Fork, are supported in the same window; opening a tab does not open a native window.

The shared Web and Electron renderer owns the [workspace layout and tab behavior](app-workspace.md#layout-model), including the tab strip, pinning, duplication, splitting, closing and reopening. Electron manages native windows and their bounds. Multiple native windows are supported; each restores its own tab groups, view state and sidebar visibility.

- Restored bounds are clamped to a currently attached display; a window whose saved display is gone opens on the primary display at its default size.
- A page moved between windows is handed off atomically: the destination receives the page state before the source removes it, and the move does not re-send a control action.
- An explicit window-restore command can create a native window. Startup and the saved window set follow [app-workspace §Restore and concurrent windows](app-workspace.md#restore-and-concurrent-windows).

A close dispatched from the shell — the window control, the File menu — hides the window instead of destroying it, and activating the application shows that same window again. Such a close is preventable, and a hidden window can be shown again while a destroyed one cannot. The window keeps its layout and its live connection across the interval, so a reader who closes the window and comes back finds the arrangement they left rather than a rebuilt one.

A quit is not intercepted. The application menu and the operating system request one, it runs through `before-quit` before any window closes, and the windows it closes on the way out are the ones it may destroy: a handler that hid unconditionally in response to that close would cancel the quit and leave the application unable to exit.

## System tray

The tray is a shortcut surface for the actions a user reaches for without opening the window, plus a small amount of monitoring. It is not a second application and not a dashboard.

```text
Tray
├─ Open O'Hara
├─ Recent sessions      the same entries the window lists, most recent first
├─ New run
├─ ─────
├─ Connection           host origin and connection state, read-only
├─ Attention            shown only when something needs the user
└─ Quit
```

The shortcut entries mirror actions the window already offers; the tray adds no action the window lacks. Recent sessions are the same list, not a separate history.

Monitoring is deliberately small: connection state and one attention indicator. The attention indicator appears only when a session is waiting for input or a control failed, and it names the session rather than counting. The tray does not report execution counts, usage totals or progress percentages — those belong to the window, where there is room to read them.

Tray state and main-window state read the same data and the same design tokens; the tray does not maintain a second copy and does not define its own metrics. Closing the main window neither stops execution nor quits the application. Quitting is an explicit action and does not implicitly stop the host.

When the tray is unavailable, the same entries remain reachable in the main window, so a missing tray removes no capability.

## Notifications

A session that reaches a terminal state, fails, or starts waiting for input raises an operating-system notification through `notifications.publish`. The notification is how a user who is not looking at the window learns that something needs them.

```typescript
interface NotificationRequest {
  kind: "completed" | "failed" | "waiting";
  sessionId: string;
  title: string;
  body: string;
}
```

A notification is raised only when the window is not focused. A user already reading the session does not need the operating system to repeat what is on screen.

The body carries the session name and the outcome, never the content of a message, a report or a draft. A notification is visible on a lock screen and in a notification centre, so it is treated as public.

Activating a notification focuses the window and opens the session it names. A notification whose session has since been archived still opens it; the notification is a pointer to a session, not a copy of its state.

Notifications are a client preference and can be disabled per kind. Disabling them changes nothing about execution; it only stops the operating system from being asked to display them.

## Credentials

Credential values are stored through the operating system keychain or Electron `safeStorage`. When neither is available, the application reports that secure storage is unavailable and refuses to persist the credential in plaintext; it does not silently downgrade.

The main process holds the credential in its session broker. The broker binds a bearer to the origin that issued it and presents it only to that origin; the comparison is whole-origin and case-insensitive, because a prefix match would let a lookalike origin spend a bearer issued to the real one.

```typescript
interface BrokeredSession { token: string; origin: string }
interface SessionBroker { read(): Promise<BrokeredSession | undefined> }

sessionTokenFrom(input: { origin: string; broker: SessionBroker }): Promise<string | undefined>;
```

`sessionTokenFrom` answers `undefined` for both "no session" and "a session for another origin" rather than throwing: the caller's next step is the same either way, which is to report no host found, and a throw would turn a machine that has never been paired into a startup failure.

The session broker presents the bearer on the handshake: the shell carries Authorization on `GET /api/host` and obtains the authenticated identity and announced capabilities. A credential value never enters renderer state, layout state, drafts or logs.

### Credentials on ordinary requests

The renderer holds no credential and reads no token from its own storage. Every HTTP request and observation connection between it and the host has Authorization attached by the shell: the shell takes the bearer from the session broker for the target origin, and attaches nothing when the broker has none for that origin.

The broker is filled from the host-only credential the host publishes in its runtime directory, per [storage §Runtime directory](storage.md#runtime-directory). The shell reads that file when it attaches to a host, because a native local client authenticates with it directly rather than exchanging a pairing token; a pairing token belongs to the browser path, described in [host-connection-protocol §Pairing and session lifetime](host-connection-protocol.md#pairing-and-session-lifetime).

This obliges the shell to make its origin known to the host. The desktop build serves packaged assets from a fixed application origin, so that origin is enrolled in the host's `trustedClientOrigins`, per [host-connection-protocol §Discovery and trust](host-connection-protocol.md#discovery-and-trust). Without enrollment the host refuses ordinary requests and observation upgrades; the shell then reaches an endpoint that is present but unusable, rather than reporting no host — the endpoint exists and the origin is what was refused.

A credential is bound to its origin: the shell presents it only to the enrolled host origin and never reuses it across hosts. It is also bound to a live host: the broker answers only while the recorded publication's process is still running, because a record outlives a killed host per [storage §Runtime directory](storage.md#runtime-directory) and the bearer beside it would otherwise go to whatever listens at that port now. The record and the credential are read together for the same reason, and an origin that changed between the two reads answers nothing.

That check decides the answer; it does not make the interval after it disappear. A host can exit between the broker answering and the request carrying the bearer reaching the wire, and a further check anywhere in that path only moves the interval rather than removing it. What bounds the residual is that the credential is not a durable secret — [storage §Runtime directory](storage.md#runtime-directory) regenerates it with the host process, so a value attached after its issuer exited authenticates nothing, and the next host on that port issues a different one. The shell therefore treats the interval as bounded rather than as closed.

## Updates

An update replaces application code. It does not restart the host in the background, does not stop running executions, and does not roll back user data. A host restart required by an update is presented as an explicit action with the executions it will interrupt.

## Verification

Playwright drives the packaged shell for window restore clamping, atomic page handoff, gesture-gated window opening, and quit-versus-stop behaviour. A renderer test asserts that the bridge surface matches the interface above and that no other channel is exposed. When no real provider is available, one model substitute replaces only the model response; Pi, the host and storage remain real.
