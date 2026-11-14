<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    controls: WorkspaceViewModel["controls"];
    onStop?: () => void;
    onResume?: () => void;
    onFork?: () => void;
  }

  let { controls, onStop, onResume, onFork }: Props = $props();

  const buttonClass = "rounded border px-3 py-1 text-[length:var(--text-sm)] disabled:opacity-40";
  const buttonStyle = "border-color: var(--color-border); color: var(--color-text)";
</script>

<div class="flex gap-2">
  <button type="button" class={buttonClass} style={buttonStyle} disabled={!controls.stop} onclick={() => onStop?.()}>
    Stop
  </button>
  <button type="button" class={buttonClass} style={buttonStyle} disabled={!controls.resume} onclick={() => onResume?.()}>
    Resume
  </button>
  <button type="button" class={buttonClass} style={buttonStyle} disabled={!controls.fork} onclick={() => onFork?.()}>
    Fork
  </button>
</div>
