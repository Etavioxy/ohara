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
