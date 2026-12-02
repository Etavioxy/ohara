<script lang="ts">
  /**
   * The New Run dialog.
   *
   * `docs/app-experience.md` §New Run: "**New Run** in Home and in the command palette opens the same
   * dialog. The dialog shows the configured launch host, its resolved model profile and the About Me
   * and Whither input references; an opening prompt is optional. The host is not selectable in the
   * dialog... Missing or unreachable host, denied start, unresolved profile, missing credentials and
   * unreadable inputs show their own reasons and next steps; never switch hosts automatically or
   * request provider secrets."
   *
   * Three consequences for what this component does:
   *
   * - It renders the readiness the derivation resolved and chooses nothing itself. A dialog that
   *   picked a host would be the "switch hosts automatically" the contract forbids.
   * - It never shows a field for a provider secret. The profile carries a reference; the credential
   *   is installed on the host by its operator.
   * - A refusal shows its reason and its next step, and the prompt survives it, so the reader can
   *   fix the cause without retyping what they asked for.
   */
  import type { NewRunReadiness } from "../../link/view-model.ts";
  import { closedOnItsOwn, dialogFocusReturn, syncModal } from "../dialog-focus.ts";
  import { focusReturnTarget } from "../focus-target.ts";

  interface Props {
    open: boolean;
    readiness: NewRunReadiness;
    /** The prompt as the reader last left it, which a refusal must not discard. */
    prompt: string;
    onPromptChange: (text: string) => void;
    onStart: () => void;
    onClose: () => void;
    /** Opens Configuration, keeping the unsubmitted prompt. */
    onOpenConfiguration: () => void;
    /** A start the host refused, or that could not be sent. */
    refusal?: string;
    /** A submission that has not been settled yet, which blocks a second one. */
    pending?: boolean;
  }

  let {
    open, readiness, prompt, onPromptChange, onStart, onClose, onOpenConfiguration, refusal, pending = false,
  }: Props = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  const focus = dialogFocusReturn();

  $effect(() => {
    syncModal(focus, dialog, { open, hadFocus: focusReturnTarget() });
  });

  function onClosed(): void {
    // A `close` event queued by an earlier `close()` can arrive after a later `showModal()` has
    // reopened this dialog; that one is not the reader closing it.
    if (!closedOnItsOwn(dialog)) return;
    focus.restore();
    onClose();
  }

  const field = "rounded border px-2 py-1 text-[length:var(--text-sm)]";
  const button = "rounded-md border border-[var(--color-border)] px-3 py-2 text-[length:var(--text-sm)]";
</script>

<dialog
  bind:this={dialog}
  onclose={onClosed}
  aria-label="New Run"
  class="rounded-md border p-0"
  style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text); inline-size: min(var(--overlay-inline-max), var(--overlay-inline)); z-index: var(--layer-dialog); box-shadow: var(--elevation-overlay)"
>
  <form method="dialog" class="space-y-3 p-4" onsubmit={(event) => { event.preventDefault(); }}>
    <header>
      <h2 class="text-[length:var(--text-lg)] font-medium">New Run</h2>
    </header>

    {#if readiness.kind === "ready"}
      <dl class="space-y-1 text-[length:var(--text-sm)]">
        <div class="flex gap-2">
          <dt style="color: var(--color-text-muted)">Host</dt>
          <dd>{readiness.host}</dd>
        </div>
        <div class="flex gap-2">
          <dt style="color: var(--color-text-muted)">Profile</dt>
          <dd>{readiness.profile.id} · {readiness.profile.provider} · {readiness.profile.model}</dd>
        </div>
        <div class="flex gap-2">
          <dt style="color: var(--color-text-muted)">About Me</dt>
          <dd>{readiness.aboutMe}</dd>
        </div>
        <div class="flex gap-2">
          <dt style="color: var(--color-text-muted)">Whither</dt>
          <dd>{readiness.whither}</dd>
        </div>
      </dl>
      <!--
        The host is shown and not offered: "The host is not selectable in the dialog." A reader who
        needs a different one changes the configured default, which is what the link is for.
      -->
      <button type="button" class={field} onclick={onOpenConfiguration}>Change the launch host in Configuration</button>
    {:else}
      <p role="status" class="text-[length:var(--text-sm)]">
        {#if readiness.kind === "no_selection"}
          <!--
            `docs/views/app-configuration.md` §Configuration file makes a document that selects nothing
            legal, so this names the choice that is missing rather than calling the file broken.
          -->
          No profile is selected, so Start Run has no model to resolve.
        {:else if readiness.kind === "broken_selection"}
          selected_profile names <code>{readiness.selectedId}</code>, which the document does not declare.
        {:else}
          {readiness.reason}
        {/if}
      </p>
      <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{readiness.next}</p>
      <button type="button" class={field} onclick={onOpenConfiguration}>Open Configuration</button>
    {/if}

    <label class="block text-[length:var(--text-sm)]">
      <span style="color: var(--color-text-muted)">Opening prompt (optional)</span>
      <textarea
        class={`${field} mt-1 w-full`}
        rows="3"
        value={prompt}
        oninput={(event) => onPromptChange(event.currentTarget.value)}
      ></textarea>
    </label>

    {#if refusal}
      <!--
        "Refusal preserves the prompt." The reader's text is above this line and untouched, so the
        cause can be fixed without retyping the request.
      -->
      <p role="alert" class="text-[length:var(--text-sm)]" style="color: var(--color-danger)">{refusal}</p>
    {/if}

    <div class="flex items-center justify-end gap-2">
      <button type="button" class={button} onclick={() => dialog?.close()}>Cancel</button>
      <button
        type="button"
        class={button}
        disabled={readiness.kind !== "ready" || pending}
        onclick={onStart}
      >{pending ? "Starting…" : "Start Run"}</button>
    </div>
  </form>
</dialog>
