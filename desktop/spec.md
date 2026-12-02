# O'Hara Desktop Specification

This specification governs the Electron shell package. Terminology and concept relationships are defined in [Concepts](../concepts.md), and the host connection protocol in [host-connection-protocol](../docs/host-connection-protocol.md).

## Technical Selections

| Selection | Reason |
| --- | --- |
| Electron | Carry native windows, tray and notifications, and provide an isolated renderer. |
| electron-builder | Produce the macOS application bundle with the host binary and workspace in its resources. |

## Technical Decisions

### Shell and host

Mechanics in [desktop-app §Host discovery and ownership](../docs/desktop-app.md#host-discovery-and-ownership).

- Let the shell discover or start the host daemon, so interface and execution lifetimes own neither the other.
- Distinguish a host this application started from one already running, so exiting the interface never stops execution implicitly.
- Have the shell take the actual endpoint from the enrolled host origin rather than assuming the default port.

### Credentials and session brokering

Mechanics in [desktop-app §Credentials](../docs/desktop-app.md#credentials).

- Keep the host credential in the main process's session broker, so the renderer neither holds nor relays a credential value.
- Bind a bearer to the origin that issued it, so a lookalike origin cannot spend a credential issued to the real one.
- Have the shell attach authorization to requests bound for the host, so the render layer shares one set of request code with the web build.

### Process boundaries

Mechanics in [desktop-app §Process boundaries](../docs/desktop-app.md#process-boundaries).

- Run the renderer with sandboxing, context isolation and Node integration disabled, so remote content gains no native capability.
- Expose native operations only through a named narrow bridge, so a new capability has to change the contract rather than add an export.

### Asset delivery

Mechanics in [build-and-distribution §Desktop bundle](../docs/build-and-distribution.md#desktop-bundle) and [desktop-app §Workspace origin](../docs/desktop-app.md#workspace-origin).

- Serve packaged assets from a fixed application origin, so the render layer shares one workspace across both delivery forms.
- Ship the host binary and the workspace as resources, so the host does not depend on a Node installation on the target machine.

## Module Structure

```text
desktop/
├── spec.md                     This specification
├── package.json                Package manifest and compilation commands
├── tsconfig.build.json         Compilation entry
└── src/                        Main-process modules
```

The renderer imports no module from this package; between it and the shell there is only the narrow bridge. Module-level structure is not enumerated here, and adding a module does not change this specification's skeleton.

## Exclusions

- The Agent runtime living in the main process — the host holds Pi sessions and the database in its own process, and the main process does not load it.
- The renderer fetching its own credential — authorization on a request is applied by the shell, and the render layer holds no token.
- A remote host loaded as a document — remote is a data connection, and HTML does not enter a window as its main document.
- Wildcard or prefix origin admission — an enrollment is a whole origin, matched exactly, one by one.

## Risks

- The Node version embedded in Electron may predate the one the host requires, so moving the host into the main process would fail at the database driver first. The host stays a separate process, at the cost of one process spawn and an endpoint wait at launch.
- Bundle size grows with the host binary, a full build is slower than the npm package, and the artifact cannot be reused across CPU architectures.
