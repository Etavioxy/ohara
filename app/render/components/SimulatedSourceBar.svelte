<script lang="ts">
  /**
   * The simulated-source indicator and its development controls.
   *
   * This is not application chrome: it renders only when the host exposes a
   * development surface, and it says plainly that the data is designed. The
   * controls emit intents; they never call the host themselves, so the same
   * component works against a recorded state.
   */
  import type { SimulatedSource } from "../../link/view-model.ts";

  interface Props {
    simulated: SimulatedSource;
    onStep?: () => void;
    onRunUntil?: (gate: string) => void;
    onRelease?: (gate: string) => void;
    onReset?: () => void;
    onLoad?: (packId: string) => void;
    /** A command the host rejected, shown rather than swallowed. */
    error?: string;
  }

  let { simulated, onStep, onRunUntil, onRelease, onReset, onLoad, error }: Props = $props();

  // The gate list belongs to the loaded pack, so a selection that no longer
  // exists is replaced. The pack selection names what to load next and starts at
  // the pack that is actually loaded: defaulting to the first entry would show a
  // different pack than the one whose data is on screen.
  let gate: string = $state("");
  let packId: string = $state("");
  $effect(() => {
    if (!simulated.gates.includes(gate)) gate = simulated.gates[0] ?? "";
  });
  $effect(() => {
    if (packId === "") packId = simulated.scenarioId;
  });

  const buttonClass = "rounded border px-2 py-0.5 text-[length:var(--text-sm)]";
  const buttonStyle = "border-color: var(--color-border); color: var(--color-text)";
</script>

<section
  class="flex flex-wrap items-center gap-2 border-b px-4 py-1 text-[length:var(--text-sm)]"
  style="border-color: var(--color-border); background: var(--color-surface-raised); color: var(--color-text)"
  aria-label="Simulated source"
>
  <span
    class="rounded px-1.5 py-0.5 font-medium"
    style="background: var(--color-warning); color: var(--color-canvas)"
  >Simulated</span>
  <span style="color: var(--color-text-muted)">
    {simulated.scenarioId} · seed {simulated.seed} · step {simulated.position}
  </span>

  <!--
    A halt is shown where the controls are. An unsupported step stops the
    program, and without this the click would look like it did nothing.
  -->
  {#if simulated.blockedOn}
    <span role="status" style="color: var(--color-warning)">{simulated.blockedOn}</span>
  {/if}

  <!--
    What each claim came to. A claim that was never checked is not coverage, so
    a failing or unsupported verdict is shown rather than assumed to hold.
  -->
  {#if simulated.verdicts.some((verdict) => verdict.status !== "holds")}
    <span role="status" style="color: var(--color-warning)">
      {#each simulated.verdicts.filter((verdict) => verdict.status !== "holds") as verdict, index (verdict.feature)}
        {#if index > 0}, {/if}{verdict.feature}: {verdict.status}{#if verdict.detail} ({verdict.detail}){/if}
      {/each}
    </span>
  {/if}

  <!--
    A feature this build cannot establish is a visible gap. Reporting it here
    is what keeps an unimplemented capability from passing as covered.
  -->
  {#if simulated.unsupported.length > 0}
    <span role="status" style="color: var(--color-warning)">
      {simulated.unsupported.length} unsupported:
      {#each simulated.unsupported as entry, index (entry.feature)}
        {#if index > 0}, {/if}{entry.feature} (needs {entry.needs})
      {/each}
    </span>
  {/if}

  <button type="button" class={buttonClass} style={buttonStyle} onclick={() => onStep?.()}>Step</button>

  <label class="flex items-center gap-1">
    <span style="color: var(--color-text-muted)">to</span>
    <select
      class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
      bind:value={gate}
      aria-label="Barrier"
    >
      {#each simulated.gates as candidate (candidate)}
        <option value={candidate}>{candidate}</option>
      {/each}
    </select>
    <button type="button" class={buttonClass} style={buttonStyle} disabled={gate === ""} onclick={() => onRunUntil?.(gate)}>
      Run
    </button>
    <button type="button" class={buttonClass} style={buttonStyle} disabled={gate === ""} onclick={() => onRelease?.(gate)}>
      Release
    </button>
  </label>

  <label class="flex items-center gap-1">
    <select
      class="rounded border px-1 py-0.5 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
      bind:value={packId}
      aria-label="Scenario pack"
    >
      {#each simulated.packs as pack (pack.id)}
        <option value={pack.id}>{pack.title}</option>
      {/each}
    </select>
    <button type="button" class={buttonClass} style={buttonStyle} disabled={packId === ""} onclick={() => onLoad?.(packId)}>
      Load
    </button>
  </label>

  <button type="button" class={buttonClass} style={buttonStyle} onclick={() => onReset?.()}>Reset</button>

  {#if error}
    <span role="alert" style="color: var(--color-danger)">{error}</span>
  {/if}
</section>
