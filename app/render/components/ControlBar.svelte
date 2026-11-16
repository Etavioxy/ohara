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
  import { RESUME_IMPLICATIONS, resumeReady } from "../resume.ts";

  interface Props {
    controls: WorkspaceViewModel["controls"];
    /** The checkpoints a resume may start from. */
    resumeChoices: WorkspaceViewModel["resumeChoices"];
    /**
     * The rows the pending line names.
     *
     * A submission is an action against one execution, so the line says which:
     * two actions in flight would otherwise read "stopping, stopping" with nothing
     * saying which execution each belongs to.
     */
    executions: WorkspaceViewModel["executions"];
    /** Actions that have been sent and have not been reported finished. */
    pending: WorkspaceViewModel["pending"];
    onStop?: () => void;
    onResume?: (checkpointId: string) => void;
    onFork?: (question: string) => void;
  }

  let { controls, resumeChoices, executions, pending, onStop, onResume, onFork }: Props = $props();

  let question: string = $state("");
  let checkpointId: string = $state("");
  let acknowledged: boolean = $state(false);
  // A held execution can change under the control bar — a child finishes, the
  // reader presses Escape, a reset replaces the run — and the choices are that
  // execution's. Keeping the old id would leave the select showing its
  // placeholder while the bound value still named a frame from the execution the
  // reader was on, and Resume would submit that frame against the new one. The
  // derivation cannot prevent it: the control bar is where the choice lives.
  $effect(() => {
    const offered = new Set(resumeChoices.map((row) => row.id));
    if (checkpointId !== "" && !offered.has(checkpointId)) checkpointId = "";
  });
  const buttonClass = "rounded border px-3 py-1 text-[length:var(--text-sm)]";
  const buttonStyle = "border-color: var(--color-border); color: var(--color-text)";
  const canFork = $derived(controls.fork && question.trim().length > 0);
  const offers = $derived(resumeChoices);
  const canResume = $derived(controls.resume && resumeReady({ checkpointId, acknowledged }));
  /**
   * The derived name of the execution a pending row acts on.
   *
   * A lookup, not a second naming rule: `input.executions` already carries the
   * label the derivation built, and rebuilding one here is how two rows naming
   * the same execution come to spell it differently. The fallback covers the one
   * case the derivation cannot: a row whose execution has left the projection.
   */
  function labelOfPending(executionId: string): string {
    return executions.find((row) => row.id === executionId)?.label ?? "an execution no longer listed";
  }
</script>

<div class="flex flex-wrap items-center gap-2">
  <button type="button" class={buttonClass} style={buttonStyle} disabled={!controls.stop} onclick={() => onStop?.()}>
    Stop
  </button>
  <!--
    Resume names the frame work restarts from and what restarting implies, so the
    reader chooses both: taking the first resumable checkpoint would resume work
    from a frame they never picked, and a bare acknowledgement would ask them to
    accept effects nobody described. `docs/views/run-workspace.md` §Controls and
    view forms requires the selection and the explanation, and the statements are
    `RESUME_IMPLICATIONS` rather than prose here, so the explanation a reader
    confirms is the same text a check can assert on.
  -->
  <fieldset class="flex flex-wrap items-center gap-2 rounded border px-2 py-1" style="border-color: var(--color-border)">
    <legend class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Resume</legend>
    <label class="flex items-center gap-1">
      <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Resume from</span>
      <select
        class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
        bind:value={checkpointId}
        aria-label="Checkpoint to resume from"
        disabled={!controls.resume || offers.length === 0}
      >
        <option value="">Choose a checkpoint</option>
        {#each offers as checkpoint, index (checkpoint.id)}
          <!--
            The frame is named by position, not by its identifier: a reader
            choosing between `eed1f0c8` and `4a7b2e01` cannot tell which is later,
            and `docs/app-experience.md` keeps internal identifiers collapsed until
            expanded. The identifier stays the value; the label is the order.
          -->
          <option value={checkpoint.id}>Checkpoint {index + 1} of {offers.length}</option>
        {/each}
      </select>
    </label>
    <div class="flex flex-col gap-1">
      <ul
        class="list-disc ps-4 text-[length:var(--text-sm)]"
        style="color: var(--color-text-muted); max-inline-size: var(--measure-control)"
        aria-label="What resuming implies"
      >
        {#each RESUME_IMPLICATIONS as implication (implication)}
          <li>{implication}</li>
        {/each}
      </ul>
      <label class="flex items-center gap-1 text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        <input type="checkbox" bind:checked={acknowledged} disabled={!controls.resume} />
        I have read the implications above
      </label>
    </div>
    <button type="button" class={buttonClass} style={buttonStyle} disabled={!canResume} onclick={() => onResume?.(checkpointId)}>
      Resume
    </button>
  </fieldset>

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
    pending until the host reports what became of it, so the line reads the
    host's own word for the request rather than a local word for a stage: the
    answer may be an execution state (`stopping`) or the host's account of the
    action, and calling every one of them "accepted" would report a settled
    action as a waiting one. The list is a status line, so it is not keyed: the
    pair that identifies a row is the store's business, and a key here would
    either be half a pair or an object identity that changes whenever the answer
    does.
  -->
  {#if pending.length > 0}
    <span role="status" style="color: var(--color-text-muted)">
      Pending: {#each pending as entry, index}
        {#if index > 0}; {/if}{labelOfPending(entry.executionId)} {entry.answer}{#if !entry.answered} (sent, not answered){/if}
      {/each}
    </span>
  {/if}
</div>
