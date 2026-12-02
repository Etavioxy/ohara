# App Configuration

> - **Document scope** — Defines the Configuration Panel, its sections, the TOML file that holds configuration, host payload, client preferences and authority-edit feedback; protocol transport belongs to [host-connection-protocol](../host-connection-protocol.md).
> - **One file, one truth** — Configuration is a TOML document; the panel is a view over it, not a second store.
> - **Separate authority** — Editing model or display settings cannot grant execution capabilities.
> - **Revision visibility** — Users can distinguish an edited value, its committed revision and the value used by a running call.

Configuration Panel is an App Workspace view, not a child control inside one Run. It labels the selected host throughout editing. Headless operation reads the same committed configuration without needing an open view. Draft/configuration navigation follows [app-workspace](../app-workspace.md).

## Sections

The panel is one view with several sections. A section is a region of the same document, not a separate view identity: switching sections changes what is shown, not which view is open.

| Section | Covers |
| --- | --- |
| Profiles | Model profiles, the selected profile, providers, nonsecret settings |
| Pi | Pi settings and resource loading |
| Limits | Recursion, goal rounds, execution ceilings |
| Tools | Catalog, bindings, prompt templates, Web Search reference |
| Prices | Per-profile token prices and currency |
| Connection | Port, trusted origins, remote public origin |
| Appearance | Theme, density, text size, reduced motion |
| Shortcuts | Keyboard bindings |
| Notifications | Which notification kinds are raised |
| Authority | Effective grants and policy editing |

Sections are ordered as above and each is addressable by a stable identifier, so a link can open the panel at a section rather than at its top.

## Configuration file

Configuration is one TOML document. The panel edits it; the host reads it. There is no second representation that could disagree with the file.

The host writes it on first run, when the data root has no configuration file. The defaults are compiled into the host rather than read from a template shipped beside it: a default is a product decision, not a resource the user can replace. A compiled default holds only values that are the same for every data root — a port, a limit, an enrolment the shell needs — and never one that differs per instance, because writing such a value would make the product decide something only the person can know. An existing file is never overwritten, and a file that fails to parse is reported rather than replaced with defaults. A file the host cannot read at all is the same failure with one more cause: permission it does not have, or a path that is not a regular file. The host reports it and does not start on compiled defaults, and the panel reports it rather than presenting an editable blank document, because either would replace with defaults the file it could not read.

The document also names which profile a launch uses when the launch names none. `selected_profile` holds that profile's id; the Profiles section writes it, and so does the onboarding command's library step, and a launch that names no profile of its own resolves it per [pi-integration §Model profile resolution](../pi-integration.md#model-profile-resolution). Two surfaces edit one document through the same revision-checked save, so a save either lands on the revision it read or is refused — which is why neither surface is the only way to reach a profile. What the command's step asks and writes is [onboarding §The library](../onboarding.md#the-library).

A document that selects nothing is a legal configuration, and it is the state a fresh data root is in: the host starts, serves and edits, and the absence is not among the failures a document can be reported for. What a launch does with a document that selects nothing is [pi-integration §Which profile a launch resolves](../pi-integration.md#which-profile-a-launch-resolves)' answer, because that is a launch outcome rather than a configuration fault. The selection is stated rather than derived from the section order or a reserved name, because a launch that used a profile the user did not choose would answer "which model am I paying for" with a guess.

A profile id is one or more lowercase letters, digits or `-`, not beginning or ending with `-`. The restricted grammar keeps the environment variable derived from an id (per [pi-integration §Model profile resolution](../pi-integration.md#model-profile-resolution)) an upper-cased spelling of the id rather than a re-encoded one. Nothing about the name makes a profile special: `default` is an id like any other, and a document that uses it has named no fallback.

Which provider and model a data root uses is therefore not among the compiled defaults: it is a fact about the instance, the provider the person holds an account with, and a value compiled into the host would make every fresh data root claim a credential nobody has. First-run establishes an editable file, not a working model, and [onboarding](onboarding.md) is what supplies one.

First-run does not write a profile, and it does write the two input placeholders and the desktop shell's fixed application origin, `app://ohara`, under `[connection] trusted_client_origins`. A fresh data root has no other moment to say it, and the shell cannot say it for itself; why the origin has to be enrolled is [desktop-app §Credentials on ordinary requests](../desktop-app.md#credentials-on-ordinary-requests)' fact. Only that origin is seeded — an enrolment is a claim made on the user's behalf, and any other entry is one they did not make.

All of it is the same act — establishing an editable initial state — so a user who skips onboarding still has a file to open and a configuration to edit.

```toml
[pi]
settings = { }

[limits]
max_depth = 4
max_invocations = 32
max_runnable_children = 4
goal_round_ceiling = 12

[connection]
port = 4511
heartbeat_ms = 15000
reconnect_delay_ms = 1000
trusted_client_origins = ["app://ohara"]

[appearance]
theme = "system"
density = "comfortable"
text_scale = 1.0
reduced_motion = "system"

[shortcuts]
"Mod+K" = "command_palette"
"Mod+T" = "new_tab"
"Mod+W" = "close_tab"
"Mod+\\" = "split_right"
"Mod+1" = "select_tab_1"
```

The file is the authority for both host settings and client preferences. A device profile stores its own copy of the client-preference sections, so two devices attached to one host do not overwrite each other's appearance or shortcuts; the host sections are shared.

Unknown keys are rejected with the key named, not ignored: a silently dropped setting is a setting the user believes they changed. A value outside its declared range is rejected rather than clamped, because a clamped value would be saved as if the user had chosen it.

## Raw file editing

The panel can open the configuration file as text in the shared editor. Raw editing is the same document, not an escape hatch to a different one.

```typescript
interface ConfigurationFileView {
  path: string;
  revision: string;
  text: string;
  parseErrors: { line: number; column: number; message: string }[];
}
```

A parse error is reported with its position and the file is not saved until it parses. A file that parses but fails validation is reported per field, the same way the section editors report it, so raw editing and form editing cannot disagree about what is wrong.

Saving from raw editing carries the expected revision, exactly like a form save. A stale revision returns a conflict and keeps the edited text; the panel offers a diff between the edited text and the current file rather than discarding either side.

The editor does not reformat the file on save. Comments, key order and whitespace the user wrote are preserved, because a formatter that rewrites the file would make every raw edit look like a whole-file change.

## Shortcuts

Shortcuts are configuration, not hardcoded behaviour. The default bindings are the ones [app-design-system §Keyboard](../app-design-system.md#keyboard) lists; a user may rebind any of them.

```typescript
interface ShortcutBinding {
  chord: string;
  command: string;
  when?: string;
}
```

`chord` is a normalized key combination such as `Mod+K`. `command` names an action the application already offers; a binding cannot introduce an action that does not exist. `when` optionally scopes the binding to a context, so the same chord can mean different things in different regions.

Two bindings that resolve to the same chord in the same context are a conflict, reported when the file is validated rather than resolved by precedence. A user who binds one chord twice has made a mistake, and silently picking one hides it.

A binding whose command is unknown is rejected. A binding whose chord cannot be parsed is rejected with its position. Neither is dropped silently, because a shortcut that does not work is worse than one that reports why.

## Host payload

```typescript
interface ConfigurationPayload {
  selectedProfile?: string;
  profiles: { id: string; provider: string; model: string;
    settings: Record<string, unknown>; credentialRef: string }[];
  piSettings: Record<string, unknown>;
  server: { port: number; trustedClientOrigins?: string[];
    remote?: { publicOrigin: string } };
  webSearch?: { upstreamConfigurationRef: string };
  toolset: { catalogRef: string; bindingsRef: string; promptTemplatesRef: string };
  prices: { profileId: string; currency: string; inputPerToken: number;
    outputPerToken: number; cacheReadPerToken: number;
    cacheWritePerToken: number }[];
  recursion: { maxDepth: number; maxInvocations: number; maxRunnableChildren: number };
  goal: { roundCeiling: number };
  execution: { cpuCount: number; memoryBytes: number; processCount: number;
    timeoutMs: number; scratchBytes: number; outputBytes: number };
  connection: { heartbeatMs: number; reconnectDelayMs: number;
    frameBytes: number; queuedBytes: number; pageSize: number };
}
interface ConfigurationEdit {
  requestId: string;
  expectedRevision: string;
  configuration: ConfigurationPayload;
}
```

Model settings and `piSettings` are checked against installed Pi/provider-supported schemas, not accepted as arbitrary extension code. Profile IDs are unique. `selectedProfile` is either absent or the id of one declared profile; an id naming no declared profile and an absent selection are different states, and only the first is an error. Integer resource limits use safe positive integers; `cpuCount` may be a positive finite fraction. Prices are finite nonnegative amounts in a stated currency. Missing profile prices mean unknown cost, not free calls. Unknown keys, duplicate profile IDs, invalid references and unsupported model capabilities produce field-level errors. Port is an integer in the valid nonzero TCP range. Trusted origins/public origin follow the explicit deployment rules in the connection protocol, not an arbitrary URL execution facility.

The editor presents effective values and provenance, including environment-backed settings when present. Read-only sources are labeled and cannot appear successfully saved. Initial setup collects explicit resource ceilings; any suggested values are visible user choices, not silently invented runtime limits. Provider-specific Web Search configuration uses its upstream schema in a protected referenced resource, not the model-profile credential field.

## Save and effect

Read responses include an immutable configuration revision. Save submits the expected revision and request ID. Conflict 409 preserves the local draft and shows current/proposed differences; reload or reapply is explicit. Navigation away preserves a nonsecret draft or prompts for its disposition. A successful save shows the new revision and which settings apply immediately, at the next call/input boundary, at settled session reconstruction or after host restart.

Running calls retain their resolved configuration revision. Profile deletion cannot invalidate active pinned revisions. Deleting the selected profile clears the selection in the same save rather than leaving a selection that names nothing, because the alternative is a configuration the panel itself made invalid. Recursive-limit changes follow [rlm-runtime](../rlm-runtime.md). Settings requiring a new session wait for settlement rather than silently restarting work. A port change affects host restart; the current published origin remains valid until then. An unacknowledged save remains pending and is reconciled by the request identity it was recorded under, not repeated with a new identity after reconnect; [app-workspace](../app-workspace.md) owns how a pending request is found again.

## Credentials and permissions

Ordinary reads/writes contain only references to host credentials, never provider secrets. The management panel does not collect, import, remove or validate provider-key values. It can select an existing host profile and edit authorized nonsecret settings. Missing or revoked credentials appear as safe host-readiness status with external host-configuration guidance; scenario exploration remains available. Connection inspection does not issue an automatic billable model request. Host-session authentication is separate and still follows [host-connection-protocol](../host-connection-protocol.md) and [desktop-app](../desktop-app.md).

A credential is obtained by [onboarding](../onboarding.md), which is a CLI command rather than a panel surface. The panel reads the resulting readiness; it does not become a second place where a secret can be entered. The distinction is deliberate: a browser surface that accepts a provider key is a surface a remote page could be tricked into imitating, and the panel has no such surface.

The credential store is `<data root>/secrets/`, one file per reference with mode `0600`. A configuration file holds the reference and never the value. An environment variable of the derived name is read as an override for automation; the store wins when both exist, because the user who ran onboarding chose that credential and did not choose the shell's.

A provider configuration is supplied the same way, per provider, under `OHARA_PROVIDER_<ID>` with the identifier upper-cased and every run of characters outside `[A-Z0-9]` replaced by `_`. Its value is the provider's own configuration: an endpoint, a request shape and, for a provider Pi does not already serve, the model list. This is what makes a custom provider usable, and [pi-integration §Model profile resolution](../pi-integration.md#model-profile-resolution) leaves the convention to this surface. A provider Pi's catalog serves needs no such variable.

A declaration that is present is an operator statement about where that provider points, so neither way it can be wrong is ignored in favour of the catalog entry. A value that does not read as a provider configuration is a host misconfiguration. So is a value that reads and describes a provider the runtime cannot build — a model entry with no request shape is the second, not the first. Both are reported, and both name the variable, so the operator knows which line to open.

The authority section shows effective grants, inheritance, resource classes and reasons for denial. Policy edits use the host-user-only policy route with request ID, expected policy revision, principal/action grants and inherited policy references from [storage](../storage.md). Agent tools cannot invoke this route. Grants are revalidated at actual resource and tool access; the panel is not the enforcement mechanism. Revocation invalidates affected subscriptions and cached projections. Widening a policy does not silently widen an already launched child's pinned scope.

## Client preferences

Client preferences live in the same TOML document but in device-local sections: appearance, shortcuts, notifications, language, time zone and default view placement. They do not rewrite host model settings. Theme values and visual tokens are owned by [app-design-system](../app-design-system.md); view/layout restoration is owned by [app-workspace](../app-workspace.md). Connecting two devices to one host does not make their text size or layout overwrite each other.

The device's connection preferences select a default registered host and a sidebar scope. Scope defaults to that one host; the user can enable a mixed index of explicitly selected registered hosts. A mixed index labels each session and Recent entry by host and shows partial coverage if a selected host cannot answer. Changing scope refreshes the sidebar but does not change open views, drafts, authorization or the selected control target. The sidebar and main panel do not provide a host switcher for these preferences.

The default host is also the target of **New Run**; the mixed scope does not select a launch host. Changing the default affects subsequent starts, not submitted requests or existing Runs.

The panel separates clear navigation/history, discard local drafts and reset layout from any host-data operation. Clearing a client profile does not delete Memory, Probe or execution records. Secret storage cannot fall back silently to plaintext when secure facilities are unavailable.

## Failure and observable behavior

Offline views remain readable as stale metadata with mutation disabled. Unsupported capabilities explain which host cannot edit the field. Authorization loss removes secret/protected context and keeps only a safe unsaved-change notice. Tests cover stale revision, host switching with a draft, missing provider schema, deleted pinned profile, a document with no selected profile, a selection naming no declared section, unknown price, restart-only port settings, request reconciliation, a TOML parse error with its position, a duplicate shortcut chord and an unknown shortcut command. No configuration test equates a green form with a committed host record.
