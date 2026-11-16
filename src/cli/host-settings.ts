/**
 * The host settings the configuration document owns.
 *
 * `docs/views/app-configuration.md` §Configuration file makes one TOML document the
 * authority for host settings: "The panel edits it; the host reads it. There is no
 * second representation that could disagree with the file." A host that only honoured
 * its flags would serve on a port the user edited and could not tell why nothing
 * changed.
 */

import { ConfigurationFileService } from "../host/configuration-service.js";

/** `docs/host-connection-protocol.md:11`: "default `4511`". */
export const DEFAULT_PORT = 4511;

/**
 * The port the document names, or `undefined` when it names none.
 *
 * A value outside the valid TCP range is refused rather than clamped: a clamped port
 * would be served as though the user had chosen it, and the next save would record the
 * clamped number as their choice.
 */
export function configuredPort(dataRoot: string): number | undefined {
  const connection = new ConfigurationFileService(dataRoot).read().value["connection"];
  if (typeof connection !== "object" || connection === null) return undefined;
  const port = (connection as Record<string, unknown>)["port"];
  return typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined;
}

/**
 * The rclone remote the configuration names, or `undefined`.
 *
 * `docs/storage.md`: "Remote export invokes rclone against a user-configured crypt
 * remote". The remote is configuration rather than a flag, so it is read from the one
 * document like every other host setting.
 */
export function configuredRcloneRemote(dataRoot: string): string | undefined {
  const backup = new ConfigurationFileService(dataRoot).read().value["backup"];
  if (typeof backup !== "object" || backup === null) return undefined;
  const remote = (backup as Record<string, unknown>)["rclone_remote"];
  return typeof remote === "string" && remote.length > 0 ? remote : undefined;
}

/**
 * How many diagnostic entries the deployment keeps, or `undefined` for no bound.
 *
 * `docs/storage.md`: "The store is bounded… the bound is deployment configuration rather
 * than a fixed number here." The document refuses to name a number, so this reader does
 * too: a deployment that configures one gets a bound, and one that does not keeps
 * everything, which is the state the document describes rather than silently inventing a
 * limit the user never chose.
 */
export function configuredDiagnosticRetention(dataRoot: string): number | undefined {
  const diagnostics = new ConfigurationFileService(dataRoot).read().value["diagnostics"];
  if (typeof diagnostics !== "object" || diagnostics === null) return undefined;
  const entries = (diagnostics as Record<string, unknown>)["max_entries"];
  return typeof entries === "number" && Number.isSafeInteger(entries) && entries > 0 ? entries : undefined;
}
