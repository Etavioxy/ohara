<script lang="ts">
  /**
   * The Run's input.
   *
   * `docs/views/run-workspace.md` §Controls and view forms: "Input distinguishes
   * queued follow-up from an immediately accepted turn… Draft input is local
   * recoverable state, never a queued host message until submission."
   *
   * So the draft lives here, in the component, until the reader submits it: the host
   * has no message until `wake` carries the prompt, and a draft written to the host
   * would be a message the reader never sent. What the component shows about the
   * *effect* of a submission is the execution state the caller derived — a running
   * execution queues, a waiting one activates — because only the host knows which
   * happened, and a client that decided would be reporting a distinction it cannot
   * see.
   */
  interface Props {
    /** Whether a follow-up can be sent to the execution this tab controls. */
    available: boolean;
    /**
     * What the host will do with a submission right now.
     *
     * Derived from the held execution's state, so the control says "queue" or
     * "activate" honestly instead of always promising the same thing.
     */
    effect: "queue" | "activate" | "unavailable";
    /** Why input is unavailable, when it is. */
    reason?: string;
    /** The revision a submission will name; absent means nothing can be sent. */
    onSubmit?: (prompt: string) => void;
    /** True while the last submission has not been answered. */
    sending?: boolean;
    /** What the last submission's answer was, when it was not accepted silently. */
    notice?: string;
  }

  let { available, effect, reason, onSubmit, sending = false, notice }: Props = $props();

  /**
   * The unsent text.
   *
   * Local to this component and never lifted into the view model: a draft is not a
   * fact about the run, and putting it in the projection would make a reader's
   * half-written sentence look like something the execution recorded.
   */
  let draft = $state("");

  const canSend = $derived(available && draft.trim().length > 0 && !sending);

  function submit(): void {
    if (!canSend) return;
    onSubmit?.(draft);
    // The draft is cleared only because the caller took it: a refused or lost
    // submission reports through `notice`, and keeping the text would leave the
    // reader unable to tell whether the message went.
    draft = "";
  }
</script>

<section aria-label="Run input" class="space-y-1">
  <div class="flex items-end gap-2">
    <label class="min-w-0 flex-1">
      <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        {#if effect === "queue"}Follow-up · queued for the next delivery boundary
        {:else if effect === "activate"}Follow-up · starts work now
        {:else}Follow-up{/if}
      </span>
      <textarea
        class="w-full rounded border px-2 py-1 text-[length:var(--text-sm)]"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        rows="2"
        placeholder={available ? "Send a follow-up to this execution" : "This execution cannot receive a follow-up"}
        disabled={!available}
        value={draft}
        oninput={(event) => draft = (event.currentTarget as HTMLTextAreaElement).value}
        onkeydown={(event) => {
          // Mod+Enter sends, because Enter belongs to the text: a prompt is prose, and
          // a newline is part of what the reader is writing.
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(); }
        }}
      ></textarea>
    </label>
    <button
      type="button"
      class="rounded border px-3 py-1 text-[length:var(--text-sm)] disabled:opacity-50"
      style="border-color: var(--color-border); color: var(--color-text)"
      disabled={!canSend}
      onclick={submit}
    >{sending ? "Sending…" : "Send"}</button>
  </div>

  {#if !available}
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      {reason ?? "This execution does not accept follow-ups. Resume it first if you want to continue the work."}
    </p>
  {/if}

  {#if notice}
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">{notice}</p>
  {/if}
</section>
