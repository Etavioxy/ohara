<script lang="ts">
  /**
   * A declared guide path, rendered where its caller chose to put it.
   *
   * `docs/user-guide.md` §Guidance capability: "The capability renders no page of
   * its own. A caller decides where a path appears and which page hosts it; the same
   * path can be presented inline, in a side region or as a dedicated page without
   * changing its completion semantics."
   *
   * So this component receives the reviewed path and emits the two things a reader
   * can do to it — skip a step, or acknowledge one that completes by saying so — and
   * it decides nothing about completion: the view it is given already carries which
   * steps are complete and which one continues.
   */
  import type { GuideView } from "../../link/view-model.ts";

  interface Props {
    guide: GuideView;
    /** Matches the host's panel, so inline and page presentations agree. */
    heading?: string;
    onSkipStep?: (stepId: string) => void;
    onAcknowledge?: () => void;
  }
  let { guide, heading = "Getting started", onSkipStep, onAcknowledge }: Props = $props();

  const button = "rounded-md border px-2 py-1 text-[length:var(--text-sm)]";
</script>

<section aria-label={heading} class="space-y-2">
  <header class="flex items-baseline justify-between gap-2">
    <h3 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">{heading}</h3>
    <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      {#if guide.complete}Complete{:else}{guide.steps.filter((step) => step.complete).length} of {guide.steps.length}{/if}
    </span>
  </header>

  <ol class="space-y-2">
    {#each guide.steps as step (step.stepId)}
      <li class="rounded border p-2"
        style="border-color: {step.current ? "var(--color-focus)" : "var(--color-border)"}"
        aria-current={step.current ? "step" : undefined}>
        <p class="text-[length:var(--text-sm)] font-medium">
          {#if step.complete}<span aria-hidden="true">✓</span> {:else if step.skipped}<span aria-hidden="true">–</span> {:else}<span aria-hidden="true">○</span> {/if}
          {step.title}
          {#if step.optional}<span style="color: var(--color-text-muted)"> · optional</span>{/if}
        </p>
        <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">{step.body}</p>
        <!--
          A skipped step says it was skipped. It is not shown as done: the two are
          different facts about the step, and reporting one as the other is what the
          contract forbids.
        -->
        {#if step.skipped && !step.complete}
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">Skipped for now.</p>
        {/if}
        {#if step.current}
          <div class="mt-1 flex gap-2">
            {#if step.completion === "acknowledged"}
              <button type="button" class={button} style="border-color: var(--color-border)"
                onclick={() => onAcknowledge?.()}>I have read this</button>
            {/if}
            {#if onSkipStep}
              <button type="button" class={button} style="border-color: var(--color-border)"
                onclick={() => onSkipStep(step.stepId)}>Skip for now</button>
            {/if}
          </div>
        {/if}
      </li>
    {/each}
  </ol>
</section>
