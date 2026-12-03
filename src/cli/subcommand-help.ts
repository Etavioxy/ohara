/**
 * The executable's own subcommand surface, as the one declaration the parser and the help share.
 *
 * [run-lifecycle](../../docs/run-lifecycle.md) §Run Executable lists the subcommands; the usage
 * line here is the same text, and the parser validates against the same entries. Help that was
 * written beside a parser drifts from it, which is what happened: `ohara pi` had help built from
 * its own table, while the other twelve subcommands answered `--help` as a malformed argument —
 * and two of them, `onboard` and `serve`, went ahead and did the work the user was asking about.
 *
 * Help is not an action. [run-lifecycle](../../docs/run-lifecycle.md) §Run Executable says every
 * subcommand prints one JSON object on stdout; help is the one thing a caller asks for without
 * naming work, so it prints text and exits accepted, the way `ohara pi --help` already did.
 */

/** One subcommand: its usage line and what it is for. */
export interface SubcommandUsage {
  /** The usage text after `ohara`, e.g. `start --about-me <ref> --whither <ref> [--prompt <text>]`. */
  usage: string;
  summary: string;
}

/**
 * Every subcommand the executable accepts.
 *
 * The order is the order help prints, grouped the way the work divides: what starts or steers an
 * execution, what the host itself does, what reads the archive, and what develops against it.
 */
export const SUBCOMMANDS = {
  start: {
    usage: "start --profile <id> --about-me <ref> --whither <ref> [--prompt <text>]",
    summary: "Starts a run from the two input documents and prints its control outcome",
  },
  verify: {
    usage: "verify [--profile <id>] [--all] [--live]",
    summary: "Checks whether a declared profile resolves, and optionally sends one completion",
  },
  wake: {
    usage: "wake <executionId> --prompt <text> [--expected-revision <n>]",
    summary: "Delivers another instruction to a run that is waiting",
  },
  stop: {
    usage: "stop <executionId> [--expected-revision <n>]",
    summary: "Stops a run; the recorded work up to that point survives",
  },
  resume: {
    usage: "resume <executionId> --checkpoint <checkpointId> [--expected-revision <n>]",
    summary: "Continues from a recorded checkpoint",
  },
  fork: {
    usage: "fork <executionId> --checkpoint <checkpointId> --question <text> [--direction retain_task|release_task]",
    summary: "Asks a question of a checkpoint without changing the original run",
  },
  status: {
    usage: "status <executionId>",
    summary: "Prints one execution's current row",
  },
  serve: {
    usage: "serve [--port <n>]",
    summary: "Starts the headless host in the foreground and prints its endpoint once ready",
  },
  onboard: {
    usage: "onboard [--non-interactive --accept-risk] [--mode <mode>]",
    summary: "Records a provider credential and verifies it",
  },
  tool: {
    usage: "tool <catalog-path> [args...]",
    summary: "Invokes one registered CLI through the toolset catalog",
  },
  backup: {
    usage: "backup --to <directory>",
    summary: "Exports a consistent bundle",
  },
  restore: {
    usage: "restore --from <bundle> --to <directory>",
    summary: "Verifies a bundle into a new private root",
  },
  archive: {
    usage: "archive <reference>",
    summary: "Moves an inactive payload into recoverable storage",
  },
  probe: {
    usage: "probe <term> [term...]",
    summary: "Searches the published records",
  },
  memory: {
    usage: "memory <read|change|links> [args...]",
    summary: "Reads or writes the Memory repository",
  },
  scenario: {
    usage: "scenario --pack <id> --seed <value> [--port <n>]",
    summary: "Starts an isolated development host against a scripted decision source",
  },
  pi: {
    usage: "pi <operation> [arguments]",
    summary: "Manages recorded extensions; `ohara pi --help` lists the operations",
  },
} as const satisfies Record<string, SubcommandUsage>;

export type SubcommandName = keyof typeof SUBCOMMANDS;

/** The name of the executable in help text, as [run-lifecycle](../../docs/run-lifecycle.md) writes it. */
const EXECUTABLE = "ohara";

/**
 * The whole surface, one subcommand per block.
 *
 * Printed for `ohara --help`, for `ohara` with no argument, and for a subcommand the parser does
 * not know — a caller who mistyped a name is asking the same question as one who asked for help,
 * so naming what exists is the answer both need.
 *
 * The usage line sits above its summary rather than beside it: the longest usage here is wider
 * than a terminal, and a summary column pushed to the width of the longest line is unreadable in
 * every other row.
 */
export function subcommandHelp(): string {
  return [
    `${EXECUTABLE} <subcommand> [arguments]`,
    "",
    ...Object.values(SUBCOMMANDS).map((entry) => `  ${entry.usage}\n      ${entry.summary}`),
    "",
    "Every subcommand prints one JSON object on stdout. `--help` prints this text instead and",
    "runs nothing; `ohara <subcommand> --help` prints that subcommand's own line.",
  ].join("\n");
}

/**
 * One subcommand's help: the usage line, what it does, and the fact that help runs nothing.
 *
 * Nothing here restates the arguments a parser accepts. The usage line is the same string the
 * parser's table carries, so a flag this text names is a flag that is read.
 */
export function subcommandHelpFor(name: SubcommandName): string {
  const entry = SUBCOMMANDS[name];
  return [`${EXECUTABLE} ${entry.usage}`, "", entry.summary, "", "Prints one JSON object on stdout."].join("\n");
}

/** Whether a subcommand name is one the executable accepts. */
export function isSubcommandName(name: string): name is SubcommandName {
  return Object.hasOwn(SUBCOMMANDS, name);
}

/**
 * Whether the caller asked for help rather than for work.
 *
 * Both spellings are accepted, and the check is on the whole argv: `ohara --help`, `ohara help`
 * and `ohara <subcommand> --help` are all questions about the surface, and a question must not
 * read or write anything. Checking per-subcommand would have let `onboard --help` start an
 * onboarding and `serve --help` start a host.
 */
export function helpRequestOf(argv: readonly string[]): { kind: "surface" } | { kind: "subcommand"; name: SubcommandName } | undefined {
  const [first, ...rest] = argv;
  if (first === undefined) return { kind: "surface" };
  if (first === "--help" || first === "-h") return { kind: "surface" };
  // `ohara help <subcommand>` asks the same question as `ohara <subcommand> --help`. The verb is
  // read before the name, so a subcommand that arrives second is still a help request rather than
  // a name the parser has to recognise as work.
  if (first === "help") {
    const named = rest[0];
    if (named !== undefined && isSubcommandName(named) && named !== "pi") {
      return { kind: "subcommand", name: named };
    }
    return { kind: "surface" };
  }
  if (!isSubcommandName(first)) return undefined;
  // `pi` is a family of its own with a help level below it — `ohara pi install --help` names the
  // fields that operation writes — so its branch answers help and the surface answers only
  // `ohara --help` and `ohara pi --help`. Claiming it here would print the family's one-line usage
  // for an operation's question.
  if (first === "pi") return undefined;
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "subcommand", name: first };
  return undefined;
}
