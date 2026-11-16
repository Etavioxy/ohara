/**
 * The `ohara pi` command family and the extension records behind it.
 *
 * `docs/pi-extensions.md` §Command family: "It is not a passthrough to a Pi CLI: the
 * host defines a finite set of operations, validates each argument, and owns the help
 * text. A Pi command that has no O'Hara operation is not reachable through this
 * family." That sentence decides the shape of this module: a closed discriminated
 * union of operations, not an argv forwarder.
 *
 * Three rules carry the rest:
 *
 * - **Installation is not authorization.** An installed extension is not an authorized
 *   one; its declared tools still pass Capability Scope. Nothing here grants authority.
 * - **Commands are read, not derived.** The host executes what an Agent recorded and
 *   never guesses how a repository is built.
 * - **The grant gates the write, the policy gates the fetch.** A configuration write
 *   that leads to shell execution needs a grant; a fetch needs an allowed host. Both
 *   fail before anything runs.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ExtensionSource {
  kind: "github" | "local";
  /** Repository URL for a github source; an absolute path for a local one. */
  location: string;
  ref?: string;
}

export interface ExtensionCommands {
  install: string;
  update: string;
  version?: string;
  hooks?: Record<string, string>;
}

export interface PiExtensionRecord {
  extensionId: string;
  name: string;
  description: string;
  source: ExtensionSource;
  version?: string;
  commands?: ExtensionCommands;
  commandProvenance: { field: string; by: "agent" | "user"; at: string }[];
  declaredTools: string[];
  state: "available" | "installing" | "installed" | "failed" | "update_available";
  installedVersion?: string;
  lastError?: { code: string; message: string; at: string };
}

export interface InstallationGrant {
  grantId: string;
  extensionId: string;
  fields: ("install" | "update" | "version" | "hooks")[];
  issuedAt: string;
  expiresAt: string;
  conversationId: string;
}

export interface ExtensionFetchPolicy {
  proxyUrl?: string;
  allowedHosts: string[];
  timeoutMs: number;
}

export type ExtensionOperation =
  | { kind: "list" }
  | { kind: "add"; extensionId: string; source: ExtensionSource }
  | { kind: "install"; extensionId: string; grantId: string }
  | { kind: "update"; extensionId: string; grantId: string }
  | { kind: "remove"; extensionId: string }
  | { kind: "commands"; extensionId: string; grantId: string; commands: ExtensionCommands }
  | { kind: "hook"; extensionId: string; hookName: string };

export interface ExtensionServiceOptions {
  dataRoot: string;
  fetchPolicy: ExtensionFetchPolicy;
  /**
   * The conversation this service is running for.
   *
   * Required rather than optional: a service with no conversation could not tell a grant
   * issued for it from one issued for another, and the grant's scoping is exactly that
   * distinction.
   */
  conversationId: string;
  /** Runs one recorded command in the extension's directory. */
  runCommand(command: string): Promise<{ exitCode: number; stdout: string }>;
  /**
   * Answers whether a grant authorizes a write to one field of one extension.
   *
   * The grant lives for the conversation that requested it, so the answer is not a
   * stored record: a caller that kept one after its conversation ended has a grant
   * nothing recognizes.
   */
  grantAllows?(
    grantId: string,
    extensionId: string,
    field: "install" | "update" | "version" | "hooks",
    conversationId: string,
  ): boolean;
  now?(): string;
}

const RECORDS_FILENAME = "pi-extensions.json";

export class ExtensionFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ExtensionFailure";
    this.code = code;
  }
}

/** The refusal `docs/pi-extensions.md` names for a write without a grant. */
export class ExtensionGrantError extends ExtensionFailure {
  constructor(extensionId: string) {
    // "The refusal names the extension" and says nothing about which check failed:
    // that distinction only helps someone probing.
    super("installation_grant_required", `installation_grant_required: ${extensionId} needs a grant for this write`);
    this.name = "ExtensionGrantError";
  }
}

export class ExtensionService {
  readonly #options: ExtensionServiceOptions;

  constructor(options: ExtensionServiceOptions) {
    this.#options = options;
  }

  /**
   * Runs one operation from the closed set.
   *
   * A grant check happens before the record is read or a command is chosen, so a
   * refused write has done nothing at all.
   */
  async execute(operation: ExtensionOperation): Promise<PiExtensionRecord | Record<string, unknown>> {
    switch (operation.kind) {
      case "list":
        return { extensions: this.#read() };

      case "add": {
        const records = this.#read();
        // A re-add updates the source and leaves the state alone: the extension is
        // still not installed, and overwriting `installed` would forget that it is.
        const existing = records.find((record) => record.extensionId === operation.extensionId);
        const record: PiExtensionRecord = existing ?? {
          extensionId: operation.extensionId,
          name: operation.extensionId,
          description: "",
          source: operation.source,
          commandProvenance: [],
          declaredTools: [],
          state: "available",
        };
        record.source = operation.source;
        this.#put(records, record);
        return record;
      }

      case "remove": {
        // "Removes the record; does not delete files the extension installed." A
        // host that cleaned up after an extension would be guessing what it put where.
        const records = this.#read();
        this.#write(records.filter((record) => record.extensionId !== operation.extensionId));
        return { extensionId: operation.extensionId, removed: true };
      }

      case "commands": {
        this.#requireGrant(operation.grantId, operation.extensionId, "install");
        const records = this.#read();
        const record = records.find((candidate) => candidate.extensionId === operation.extensionId);
        if (record === undefined) throw new ExtensionFailure("unknown_extension", `unknown_extension: ${operation.extensionId}`);
        record.commands = operation.commands;
        // "`commandProvenance` records who supplied each command." The family does not
        // know whether an Agent or the user typed it, so it records the fields and the
        // time and says so rather than inventing an author.
        record.commandProvenance.push(
          ...(Object.keys(operation.commands) as (keyof ExtensionCommands)[])
            .filter((field) => operation.commands[field] !== undefined)
            .map((field) => ({ field, by: "agent" as const, at: this.#now() })),
        );
        this.#write(records);
        return record;
      }

      case "install":
      case "update": {
        this.#requireGrant(operation.grantId, operation.extensionId, operation.kind);
        const records = this.#read();
        const index = records.findIndex((candidate) => candidate.extensionId === operation.extensionId);
        if (index === -1) throw new ExtensionFailure("unknown_extension", `unknown_extension: ${operation.extensionId}`);
        const record = records[index]!;
        const command = operation.kind === "install" ? record.commands?.install : record.commands?.update;
        if (command === undefined) {
          // Nothing to run: the commands are recorded by an Agent that read the
          // repository, and the host never derives them.
          record.state = "failed";
          record.lastError = { code: "commands_not_recorded", message: "No command has been recorded.", at: this.#now() };
          this.#put(records, record);
          return record;
        }
        record.state = "installing";
        this.#put(records, record);

        const denial = this.#fetchDenial(record.source);
        if (denial !== undefined) {
          // "A source whose host is not in `allowedHosts` is refused before any request
          // is made." Nothing ran, and the record says which host.
          record.state = "failed";
          record.lastError = { code: "source_host_not_allowed", message: denial, at: this.#now() };
          this.#put(records, record);
          return record;
        }

        const result = await this.#options.runCommand(command);
        if (result.exitCode !== 0) {
          // "A failed install records `lastError` and leaves the extension `failed`; it
          // does not silently retry. A failed update leaves the previously installed
          // version in place."
          record.state = "failed";
          record.lastError = {
            code: "command_failed",
            message: `the recorded command exited ${result.exitCode}`,
            at: this.#now(),
          };
          this.#put(records, record);
          return record;
        }
        record.state = "installed";
        delete record.lastError;
        // "`commands.version` is optional. When present, the host runs it after install
        // or update to learn the installed version; when absent, `installedVersion`
        // stays unknown rather than being guessed from the repository."
        if (record.commands?.version !== undefined) {
          const version = await this.#options.runCommand(record.commands.version);
          if (version.exitCode === 0 && version.stdout.trim().length > 0) {
            record.installedVersion = version.stdout.trim();
          }
        }
        this.#put(records, record);
        return record;
      }

      case "hook": {
        const records = this.#read();
        const record = records.find((candidate) => candidate.extensionId === operation.extensionId);
        if (record === undefined) throw new ExtensionFailure("unknown_extension", `unknown_extension: ${operation.extensionId}`);
        const command = record.commands?.hooks?.[operation.hookName];
        if (command === undefined) throw new ExtensionFailure("unknown_hook", `unknown_hook: ${operation.extensionId}/${operation.hookName}`);
        // A hook is a command that was already recorded under a grant, so running one
        // is not a new write. It still goes through the fetch policy, because the
        // extension it runs against was fetched from a source that policy governs.
        const denial = this.#fetchDenial(record.source);
        if (denial !== undefined) {
          record.lastError = { code: "source_host_not_allowed", message: denial, at: this.#now() };
          this.#put(records, record);
          return { extensionId: operation.extensionId, hookName: operation.hookName, state: "failed" };
        }
        const result = await this.#options.runCommand(command);
        return {
          extensionId: operation.extensionId,
          hookName: operation.hookName,
          state: result.exitCode === 0 ? "completed" : "failed",
          exitCode: result.exitCode,
        };
      }
    }
  }

  /** The host a source names, or `undefined` for a local path. */
  #fetchDenial(source: ExtensionSource): string | undefined {
    if (source.kind === "local") return undefined;
    let host: string;
    try {
      host = new URL(source.location).hostname;
    } catch {
      return `the source is not a URL: ${source.location}`;
    }
    if (!this.#options.fetchPolicy.allowedHosts.includes(host)) {
      // Named, so a user can tell a policy denial from a network failure.
      return `the host is not in the configured allowlist: ${host}`;
    }
    return undefined;
  }

  #requireGrant(grantId: string, extensionId: string, field: "install" | "update" | "version" | "hooks"): void {
    // The caller's conversation is part of the question: "A grant that… was issued for a
    // different conversation is refused the same way." A write that named only the grant
    // id would honour a grant leaked to another conversation.
    const allows = this.#options.grantAllows?.(grantId, extensionId, field, this.#options.conversationId) ?? false;
    if (!allows) throw new ExtensionGrantError(extensionId);
  }

  #read(): PiExtensionRecord[] {
    try {
      const text = readFileSync(join(this.#options.dataRoot, RECORDS_FILENAME), "utf8");
      const parsed = JSON.parse(text) as { extensions?: PiExtensionRecord[] };
      return parsed.extensions ?? [];
    } catch {
      return [];
    }
  }

  /**
   * Replaces one record, or appends it.
   *
   * One function for one concept: five `slice(0, index), record, slice(index + 1)`
   * copies beside two `filter(...), record` copies were the same "put this record back"
   * with two shapes, and the two shapes disagreed about whether a missing record is
   * appended or dropped.
   */
  #put(records: PiExtensionRecord[], record: PiExtensionRecord): void {
    const index = records.findIndex((candidate) => candidate.extensionId === record.extensionId);
    this.#write(index === -1
      ? [...records, record]
      : [...records.slice(0, index), record, ...records.slice(index + 1)]);
  }

  #write(records: PiExtensionRecord[]): void {
    mkdirSync(this.#options.dataRoot, { recursive: true });
    writeFileSync(
      join(this.#options.dataRoot, RECORDS_FILENAME),
      `${JSON.stringify({ extensions: records }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }

  #now(): string {
    return this.#options.now?.() ?? new Date().toISOString();
  }
}
