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
    onStop?: () => void;
    onResume?: () => void;
    onFork?: (question: string) => void;
  }

  let { controls, onStop, onResume, onFork }: Props = $props();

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
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text); min-inline-size: 18rem"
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
</div>
