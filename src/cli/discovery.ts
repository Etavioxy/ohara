/**
 * Reads the host endpoint and its local credential.
 *
 * The executable never assumes port `4511`: it reads the private runtime record
 * the host published after binding, and authenticates with the host-only local
 * credential stored beside it.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface HostEndpointRecord {
  origin: string;
  port: number;
  pid: number;
  instanceId: string;
}

export interface HostConnection {
  endpoint: HostEndpointRecord;
  credential: string;
}

export class HostUnavailableError extends Error {
  readonly code = "host_unavailable";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "HostUnavailableError";
  }
}

/** Reads the published endpoint and credential from `runtimeDirectory`. */
export async function discoverHost(runtimeDirectory: string): Promise<HostConnection> {
  let raw: string;
  try {
    raw = await readFile(join(runtimeDirectory, "endpoint.json"), "utf8");
  } catch (error) {
    throw new HostUnavailableError(`no host endpoint is published in ${runtimeDirectory}`, { cause: error });
  }

  let endpoint: HostEndpointRecord;
  try {
    endpoint = JSON.parse(raw) as HostEndpointRecord;
  } catch (error) {
    throw new HostUnavailableError(`the published endpoint record is not valid JSON`, { cause: error });
  }
  if (typeof endpoint.origin !== "string" || typeof endpoint.port !== "number") {
    throw new HostUnavailableError("the published endpoint record is incomplete");
  }

  let credential: string;
  try {
    credential = (await readFile(join(runtimeDirectory, "credential"), "utf8")).trim();
  } catch (error) {
    throw new HostUnavailableError(`no local credential is published in ${runtimeDirectory}`, { cause: error });
  }
  if (credential.length === 0) {
    throw new HostUnavailableError("the published local credential is empty");
  }

  return { endpoint, credential };
}
