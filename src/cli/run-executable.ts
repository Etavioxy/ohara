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

export interface CliRequest {
  requestId: string;
  action: Record<string, unknown>;
  expectedRevision?: number;
}

export interface CliDependencies {
  submit(request: CliRequest): Promise<Record<string, unknown>>;
  status(executionId: string): Promise<Record<string, unknown>>;
  serve(options: { port?: number }): Promise<Record<string, unknown>>;
  /** Exports a backup bundle to a local directory. */
  backup(destination: string): Promise<Record<string, unknown>>;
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
        return await submitAndReport(dependencies, {
          requestId: requestIdOf(rest),
          action: { kind: "fork", executionId, checkpointId, question },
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
        return { exitCode: EXIT_CODES.accepted, stdout: JSON.stringify(exported) };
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
      case "tool": {        const path = rest[0];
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
    const code = (error as { code?: string }).code;
    const message = error instanceof Error ? error.message : String(error);
    switch (code) {
      case "host_unavailable":
        return fail(EXIT_CODES.hostUnavailable, "host_unavailable", message);
      case "revision_conflict":
        return fail(EXIT_CODES.revisionConflict, "revision_conflict", message);
      case "rejected_action":
        return fail(EXIT_CODES.rejected, "rejected_action", message);
      case "request_payload_mismatch":
        return fail(EXIT_CODES.rejected, "request_payload_mismatch", message);
      case "unreadable_input":
        return fail(EXIT_CODES.rejected, "unreadable_input", message);
      case "unknown_execution":
        return fail(EXIT_CODES.rejected, "unknown_execution", message);
      // Every scenario rejection is a rejected command, not an unavailable
      // host: reporting one as `host_unavailable` would tell a caller to retry
      // a command that will never succeed.
      case "scenario_unknown_pack":
      case "scenario_unknown_feature":
      case "scenario_missing_feature":
      case "scenario_unreachable_action":
      case "scenario_unknown_gate":
      case "scenario_control_busy":
      case "scenario_step_limit":
        return fail(EXIT_CODES.rejected, code, message);
      default:
        return fail(EXIT_CODES.hostUnavailable, "unexpected_failure", message);
    }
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
