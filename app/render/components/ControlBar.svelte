<script lang="ts">
  /**
   * The workspace controls.
   *
   * Stop and resume act on the selected execution directly. Fork carries the
   * question the user is asking, so it collects one first: a fork without a
   * question would create an execution with no direction and present it as one
   * the user asked for.
   */
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    controls: WorkspaceViewModel["controls"];
    /** Actions the host accepted but has not reported finished. */
    pending: WorkspaceViewModel["pending"];
    onStop?: () => void;
    onResume?: () => void;
    onFork?: (question: string) => void;
  }

  let { controls, pending, onStop, onResume, onFork }: Props = $props();

  let question: string = $state("");
  const buttonClass = "rounded border px-3 py-1 text-[length:var(--text-sm)]";
  const buttonStyle = "border-color: var(--color-border); color: var(--color-text)";
  const canFork = $derived(controls.fork && question.trim().length > 0);
</script>

<div class="flex flex-wrap items-center gap-2">
  <button type="button" class={buttonClass} style={buttonStyle} disabled={!controls.stop} onclick={() => onStop?.()}>
    Stop
  </button>
  <button type="button" class={buttonClass} style={buttonStyle} disabled={!controls.resume} onclick={() => onResume?.()}>
    Resume
  </button>

  <label class="flex items-center gap-1">
    <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Fork asking</span>
    <input
      type="text"
      class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text); min-inline-size: var(--measure-control)"
      bind:value={question}
      placeholder="What would a smaller plan look like?"
      aria-label="Fork question"
    />
    <button
      type="button"
      class={buttonClass}
      style={buttonStyle}
      disabled={!canFork}
      onclick={() => onFork?.(question)}
    >
      Fork
    </button>
  </label>

  <!--
    Acceptance is not completion. An action the host accepted is shown as
    pending until the host reports what became of it. The key names the host as
    well as the request: a request id belongs to the host that issued it, so two
    hosts reporting the same id are two pending actions, not one.
  -->
  {#if pending.length > 0}
    <span role="status" style="color: var(--color-text-muted)">
      {#each pending as entry, index (`${entry.hostId} ${entry.requestId}`)}
        {#if index > 0}, {/if}{entry.acceptedState} (accepted)
      {/each}
    </span>
  {/if}
</div>
