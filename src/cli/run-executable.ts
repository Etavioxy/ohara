/**
 * The `ohara` executable.
 *
 * Each control subcommand maps to one control action and prints a single JSON
 * object on stdout. Exit codes are `0` for an accepted request or a successful
 * read, `2` for malformed arguments, `3` for an unavailable host, `4` for a
 * revision conflict and `5` for a rejected action. A rejected action still
 * prints its JSON body, so a caller distinguishes rejection from transport
 * failure by exit code rather than by parsing prose.
 */

import type { ExtensionOperation } from "../pi/extensions.js";
import { helpRequestOf, subcommandHelp, subcommandHelpFor } from "./subcommand-help.js";
import { profileRefFor } from "./configured-profile.js";

/**
 * Whether a verification report carries a failure.
 *
 * `docs/onboarding.md` §Verification: a failed profile is a rejected action, not an accepted one with a sad
 * field inside. A check of every profile is one answer per profile, so any failed row fails the run.
 */
function reportsFailed(report: Record<string, unknown>): boolean {
  const reports = Array.isArray(report["reports"]) ? report["reports"] : [report];
  return reports.some((candidate) => {
    const outcome = (candidate as { outcome?: unknown }).outcome;
    return outcome === "failed";
  });
}

export interface CliRequest {
  requestId: string;
  action: Record<string, unknown>;
  expectedRevision?: number;
}

/**
 * How much onboarding asks.
 *
 * `docs/onboarding.md` §Modes: "`manual` is an alias of `advanced`." The alias is
 * resolved to one value here rather than at each call site, because two names for
 * one mode are only harmless if they cannot diverge.
 */
export type OnboardingMode = "quickstart" | "manual" | "local";

export interface OnboardOptions {
  mode: OnboardingMode;
  nonInteractive: boolean;
  /**
   * Whether this run is talking to a person rather than to a caller.
   *
   * `docs/run-lifecycle.md` §Output mode: "Which of the two each run prints is decided by where stdout goes,
   * not by a flag." The decision is made where the stream is — in `main.ts`, which sees `process.stdout` —
   * and travels here as the answer, because this function receives no streams and a second guess about the
   * terminal would be a second answer.
   *
   * When set, the run has already printed its text and `stdout` stays empty: printing the object as well
   * would put a JSON document after a report written for a person to read.
   */
  interactiveOutput?: boolean;
  /** Present for a non-interactive run, which cannot prompt for them. */
  provider?: string;
  model?: string;
  /**
   * The profile this run names, which two branches read.
   *
   * `--verify-only` checks this profile instead of the selected one: see `docs/onboarding.md` §Verification
   * — "The flag exists because a failed verification leaves the profile written and unselected: the run
   * that repairs it must therefore be able to name what it is repairing."
   *
   * A non-interactive `add` writes it as the new section's id, which is the flag that answers the name the
   * interactive flow asks for when the composed one is already declared — §Non-interactive: "Every value
   * the interactive flow asks for has a flag."
   */
  profile?: string;
  /** Reads the credential from standard input, so it never appears in the process table. */
  credentialStdin?: boolean;
  /** Names an existing environment variable holding the credential. */
  credentialEnv?: string;
  acceptRisk?: boolean;
}

/**
 * What `ohara verify` asks for.
 *
 * `docs/onboarding.md` §What a verification costs gives the flags: naming no profile checks every profile
 * the document declares, and `live` is what sends the billable completion rather than resolving alone.
 */
export interface VerifyOptions {
  /** One profile to check; absent means every profile the document declares. */
  profile?: string;
  /** Whether to check every declared profile, which is the default when no name is given. */
  all: boolean;
  /** Whether to send the completion. Resolving alone spends nothing. */
  live: boolean;
  interactiveOutput?: boolean;
}

export interface CliDependencies {
  /**
   * Whether stdout is a terminal, as the caller that owns the stream sees it.
   *
   * `docs/run-lifecycle.md` §Output mode decides the two output forms by where stdout goes. This function is
   * handed no streams, so the answer travels to it: a second guess about the terminal here would be a second
   * answer, and the two would disagree on exactly the runs that matter — a pipe, a redirect, a test.
   */
  stdoutIsTerminal?: boolean;
  submit(request: CliRequest): Promise<Record<string, unknown>>;
  /**
   * Runs one operation of the `ohara pi` family.
   *
   * `docs/pi-extensions.md` §Command family: "the host defines a finite set of
   * operations, validates each argument, and owns the help text." The dependency takes
   * a parsed operation rather than an argv, so a Pi command with no O'Hara operation
   * has no way to reach the host at all.
   */
  extension(operation: ExtensionOperation): Promise<Record<string, unknown>>;
  /**
   * Runs the first-use path and verifies it.
   *
   * `docs/run-lifecycle.md` §Run Executable: "`onboard` does not submit a control
   * action: it writes configuration and verifies it."
   */
  onboard(options: OnboardOptions): Promise<Record<string, unknown>>;
  /**
   * Checks whether a declared profile works.
   *
   * `docs/run-lifecycle.md` §Run Executable: "It is not a control action and writes no run: it reads the
   * document, resolves one profile, and reports what resolving it found."
   */
  verify(options: VerifyOptions): Promise<Record<string, unknown>>;
  status(executionId: string): Promise<Record<string, unknown>>;
  serve(options: { port?: number }): Promise<Record<string, unknown>>;
  /** Exports a backup bundle to a local directory. */
  backup(destination: string): Promise<Record<string, unknown>>;
  /** Verifies a backup bundle's hashes into a new root the caller names. */
  restore(bundlePath: string, destination: string): Promise<Record<string, unknown>>;
  /** Searches the published Probe records. */
  probe(terms: string[]): Promise<Record<string, unknown>>;
  /** Reads or changes Memory, or lists a document's links. */
  memory(action: string, rest: string[]): Promise<Record<string, unknown>>;
  /** Moves an inactive payload into an archive bundle. */
  archive(reference: string): Promise<Record<string, unknown>>;
  tool(path: string, argv: string[]): Promise<{ exitCode: number; stdout: string }>;
  /** Starts the isolated development host and returns its enrollment URL. */
  scenario(options: { packId: string; seed: string; port?: number }): Promise<Record<string, unknown>>;
}

export interface CliResult {
  exitCode: number;
  stdout: string;
}

export const EXIT_CODES = {
  accepted: 0,
  malformed: 2,
  hostUnavailable: 3,
  revisionConflict: 4,
  rejected: 5,
} as const;

/**
 * The `ohara pi` operations, as the one declaration the parser and the help share.
 *
 * `docs/pi-extensions.md` §Command family gives the set and the grant column; §Help
 * text requires that "Help is generated from the same declarations the parser validates
 * against, so a documented argument and an accepted argument cannot drift apart."
 */
const PI_OPERATIONS = {
  list: { args: "", positional: 0, flags: [] as const, grant: false, summary: "Lists recorded extensions with state and installed version" },
  add: { args: "<extension-id> --source <location> [--ref <ref>]", positional: 1, flags: ["--source", "--ref"] as const, grant: false, summary: "Records a source; leaves the extension available" },
  install: { args: "<extension-id> --grant <grant-id>", positional: 1, flags: ["--grant"] as const, grant: true, summary: "Resolves the source through the fetch policy, then runs the recorded install command" },
  update: { args: "<extension-id> --grant <grant-id>", positional: 1, flags: ["--grant"] as const, grant: true, summary: "Same, for the recorded update command" },
  remove: { args: "<extension-id>", positional: 1, flags: [] as const, grant: false, summary: "Removes the record; does not delete files the extension installed" },
  commands: {
    args: "<extension-id> --grant <grant-id> --install <command> --update <command> [--version <command>]",
    positional: 1,
    flags: ["--grant", "--install", "--update", "--version"] as const,
    grant: true,
    summary: "Writes the command fields",
  },
  hook: { args: "<extension-id> run <hook-name>", positional: 3, flags: [] as const, grant: false, summary: "Runs one recorded hook in the extension directory" },
} as const;

const PI_HELP = [
  "ohara pi <operation> [arguments]",
  "",
  ...Object.entries(PI_OPERATIONS).map(
    ([name, operation]) => `  ${name.padEnd(9)} ${operation.args}${operation.grant ? "  (requires a grant)" : ""}`,
  ),
  "",
  "Each operation prints one JSON object and follows the executable's exit-code contract.",
].join("\n");

/** The per-operation help, naming only the fields that operation writes. */
const PI_OPERATION_HELP: Record<string, string> = Object.fromEntries(
  Object.entries(PI_OPERATIONS).map(([name, operation]) => [
    name,
    [
      `ohara pi ${name} ${operation.args}`,
      "",
      operation.summary,
      operation.grant ? "This operation requires a grant for the extension it names." : "This operation records nothing and runs nothing.",
    ].join("\n"),
  ]),
);

function fail(exitCode: number, code: string, message: string): CliResult {
  return { exitCode, stdout: JSON.stringify({ code, message }) };
}

function takeFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  return argv[index + 1];
}

function requestIdOf(argv: readonly string[]): string {
  return takeFlag(argv, "--request-id") ?? `cli-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function expectedRevisionOf(argv: readonly string[]): number | undefined {
  const raw = takeFlag(argv, "--expected-revision");
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : Number.NaN;
}

export async function runExecutable(argv: readonly string[], dependencies: CliDependencies): Promise<CliResult> {
  // Help is settled before anything else, for the whole argv: a caller who asked for help named no
  // work, so no dependency is reached and nothing is read or written. Checking it per subcommand
  // instead let `onboard --help` start an onboarding and `serve --help` start a host.
  const help = helpRequestOf(argv);
  if (help !== undefined) {
    return {
      exitCode: EXIT_CODES.accepted,
      stdout: help.kind === "surface" ? subcommandHelp() : subcommandHelpFor(help.name),
    };
  }

  const [subcommand, ...rest] = argv;
  if (subcommand === undefined) {
    return fail(EXIT_CODES.malformed, "malformed_arguments", "a subcommand is required");
  }

  const expectedRevision = expectedRevisionOf(rest);
  if (Number.isNaN(expectedRevision)) {
    return fail(EXIT_CODES.malformed, "malformed_arguments", "--expected-revision must be an integer");
  }

  try {
    switch (subcommand) {
      case "start": {
        const aboutMeRef = takeFlag(rest, "--about-me");
        const whitherRef = takeFlag(rest, "--whither");
        if (aboutMeRef === undefined || whitherRef === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "start needs --about-me and --whither");
        }
        // `docs/pi-integration.md` §Which profile a launch resolves: a launch names the profile it runs, and
        // there is no document-level selection to fall back on. The name reaches the host through the
        // variable the contract already gives it, so one mechanism serves the flag and a scripted host.
        const named = takeFlag(rest, "--profile");
        if (named !== undefined) process.env["OHARA_MODEL_PROFILE"] = profileRefFor(named);
        const prompt = takeFlag(rest, "--prompt");
        return await submitAndReport(dependencies, {
          requestId: requestIdOf(rest),
          action: { kind: "start", aboutMeRef, whitherRef, ...(prompt === undefined ? {} : { prompt }) },
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      }
      case "wake": {
        const executionId = rest[0];
        const prompt = takeFlag(rest, "--prompt");
        if (executionId === undefined || prompt === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "wake needs an execution ID and --prompt");
        }
        return await submitAndReport(dependencies, {
          requestId: requestIdOf(rest),
          action: { kind: "wake", executionId, prompt },
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      }
      case "stop": {
        const executionId = rest[0];
        if (executionId === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "stop needs an execution ID");
        }
        return await submitAndReport(dependencies, {
          requestId: requestIdOf(rest),
          action: { kind: "stop", executionId },
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      }
      case "resume": {
        const executionId = rest[0];
        const checkpointId = takeFlag(rest, "--checkpoint");
        if (executionId === undefined || checkpointId === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "resume needs an execution ID and --checkpoint");
        }
        return await submitAndReport(dependencies, {
          requestId: requestIdOf(rest),
          action: { kind: "resume", executionId, checkpointId },
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      }
      case "fork": {
        const executionId = rest[0];
        const checkpointId = takeFlag(rest, "--checkpoint");
        const question = takeFlag(rest, "--question");
        if (executionId === undefined || checkpointId === undefined || question === undefined) {
          return fail(
            EXIT_CODES.malformed,
            "malformed_arguments",
            "fork needs an execution ID, --checkpoint and --question",
          );
        }
        // `docs/run-lifecycle.md` §Fork: "The CLI can pass `--direction
        // retain_task|release_task`", and "`--checkpoint initial` resolves the source
        // Run's recorded initial checkpoint before action submission" — so `initial` is
        // an alias for that checkpoint, not an id the host would look up and fail.
        const rawDirection = takeFlag(rest, "--direction");
        if (rawDirection !== undefined && rawDirection !== "retain_task" && rawDirection !== "release_task") {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "--direction accepts retain_task or release_task");
        }
        return await submitAndReport(dependencies, {
          requestId: requestIdOf(rest),
          action: {
            kind: "fork",
            executionId,
            checkpointId,
            question,
            ...(rawDirection === undefined ? {} : { direction: rawDirection }),
          },
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      }
      case "status": {
        const executionId = rest[0];
        if (executionId === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "status needs an execution ID");
        }
        const row = await dependencies.status(executionId);
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(row) };
      }
      case "serve": {
        const port = takeFlag(rest, "--port");
        const published = await dependencies.serve(port === undefined ? {} : { port: Number(port) });
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(published) };
      }
      case "pi": {
        // `docs/pi-extensions.md` §Help text: "`ohara pi --help` lists the seven
        // operations above with their arguments and the grant requirement, and each
        // subcommand's help names the fields it writes." The text is built from the
        // same table the parser reads, so a documented argument and an accepted one
        // cannot drift.
        const [operation, ...args] = rest;
        if (operation === undefined || operation === "--help" || operation === "help") {
          return { exitCode: EXIT_CODES.accepted, stdout: PI_HELP };
        }
        if (args.includes("--help")) {
          const text = PI_OPERATION_HELP[operation];
          return text === undefined
            ? fail(EXIT_CODES.malformed, "malformed_arguments", `pi does not have the operation: ${operation}`)
            : { exitCode: EXIT_CODES.accepted, stdout: text };
        }
        // One walk validates flags and collects positionals: a flag's value is
        // not a positional, so a source URL after `--source` must not count
        // toward the operation's arity. The accepted flags are the operation's
        // own — the same declaration the help text is generated from — so a
        // flag another operation takes is refused here rather than accepted
        // and ignored.
        const acceptedFlags = new Set<string>(PI_OPERATIONS[operation as keyof typeof PI_OPERATIONS]?.flags ?? []);
        const positional: string[] = [];
        for (let index = 0; index < args.length; index += 1) {
          const argument = args[index]!;
          if (argument.startsWith("--")) {
            if (!acceptedFlags.has(argument)) {
              return fail(EXIT_CODES.malformed, "malformed_arguments", `pi does not accept ${argument}`);
            }
            index += 1;
            continue;
          }
          positional.push(argument);
        }
        // `docs/pi-extensions.md` §Command family: "the host defines a finite set
        // of operations, validates each argument". A positional nothing reads
        // would be accepted and ignored, so the user believes it had a meaning.
        // The arity comes from the same declaration the help text is generated
        // from, so a documented argument and an accepted one cannot drift.
        const positionalArity = PI_OPERATIONS[operation as keyof typeof PI_OPERATIONS]?.positional;
        if (positionalArity !== undefined && positional.length !== positionalArity) {
          return fail(
            EXIT_CODES.malformed,
            "malformed_arguments",
            `pi ${operation} takes ${positionalArity === 0 ? "no positional arguments" : `${positionalArity} positional argument${positionalArity === 1 ? "" : "s"}`}, received ${positional.length}`,
          );
        }
        const grantId = takeFlag(args, "--grant");
        const requiresGrant = PI_OPERATIONS[operation as keyof typeof PI_OPERATIONS]?.grant === true;
        if (requiresGrant && (grantId === undefined || grantId.length === 0)) {
          // Refused here rather than in the service: the refusal has to name the
          // extension, and the CLI is where the extension id is still an argument.
          return fail(
            EXIT_CODES.malformed,
            "installation_grant_required",
            `${positional[0] ?? "the extension"} needs a grant for this write`,
          );
        }
        switch (operation) {
          case "list": {
            return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(await dependencies.extension({ kind: "list" })) };
          }
          case "add": {
            const extensionId = positional[0];
            const source = takeFlag(args, "--source");
            if (extensionId === undefined || source === undefined) {
              return fail(EXIT_CODES.malformed, "malformed_arguments", "pi add needs <extension-id> and --source <location>");
            }
            const ref = takeFlag(args, "--ref");
            // The kind is what the location *is*, not what it looks like: a `file://`
            // URL is local, and a bare path is local too. Inferring "github" from the
            // presence of a scheme would record a local directory under a source that
            // claims to be a repository, and the fetch policy would then check a host
            // that is not there.
            const kind = source.startsWith("file://") || !/^[a-z][a-z0-9+.-]*:\/\//i.test(source)
              ? "local" as const
              : "github" as const;
            return {
              exitCode: EXIT_CODES.accepted,
              stdout: JSON.stringify(await dependencies.extension({
                kind: "add",
                extensionId,
                source: { kind, location: source, ...(ref === undefined ? {} : { ref }) },
              })),
            };
          }
          case "install":
          case "update": {
            const extensionId = positional[0];
            if (extensionId === undefined) {
              return fail(EXIT_CODES.malformed, "malformed_arguments", `pi ${operation} needs <extension-id>`);
            }
            return {
              exitCode: EXIT_CODES.accepted,
              stdout: JSON.stringify(await dependencies.extension({ kind: operation, extensionId, grantId: grantId! })),
            };
          }
          case "remove": {
            const extensionId = positional[0];
            if (extensionId === undefined) {
              return fail(EXIT_CODES.malformed, "malformed_arguments", "pi remove needs <extension-id>");
            }
            return {
              exitCode: EXIT_CODES.accepted,
              stdout: JSON.stringify(await dependencies.extension({ kind: "remove", extensionId })),
            };
          }
          case "commands": {
            const extensionId = positional[0];
            const install = takeFlag(args, "--install");
            const update = takeFlag(args, "--update");
            if (extensionId === undefined || install === undefined || update === undefined) {
              return fail(
                EXIT_CODES.malformed,
                "malformed_arguments",
                "pi commands needs <extension-id>, --install and --update",
              );
            }
            const version = takeFlag(args, "--version");
            return {
              exitCode: EXIT_CODES.accepted,
              stdout: JSON.stringify(await dependencies.extension({
                kind: "commands",
                extensionId,
                grantId: grantId!,
                commands: { install, update, ...(version === undefined ? {} : { version }) },
              })),
            };
          }
          case "hook": {
            const extensionId = positional[0];
            const hookName = positional[2];
            if (extensionId === undefined || positional[1] !== "run" || hookName === undefined) {
              return fail(EXIT_CODES.malformed, "malformed_arguments", "pi hook needs <extension-id> run <hook-name>");
            }
            return {
              exitCode: EXIT_CODES.accepted,
              stdout: JSON.stringify(await dependencies.extension({ kind: "hook", extensionId, hookName })),
            };
          }
          default:
            return fail(EXIT_CODES.malformed, "malformed_arguments", `pi does not have the operation: ${operation ?? ""}`);
        }
      }
      case "verify": {
        // `docs/onboarding.md` §What a verification costs: naming no profile checks every profile the
        // document declares, and `--live` is what spends — the caller's word for it rather than a default.
        const profile = takeFlag(rest, "--profile");
        const live = rest.includes("--live");
        const all = rest.includes("--all");
        if (all && profile !== undefined) {
          return fail(
            EXIT_CODES.malformed,
            "malformed_arguments",
            "--all checks every declared profile; --profile names one, so the two cannot be combined",
          );
        }
        const interactiveOutput = dependencies.stdoutIsTerminal === true;
        const report = await dependencies.verify({
          ...(profile === undefined ? {} : { profile }),
          all,
          live,
          ...(interactiveOutput ? { interactiveOutput: true } : {}),
        });
        // §Output mode: a person who asked "does this work" is a person, so the text goes to the terminal
        // and the object stays for a caller. A resolved profile that was asked to go live and could not is
        // a failure of the run, which is why the exit code follows the report rather than the command.
        return {
          exitCode: reportsFailed(report) ? EXIT_CODES.rejected : EXIT_CODES.accepted,
          stdout: interactiveOutput ? "" : JSON.stringify(report),
        };
      }
      case "onboard": {
        const rawMode = takeFlag(rest, "--mode") ?? "local";
        // "`manual` is an alias of `advanced`" and `local` is the default; anything
        // else is refused with the accepted values named, because a mode the
        // command does not know would silently take some other amount of asking.
        const mode = rawMode === "advanced" ? "manual" : rawMode;
        if (mode !== "quickstart" && mode !== "manual" && mode !== "local") {
          return fail(
            EXIT_CODES.malformed,
            "malformed_arguments",
            `--mode accepts quickstart, manual (alias advanced) or local, not ${rawMode}`,
          );
        }
        const nonInteractive = rest.includes("--non-interactive");
        const acceptRisk = rest.includes("--accept-risk");
        const provider = takeFlag(rest, "--provider");
        const model = takeFlag(rest, "--model");
        const credentialEnv = takeFlag(rest, "--credential-env");
        const credentialStdin = rest.includes("--credential-stdin");

        if (nonInteractive) {
          // "is required and is not implied by `--non-interactive`". Checked before
          // anything is written: a run that granted the capability and then
          // complained would already have done the thing the flag is about.
          if (!acceptRisk) {
            return fail(
              EXIT_CODES.malformed,
              "malformed_arguments",
              "--non-interactive requires --accept-risk: an agent with full system access is a real capability",
            );
          }
          // "A missing required flag fails with the flag named, rather than falling
          // back to a default the caller did not choose."
          for (const [flag, value] of [["--provider", provider], ["--model", model]] as const) {
            if (value === undefined) {
              return fail(EXIT_CODES.malformed, "malformed_arguments", `${flag} is required with --non-interactive`);
            }
          }
          if (!credentialStdin && credentialEnv === undefined) {
            return fail(
              EXIT_CODES.malformed,
              "malformed_arguments",
              "one of --credential-stdin or --credential-env is required with --non-interactive",
            );
          }
        }

        // §Output mode: "Which of the two each run prints is decided by where stdout goes, not by a flag."
        // The answer arrives from the caller that holds the stream. A flag here would be a third way to ask
        // the same question, and the one a script could set to make a person read JSON.
        //
        // `--verify-only` is not exempt: it prints the same report a full run does, and a person who ran
        // only the check is a person. Excluding it here made the one subcommand a reader uses to ask
        // "does this work" answer in the form reserved for a caller.
        const interactiveOutput = !nonInteractive && dependencies.stdoutIsTerminal === true;

        const outcome = await dependencies.onboard({
          mode,
          nonInteractive,
          ...(interactiveOutput ? { interactiveOutput: true } : {}),
          ...(provider === undefined ? {} : { provider }),
          ...(model === undefined ? {} : { model }),
          ...(credentialStdin ? { credentialStdin: true } : {}),
          ...(credentialEnv === undefined ? {} : { credentialEnv }),
          ...(acceptRisk ? { acceptRisk: true } : {}),
        });
        // "Reporting success without a successful completion would mean the user
        // discovers the problem on their first real run." A failed verification is a
        // rejected action, not an accepted one with a sad field inside.
        const exitCode = outcome["outcome"] === "failed" ? EXIT_CODES.rejected : EXIT_CODES.accepted;
        // §Output mode: a run whose stdout is a terminal has already printed its report, and the object is
        // what a redirected run prints instead. One of the two, never both: a person who read the report
        // would otherwise get a JSON line appended to it.
        if (interactiveOutput) return { exitCode, stdout: "" };
        return { exitCode, stdout: JSON.stringify(outcome) };
      }
      case "scenario": {
        const packId = takeFlag(rest, "--pack");
        const seed = takeFlag(rest, "--seed");
        if (packId === undefined || seed === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "scenario needs --pack <id> and --seed <value>");
        }
        const port = takeFlag(rest, "--port");
        const published = await dependencies.scenario({
          packId, seed, ...(port === undefined ? {} : { port: Number(port) }),
        });
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(published) };
      }
      case "backup": {
        const destination = takeFlag(rest, "--to");
        if (destination === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "backup needs --to <directory>");
        }
        const exported = await dependencies.backup(destination);
        // `docs/storage.md`: "Remote failure marks that export failed without blocking
        // execution or deleting the local bundle." The bundle survives, and the command has
        // to say so: a `remote_failed` result reported as exit `0` is an off-site copy that
        // failed and a scheduled backup nobody notices is broken. The body still carries
        // `bundlePath`, because the local copy is there to move by hand.
        const failed = (exported as { state?: unknown }).state === "remote_failed";
        return {
          exitCode: failed ? EXIT_CODES.rejected : EXIT_CODES.accepted,
          stdout: JSON.stringify(exported),
        };
      }
      case "restore": {
        // `docs/storage.md` §Storage Extension and backup: "Restore verifies all hashes
        // into a new private root… It does not merge histories or activate restored work
        // automatically." The service enforces both, and the command exists so a caller
        // can reach it: the restore was implemented and had no entry point, which made the
        // capability unreachable rather than merely undocumented.
        const bundle = takeFlag(rest, "--from");
        const destination = takeFlag(rest, "--to");
        if (bundle === undefined || destination === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "restore needs --from <bundle> --to <directory>");
        }
        const restored = await dependencies.restore(bundle, destination);
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(restored) };
      }
      case "probe": {
        const terms = rest.filter((argument) => !argument.startsWith("--"));
        if (terms.length === 0) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "probe needs at least one search term");
        }
        const page = await dependencies.probe(terms);
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(page) };
      }
      case "memory": {
        const action = rest[0];
        if (action === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "memory needs read, change or links");
        }
        const result = await dependencies.memory(action, rest.slice(1));
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(result) };
      }
      case "archive": {
        const reference = rest[0];
        if (reference === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "archive needs a reference");
        }
        const archived = await dependencies.archive(reference);
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(archived) };
      }
      case "tool": {
        const path = rest[0];
        if (path === undefined) {
          return fail(EXIT_CODES.malformed, "malformed_arguments", "tool needs a catalog path");
        }
        const result = await dependencies.tool(path, rest.slice(1));
        return { exitCode: result.exitCode, stdout: result.stdout };
      }
      default:
        return fail(EXIT_CODES.malformed, "malformed_arguments", `unknown subcommand: ${subcommand}`);
    }
  } catch (error) {
    // Every failure still prints one JSON object: a caller distinguishes
    // rejection from transport failure by exit code, never by parsing prose.
    const status = statusOfFailure(error);
    return fail(status.exitCode, status.code, status.message);
  }
}

/**
 * The status a failure is reported with, from the code it carries.
 *
 * `docs/tool-execution.md` §Invocation entry makes `_` and `ohara tool` "the same invocation", so the
 * two cannot answer with different statuses for the same refusal — which two copies of this table did:
 * a spawn failure carries no code, and one entry point called it a rejected action while the other
 * called it an unavailable host. Exported so the single-executable entry point reads this decision
 * instead of restating it.
 */
export function statusOfFailure(error: unknown): { exitCode: number; code: string; message: string } {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "host_unavailable":
      return { exitCode: EXIT_CODES.hostUnavailable, code: "host_unavailable", message };
    case "revision_conflict":
      return { exitCode: EXIT_CODES.revisionConflict, code: "revision_conflict", message };
    case "rejected_action":
      return { exitCode: EXIT_CODES.rejected, code: "rejected_action", message };
    case "request_payload_mismatch":
      return { exitCode: EXIT_CODES.rejected, code: "request_payload_mismatch", message };
    case "unreadable_input":
      return { exitCode: EXIT_CODES.rejected, code: "unreadable_input", message };
    case "unknown_execution":
      return { exitCode: EXIT_CODES.rejected, code: "unknown_execution", message };
    case "installation_grant_required":
      // A grant that does not authorize this write is a rejected action, not an
      // unavailable host: telling a caller to retry would tell them to run the same
      // refused command again.
      return { exitCode: EXIT_CODES.rejected, code: "installation_grant_required", message };
    case "malformed_arguments":
      // `docs/run-lifecycle.md` §Run Executable gives 2 to "malformed arguments", and a catalog path
      // this entry point refuses to parse is one.
      return { exitCode: EXIT_CODES.malformed, code: "malformed_arguments", message };
    case "unknown_extension":
    case "unknown_hook":
    case "provider_not_configured":
    case "model_unavailable":
    case "provider_declaration_unusable":
    case "configuration_invalid":
    case "unregistered_path":
    case "unreadable_catalog":
    case "unresolved_traits":
    case "state_changing_not_admitted":
    case "resource_class_not_granted":
    case "verification_unavailable":
      // A configuration this host cannot use is a rejected action, not an unavailable host: the bytes
      // are there and retrying re-reads them. `docs/views/app-configuration.md` §Configuration file
      // calls a name the catalog does not serve "an explicit startup failure" — reporting it as
      // "unavailable" would tell the caller to try again.
      return { exitCode: EXIT_CODES.rejected, code: code as string, message };
    default:
      // Every scenario rejection is a rejected command, not an unavailable host: reporting one as
      // `host_unavailable` would tell a caller to retry a command that will never succeed. The prefix
      // is the contract, so a code added later is classified without editing this switch.
      if (code !== undefined && code.startsWith("scenario_")) {
        return { exitCode: EXIT_CODES.rejected, code, message };
      }
      return { exitCode: EXIT_CODES.hostUnavailable, code: "unexpected_failure", message };
  }
}

async function submitAndReport(dependencies: CliDependencies, request: CliRequest): Promise<CliResult> {
  const outcome = await dependencies.submit(request);
  const accepted = outcome["accepted"] === true;
  return {
    exitCode: accepted ? EXIT_CODES.accepted : EXIT_CODES.rejected,
    stdout: JSON.stringify(outcome),
  };
}
