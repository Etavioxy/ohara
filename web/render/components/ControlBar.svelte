<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    controls: WorkspaceViewModel["controls"];
    onStop?: () => void;
    onResume?: () => void;
    onFork?: () => void;
  }

  let { controls, onStop, onResume, onFork }: Props = $props();

  const buttonClass =
    "rounded border border-neutral-700 px-3 py-1 text-xs text-neutral-200 disabled:opacity-40";
</script>

<div class="flex gap-2">
  <button class={buttonClass} disabled={!controls.stop} onclick={() => onStop?.()}>Stop</button>
  <button class={buttonClass} disabled={!controls.resume} onclick={() => onResume?.()}>Resume</button>
  <button class={buttonClass} disabled={!controls.fork} onclick={() => onFork?.()}>Fork</button>
</div>
