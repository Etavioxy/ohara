<script lang="ts">
  /**
   * The command palette.
   *
   * `docs/app-design-system.md` §Keyboard declares `Mod+K` and requires every
   * shortcut to be discoverable here. The list it shows is the same one the
   * shell dispatches from, so an entry that cannot be matched cannot appear, and
   * an entry that appears is the one the key runs.
   *
   * The palette performs nothing: selecting an entry calls the same intent the
   * shortcut calls, so the two paths are one implementation.
   */
  import type { ShellCommand } from "../../link/view-model.ts";
  import { dialogFocusReturn } from "../dialog-focus.ts";

  interface Props {
    commands: ShellCommand[];
    open: boolean;
    onClose?: () => void;
    onRun?: (commandId: string) => void;
  }

  let { commands, open, onClose, onRun }: Props = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  const focus = dialogFocusReturn();
  let query: string = $state("");

  const listed = $derived(
    commands.filter((command) =>
      command.label.toLowerCase().includes(query.trim().toLowerCase())
      || command.shortcut.toLowerCase().includes(query.trim().toLowerCase())),
  );

  $effect(() => {
    if (dialog === undefined) return;
    if (open && !dialog.open) {
      focus.open(dialog, document.activeElement instanceof HTMLElement ? document.activeElement : null);
      query = "";
    }
    if (!open && dialog.open) dialog.close();
  });

  /**
   * Handles the dialog's own close event.
   *
   * The dialog closes itself on Escape as well as on a programmatic close, so the
   * shell is told either way and the focus return happens on both paths.
   */
  function onClosed(): void {
    focus.restore();
    onClose?.();
  }
</script>

<dialog
  bind:this={dialog}
  onclose={onClosed}
  aria-label="Commands"
  class="rounded-md border p-0"
  style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text); inline-size: min(var(--overlay-inline-max), var(--overlay-inline)); max-block-size: var(--overlay-block-max); z-index: var(--layer-dialog); box-shadow: var(--elevation-overlay)"
>
  <div class="border-b px-3 py-2" style="border-color: var(--color-border)">
    <input
      type="search"
      aria-label="Filter commands"
      placeholder="Filter commands"
      bind:value={query}
      class="w-full rounded border px-2 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
    />
  </div>
  <ul class="overflow-auto p-1" style="max-block-size: var(--overlay-body-block-max)">
    {#each listed as command (command.id)}
      <li>
        <button
          type="button"
          class="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[length:var(--text-sm)]"
          style="color: var(--color-text)"
          disabled={!command.enabled}
          onclick={() => onRun?.(command.id)}
        >
          <span>{command.label}</span>
          <kbd style="color: var(--color-text-muted)">{command.shortcut}</kbd>
        </button>
      </li>
    {/each}
  </ul>
</dialog>
