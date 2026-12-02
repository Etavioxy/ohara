# App Design System

> - **Document scope** — Defines visual tokens, themes, typography, density, keyboard conventions and accessibility for the application; page structure belongs to [app-workspace](app-workspace.md), and component behaviour to the document that owns each page.
> - **Tokens over literals** — A component that hardcodes a colour, size or duration is a defect.
> - **Two themes, one structure** — Light and dark differ in token values, never in layout or information.
> - **State is legible** — Connection, execution and selection states are distinguishable without colour alone.

Terminology follows [concepts.md §App Workspace](../concepts.md). The system is CSS-first: tokens are custom properties declared in `@theme`, and components consume them without a generated configuration file.

## Themes

A theme is a named set of token values, not a code path. The application ships presets and accepts user-defined ones through the same schema, so a custom theme is not a second mechanism.

```typescript
interface ThemeDefinition {
  themeId: string;
  name: string;
  version: number;
  appearance: "light" | "dark";
  tokens: Record<string, string>;
  extends?: string;
}
```

Selection is one of: `system`, a preset id, or a user theme id. `system` follows `prefers-color-scheme` and updates without a reload; it resolves to the light or dark preset of the same family rather than to a third palette.

Presets are `warm-paper` and `deep-charcoal`. Their token values are the reference palette:

| Token | `warm-paper` | `deep-charcoal` |
| --- | --- | --- |
| `--color-canvas` | `#faf7f2` | `#16181a` |
| `--color-surface` | `#ffffff` | `#1e2124` |
| `--color-surface-raised` | `#f3efe8` | `#262a2e` |
| `--color-border` | `#e2dbd0` | `#33383d` |
| `--color-border-strong` | `#807c74` | `#72767a` |
| `--color-text` | `#1f1d1a` | `#eceae6` |
| `--color-text-muted` | `#6b6459` | `#a3a09a` |
| `--color-accent` | `#2f6b4f` | `#6fbf95` |
| `--color-accent-contrast` | `#ffffff` | `#101312` |
| `--color-focus` | `#2f6b4f` | `#8fd6b0` |
| `--color-danger` | `#a33a2c` | `#e08a7c` |
| `--color-warning` | `#8a5a12` | `#e0b062` |
| `--color-success` | `#2f6b4f` | `#6fbf95` |
| `--color-mark` | `#efe3c0` | `#3a3a20` |

Accent is a restrained green used for selection, focus and primary action; it is not a status colour.

Mark is the background behind a matched run of text, read with `--color-text` on top of it. It marks where a row matched a query and carries no meaning beyond that, so it is not a status colour either; a component that tints a match with its own colour is a defect like any other local colour.

A user theme may override any token in the palette and may extend a preset, inheriting the tokens it does not name. It cannot introduce a token the system does not consume, because an unknown token would silently do nothing. A theme that fails the contrast requirements below is rejected with the failing pair named, not applied and then reported.

Theme definitions are data: they can be exported, imported and shared as a file. Importing a theme is not importing code — a definition carries token values only, and an imported theme that names an unknown token or fails validation is refused rather than partially applied. Theme selection and custom definitions are device-local client preferences; they do not rewrite host configuration.

## Status colours

Connection and execution are separate scales.

| Token | Meaning |
| --- | --- |
| `--color-connection-live` | Socket authenticated and caught up |
| `--color-connection-degraded` | Reconnecting or replaying |
| `--color-connection-offline` | No live socket |
| `--color-exec-running` | Execution advancing |
| `--color-exec-waiting` | Awaiting input or a recorded condition |
| `--color-exec-stopped` | Stopped by control |
| `--color-exec-failed` | Failed |
| `--color-exec-completed` | Reached a terminal success |

Every status is also carried by a text label and a shape or icon; colour alone never distinguishes two states. `deriveViewModel` publishes the three carriers per state — `stateToken`, `stateLabel`, `stateShape` — so a component renders what it is given rather than choosing a colour and a word of its own. States the table does not name (`ready`, `stopping`, `interrupted`) get a carrier too: they are states the store records, and a row that carried none would read as an unknown state with empty text. `limited` is not among them because it is an invocation outcome, not an execution state — an execution whose child stopped at a limit is still `waiting`, and the limit is reported where that child is shown.

## Typography

| Token | Value | Use |
| --- | --- | --- |
| `--font-ui` | system UI stack | Navigation, controls, labels |
| `--font-reading` | serif stack | Long-form prose: a recorded entry's body today, and the document and report surfaces when they read at length |
| `--font-mono` | monospace stack | Code, identifiers, diffs |
| `--text-sm` | `0.8125rem` / 1.45 | Dense metadata |
| `--text-base` | `0.9375rem` / 1.6 | Body |
| `--text-lg` | `1.125rem` / 1.5 | Section headings |
| `--text-xl` | `1.375rem` / 1.35 | View titles |
| `--measure-reading` | `68ch` | Maximum reading line length |

Reading width is a character measure, not a pixel width, so a wider window adds margin rather than longer lines.

Text size is a dimension independent of density. Density changes spacing and control size; text size changes type scale. They are set separately and neither overrides the other.

```typescript
interface TextScalePreference {
  baseRem: number;   // default 0.9375, clamped to the deployment bounds
  ratio: number;     // default 1, clamped to the deployment bounds
}
```

Body, code and interface labels scale by the same ratio, so relative hierarchy is preserved. The defaults are `0.9375rem` base and ratio `1`, matching `--text-base`; they are starting values a reader may change, not fixed limits. The bounds are deployment configuration, not fixed numbers here; a value outside them is clamped rather than accepted. Text size is a device-local preference: two devices attached to one host do not overwrite each other.

Enlarged text still wraps at the reading measure and produces no horizontal scrolling of prose; controls grow with the text and do not clip their labels. When system-level text scaling and the user's text size both apply, the larger effective size is rendered rather than the two being multiplied.

## Spacing, radius and elevation

| Token | Value |
| --- | --- |
| `--space-1` … `--space-8` | `0.25`, `0.5`, `0.75`, `1`, `1.5`, `2`, `3`, `4rem` |
| `--radius-sm` / `--radius-md` / `--radius-lg` | `0.25rem` / `0.5rem` / `0.75rem` |
| `--elevation-raised` | one border plus one soft shadow |
| `--elevation-overlay` | modal and popover layer |

Density is a multiplier, not a second scale: `comfortable` sets `--density: 1`, `compact` sets `--density: 0.85`, and each spacing step resolves as `calc(<base> * var(--density))`. The multiplication happens once, inside the step, so a component consumes `var(--space-n)` and never multiplies it again; a second multiplication would square the preference. Content never shrinks below the reading measure or the minimum target size.

Measures are the widths a region may take, named for the region rather than for a number:

| Token | Value | Use |
| --- | --- | --- |
| `--measure-rail` | `16rem` | Navigation and execution rail |
| `--measure-session` | `20rem` | Session surface beside the main display |
| `--measure-control` | `18rem` | The width a labelled control is measured at: a floor for the control itself, a ceiling for prose inside one |

The narrow composition is decided at one width, and the window's width is what decides it: below `64rem` the default composition's documents column folds away, and a wider window shows it again. The shell applies that width as a media query on the window, so a region narrow inside a wide window is not the case this rule describes. The number is named here once; a component states the condition.

Overlay bounds are not measures: they bound how much of the window a dialog may cover rather than how wide a region is. `--overlay-inline` (`72rem`) is the preferred width, `--overlay-inline-max` (`90vw`) the fraction it may not exceed, `--overlay-block-max` (`80vh`) the height cap and `--overlay-body-block-max` (`70vh`) the scrolling body's. The shell's own height is `--viewport-block` (`100vh`). A component that hardcodes a width, a height or a viewport fraction is a defect, with two exceptions that are not dimensions of a region: the one-pixel clip that hides content from sight while keeping it announced, and the document's own `min-height: 100%`.

## Motion

| Token | Value |
| --- | --- |
| `--motion-fast` | `120ms` |
| `--motion-base` | `180ms` |
| `--motion-ease` | `cubic-bezier(0.2, 0, 0, 1)` |

Under `prefers-reduced-motion: reduce`, transform and size transitions become `0ms`; opacity transitions may remain at or below `120ms`. Streaming text does not animate per token.

## Keyboard

| Shortcut | Action |
| --- | --- |
| `Mod+K` | Command palette |
| `Mod+T` | New tab in the focused region |
| `Mod+W` | Close the focused tab |
| `Mod+\` | Split the focused region to the right |
| `Mod+Shift+\` | Split the focused region downward |
| `Mod+]` / `Mod+[` | Focus next / previous region |
| `Mod+1` … `Mod+9` | Select tab by position |
| `Escape` | Close the topmost overlay, then clear selection |

Focus is always visible with `--color-focus` at a 2px outline and 2px offset. Tab order follows visual order within a region; a region is one tab stop with roving focus inside it. Every pointer action has a keyboard equivalent, and every shortcut is discoverable in the command palette.

## Accessibility

Contrast and target-size thresholds follow WCAG 2.2 levels AA and AAA where noted; the numbers below are those thresholds, not local choices.

- Body text meets 4.5:1 against its surface; large text and UI boundaries meet 3:1 (WCAG 1.4.3 AA).
- Interactive targets are at least 24 by 24 CSS pixels (WCAG 2.5.8 AA), and 44 by 44 in `comfortable` density (WCAG 2.5.5 AAA).
- Connection and execution changes are announced through a polite live region; streaming tokens are not.
- Focus is never trapped outside a modal, and a modal returns focus to its opener.
- Text scales to 200% without loss of content or horizontal scrolling of prose (WCAG 1.4.4 AA).

## Component interoperability

Every interactive component consumes the same state tokens and exposes the same states: `default`, `hover`, `active`, `focus-visible`, `selected`, `disabled`, `invalid`. A component that defines its own colour, radius or duration is a defect. Overlays, menus and dialogs share one layer scale, so stacking order is a token decision rather than a per-component `z-index`.

## Verification

Contrast is computed from the token pairs above rather than sampled from screenshots: `tests/unit/web/contrast.test.ts` reads the palette out of the stylesheet, converts each token to WCAG relative luminance and holds every named pair to the threshold below, in both palettes. Focus return from overlays, density and theme switching are checked below the browser; keyboard traversal has no check yet — a region is not one tab stop; reduced motion is a stylesheet rule asserted against the stylesheet, and because the browser lane pins the preference to `reduce` for stable screenshots it cannot observe the opposite. The browser lane that would demonstrate the first three is not written yet, so this section states the contract rather than a passing browser check — [verification](testing/verification.md) records where each is observed today.
