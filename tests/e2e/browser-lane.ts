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
   * Writes one screenshot and records what a later comparison would need.
   *
   * `docs/testing/agent-scenario-generator.md` requires a golden screenshot to
   * pin viewport, theme, font availability and logical time. Each is read from the
   * page at capture time, so the trace describes this picture rather than the
   * lane's defaults: the viewport, the theme the document set, and the font
   * families the document actually resolved — a font that failed to load shows up
   * as the family that was used instead.
   *
   * Logical time is recorded and reads `unpinned`, which is the truth: the shell
   * does not publish the scenario clock to the document, so nothing here can read
   * it. Recording the absence is what keeps the gap visible in the artifact
   * instead of only in a comment. The comparison against a baseline is also still
   * missing — these runs produce pictures and a trace, and nothing diffs them.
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
  colorScheme?: "light" | "dark";
}): Promise<BrowserLane> {
  const directory = join(artifactsRoot(), options.directory);
  await mkdir(directory, { recursive: true });
  const browser: Browser = await chromium.launch();
  const context: BrowserContext = await browser.newContext({
    viewport: options.viewport ?? { width: 1280, height: 800 },
    colorScheme: options.colorScheme ?? "light",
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
      // The four facts a baseline comparison needs. Reading them at capture time
      // is what makes the trace describe this picture rather than the lane's
      // defaults: a font that failed to load shows up here as the family the
      // document resolved.
      // Evaluated from strings rather than closures: this file compiles under the
      // repository's Node library, which has no DOM globals, and adding them here
      // to describe a function that runs in the browser would trade one mismatch
      // for another.
      const theme = await page.evaluate<string>('document.documentElement.dataset.theme ?? "system"');
      const fonts = await page.evaluate<{ ui: string; reading: string }>(`(() => {
        const style = getComputedStyle(document.documentElement);
        const read = (name) => style.getPropertyValue(name).trim();
        return { ui: read("--font-ui"), reading: read("--font-reading") };
      })()`);
      const logicalTime = await page.evaluate<string>('document.documentElement.dataset.logicalTime ?? "unpinned"');
      step += 1;
      trace.push({
        at: `step-${step}`,
        action: `capture ${name}`,
        observed: {
          screenshot: `${name}.png`,
          width: viewport?.width,
          height: viewport?.height,
          colorScheme: options.colorScheme ?? "light",
          theme,
          fonts,
          logicalTime,
        },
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
