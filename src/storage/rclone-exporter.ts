/**
 * Exports a backup bundle through rclone.
 *
 * The remote is a backup target, not an active execution peer. A failure marks
 * that export failed; it does not block local execution or delete the local
 * bundle. Credential configuration stays host-only.
 */

import { spawn } from "node:child_process";
import type { RemoteExport } from "./backup.js";

export class RcloneExporter implements RemoteExport {
  readonly command: string;
  readonly args: string[];
  readonly #remote: string;

  constructor(command: string, remote: string, extraArgs: readonly string[] = []) {
    this.command = command;
    this.#remote = remote;
    this.args = [...extraArgs, "copy"];
  }

  /** Runs the exporter against `bundlePath`; a non-zero exit is a failed export. */
  async run(bundlePath?: string): Promise<number> {
    const args = [...this.args, bundlePath ?? ".", this.#remote];
    return new Promise<number>((resolve) => {
      const child = spawn(this.command, args, { stdio: "ignore" });
      child.on("error", () => resolve(1));
      child.on("close", (code) => resolve(code ?? 1));
    });
  }
}
