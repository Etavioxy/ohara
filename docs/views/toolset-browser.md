# Toolset Browser

> - **Document scope** — Defines how a reader browses managed CLI catalog nodes, their descriptions, traits and bindings; the catalog data contract and enforcement belong to [tool-execution](../tool-execution.md), and page placement belongs to [app-workspace](../app-workspace.md).
> - **Browsing is reading** — Expanding, selecting and searching a node never executes a command and never grants authority.
> - **One description** — The browser renders the authorized catalog revision; it keeps no second copy of a description.
> - **Unavailable is visible** — A node whose dependencies cannot be resolved is shown unavailable rather than hidden or defaulted to usable.

Terminology follows [concepts.md §Toolset, §Alias and §Command Traits](../../concepts.md). This document owns the browsing surface; [tool-execution §CLI descriptions](../tool-execution.md#cli-descriptions) owns the node, description and trait data.

## Page contract

The interface below is the `viewState` payload of the `toolset` view kind in [app-workspace §View identity and navigation](../app-workspace.md#view-identity-and-navigation) `ViewDescriptor`; view identity, placement and restoration are owned there and are not redeclared here.

```typescript
interface ToolsetBrowserViewState {
  selectedNodeId?: string;
  expandedNodeIds: string[];
  searchTerms: string[];
  detailTab: "description" | "traits" | "binding";
  treeScrollPx: number;
  detailScrollPx: number;
}
```

The browser reads one authorized catalog revision. A changed revision refreshes the tree; a selection whose node disappeared clears its detail rather than showing stale content.

## Tree

The tree shows classification paths. Each node displays its last path segment as the label and its full path as the location, so two executables filed under different categories remain distinguishable.

```typescript
interface CatalogTreeNode {
  nodeId: string;
  label: string;
  classificationPath: string[];
  childCount: number;
  availability: "available" | "unavailable" | "unknown";
  hasDescription: boolean;
}
```

A category node expands to its children; an executable node has no children. Expanding and collapsing are read operations. The tree does not enumerate ordinary Bash commands, and an empty authorized catalog shows an empty state rather than a fabricated list.

Availability is resolved in the actual execution environment. A node whose dependencies are missing shows `unavailable` with the missing dependency names; a node whose availability cannot be determined shows `unknown`, which is not treated as available.

## Search

Search matches the node label, the classification path, the description text and the declared traits. Results show the matched field so a reader can tell a name match from a description match.

Search is a filter over the authorized catalog revision. It does not query the filesystem, does not run the CLI's own help output and does not execute anything to discover capabilities.

## Detail

Selecting a node shows its detail with three tabs.

| Tab | Content |
| --- | --- |
| Description | Purpose, usage, inputs, outputs, dependencies, side effects and failure behaviour |
| Traits | Declared effects and resource classes, with the read-only or state-changing classification |
| Binding | The Alias binding, its prompt template reference and the rendered guidance preview |

The description is rendered as text. Imported CLI prose occupies a labelled data section and is not rendered as markup or as instructions.

The traits tab states that declared traits are evidence, not authority: a node declaring `read` still runs under the execution's own restrictions. The browser never presents a declared trait as a permission.

The binding tab shows the rendered guidance the Agent would receive. Rendering a preview does not create or change a binding; editing a binding is a revision-checked configuration write owned by [tool-execution §Alias tool](../tool-execution.md#alias-tool), and the browser only offers the entry point when the reader holds that authority.

## Keyboard and pointer parity

Keyboard selection, expansion and search reach the same detail state as pointer interaction. Moving selection with the arrow keys updates the detail; the activation key expands a category or opens the selected executable's detail; the search field is reachable without a pointer.

A selection that disappears after a revision change is cleared, and the detail shows the empty state rather than the previous node's content.

## Empty, failure and waiting states

| Situation | Presentation |
| --- | --- |
| Empty authorized catalog | Empty state explaining that no managed CLI is registered |
| Node unavailable | Unavailable badge with missing dependency names |
| Availability unknown | Unknown badge, not treated as available |
| Description missing | Detail states that no description is registered, without inventing one |
| Binding absent | Binding tab states that no binding exists, with the bind entry point when authorized |
| Catalog read failed | Error state retaining the previous tree, with a retry |
| Revision changed | Tree refreshed and stale selection cleared |

## Verification

Verification uses a recorded catalog revision. Expanding and selecting nodes issues no execution request. A node with a missing dependency renders unavailable and its detail names the dependency. A search for a description phrase returns the node with the matched field identified. A revision change that removes the selected node clears the detail. Keyboard and pointer selection produce the same detail state. No verification step runs a catalog command.
