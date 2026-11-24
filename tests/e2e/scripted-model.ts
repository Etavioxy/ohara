/**
 * A deterministic model provider the host process can actually reach.
 *
 * The scenarios replace the model and nothing else: real SQLite, real native session files,
 * a real host process and real HTTP. The replacement used to be a `fauxProvider` whose
 * `streamSimple` was handed to the host through an environment variable — and a function does
 * not survive `JSON.stringify`, so the key arrived missing and the host logged
 *
 *   No API provider registered for api: faux:<timestamp>:<id>
 *
 * and settled in under 50ms. Pacing was never the problem.
 *
 * This is the same seam expressed the way a host can take it: an OpenAI-compatible endpoint
 * on loopback, spoken over HTTP. The host registers `api: "openai-completions"` with this
 * module's `baseUrl`, which needs no in-process function, and every chunk is scripted here.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface ScriptedModelOptions {
  /** The model id the host's profile names. */
  model?: string;
  /** The text the model answers with. */
  text?: string;
  /**
   * The logical time the answer is stamped with.
   *
   * `docs/testing/AGENTS.md` §Determinism is a property of the check: no wall-clock
   * reads. The provider identifiers and timestamps this endpoint emits are part of the
   * answer, so they come from the script rather than from the machine's clock.
   */
  logicalTime?: string;
  /**
   * Chunks the answer streams before it stops and waits for a release.
   *
   * A scenario that has to act while the run is going needs the answer to be *still
   * streaming* at that moment. Waiting a duration would make the race depend on how
   * fast the machine is (§No sleeps, no polling), so the stream stops at a gate and
   * the scenario releases it.
   */
  holdAfterChunks?: number;
}

export interface ScriptedModel {
  provider: string;
  model: string;
  baseUrl: string;
  /** The provider declaration the host reads, as JSON for its environment. */
  configuration: string;
  /** The Model Profile the host resolves, as JSON for its environment. */
  profile: string;
  /** The environment the host needs to resolve this provider and its profile. */
  environment(): Record<string, string>;
  /** Replaces the text the next answer streams. */
  setText(text: string): void;
  /**
   * Lets a held answer continue.
   *
   * Resolves the gate the stream is stopped at, so the scenario decides when the run
   * proceeds rather than the clock.
   */
  release(): void;
  /** Whether the stream is currently held at its gate. */
  held(): boolean;
  /**
   * Resolves once the stream has reached its gate.
   *
   * `docs/testing/AGENTS.md` §No sleeps, no polling: a scenario that must act while the
   * answer is streaming awaits this rather than a duration. It is a promise the model
   * settles, so the caller is woken by the event instead of sampling for it.
   */
  whenHeld(options?: { timeoutMs?: number }): Promise<void>;
  close(): Promise<void>;
}

const PROVIDER_ID = "ohara-scripted";
/** The profile this fixture writes, named by the same reference shape the host derives. */
const PROFILE_ID = "scripted";
const profileRef = `ohara://configuration/${PROFILE_ID}?revision=1`;

/** Builds and starts the endpoint; the caller owns `close`. */
export async function scriptedModel(options: ScriptedModelOptions = {}): Promise<ScriptedModel> {
  const modelId = options.model ?? "scripted-model";
  let text = options.text ?? "done";
  const logicalTime = options.logicalTime ?? "2024-01-01T00:00:00.000Z";
  // A latch rather than a duration: the stream stops where the scenario needs it to
  // stop and continues when the scenario says so.
  let release: (() => void) | undefined;
  let held = false;
  // Settled when the stream reaches its gate, which is the event a scenario awaits.
  let announceHeld: (() => void) | undefined;
  const holdAfterChunks = options.holdAfterChunks ?? 0;
  const server = createServer((request, response) => {
    if (request.method !== "POST" || !request.url?.includes("/chat/completions")) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "not found" } }));
      return;
    }
    // The request body is read and discarded: the scenario scripts the answer, not the
    // prompt. Draining it keeps the socket from stalling.
    request.resume();
    void streamAnswer(response, text, modelId, {
      logicalTime,
      holdAfterChunks,
      // The stream asks this when it reaches its gate, and waits until the scenario
      // resolves it.
      waitForRelease: () =>
        new Promise<void>((resolve) => {
          held = true;
          announceHeld?.();
          announceHeld = undefined;
          release = () => {
            held = false;
            resolve();
          };
        }),
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  // `api: "openai-completions"` is a built-in API id, so the host resolves a real transport
  // for it. Nothing about this endpoint has to exist inside the host process.
  const configuration = {
    name: "O'Hara scripted",
    api: "openai-completions",
    apiKey: "scripted-key",
    baseUrl,
    models: [
      {
        id: modelId,
        name: "Scripted Model",
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        contextWindow: 8192,
        maxTokens: 1024,
      },
    ],
  };
  const profile = {
    provider: PROVIDER_ID,
    model: modelId,
    settings: {},
    credentialRef: "ohara://credential/scripted",
    capabilities: ["tool_use"],
  };

  return {
    provider: PROVIDER_ID,
    model: modelId,
    baseUrl,
    configuration: JSON.stringify(configuration),
    profile: JSON.stringify(profile),
    environment: () => ({
      OHARA_PROVIDER_OHARA_SCRIPTED: JSON.stringify(configuration),
      // The scenario names its own profile rather than claiming the host's default one. The seeded
      // document carries `[profiles.default]` pointing at a real catalogued provider, and the document
      // wins over an environment variable of the same id — a fixture writing `OHARA_PROFILE_DEFAULT`
      // would be shadowed by the seed, so this endpoint would never be called.
      [`OHARA_PROFILE_${PROFILE_ID.toUpperCase()}`]: JSON.stringify(profile),
      OHARA_SECRET_SCRIPTED: "scripted-key",
      OHARA_MODEL_PROFILE: profileRef,
    }),
    setText: (next) => {
      text = next;
    },
    release: () => {
      release?.();
      release = undefined;
    },
    held: () => held,
    whenHeld: (whenOptions) => {
      if (held) return Promise.resolve();
      const deadline = whenOptions?.timeoutMs ?? 5_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const held$ = new Promise<void>((resolve, reject) => {
        announceHeld = () => {
          if (timer !== undefined) clearTimeout(timer);
          resolve();
        };
        // A bounded wait: a gate that never opens must surface as a failure rather
        // than hang the run. The bound is small because a gate that is going to open
        // opens as soon as the host reaches it.
        timer = setTimeout(() => {
          announceHeld = undefined;
          reject(new Error(`the scripted answer never reached its gate within ${deadline}ms`));
        }, deadline);
        timer.unref();
      });
      return held$;
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Streams one answer as OpenAI chat-completion chunks.
 *
 * The shape is the protocol's, not this module's: `id`, `model`, `choices[].delta.content`
 * and a terminal `finish_reason`, then `[DONE]`. A provider that answered in some other shape
 * would be testing a different client than the one the host uses.
 */
async function streamAnswer(
  response: import("node:http").ServerResponse,
  text: string,
  modelId: string,
  options: {
    logicalTime: string;
    holdAfterChunks: number;
    waitForRelease: () => Promise<void>;
  },
): Promise<void> {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  // Both identifiers come from the script: §Determinism forbids wall-clock reads in a
  // check, and a provider id or timestamp that changed per run would make two replays
  // differ for a reason the scenario did not choose.
  const id = "chatcmpl-scripted";
  const created = Math.floor(Date.parse(options.logicalTime) / 1000);
  const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model: modelId,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;

  response.write(chunk({ role: "assistant", content: "" }, null));
  // One word per chunk, so a held answer is visibly mid-stream rather than one burst.
  const words = text.split(/(?<=\s)/);
  for (const [index, word] of words.entries()) {
    // The gate, not a duration: the scenario decides when the run continues.
    if (options.holdAfterChunks > 0 && index === options.holdAfterChunks) {
      if (response.destroyed) return;
      await options.waitForRelease();
    }
    if (response.destroyed) return;
    response.write(chunk({ content: word }, null));
  }
  response.write(chunk({}, "stop"));
  response.write("data: [DONE]\n\n");
  response.end();
}
