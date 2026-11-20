<script lang="ts">
  /**
   * A published presentation.
   *
   * `docs/presentation-harness.md` §Capability declarations: payloads are declared shapes
   * rendered by trusted Svelte components, and "Markdown is rendered as validated
   * structured content by trusted Svelte components, with raw HTML disabled". So this
   * component renders the payload it was given and nothing else: it does not evaluate a
   * programme, does not inject HTML, and does not fetch the sources the payload cites.
   *
   * The declaration and the payload arrive together, because a payload without its
   * capability has no schema to render against and would be a shape the client guessed.
   */
  import type { PresentationViewModel } from "../../link/view-model.ts";
  import MarkdownReader from "./MarkdownReader.svelte";

  interface Props {
    model?: PresentationViewModel;
    /** Why nothing is shown, when the view has no readable presentation. */
    reason?: string;
    onRetry?: () => void;
    /** Opens one cited source as its own destination. */
    onOpenSource?: (recordRef: string) => void;
  }

  let { model, reason, onRetry, onOpenSource }: Props = $props();

  const button = "rounded-md border px-2 py-1 text-[length:var(--text-sm)]";
</script>

<section aria-label="Presentation" class="space-y-3">
  <header class="border-b pb-2" style="border-color: var(--color-border)">
    <h2 class="text-[length:var(--text-lg)] font-medium">{model?.title ?? "Report"}</h2>
    {#if model}
      <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        {model.capabilityId} · revision {model.revision}
        {#if model.superseded} · superseded by a later revision{/if}
        {#if model.withdrawn} · withdrawn by the host{/if}
      </p>
    {/if}
  </header>

  {#if model === undefined}
    <!--
      Not an empty report: either the host has not been read yet or the reference did not
      resolve, and the reason says which. An empty body would read as a report that
      concluded nothing.
    -->
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      {reason ?? "No presentation is readable for this view yet."}
    </p>
    {#if onRetry}
      <button type="button" class={button} style="border-color: var(--color-border)" onclick={onRetry}>Read the presentation</button>
    {/if}
  {:else if model.withdrawn}
    <!--
      A withdrawn presentation is not shown: the host revoked it, and cached text under a
      revocation is exactly what the contract says must stop being displayed.
    -->
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">
      The host withdrew this presentation. Its text is not shown.
    </p>
  {:else if model.kind === "report"}
    <div class="report-body">
      <MarkdownReader text={model.markdown} idPrefix={`presentation-${model.revision}`} />
    </div>
    {#if model.evidence.length > 0}
      <section aria-label="Evidence" class="text-[length:var(--text-sm)]">
        <h3 style="color: var(--color-text-muted)">Evidence</h3>
        <ul>
          {#each model.evidence as item (item.ref)}
            <li>
              {#if onOpenSource}
                <button type="button" class="text-start underline" onclick={() => onOpenSource?.(item.ref)}>{item.label}</button>
              {:else}
                <span>{item.label}</span>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {:else if model.kind === "comparison"}
    <table class="text-[length:var(--text-sm)]">
      <thead>
        <tr>
          <th scope="col" style="text-align: start"></th>
          {#each model.columns as column (column.id)}
            <th scope="col" style="text-align: start">{column.label}</th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each model.rows as row (row.id)}
          <tr>
            <th scope="row" style="text-align: start">{row.label}</th>
            {#each model.columns as column (column.id)}
              <td>{row.cells[column.id] ?? ""}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <ol class="text-[length:var(--text-sm)]">
      {#each model.items as item (item.id)}
        <li>
          <span>{item.label}</span>
          <span style="color: var(--color-text-muted)">
            · {item.start}{#if item.end} → {item.end}{:else} → open-ended{/if}
          </span>
        </li>
      {/each}
    </ol>
  {/if}

  {#if model && model.withdrawn === false}
    <!--
      Actions are offered only when the capability declares them, and only while the
      revision is current: an action against a superseded revision would submit against a
      revision the host has already replaced.
    -->
    {#if model.actions.length > 0 && !model.superseded}
      <section aria-label="Presentation actions" class="flex flex-wrap gap-2">
        {#each model.actions as action (action.id)}
          <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
            {action.label} · {action.effect}
          </span>
        {/each}
      </section>
      <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        Acting on a presentation requires the recipient the host issued; this view reports the declared actions and does not submit them.
      </p>
    {/if}
  {/if}
</section>
