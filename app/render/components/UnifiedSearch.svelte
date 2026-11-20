<script lang="ts">
  /**
   * Unified search.
   *
   * `docs/views/global-search.md` §Page contract declares the filters a request carries — text,
   * kinds, tag keys with a mode, and a date range with its time zone — and the host accepts all of
   * them. This surface therefore offers them rather than text and one kind, so a reader can use
   * what the search engine already implements.
   */
  import type { SearchCriteria, SearchHit, SearchState } from "../../link/view-model.ts";

  interface Props {
    state?: SearchState;
    host: string;
    onSubmit: (criteria: SearchCriteria) => void;
    onMore: () => void;
    onOpen: (hit: SearchHit) => void;
  }
  let { state: results, host, onSubmit, onMore, onOpen }: Props = $props();

  const KINDS: readonly { id: SearchHit["kind"]; label: string }[] = [
    { id: "run", label: "Runs" }, { id: "fork", label: "Forks" }, { id: "probe", label: "Probes" },
    { id: "memory", label: "Memory" }, { id: "presentation", label: "Reports" }, { id: "toolset", label: "Toolsets" },
  ];

  let text = $state("");
  let kinds = $state<SearchHit["kind"][]>([]);
  let tags = $state("");
  let tagMode = $state<"all" | "any">("all");
  let from = $state("");
  let until = $state("");
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // The page restates what narrowed it, so a restored tab shows the filters its results came from
  // rather than an empty form above a filtered list.
  $effect(() => {
    text = results?.text ?? "";
    kinds = results?.kinds ?? (results?.kind === undefined ? [] : [results.kind]);
    tags = results?.tagKeys?.join(", ") ?? "";
    tagMode = results?.tagMode ?? "all";
    from = results?.date?.from ?? "";
    until = results?.date?.until ?? "";
  });

  /** The criteria the form currently describes. */
  function criteria(): SearchCriteria {
    const keys = tags.split(",").map((key) => key.trim()).filter((key) => key.length > 0);
    return {
      text,
      ...(kinds.length === 0 ? {} : { kinds }),
      ...(keys.length === 0 ? {} : { tagKeys: keys, tagMode }),
      // A half-filled range is not a range: sending one end would filter on an instant the reader
      // never chose, so it is omitted until both ends are there.
      ...(from === "" || until === "" ? {} : { date: { from, until, timeZone } }),
    };
  }

  const field = "rounded-md border px-2 py-1 text-[length:var(--text-sm)]";
  const fieldStyle = "border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)";
</script>

<section aria-label="Unified search" class="space-y-2">
  <h2 class="text-[length:var(--text-xl)] font-medium">Search</h2>
  <p style="color: var(--color-text-muted)">Host: {host}</p>

  <form class="flex flex-wrap items-end gap-2"
    onsubmit={(event) => { event.preventDefault(); onSubmit(criteria()); }}>
    <label class="flex min-w-0 flex-1 flex-col gap-1 text-[length:var(--text-sm)]">Search records
      <input type="search" bind:value={text} class={field} style={fieldStyle} />
    </label>
    <button type="submit" class="rounded-md border px-3 py-1 text-[length:var(--text-sm)]"
      style="border-color: var(--color-border-strong)">Search</button>
  </form>

  <fieldset class="flex flex-wrap items-center gap-2 text-[length:var(--text-sm)]" style="border-color: var(--color-border)">
    <legend style="color: var(--color-text-muted)">Object types</legend>
    {#each KINDS as option (option.id)}
      <label class="flex items-center gap-1">
        <input type="checkbox" checked={kinds.includes(option.id)}
          onchange={(event) => {
            kinds = (event.currentTarget as HTMLInputElement).checked
              ? [...kinds, option.id]
              : kinds.filter((kind) => kind !== option.id);
          }} />
        {option.label}
      </label>
    {/each}
    <span style="color: var(--color-text-muted)">{kinds.length === 0 ? "all" : `${kinds.length} selected`}</span>
  </fieldset>

  <div class="flex flex-wrap items-end gap-2 text-[length:var(--text-sm)]">
    <label class="flex min-w-0 flex-1 flex-col gap-1">Tags
      <!--
        Comma-separated keys rather than the Probe page's chip control: the host accepts tag keys
        but serves no candidate query, and a chip control without candidates would look like a
        completion list that finds nothing. This states the input form instead.
      -->
      <input type="text" bind:value={tags} placeholder="parser, rewrite" class={field} style={fieldStyle} />
    </label>
    <label class="flex flex-col gap-1">Tag mode
      <select bind:value={tagMode} class={field} style={fieldStyle}>
        <option value="all">all</option>
        <option value="any">any</option>
      </select>
    </label>
    <label class="flex flex-col gap-1">From
      <input type="date" bind:value={from} class={field} style={fieldStyle} />
    </label>
    <label class="flex flex-col gap-1">Until
      <input type="date" bind:value={until} class={field} style={fieldStyle} />
    </label>
  </div>
  <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
    Dates are read in {timeZone} and cover a half-open range, so the until day is not included.
  </p>

  {#if results?.status === "loading"}
    <p role="status">Searching…</p>
  {:else if results?.status === "error"}
    <p role="status">Search is unavailable on this host.</p>
  {:else if results?.status === "restart"}
    <p role="status">The search snapshot has changed. Search again to continue.</p>
  {:else if results?.page?.completeness === "partial"}
    <p role="status">Only part of the search has completed.</p>
  {:else if results?.status === "ready" && results.page?.hits.length === 0}
    <p role="status">No matching records.</p>
  {/if}

  {#if results?.page && results.status !== "restart" && results.status !== "error"}
    <ol class="space-y-2">
      {#each results.page.hits as hit (hit.recordRef + hit.revision)}
        <li class="border-b pb-2" style="border-color: var(--color-border)">
          <button type="button" class="text-start font-medium underline" onclick={() => onOpen(hit)}>{hit.title || hit.kind}</button>
          <!--
            `docs/views/global-search.md` §Lifecycle and navigation: results show object kind, host
            label, title, excerpt and date, and selecting one emits the intent with the exact
            revision and anchor. The revision is stated so a reader can see which one they are
            about to open.
          -->
          <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
            {hit.kind} · {host} · revision <bdi>{hit.revision}</bdi>{#if hit.anchor} · at {hit.anchor}{/if} · {hit.recordedAt}
          </p>
          <p class="break-words">{hit.excerpt}</p>
        </li>
      {/each}
    </ol>
    {#if results.page.nextCursor}
      <button type="button" class="rounded-md border px-3 py-1 text-[length:var(--text-sm)]"
        style="border-color: var(--color-border)"
        disabled={results.status !== "ready"} onclick={onMore}>Load more</button>
    {/if}
  {/if}
</section>
