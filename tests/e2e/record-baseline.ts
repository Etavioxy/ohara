/**
 * Records a golden baseline from a scenario run.
 *
 * `docs/testing/agent-scenario-generator.md` requires a golden screenshot, and a
 * baseline is an agreement a human makes once rather than something a check produces
 * when it fails. Running a check with `OHARA_RECORD_BASELINE=1` writes the captures it
 * took, so the first baseline and a deliberate update are the same deliberate act.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { artifactsRoot, baselinesRoot } from "./browser-lane.js";

/** Whether this run should record baselines instead of comparing against them. */
export function recordingBaselines(): boolean {
  return process.env["OHARA_RECORD_BASELINE"] === "1";
}

/** Copies a capture and its facts into the baseline directory. */
export async function recordBaseline(
  directory: string,
  name: string,
  facts: Record<string, unknown>,
): Promise<void> {
  const target = join(baselinesRoot(), directory);
  await mkdir(target, { recursive: true });
  const image = join(artifactsRoot(), directory, `${name}.png`);
  await copyFile(image, join(target, `${name}.png`));
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(target, `${name}.json`), JSON.stringify({ facts }, null, 2), "utf8");
}
