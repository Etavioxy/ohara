<script lang="ts">
  /**
   * The configuration panel.
   *
   * `docs/views/app-configuration.md` §Configuration file: configuration is one TOML
   * document, and the panel is a view over it rather than a second store. The panel
   * therefore edits text and shows what the host said about it; it does not parse,
   * reinterpret or merge values, because a second reading of the file is the thing
   * the contract forbids.
   *
   * Sections are regions of this one document, so switching one changes what is
   * shown and never which view is open.
   */
  import type { ConfigurationParseError, ConfigurationSectionId, GuideView } from "../../link/view-model.ts";
  import { CONFIGURATION_SECTIONS } from "../../link/view-model.ts";
  import UserGuide from "./UserGuide.svelte";
  import LocalStateControls from "./LocalStateControls.svelte";
  import ThemeImport from "./ThemeImport.svelte";
  import MarkdownEditor from "./MarkdownEditor.svelte";
  import type { DocumentSelection } from "../editor-state.ts";

  interface Props {
    /** The host this document belongs to, named throughout the panel. */
    hostId: string;
    section: ConfigurationSectionId;
    onSectionChange: (section: ConfigurationSectionId) => void;
    /**
     * The first-use path, when the caller has one to show here.
     *
     * The guide capability renders no page of its own, so the panel is one of the
     * places a caller may host it. It is inline rather than a separate destination
     * because a reader who has just installed O'Hara is already here to configure a
     * model, and the two are the same act for them.
     */
    guide?: GuideView;
    onGuideSkip?: (stepId: string) => void;
    onGuideAcknowledge?: () => void;
    /**
     * The three local clearing entries.
     *
     * `docs/views/app-configuration.md` §Client preferences keeps them beside the
     * device preferences and separate from any host-data operation, which is why they
     * appear here rather than in the document editor above.
     */
    historyScope?: { categories: { label: string; count: number }[] };
    layoutScope?: { categories: { label: string; count: number }[] };
    onClearHistory?: () => void;
    onClearDrafts?: () => void;
    onRestoreDefaultLayout?: () => void;
    draftsCleared?: number;
    /**
     * The user theme in effect, and the two actions that change it.
     *
     * `docs/app-design-system.md` §Themes makes a theme file importable data, and the
     * configuration panel is where the device preferences live; the import belongs here
     * rather than in a second preferences surface.
     */
    customTheme?: { themeId: string; name: string; tokens: Record<string, string> };
    onApplyTheme?: (theme: { themeId: string; name: string; tokens: Record<string, string> }) => void;
    onClearTheme?: () => void;
    state:
      | { kind: "loading" }
      | { kind: "unavailable"; reason: string }
      | {
          kind: "ready";
          document: { path: string; revision: string; text: string; parseErrors: ConfigurationParseError[] };
        };
    text: string;
    edited: boolean;
    baseRevision?: string;
    /** The verdict the last save produced, when it was not a success. */
    lastError?: { kind: "conflict" | "invalid" | "failed"; message: string };
    saving?: boolean;
    /**
     * The current file, shown against the draft after a conflict.
     *
     * `docs/views/app-configuration.md` §Raw file editing: "A stale revision returns a conflict and
     * keeps the edited text; the panel offers a diff between the edited text and the current file
     * rather than discarding either side." Undefined means there is no conflict to compare.
     */
    conflictBase?: string;
    onEdit: (text: string) => void;
    onRevert: () => void;
    onReload: () => void;
    onSave: () => void;
  }

  let {
    hostId, section, onSectionChange, state, text, edited, baseRevision, lastError, saving = false, conflictBase,
    guide, onGuideSkip, onGuideAcknowledge,
    historyScope, layoutScope, onClearHistory, onClearDrafts, onRestoreDefaultLayout, draftsCleared,
    customTheme, onApplyTheme, onClearTheme,
    onEdit, onRevert, onReload, onSave,
  }: Props = $props();

  const button = "rounded-md border px-2 py-1 text-[length:var(--text-sm)] disabled:opacity-50";
  /**
   * The caret the shared editor starts from.
   *
   * A constant rather than a rune: the component has a prop named `state`, so `$state(...)` here
   * resolves to a store subscription on that prop rather than the rune. The caret is not part of
   * the panel's model — the draft text is — so this reports a position and nothing depends on it.
   */
  const caret: DocumentSelection = { from: 0, to: 0 };
</script>

<section aria-label="Configuration" class="space-y-3">
  <header class="border-b pb-2" style="border-color: var(--color-border)">
    <h2 class="text-[length:var(--text-lg)] font-medium">Configuration</h2>
    <!--
      The host is named throughout editing: two attached hosts have separate files,
      and a panel that did not say which one it was about would let a reader save to
      the wrong one.
    -->
    <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">Host {hostId}</p>
  </header>

  {#if state.kind === "loading"}
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Reading the configuration from this host…
    </p>
  {:else if state.kind === "unavailable"}
    <!--
      Not an empty document: this host serves no configuration, or the read failed.
      Showing an empty editor would invite a save that would replace whatever is
      actually there.
    -->
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">
      This host's configuration is not readable here: {state.reason}
    </p>
  {:else}
    <div class="flex flex-wrap items-center gap-2">
      <nav aria-label="Configuration sections" class="flex flex-wrap gap-1">
        {#each CONFIGURATION_SECTIONS as candidate (candidate.id)}
          <button type="button" class={button}
            style="border-color: var(--color-border)"
            aria-current={candidate.id === section ? "true" : undefined}
            onclick={() => onSectionChange(candidate.id)}>{candidate.label}</button>
        {/each}
      </nav>
    </div>

    <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      <code>{state.document.path}</code>
      {#if baseRevision}· revision {baseRevision}{/if}
    </p>

    {#if state.document.parseErrors.length > 0}
      <!--
        A parse error is reported with its position, and the file is not saved until
        it parses. The list is not a summary count: the reader has to know which line.
      -->
      <div role="alert" class="rounded border p-2" style="border-color: var(--color-danger)">
        <p class="text-[length:var(--text-sm)]" style="color: var(--color-danger)">
          This configuration does not parse; nothing has been saved.
        </p>
        <ul class="mt-1 space-y-1 text-[length:var(--text-sm)]">
          {#each state.document.parseErrors as error, index (index)}
            <li>line {error.line}, column {error.column}: {error.message}</li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if lastError}
      <p role="alert" class="text-[length:var(--text-sm)]"
        style="color: {lastError.kind === "conflict" ? "var(--color-warning)" : "var(--color-danger)"}">
        {lastError.message}
      </p>
    {/if}

    <div class="block">
      <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
        {CONFIGURATION_SECTIONS.find((candidate) => candidate.id === section)?.label ?? "Configuration"} · raw file
      </span>
      <!--
        `docs/views/app-configuration.md` §Raw file editing: "The panel can open the configuration
        file as text in the shared editor. Raw editing is the same document, not an escape hatch to
        a different one." So this is the same CodeMirror surface the editor tabs use, not a
        `<textarea>`: input-method composition, undo and the comparison view come from one
        maintained implementation rather than a second text engine.
      -->
      <MarkdownEditor label="Configuration file" text={text} selection={caret}
        comparison={conflictBase === undefined ? undefined : { base: conflictBase, layout: "unified" }}
        {onEdit} />
    </div>

    {#if conflictBase !== undefined}
      <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">
        The file changed under this draft. The draft is kept and shown against the current file;
        neither side is discarded.
      </p>
    {/if}

    <div class="flex flex-wrap items-center gap-2">
      <button type="button" class={button} style="border-color: var(--color-border)"
        disabled={!edited || saving} onclick={onSave}>{saving ? "Saving…" : "Save"}</button>
      <button type="button" class={button} style="border-color: var(--color-border)"
        disabled={!edited} onclick={onRevert}>Discard draft</button>
      <button type="button" class={button} style="border-color: var(--color-border)"
        onclick={onReload}>Reload</button>
      {#if edited}
        <span class="text-[length:var(--text-sm)]" style="color: var(--color-warning)">Unsaved changes</span>
      {/if}
    </div>

    <p class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Provider credentials are references in this file. Entering, importing or validating a secret is not part of this panel.
    </p>
  {/if}

  {#if guide}
    <!--
      Inline, beside the document it is about. The same path can be hosted on a page
      or in a side region without changing what completes a step, because completion
      is read from the path's facts rather than from where it is drawn.
    -->
    <UserGuide {guide} heading="Getting started" onSkipStep={onGuideSkip} onAcknowledge={onGuideAcknowledge} />
  {/if}

  {#if section === "appearance"}
    <!--
      The appearance section carries the theme file, because a theme is a device-local client
      preference: importing one does not rewrite host configuration.
    -->
    <ThemeImport current={customTheme} onApply={onApplyTheme} onClear={onClearTheme} />
  {/if}

  {#if historyScope && layoutScope && onClearHistory && onClearDrafts && onRestoreDefaultLayout}
    <!--
      Beside the device preferences, and above the note that the document is the host's:
      these entries clear this device's state and touch no host record.
    -->
    <LocalStateControls
      {historyScope}
      {layoutScope}
      {onClearHistory}
      {onClearDrafts}
      {onRestoreDefaultLayout}
      {draftsCleared}
    />
  {/if}
</section>
