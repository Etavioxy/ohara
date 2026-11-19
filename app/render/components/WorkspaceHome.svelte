<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";
  interface Props {
    run: WorkspaceViewModel["executions"][number] | undefined;
    connection: WorkspaceViewModel["connection"]["state"];
    refused: boolean;
    onOpenRun: () => void;
    onOpenSearch: () => void;
    onOpenInputEditor: (input: "about-me" | "whither") => void;
  }
  let { run, connection, refused, onOpenRun, onOpenSearch, onOpenInputEditor }: Props = $props();
  const button = "rounded-md border border-[var(--color-border)] px-3 py-2 text-start";
</script>

<section aria-label="Home" class="space-y-4">
  <header class="border-b border-[var(--color-border)] pb-3">
    <h2 class="text-[length:var(--text-xl)] font-medium">Home</h2>
    <p class="text-[var(--color-text-muted)]">Inspect an execution or open a workspace resource.</p>
  </header>
  <section aria-label="Attached run" class="space-y-2">
    <h3 class="text-[length:var(--text-lg)] font-medium">Attached run</h3>
    {#if refused}
      <p role="status">This run is unavailable.</p>
    {:else if run}
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class={button} onclick={onOpenRun}>Open attached Run</button>
        <span style:color={`var(${run.stateToken})`}>
          <span aria-hidden="true">{run.stateShape}</span> {run.stateLabel}
        </span>
        {#if connection !== "live"}<span class="text-[var(--color-text-muted)]">Last confirmed state</span>{/if}
      </div>
    {:else}
      <p role="status">No run is attached.</p>
    {/if}
    <p class="text-[length:var(--text-sm)] text-[var(--color-text-muted)]">This panel only shows the attached run. Use Search to look up records on this host.</p>
  </section>
  <nav aria-label="Open a workspace resource" class="flex flex-wrap gap-2">
    <button type="button" class={button} onclick={onOpenSearch}>Search records</button>
    <button type="button" class={button} onclick={() => onOpenInputEditor("about-me")}>Open About Me</button>
    <button type="button" class={button} onclick={() => onOpenInputEditor("whither")}>Open Whither</button>
  </nav>
</section>
