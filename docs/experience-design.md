# Experience Design

> - **Document scope** — Indexes the parts of Experience Design and names the document that owns each; it defines no behaviour of its own.
> - **Umbrella, not a mechanism** — Experience Design is the name for a set of inspection experiences; it has no separate implementation.

Terminology follows [concepts.md §Experience Design](../concepts.md). Experience Design is the design model governing how a user understands, guides and receives results from agent execution. It is a grouping: each part below owns its own contract, and this document only says where each one lives.

## Parts

| Part | Owning document | Covers |
| --- | --- | --- |
| User Guide | [user-guide](user-guide.md) | Ordered guidance paths and their completion facts |
| Presentation Harness | [presentation-harness](presentation-harness.md) | Capability declarations, validated payloads and recipient binding |
| Reuse Heatmap | [probe-workspace §Reuse matrix](views/probe-workspace.md#reuse-matrix) | Which retained Probes were actually adopted, and when |
| Trajectory Timeline | [execution-inspector](views/execution-inspector.md) | Lanes, marks and the reading of recursive structure over time |

The table is the index. A part is added by adding a row and a concept entry, not by editing prose here.

## What the grouping means

Each part makes something about execution legible to a person rather than to the model. Guidance makes setup legible, presentation makes a result legible, the heatmap makes reuse legible, and the timeline makes structure legible.

They do not share an implementation, a data source or a lifecycle. A change to one does not constrain the others, which is why each has its own document rather than a section here.

## What Experience Design does not own

It does not own the arrangement of views; that belongs to [app-workspace](app-workspace.md). It does not own execution state; that belongs to [run-lifecycle](run-lifecycle.md). It does not own visual tokens; those belong to [app-design-system](app-design-system.md).
