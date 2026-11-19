<script module lang="ts">
  export type EditorPanelState =
    | { kind: "loading" }
    | { kind: "unavailable"; reason: string }
    | { kind: "document"; text: string; revision: string; publishedText: string;
        status: "clean" | "dirty" | "conflicted" | "unsaved"; error?: string; saving?: boolean };
</script>

<script lang="ts">
  import MarkdownEditor from "./MarkdownEditor.svelte";
  import type { DocumentSelection } from "../editor-state.ts";

  interface Props {
    title: string;
    model: EditorPanelState;
    onEdit?: (text: string) => void;
    onSave?: () => void;
    onRetry?: () => void;
    onKeep?: () => void;
    onDiscard?: () => void;
  }

  let { title, model, onEdit, onSave, onRetry, onKeep, onDiscard }: Props = $props();
  let mode = $state<"edit" | "split" | "unified">("edit");
  let selection = $state<DocumentSelection>({ from: 0, to: 0 });
  let confirmDiscard = $state(false);
  const controlClass = "rounded-md border border-[var(--color-border)] px-3 py-1 disabled:opacity-50";
</script>

<section aria-label={`${title} editor`} class="flex min-w-0 flex-col gap-3">
  <header class="border-b border-[var(--color-border)] pb-2">
    <p class="text-[length:var(--text-sm)] text-[var(--color-text-muted)]">Workspace Editor</p>
    <h2 class="text-[length:var(--text-xl)] font-medium">{title}</h2>
  </header>

  {#if model.kind === "loading"}
    <p role="status">Loading {title}…</p>
  {:else if model.kind === "unavailable"}
    <p role="status">{model.reason}</p>
    {#if onRetry}<button type="button" class={`${controlClass} self-start`} onclick={onRetry}>Retry</button>{/if}
  {:else}
    <div class="flex flex-wrap items-end gap-2">
      <label class="flex flex-col gap-1">View
        <select bind:value={mode} class={controlClass}>
          <option value="edit">Edit</option>
          <option value="split">Compare side by side</option>
          <option value="unified">Compare inline</option>
        </select>
      </label>
      <button type="button" class={controlClass} disabled={!onSave || model.status !== "dirty" || model.saving} onclick={onSave}>Save to host</button>
      {#if onDiscard && model.status !== "clean"}
        <button type="button" class={controlClass} disabled={model.saving} onclick={() => confirmDiscard = true}>Discard draft</button>
      {/if}
    </div>
    {#if confirmDiscard}
      <div role="group" aria-label="Confirm draft discard" class="flex flex-wrap items-center gap-2">
        <p>Discard the local draft and return to the published text?</p>
        <button type="button" class={controlClass} onclick={() => { confirmDiscard = false; onDiscard?.(); }}>Discard local draft</button>
        <button type="button" class={controlClass} onclick={() => confirmDiscard = false}>Cancel</button>
      </div>
    {/if}
    <div role="status" class="text-[length:var(--text-sm)]">
      {#if model.saving}Saving…
      {:else if model.status === "conflicted"}The host revision changed. Compare your draft before choosing what to keep.
      {:else if model.status === "unsaved"}The draft could not be saved on this device.
      {:else if model.status === "dirty"}Draft saved on this device, not published.
      {:else}No local changes.
      {/if}
    </div>
    {#if model.status === "conflicted" && onKeep}
      <button type="button" class={`${controlClass} self-start`} onclick={onKeep}>Keep draft on current revision</button>
    {/if}
    {#if model.error}<p role="alert" class="text-[var(--color-danger)]">{model.error}</p>{/if}
    {#if mode === "edit" && !onEdit}
      <p>This revision is read-only.</p>
      <pre class="whitespace-pre-wrap break-words">{model.text}</pre>
    {:else}
      <MarkdownEditor label={title} text={model.text} {selection}
        comparison={mode === "edit" ? undefined : { base: model.publishedText, layout: mode }}
        {onEdit} onSelection={(next) => selection = next} />
    {/if}
    <details><summary>Published revision</summary><code class="break-all">{model.revision}</code></details>
  {/if}
</section>
