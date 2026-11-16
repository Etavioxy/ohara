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
   * Milliseconds to wait between chunks.
   *
   * A scenario that has to act while the run is going sets this high enough that the answer
   * is still streaming when it submits a stop.
   */
  chunkDelayMs?: number;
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
  close(): Promise<void>;
}

const PROVIDER_ID = "ohara-scripted";

/** Builds and starts the endpoint; the caller owns `close`. */
export async function scriptedModel(options: ScriptedModelOptions = {}): Promise<ScriptedModel> {
  const modelId = options.model ?? "scripted-model";
  let text = options.text ?? "done";
  const chunkDelayMs = options.chunkDelayMs ?? 0;
  const server = createServer((request, response) => {
    if (request.method !== "POST" || !request.url?.includes("/chat/completions")) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "not found" } }));
      return;
    }
    // The request body is read and discarded: the scenario scripts the answer, not the
    // prompt. Draining it keeps the socket from stalling.
    request.resume();
    void streamAnswer(response, text, modelId, chunkDelayMs);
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
      OHARA_PROFILE_MODEL_PROFILE: JSON.stringify(profile),
      OHARA_SECRET_SCRIPTED: "scripted-key",
      // The host's own default reference names this profile, so a scenario does not have to
      // know the reference to exercise the ordinary launch path.
      OHARA_MODEL_PROFILE: "ohara://configuration/model-profile?revision=1",
    }),
    setText: (next) => {
      text = next;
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
  chunkDelayMs: number,
): Promise<void> {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const id = `chatcmpl-${Date.now()}`;
  const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: modelId,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;

  response.write(chunk({ role: "assistant", content: "" }, null));
  // One word per chunk, so `chunkDelayMs` paces a visible stream rather than one burst.
  const words = text.split(/(?<=\s)/);
  for (const word of words) {
    if (chunkDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
    if (response.destroyed) return;
    response.write(chunk({ content: word }, null));
  }
  response.write(chunk({}, "stop"));
  response.write("data: [DONE]\n\n");
  response.end();
}
