# Component Library

> - **Document scope** — Defines shared component layers and indexes components by contract owner. Visual tokens belong to [app-design-system](app-design-system.md).
> - **Three layers, one direction** — Primitives, composites and deep modules depend downward only; a lower layer never imports a higher one.
> - **Index only** — List each concrete component by name and link to its owning module. Define its interface, states and behaviour only in the owning module document.
> - **Components do not fetch** — A component receives data and emits intents; it never opens a socket, reads a record or advances a cursor.

Terminology follows [concepts.md §App Workspace](../concepts.md). The library is the implementation of [app-design-system](app-design-system.md) tokens; it does not define colours, spacing or motion of its own.

## Layers

```text
deep modules      timeline · diff viewer · editor
      ▲
composites        tag selection · filter bar · status badge · empty state
      ▲
primitives        button · input · chip · dialog · tabs · tooltip
```

A primitive is a styled element with no domain knowledge. A composite combines primitives around one domain interaction. A deep module owns a substantial behaviour that a caller should not reimplement.

The direction is one-way: a primitive never imports a composite, and a composite never imports a deep module. A view composes all three.

## Primitives

Primitives come from the upstream component set and are restyled through tokens, not forked. A primitive that needs a different colour, radius or duration is a token defect, not a new component.

| Primitive | Contract owner |
| --- | --- |
| Button | [app-design-system §Component interoperability](app-design-system.md#component-interoperability) |
| Input | [app-design-system §Component interoperability](app-design-system.md#component-interoperability) |
| Chip | [app-design-system §Component interoperability](app-design-system.md#component-interoperability) |
| Dialog | [app-design-system §Component interoperability](app-design-system.md#component-interoperability) |
| Tabs | [app-design-system §Component interoperability](app-design-system.md#component-interoperability) |
| Tooltip | [app-design-system §Component interoperability](app-design-system.md#component-interoperability) |

A primitive exposes the states `default`, `hover`, `active`, `focus-visible`, `selected`, `disabled` and `invalid` from that section.

## Composites

A composite owns one interaction and no data access. It receives what it needs and emits what changed.

| Composite | Contract owner |
| --- | --- |
| Tag selection | [probe-workspace §Tag selection](views/probe-workspace.md#tag-selection) |
| Filter bar | [app-workspace §Saved views](app-workspace.md#saved-views) |
| Status badge | [app-design-system §Status colours](app-design-system.md#status-colours) |
| Empty state | The view document that owns the surface |

## Deep modules

A deep module is where the library earns its keep. Its interface is small enough to describe in one screen, and its behaviour is large enough that no caller should reimplement it.

| Module | Contract owner |
| --- | --- |
| Timeline | [execution-inspector](views/execution-inspector.md) |
| Diff viewer | [workspace-editor §Diff](views/workspace-editor.md#diff-and-selection-reference) |
| Editor | [workspace-editor](views/workspace-editor.md) |

Each deep module follows the same shape, stated once here because it is the layer rule rather than any one module's interface:

```typescript
interface DeepModule<TData, TViewport, TSelection, TIntent> {
  setSource(source: () => Promise<TData>): void;
  setViewport(viewport: TViewport): void;
  setSelection(selection: TSelection | null): void;
  frame(): unknown;
  hitTest(point: { x: number; y: number }): unknown;
  subscribe(listener: (frame: unknown) => void): () => void;
  onIntent(listener: (intent: TIntent) => void): () => void;
}
```

The interface has no layout options, no geometry and no render callback. A caller supplies data and a viewport, reads the current frame, asks what a point hit, and forwards intents. Everything between those two ends is the module's business.

## Workspace shell components

| Component | Contract owner |
| --- | --- |
| Workspace sidebar | [app-workspace §Workspace sidebar](app-workspace.md#workspace-sidebar) |
| Sidebar toggle | [app-workspace §Workspace sidebar](app-workspace.md#workspace-sidebar) |
| Host connection indicator | [app-workspace §Window controls and layout components](app-workspace.md#window-controls-and-layout-components) |
| Command palette | [app-workspace §Window controls and layout components](app-workspace.md#window-controls-and-layout-components) |
| Workspace tab strip | [app-workspace §Window controls and layout components](app-workspace.md#window-controls-and-layout-components) |
| Split layout | [app-workspace §Window controls and layout components](app-workspace.md#window-controls-and-layout-components) |

## Why a module rather than a view

A view that drew its own lanes would need to know how lanes nest, how the visible region clips, how marks merge at low zoom and how a coordinate maps back to a mark. Four views would implement that four times and disagree at the edges. A deep module exists so that knowledge has one home.

The same reasoning applies to the diff viewer: line alignment, folding, wrapping and scroll synchronization are one behaviour, not four.

## Rules

A component in this library obeys four rules.

It receives data and emits intents. It does not fetch, subscribe to a socket or read a record; those belong to the composition root.

It consumes tokens. A hardcoded colour, radius or duration is a defect, and the fix is a token, not a local override.

It exposes every state it can be in. A component that renders nothing for an unhandled state hides a bug; an explicit empty, unavailable or failed state is part of its contract.

It is testable without a browser. A deep module's layout function is pure, so its behaviour is checked by calling it; a component that can only be verified by looking at it has put its logic in the wrong place.

## Verification

Primitive and composite checks assert the states a caller depends on, not the markup. Deep module checks call the pure layout function with recorded input and compare results, so no check requires a running Agent or a browser. A check that a component does not fetch asserts that its module graph has no import of the data link.
