<script lang="ts">
  /**
   * The run workspace.
   *
   * A session surface and a main display are peers, not a header and a body. The
   * trajectory is not part of this composition: it opens as a modal over the
   * workspace, so inspecting structure never replaces what the user was reading.
   */
  import type { WorkspaceViewModel } from "../../link/view-model.ts";
  import { closedOnItsOwn, dialogFocusReturn, syncModal } from "../dialog-focus.ts";
  import { focusReturnTarget } from "../focus-target.ts";
  import TrajectoryList from "./TrajectoryList.svelte";
  import TrajectoryTimeline from "./TrajectoryTimeline.svelte";
  import ControlBar from "./ControlBar.svelte";
  import ExecutionList from "./ExecutionList.svelte";
  import RunInputComposer from "./RunInputComposer.svelte";
  import UsageMeter from "./UsageMeter.svelte";

  interface Props {
    session: WorkspaceViewModel["session"];
    mainDisplay: WorkspaceViewModel["mainDisplay"];
    /** The selected execution's state, so the display does not claim progress. */
    executionState: WorkspaceViewModel["executions"][number]["state"];
    /** Why the execution ended, when it recorded one. */
    stopReason?: string;
    trajectoryAvailable: boolean;
    /** The trajectory rows, read only when the modal is open. */
    trajectory: () => WorkspaceViewModel["trajectory"];
    timeline?: WorkspaceViewModel["timeline"];
    /**
     * The controls for this tab's target.
     *
     * They belong to the Run view rather than to the shell: `docs/app-experience`
     * §Tiled workspace says opening a Run displays the complete run workspace in
     * its tab, not a fixed execution panel in the shell. A footer shared by every
     * tab would submit against whichever execution the shell last held.
     */
    controls: WorkspaceViewModel["controls"];
    /** What a follow-up would do now, and why it is unavailable when it is. */
    input: WorkspaceViewModel["input"];
    /** What the run consumed, as far as this client read it. */
    usage: WorkspaceViewModel["usage"];
    onSendFollowUp?: (prompt: string) => void;
    /** True while the last follow-up has no answer yet. */
    followUpPending?: boolean;
    resumeChoices: WorkspaceViewModel["resumeChoices"];
    executions: WorkspaceViewModel["executions"];
    checkpoints: WorkspaceViewModel["checkpoints"];
    pending: WorkspaceViewModel["pending"];
    onSelectExecution?: (executionId: string) => void;
    onStop?: () => void;
    onResume?: (checkpointId: string) => void;
    onFork?: (question: string) => void;
    onOpenTrajectory?: () => void;
    onCloseTrajectory?: () => void;
    /**
     * Opens the produced report as its own tab.
     *
     * `app/spec.md` §Workspace: "Use shared inspectable content for dialogs and views so Open in
     * Tab preserves context without duplicate implementations." The run page is where a reader
     * first meets the report, so the transfer starts here rather than requiring them to open a
     * presentation page first.
     *
     * The revision is passed when the display carries one. A published payload reference does not
     * name a revision, so most transfers carry only the reference; the tab then reads whatever the
     * host serves for it rather than pinning a revision that was never stated.
     */
    onOpenReport?: (recordRef: string, revision?: string) => void;
    trajectoryOpen?: boolean;
  }

  let {
    session, mainDisplay, executionState, stopReason, trajectoryAvailable, trajectory, timeline,
    controls, input, usage, resumeChoices, executions, checkpoints, pending, onSelectExecution, onStop, onResume, onFork,
    onSendFollowUp, followUpPending, onOpenTrajectory, onCloseTrajectory, trajectoryOpen = false,
    onOpenReport,
  }: Props = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  /** The session list's scroll container, so streaming does not move the reader. */
  let sessionScroller: HTMLElement | undefined = $state();

  /**
   * Whether the reader is at the newest output.
   *
   * Starts true because a fresh view is showing the latest turn. Once the reader
   * scrolls away it becomes false and stays false until they say otherwise: inferring
   * it back from position would scroll the view under them the moment a new row grew
   * it, which is exactly the jump the contract forbids.
   */
  let followingLive = $state(true);

  /** How far from the end still counts as reading the newest output. */
  const LIVE_THRESHOLD_PX = 24;

  function trackReadingPosition(): void {
    if (sessionScroller === undefined) return;
    const distance = sessionScroller.scrollHeight - sessionScroller.scrollTop - sessionScroller.clientHeight;
    followingLive = distance <= LIVE_THRESHOLD_PX;
  }

  /**
   * Returns the reader to the newest output, once and on request.
   *
   * The scroll happens here rather than in an effect on `session`: an effect would
   * run on every streaming row and win back the position the reader had just chosen.
   */
  function returnToLive(): void {
    if (sessionScroller !== undefined) sessionScroller.scrollTop = sessionScroller.scrollHeight;
    followingLive = true;
  }
  /**
   * The focus return the modal owes the control that opened it.
   *
   * The rule is shared rather than written per dialog: `showModal` moves focus
   * into the dialog and the platform's `close` leaves it on the document body, so
   * every modal in this shell has to remember its opener and give focus back.
   */
  const focus = dialogFocusReturn();

  $effect(() => {
    syncModal(focus, dialog, { open: trajectoryOpen, hadFocus: focusReturnTarget() });
  });

  /**
   * Keeps a reader who is already at the newest output there.
   *
   * The turn count is what the effect reads, so it runs when a row arrives — and only
   * scrolls when `followingLive` says the reader has not moved away. That is the
   * whole rule: appending follows, reading does not.
   */
  $effect(() => {
    session.length;
    if (!followingLive || sessionScroller === undefined) return;
    sessionScroller.scrollTop = sessionScroller.scrollHeight;
  });

  /**
   * Handles the dialog's own close event.
   *
   * The dialog closes itself on Escape as well as on the Close button, so the
   * shell has to be told either way; the focus return belongs to both paths too.
   */
  function handleClose(): void {
    // A `close` event queued by an earlier `close()` can arrive after a later `showModal()` has
    // reopened this dialog; that one is not the reader closing it.
    if (!closedOnItsOwn(dialog)) return;
    focus.restore();
    onCloseTrajectory?.();
  }
</script>

<div class="flex min-h-0 flex-1 gap-2">
  <section class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
    <div
      class="flex items-center justify-between rounded-md border px-3 py-2"
      style="border-color: var(--color-border); background: var(--color-surface)"
    >
      <h2 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
        Main display
      </h2>
      <button
        type="button"
        class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
        style="border-color: var(--color-border); color: var(--color-text)"
        disabled={!trajectoryAvailable}
        onclick={() => onOpenTrajectory?.()}
      >
        Trajectory
      </button>
    </div>
    <div
      class="min-h-0 flex-1 overflow-auto rounded-md border p-3"
      style="border-color: var(--color-border); background: var(--color-surface)"
    >
      {#if mainDisplay.kind === "empty"}
        <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          Nothing has been produced yet.
        </p>
      {:else if mainDisplay.kind === "report"}
        <!--
          The reference is a diagnostic, not the report. It is named and
          collapsed rather than printed as the body, which would show an
          internal identifier where the content belongs.
        -->
        <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          A report was published for this run.
        </p>
        <!--
          `app/spec.md` §Workspace: "Use shared inspectable content for dialogs and views so Open in
          Tab preserves context without duplicate implementations." The report arrives here as a
          reference, and this transfers it to its own tab rather than opening a second reading
          surface. The reference stays available as a diagnostic, folded away so an internal
          identifier does not sit where content belongs.

          The border is the ordinary one, not `--color-border-strong`: that token is what the shared
          `button:hover` rule paints, so using it at rest would leave this button looking hovered
          next to controls that are not. The transfer is secondary navigation, not the page's
          primary action, and the weaker border says so.

          The guard is not a dead condition: `MainDisplay.recordRef` is optional in the model, and a
          report without one would have nothing to transfer. Today the derived display always sets
          it, so the button shows whenever a report does.
        -->
        {#if onOpenReport && mainDisplay.recordRef}
          <button type="button" class="mt-1 rounded border px-3 py-1 text-[length:var(--text-sm)]"
            style="border-color: var(--color-border)"
            onclick={() => onOpenReport(mainDisplay.recordRef!, mainDisplay.revision)}>
            Open in Tab
          </button>
        {/if}
        <details class="mt-1">
          <summary class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
            Reference
          </summary>
          <code class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{mainDisplay.recordRef}</code>
        </details>
      {:else if executionState === "failed" || executionState === "stopped" || executionState === "interrupted"}
        {#if stopReason}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-danger)">{stopReason}</p>
        {:else}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
            The execution ended without recording a reason.
          </p>
        {/if}
      {:else if executionState === "waiting"}
        <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          The execution is waiting; progress appears here as it is recorded.
        </p>
      {:else}
        <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
          The execution is working; progress appears here as it is recorded.
        </p>
      {/if}
    </div>
  </section>

  <section
    class="flex min-h-0 shrink-0 flex-col rounded-md border"
    style="inline-size: var(--measure-session); border-color: var(--color-border); background: var(--color-surface)"
    aria-label="Session"
  >
    <h2
      class="border-b px-3 py-2 text-[length:var(--text-sm)] uppercase tracking-wide"
      style="border-color: var(--color-border); color: var(--color-text-muted)"
    >
      Session
    </h2>
    <!--
      The execution tree belongs to the Run view, not to the shell's rail: a
      child execution is part of the run being read, and a rail shared by every
      tab would list one run's children beside another run's content.
    -->
    <div class="border-b p-2" style="border-color: var(--color-border)">
      <ExecutionList {executions} {checkpoints} {onSelectExecution} />
    </div>
    <!--
      Usage belongs to this tab, not to a window footer: the numbers describe the
      execution this tab is reading, and two tabs on different runs would otherwise
      share one total.
    -->
    <div class="border-b p-2" style="border-color: var(--color-border)">
      <UsageMeter meter={usage} />
    </div>
    <div class="min-h-0 flex-1 overflow-auto p-2" bind:this={sessionScroller} onscroll={trackReadingPosition}>
      <TrajectoryList rows={session} />
    </div>
    {#if !followingLive}
      <!--
        `docs/views/run-workspace.md` §Controls and view forms: "Scrolling upward
        preserves reading position during streaming; returning to live output is an
        explicit action." So nothing scrolls the view back on its own: the reader who
        scrolled up to read a turn stays where they were, and this is the one control
        that returns them.
      -->
      <div class="border-t px-2 py-1" style="border-color: var(--color-border)">
        <button type="button" class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
          style="border-color: var(--color-border); color: var(--color-text)"
          onclick={returnToLive}>Jump to latest</button>
      </div>
    {/if}
    <div class="border-t p-2" style="border-color: var(--color-border)">
      <!--
        Input sits above the controls: a follow-up is what a reader usually does, and
        the controls act on the same execution, so the thing that sends work and the
        things that end it read as one block rather than two panels.
      -->
      <RunInputComposer
        available={input.available}
        effect={input.effect}
        reason={input.reason}
        onSubmit={onSendFollowUp}
        sending={followUpPending ?? false}
      />
      <ControlBar {controls} {resumeChoices} {executions} {pending} {onStop} {onResume} {onFork} />
    </div>
  </section>
</div>

<dialog
  bind:this={dialog}
  class="rounded-md border p-0"
  style="border-color: var(--color-border); background: var(--color-canvas); color: var(--color-text); max-block-size: var(--overlay-block-max); inline-size: min(var(--overlay-inline-max), var(--overlay-inline)); z-index: var(--layer-dialog); box-shadow: var(--elevation-overlay)"
  onclose={handleClose}
  aria-label="Trajectory"
>
  <div class="flex items-center justify-between border-b px-3 py-2" style="border-color: var(--color-border)">
    <h2 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">
      Trajectory
    </h2>
    <button
      type="button"
      class="rounded border px-2 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); color: var(--color-text)"
      onclick={() => dialog?.close()}
    >
      Close
    </button>
  </div>
  <div class="overflow-auto p-3" style="max-block-size: var(--overlay-body-block-max)">
    {#if trajectoryOpen && timeline}
      <TrajectoryTimeline recorded={timeline} entries={trajectory()} />
    {/if}
  </div>
</dialog>
