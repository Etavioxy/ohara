/**
 * The first-run configuration file.
 *
 * `docs/views/app-configuration.md` §Configuration file: "Configuration is one TOML
 * document. The panel edits it; the host reads it. There is no second representation
 * that could disagree with the file." And: "The host writes it on first run, when
 * the data root has no configuration file. The defaults are compiled into the host
 * rather than read from a template shipped beside it."
 *
 * Compiled rather than shipped is the decision with a reason: a template beside the
 * binary is a file the user can replace, which would make "the default" something
 * the install can change without a code change. So the document below is the
 * default, in the host, and the file is a copy of it.
 *
 * An existing file is never read here and never rewritten. The first run only
 * decides whether there is something to write.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The name of the configuration document inside the data root.
 *
 * One constant, because the writer and every reader resolve it: a literal at each
 * call site is how the host ends up editing a file the panel does not open.
 */
export const CONFIGURATION_FILENAME = "config.toml";

/**
 * The compiled defaults.
 *
 * The sections are the ones the panel addresses, in the order the contract lists
 * them, so the file a user opens reads in the same order as the panel they open it
 * from. Values are the documented defaults: the port the executable prints, the
 * heartbeat the observation endpoint enforces, and a shortcut table matching
 * [app-design-system §Keyboard](docs/app-design-system.md).
 *
 * `trusted_client_origins` seeds the desktop shell's fixed application origin.
 * `docs/desktop-app.md` §Credentials on ordinary requests makes the shell's origin
 * one the host has to be told about, and the first run is the only moment a fresh
 * data root has: a seed without it opens the packaged window on an endpoint that
 * refuses every request, which reads as a broken host rather than as a missing
 * enrolment. Only that origin — an enrolment is a claim on the user's behalf, and
 * a second entry would be one they did not make.
 */
const DEFAULT_CONFIGURATION = `# O'Hara configuration.
#
# The panel edits this file and the host reads it; there is no second
# representation. Defaults are written here on first run and are never
# overwritten afterwards, so editing this file is safe.

[profiles.default]
provider = "anthropic"
model = "claude-sonnet-4-5"
credential_ref = "ohara://credential/anthropic"

[pi]
settings = { }

[limits]
max_depth = 4
max_invocations = 32
max_runnable_children = 4
goal_round_ceiling = 12

[connection]
port = 4511
heartbeat_ms = 15000
reconnect_delay_ms = 1000
trusted_client_origins = ["app://ohara"]

[appearance]
theme = "system"
density = "comfortable"
text_scale = 1.0
reduced_motion = "system"

[shortcuts]
"Mod+K" = "command_palette"
"Mod+T" = "new_tab"
"Mod+W" = "close_tab"
"Mod+\\\\" = "split_right"
"Mod+1" = "select_tab_1"
`;

/**
 * Writes the compiled defaults when the data root has no configuration file.
 *
 * Returns whether a file was written. An existing file is left exactly as it is,
 * including one that does not parse: the contract says a file that fails to parse
 * is *reported* rather than replaced with defaults, so the reporting belongs to the
 * reader and this function stays out of it.
 */
export function seedConfiguration(dataRoot: string): boolean {
  const path = join(dataRoot, CONFIGURATION_FILENAME);
  if (existsSync(path)) return false;
  mkdirSync(dataRoot, { recursive: true });
  // `0o600` for the same reason the input placeholders use it: the file names
  // providers and paths, and nothing else needs to read it.
  writeFileSync(path, DEFAULT_CONFIGURATION, { encoding: "utf8", mode: 0o600 });
  return true;
}
