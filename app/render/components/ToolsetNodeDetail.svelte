<script lang="ts">
  import type { ToolsetCatalogNode } from "../../link/view-model.ts";
  /**
   * The detail's section, owned by the page.
   *
   * `docs/views/toolset-browser.md` §Page contract puts `detailTab` in the view's `viewState`, so a
   * restored page reopens on the section the reader left. Keeping it here as local state would
   * restore every view on Description, which is what the contract's declaration rules out.
   */
  let { node, tab = "description", onTab }: {
    node: ToolsetCatalogNode;
    tab?: "description" | "traits" | "binding";
    onTab?: (tab: "description" | "traits" | "binding") => void;
  } = $props();
  const sections = [
    { id: "description", label: "Description" },
    { id: "traits", label: "Traits" },
    { id: "binding", label: "Binding" },
  ] as const;
</script>

<section aria-label="Catalog node details">
  <h3>{node.classificationPath.at(-1)}</h3>
  <p class="metadata"><bdi>{node.classificationPath.join(" / ")}</bdi> · {node.availability === "unknown" ? "Availability unknown" : node.availability}</p>
  {#if node.availability === "unavailable" && node.missingDependencies?.length}
    <p>Missing dependencies: {node.missingDependencies.join(", ")}</p>
  {/if}
  <div class="sections" role="group" aria-label="Node detail section">
    {#each sections as option (option.id)}
      <button type="button" aria-pressed={tab === option.id} onclick={() => onTab?.(option.id)}>{option.label}</button>
    {/each}
  </div>
  {#if tab === "description"}
    {#if node.description}
      <h4>Registered CLI description</h4>
      <p class="literal">{node.description}</p>
    {:else}<p class="metadata">No description is registered for this node.</p>{/if}
  {:else if tab === "traits"}
    {#if node.traits}
      <dl>
        <div><dt>Classification</dt><dd>{node.traits.classification}</dd></div>
        <div><dt>Declared effects</dt><dd>{node.traits.effects.join(", ") || "None declared"}</dd></div>
        <div><dt>Resource classes</dt><dd>{node.traits.resourceClasses.join(", ") || "None declared"}</dd></div>
      </dl>
    {:else}<p class="metadata">No traits are registered for this node.</p>{/if}
    <p class="metadata">Declared traits describe the command; they do not grant execution permission.</p>
  {:else if tab === "binding"}
    {#if node.binding}
      <dl>
        <div><dt>Alias</dt><dd>{node.binding.alias}</dd></div>
        <div><dt>Template reference</dt><dd><bdi>{node.binding.templateRef}</bdi></dd></div>
      </dl>
      <h4>Agent guidance preview</h4>
      <p class="literal">{node.binding.guidance}</p>
    {:else}
      <p class="metadata">No Alias binding is registered for this node.</p>
    {/if}
  {/if}
</section>

<style>
  h3 { font-size: var(--text-lg); font-weight: 600; }
  h4, dt { font-weight: 600; }
  p, dd, h3 { overflow-wrap: anywhere; }
  .metadata { color: var(--color-text-muted); }
  .sections, dl { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); margin-block: var(--space-2); }
  button { border-radius: var(--radius-sm); border: 1px solid var(--color-border-strong); padding-inline: var(--space-2); }
  button[aria-pressed="true"] { color: var(--color-accent-contrast); background: var(--color-accent); }
  .literal { white-space: pre-wrap; padding: var(--space-2); background: var(--color-surface-raised); }
</style>
