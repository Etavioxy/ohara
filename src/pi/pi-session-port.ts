/**
 * Opens real Pi Agent sessions for the host.
 *
 * This is the only module that calls `createAgentSession`. It resolves the
 * Model Profile and the resource policy first, so a launch that cannot satisfy
 * either fails before a session exists.
 */

import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { ModelProfileResolver, type ModelProfileSource } from "./model-profile.js";
import { ResourcePolicyResolver, type ResourceRequest } from "./resource-policy.js";
import type { ControllableSession, SessionLaunch, SessionPort } from "./session-host.js";

/** Host-private provider configuration, keyed by the provider id a profile names. */
export interface ProviderConfiguration {
  read(providerId: string): ProviderConfig | undefined;
}

export interface PiSessionPortOptions {
  profiles: ModelProfileSource;
  credentials: { isAvailable(credentialRef: string): boolean };
  providers: ProviderConfiguration;
  resources: ResourceRequest;
  sessionsDir: string;
  /** Resolves the credential value at request time; never stored in a profile record. */
  readCredential(credentialRef: string): string | undefined;
}

class PiControllableSession implements ControllableSession {
  readonly #session: AgentSession;

  constructor(session: AgentSession) {
    this.#session = session;
  }

  get sessionId(): string {
    return this.#session.sessionManager.getSessionId();
  }

  get sessionFile(): string | undefined {
    return this.#session.sessionManager.getSessionFile();
  }

  subscribe(listener: (event: AgentSessionEvent) => void): () => void {
    return this.#session.subscribe(listener);
  }

  async prompt(text: string): Promise<void> {
    await this.#session.prompt(text);
  }

  async steer(text: string): Promise<void> {
    await this.#session.steer(text);
  }

  async followUp(text: string): Promise<void> {
    await this.#session.followUp(text);
  }

  abort(): Promise<void> {
    return this.#session.abort();
  }

  waitForIdle(): Promise<void> {
    return this.#session.waitForIdle();
  }

  dispose(): void {
    this.#session.dispose();
  }
}

export class PiSessionPort implements SessionPort {
  readonly #options: PiSessionPortOptions;
  readonly #profiles: ModelProfileResolver;
  readonly #resources = new ResourcePolicyResolver();
  #modelRuntime: ModelRuntime | undefined;

  constructor(options: PiSessionPortOptions) {
    this.#options = options;
    this.#profiles = new ModelProfileResolver(options.profiles, options.credentials);
  }

  async #runtime(): Promise<ModelRuntime> {
    if (this.#modelRuntime === undefined) {
      this.#modelRuntime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
    }
    return this.#modelRuntime;
  }

  async open(launch: SessionLaunch): Promise<ControllableSession> {
    const profile = this.#profiles.resolve(launch.modelProfileRef);
    const policy = this.#resources.resolve(this.#options.resources);

    const providerConfig = this.#options.providers.read(profile.provider);
    if (providerConfig === undefined) {
      throw new Error(`provider ${profile.provider} is not configured on this host`);
    }
    const credential = this.#options.readCredential(profile.credentialRef);
    if (credential === undefined) {
      throw new Error(`credential ${profile.credentialRef} is unavailable`);
    }

    const modelRuntime = await this.#runtime();
    if (modelRuntime.getProvider(profile.provider) === undefined) {
      modelRuntime.registerProvider(profile.provider, { ...providerConfig, apiKey: credential });
    }
    const model = modelRuntime.getModel(profile.provider, profile.model);
    if (model === undefined) {
      throw new Error(`model ${profile.model} is not served by provider ${profile.provider}`);
    }

    // The resolved settings are the session's settings: applying them here is
    // what makes an explicit resource policy differ from the SDK defaults.
    const settingsManager = SettingsManager.inMemory();
    settingsManager.applyOverrides(policy.settings as never);

    const loader = new DefaultResourceLoader({
      cwd: policy.loaderOptions.cwd,
      agentDir: policy.loaderOptions.agentDir,
      settingsManager,
      noExtensions: policy.loaderOptions.noExtensions,
      noSkills: policy.loaderOptions.noSkills,
      noPromptTemplates: policy.loaderOptions.noPromptTemplates,
      noThemes: policy.loaderOptions.noThemes,
      noContextFiles: policy.loaderOptions.noContextFiles,
      ...(policy.loaderOptions.additionalExtensionPaths === undefined
        ? {}
        : { additionalExtensionPaths: policy.loaderOptions.additionalExtensionPaths }),
      ...(policy.loaderOptions.appendSystemPrompt === undefined
        ? {}
        : { appendSystemPrompt: policy.loaderOptions.appendSystemPrompt }),
    });
    await loader.reload();

    const sessionManager =
      launch.sourceSessionPath === undefined
        ? SessionManager.create(policy.cwd, this.#options.sessionsDir)
        : SessionManager.open(launch.sourceSessionPath, this.#options.sessionsDir);

    const { session } = await createAgentSession({
      cwd: policy.cwd,
      agentDir: policy.agentDir,
      modelRuntime,
      model,
      tools: policy.tools,
      resourceLoader: loader,
      sessionManager,
      settingsManager,
    });

    if (policy.extensions.length > 0) {
      await session.bindExtensions({});
    }

    return new PiControllableSession(session);
  }
}
