/**
 * The browser lane for a scenario host.
 *
 * `docs/testing/verification.md` puts application experience in the browser, over
 * the normal host, data link and renderer; `docs/testing/agent-scenario-generator.md`
 * requires each run to yield recorded screenshots and an action trace rather than
 * a claim of approval. This module is that lane: it opens the built application
 * against an in-process scenario host and records what the browser actually
 * showed.
 *
 * What is substituted is the model's decisions, which the scenario host already
 * replaces. The transport, the projection, the storage and the renderer are the
 * real ones, so a screenshot is evidence about the program a reader runs.
 */

import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The built application a browser opens.
 *
 * The scenario host serves whatever directory it is given; without one it answers
 * the enrollment URL with `not_found`, which looks like a broken application
 * rather than a missing build. The lane therefore states the built assets
 * explicitly, and a run without them fails at the same place a reader would.
 */
export function builtAssets(): string {
  return join(repositoryRoot, "app", "dist");
}

/** Where a run's artifacts go: one directory per run, never shared. */
export function artifactsRoot(): string {
  return join(repositoryRoot, "tests", "e2e", ".artifacts");
}

/**
 * One recorded action.
 *
 * The trace is the ordered list of what was done and what became readable, which
 * is what makes a screenshot interpretable: a picture without the actions that
 * produced it cannot be replayed or checked.
 */
export interface TraceEntry {
  at: string;
  /** What the lane did, in words a reader can follow. */
  action: string;
  /** What it read afterwards. */
  observed: Record<string, unknown>;
}

export interface BrowserLane {
  page: Page;
  /** Records one step and returns what the caller observed. */
  record(action: string, observed: Record<string, unknown>): void;
  /**
   * Resizes the window, so a responsive rule is observed rather than assumed.
   *
   * The narrow composition is a rule about the window's width, so a lane that
   * never changes the width cannot see it. The caller states the width the
   * contract's breakpoint is on either side of, and reads the result itself.
   *
   * This resolves when the browser has applied the size. It does not wait for the
   * layout the new width produces: what counts as the settled composition is the
   * caller's to name, and it names it by waiting for the elements the rule moves.
   */
  resize(viewport: { width: number; height: number }): Promise<void>;
  /**
   * Writes one screenshot and records its viewport in the trace.
   *
   * `docs/testing/agent-scenario-generator.md` requires a golden screenshot to
   * pin viewport, theme, font availability and logical time. Of those, the trace
   * records the viewport and the picture carries the theme and the fonts as
   * rendered; logical time is not yet pinned, which the plan records as a gap.
   */
  capture(name: string): Promise<string>;
  /** Writes the accumulated trace beside the screenshots. */
  flush(): Promise<string>;
  close(): Promise<void>;
}

/**
 * Opens the application in a browser with a recorded viewport.
 *
 * The viewport and colour scheme are pinned because a screenshot that varies
 * with the machine that produced it cannot be compared to itself, and
 * `reducedMotion` is pinned to `reduce` so the recorded frames contain no
 * in-flight transition.
 */
export async function openBrowserLane(options: {
  url: string;
  directory: string;
  viewport?: { width: number; height: number };
}): Promise<BrowserLane> {
  const directory = join(artifactsRoot(), options.directory);
  await mkdir(directory, { recursive: true });
  const browser: Browser = await chromium.launch();
  const context: BrowserContext = await browser.newContext({
    viewport: options.viewport ?? { width: 1280, height: 800 },
    colorScheme: "light",
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const trace: TraceEntry[] = [];
  let step = 0;

  await page.goto(options.url);

  return {
    page,
    record(action, observed) {
      step += 1;
      trace.push({ at: `step-${step}`, action, observed });
    },
    async resize(viewport) {
      // The viewport is set on the page rather than on the context so the same
      // page keeps its projection, selection and scroll while the width changes;
      // a fresh context would reattach and the comparison would be against a
      // different run of the application.
      await page.setViewportSize(viewport);
    },
    async capture(name) {
      const path = join(directory, `${name}.png`);
      await page.screenshot({ path, animations: "disabled", caret: "hide" });
      const viewport = page.viewportSize();
      step += 1;
      trace.push({
        at: `step-${step}`,
        action: `capture ${name}`,
        observed: { screenshot: `${name}.png`, width: viewport?.width, height: viewport?.height },
      });
      return path;
    },
    async flush() {
      const path = join(directory, "trace.json");
      await writeFile(path, JSON.stringify({ url: options.url, entries: trace }, null, 2), "utf8");
      return path;
    },
    async close() {
      await context.close();
      await browser.close();
    },
  };
}
