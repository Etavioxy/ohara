/**
 * A deterministic model provider for the end-to-end scenarios.
 *
 * The scenarios replace the model provider and nothing else: real SQLite, real
 * native session files, a real host process and real HTTP. This module is that
 * replacement, so a scenario is repeatable and costs nothing.
 *
 * It is not a stub of the session: the session is a real Pi session, and only the
 * model's responses are scripted.
 */

import { fauxProvider, fauxAssistantMessage, fauxText, type FauxResponseStep } from "@earendil-works/pi-ai";

export interface StubProviderOptions {
  /** The provider id a Model Profile names. */
  provider?: string;
  /** The model id a Model Profile names. */
  model?: string;
  /** The responses the provider returns, in order. */
  responses?: FauxResponseStep[];
  /**
   * How fast the scripted response streams, in tokens per second.
   *
   * A scenario that needs to observe a running execution sets this low enough
   * that the run is still going when the scenario acts on it.
   */
  tokensPerSecond?: number;
}

export interface StubProvider {
  provider: string;
  model: string;
  /** The provider configuration a host registers, as JSON for its environment. */
  configuration: Record<string, unknown>;
  /** The Model Profile a host resolves, as JSON for its environment. */
  profile: Record<string, unknown>;
  /** The environment a host needs to resolve this provider and its profile. */
  environment(): Record<string, string>;
  /** Replaces the scripted responses, for a scenario that needs a second turn. */
  setResponses(responses: FauxResponseStep[]): void;
}

/**
 * Builds a provider whose responses are scripted.
 *
 * The default response is a single assistant message, which is enough for a
 * scenario that only needs the execution to reach a terminal state.
 */
/** The profile a host resolves for this fixture, named the way the host names one. */
const PROFILE_ID = "stub";

export function stubProvider(options: StubProviderOptions = {}): StubProvider {
  const providerId = options.provider ?? "ohara-stub";
  const modelId = options.model ?? "stub-model";
  const faux = fauxProvider({
    provider: providerId,
    models: [{ id: modelId, name: "Stub Model", contextWindow: 8192, maxTokens: 1024 }],
    ...(options.tokensPerSecond === undefined
      ? {}
      : {
          tokensPerSecond: options.tokensPerSecond,
          // The stream only paces itself when it splits the message into chunks;
          // without a token size the whole message is delivered at once.
          tokenSize: { min: 1, max: 1 },
        }),
  });
  faux.setResponses(options.responses ?? [fauxAssistantMessage([fauxText("done")])]);

  const profile = {
    provider: providerId,
    model: modelId,
    settings: {},
    credentialRef: "ohara://credential/stub",
    capabilities: ["tool_use"],
  };

  return {
    provider: providerId,
    model: modelId,
    configuration: {
      name: "O'Hara stub",
      api: faux.api,
      apiKey: "stub-key",
      baseUrl: "http://127.0.0.1:1/v1",
      streamSimple: faux.provider.streamSimple,
      models: [
        {
          id: modelId,
          name: "Stub Model",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: false,
          contextWindow: 8192,
          maxTokens: 1024,
        },
      ],
    },
    profile,
    environment: () => ({
      [`OHARA_PROVIDER_${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`]: JSON.stringify({
        name: "O'Hara stub",
        api: faux.api,
        apiKey: "stub-key",
        baseUrl: "http://127.0.0.1:1/v1",
        streamSimple: faux.provider.streamSimple,
        models: [
          {
            id: modelId,
            name: "Stub Model",
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            reasoning: false,
            contextWindow: 8192,
            maxTokens: 1024,
          },
        ],
      }),
      // The seeded document's `[profiles.default]` wins over an environment variable of the same id,
      // so the fixture names its own profile and points the launch at it.
      [`OHARA_PROFILE_${PROFILE_ID.toUpperCase()}`]: JSON.stringify(profile),
      OHARA_MODEL_PROFILE: `ohara://configuration/${PROFILE_ID}?revision=1`,
      OHARA_SECRET_STUB: "stub-key",
    }),
    setResponses: (responses) => faux.setResponses(responses),
  };
}
