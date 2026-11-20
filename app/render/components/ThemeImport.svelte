<script lang="ts">
  /**
   * Importing and exporting a user theme.
   *
   * `docs/app-design-system.md` §Themes: "Theme definitions are data: they can be exported,
   * imported and shared as a file. Importing a theme is not importing code — a definition
   * carries token values only, and an imported theme that names an unknown token or fails
   * validation is refused rather than partially applied."
   *
   * So the import path is a text field for a JSON definition, and a refusal lists every failure
   * with its field: a theme is either applied whole or not at all, and the reader has to know
   * which token to change.
   */
  import { THEME_TOKENS, acceptTheme, themeDeclarations, type ThemeFailure, type ThemeToken } from "../../link/view-model.ts";

  interface Props {
    /** The theme currently applied, when the reader has one. */
    current?: { themeId: string; name: string; tokens: Record<string, string> };
    onApply?: (theme: { themeId: string; name: string; tokens: Record<string, string> }) => void;
    onClear?: () => void;
  }

  let { current, onApply, onClear }: Props = $props();

  /**
   * The built-in presets, as the stylesheet declares them.
   *
   * Held here rather than read from the document because the client is what validates the import,
   * and a preset read back out of computed style would already be subject to the theme being
   * replaced. The values are the ones `app/render/app.css` declares, and
   * `tests/unit/web/theme-definition.test.ts` measures this set.
   */
  const PRESETS: Record<string, Partial<Record<ThemeToken, string>>> = {
    "warm-paper": {
      "color-canvas": "#faf7f2", "color-surface": "#ffffff", "color-surface-raised": "#f3efe8",
      "color-border": "#e2dbd0", "color-border-strong": "#807c74", "color-text": "#1f1d1a",
      "color-text-muted": "#6b6459", "color-accent": "#2f6b4f", "color-accent-contrast": "#ffffff",
      "color-focus": "#2f6b4f", "color-danger": "#a33a2c", "color-warning": "#8a5a12",
      "color-success": "#2f6b4f",
    },
    "deep-charcoal": {
      "color-canvas": "#16181a", "color-surface": "#1e2124", "color-surface-raised": "#262a2e",
      "color-border": "#33383d", "color-border-strong": "#72767a", "color-text": "#eceae6",
      "color-text-muted": "#a3a09a", "color-accent": "#6fbf95", "color-accent-contrast": "#101312",
      "color-focus": "#8fd6b0", "color-danger": "#e08a7c", "color-warning": "#e0b062",
      "color-success": "#6fbf95",
    },
  };

  const button = "rounded-md border px-2 py-1 text-[length:var(--text-sm)]";
  let text = $state("");
  let failures: ThemeFailure[] = $state([]);
  let confirmed = $state<string>();

  /** Parses and validates the field, applying only a theme that passed both. */
  function importTheme(): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      // A file that is not JSON is a refusal with a position the reader can act on, not a crash
      // and not a silent no-op.
      failures = [{ field: "file", reason: error instanceof Error ? error.message : "This is not JSON." }];
      confirmed = undefined;
      return;
    }
    const result = acceptTheme(parsed, PRESETS);
    if (result.kind === "rejected") {
      // Every failure is listed: a reader fixing one token at a time should not re-import to
      // discover the next, and the contract requires the failing pair to be named.
      failures = result.failures;
      confirmed = undefined;
      return;
    }
    failures = [];
    confirmed = result.definition.name;
    onApply?.({
      themeId: result.definition.themeId,
      name: result.definition.name,
      tokens: themeDeclarations(result.tokens),
    });
  }

  /** The file form of the theme in effect, so it can be shared. */
  const exported = $derived(current === undefined ? "" : JSON.stringify({
    themeId: current.themeId,
    name: current.name,
    version: 1,
    appearance: "light" as const,
    // The applied tokens are already resolved, so an export needs no `extends`.
    tokens: Object.fromEntries(THEME_TOKENS.flatMap((token) => {
      const value = current.tokens[`--${token}`];
      return value === undefined ? [] : [[token, value]];
    })),
  }, null, 2));
</script>

<section aria-label="Theme" class="space-y-2">
  <h3 class="text-[length:var(--text-sm)] uppercase tracking-wide" style="color: var(--color-text-muted)">Theme file</h3>

  {#if current}
    <p class="text-[length:var(--text-sm)]">
      “{current.name}” is applied. <code>{current.themeId}</code>
    </p>
    <textarea readonly rows="10" aria-label="Exported theme"
      class="w-full rounded border px-2 py-1 font-[family-name:var(--font-mono)] text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
      value={exported}></textarea>
    {#if onClear}
      <button type="button" class={button} style="border-color: var(--color-border)" onclick={onClear}>Use a preset instead</button>
    {/if}
  {/if}

  <label class="block">
    <span class="text-[length:var(--text-sm)]" style="color: var(--color-text-muted)">
      Paste a theme definition to import it. A theme carries token values only.
    </span>
    <textarea rows="8" spellcheck="false" aria-label="Theme definition"
      class="w-full rounded border px-2 py-1 font-[family-name:var(--font-mono)] text-[length:var(--text-sm)]"
      style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text)"
      value={text} oninput={(event) => text = (event.currentTarget as HTMLTextAreaElement).value}></textarea>
  </label>

  <button type="button" class={button} style="border-color: var(--color-border)"
    disabled={text.trim().length === 0} onclick={importTheme}>Import theme</button>

  {#if confirmed}
    <p role="status" class="text-[length:var(--text-sm)]" style="color: var(--color-success)">
      Imported “{confirmed}” and applied it.
    </p>
  {/if}

  {#if failures.length > 0}
    <!--
      A refused theme is not partially applied: the list says which field failed so the reader
      knows what to change, and the previously applied theme stays in effect.
    -->
    <div role="alert" class="rounded border p-2" style="border-color: var(--color-danger)">
      <p class="text-[length:var(--text-sm)]" style="color: var(--color-danger)">
        This theme was not applied. Nothing from the file is in effect.
      </p>
      <ul class="mt-1 space-y-1 text-[length:var(--text-sm)]">
        {#each failures as failure, index (index)}
          <li><code>{failure.field}</code>: {failure.reason}</li>
        {/each}
      </ul>
    </div>
  {/if}
</section>
