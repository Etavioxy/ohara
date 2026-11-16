/**
 * Publishes the host's local endpoint.
 *
 * The host binds `127.0.0.1` starting at the configured port, default `4511`.
 * On `EADDRINUSE` it tries the next integer port; other bind errors fail
 * startup instead of being hidden by port switching. After binding it writes
 * its PID, instance identity and actual origin to the private runtime
 * directory, so clients never assume `4511`.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

export interface HostEndpointOptions {
  port: number;
  host?: string;
  runtimeDirectory?: string;
  /** Upper bound on port increments; the valid TCP range is the hard limit. */
  maxPortAttempts?: number;
}

export interface PublishedEndpoint {
  origin: string;
  port: number;
  instanceId: string;
  runtimeRecord: {
    pid: number;
    instanceId: string;
    origin: string;
    port: number;
  };
}

const LOOPBACK = "127.0.0.1";

export class HostEndpoint {
  readonly #options: HostEndpointOptions;
  readonly #instanceId = randomUUID();
  readonly #credential = randomBytes(32).toString("base64url");
  #server: Server | undefined;
  #published: PublishedEndpoint | undefined;

  constructor(options: HostEndpointOptions) {
    this.#options = options;
  }

  get server(): Server | undefined {
    return this.#server;
  }

  get published(): PublishedEndpoint | undefined {
    return this.#published;
  }

  /**
   * This process's identity.
   *
   * A restart changes it and leaves the durable host identity alone, which is the
   * distinction `docs/host-connection-protocol.md` §Negotiation draws between
   * `instanceId` and `hostId`.
   */
  get instanceId(): string {
    return this.#instanceId;
  }

  /** The host-only local credential a CLI client authenticates with. */
  get credential(): string {
    return this.#credential;
  }

  async listen(): Promise<PublishedEndpoint> {
    const host = this.#options.host ?? LOOPBACK;
    if (host !== LOOPBACK) {
      throw new Error(`the host endpoint binds loopback only, not ${host}`);
    }

    const attempts = this.#options.maxPortAttempts ?? 64;
    const startPort = this.#options.port;
    let lastError: unknown;

    for (let offset = 0; offset < attempts; offset += 1) {
      const port = startPort === 0 ? 0 : startPort + offset;
      if (startPort !== 0 && port > 65_535) break;
      const server = createServer();
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => {
            server.removeListener("error", reject);
            resolve();
          });
        });
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EADDRINUSE") continue;
        throw error;
      }

      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        throw new Error("the host endpoint did not report a TCP address");
      }

      this.#server = server;
      const origin = `http://${host}:${address.port}`;
      const runtimeRecord = {
        pid: process.pid,
        instanceId: this.#instanceId,
        origin,
        port: address.port,
      };
      this.#published = { origin, port: address.port, instanceId: this.#instanceId, runtimeRecord };

      if (this.#options.runtimeDirectory !== undefined) {
        await mkdir(this.#options.runtimeDirectory, { recursive: true, mode: 0o700 });
        await writeFile(
          join(this.#options.runtimeDirectory, "endpoint.json"),
          JSON.stringify(runtimeRecord, null, 2),
          { mode: 0o600 },
        );
        // The local credential is what a CLI client authenticates with. It is
        // written beside the endpoint record, in the same host-only directory.
        await writeFile(join(this.#options.runtimeDirectory, "credential"), this.#credential, {
          mode: 0o600,
        });
      }

      return this.#published;
    }

    throw lastError ?? new Error("no port could be bound");
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    if (server === undefined) return;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }
}
