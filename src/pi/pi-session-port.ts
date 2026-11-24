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
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ApplicationToolRegistry } from "./application-tools.js";
import { ModelProfileResolver, type ModelProfileSource } from "./model-profile.js";
import { refusalErrorOf, type ProviderResolution } from "./provider-configuration.js";
import { ResourcePolicyResolver, type ResolvedResourcePolicy, type ResourceRequest } from "./resource-policy.js";
import type { ControllableSession, SessionLaunch, SessionPort } from "./session-host.js";

/** Host-private provider configuration, keyed by the provider id a profile names. */
export interface ProviderConfiguration {
  /**
   * The registration for one provider, or why there is none.
   *
   * The reason is carried rather than collapsed to `undefined` because the two absences read
   * differently to the person who has to fix them: a declaration that is set and unreadable names the
   * variable, and one that was never written names the provider.
   */
  read(providerId: string): ProviderResolution;
}

export interface PiSessionPortOptions {
  profiles: ModelProfileSource;
  credentials: { isAvailable(credentialRef: string): boolean };
  providers: ProviderConfiguration;
  /**
   * Resolves the resources for one launch.
   *
   * The scope reference is resolved per generation, so two generations of the
   * same execution can run under different tool scopes.
   */
  resolveResources(launch: SessionLaunch): ResourceRequest;
  /** Application tools the host registers on every session it opens. */
  applicationTools?: ApplicationToolRegistry;
  sessionsDir: string;
  /** Resolves the credential value at request time; never stored in a profile record. */
  readCredential(credentialRef: string): string | undefined;
  /**
   * Resolves a retained native session file by identity.
   *
   * A caller names a session, not a path: host-private paths are resolved here
   * and cannot be chosen through a launch payload.
   */
  resolveSessionPath?(sessionId: string): string | undefined;
}

/** The settings shape `SettingsManager.applyOverrides` accepts, taken from its own signature. */
type SettingsOverrides = Parameters<SettingsManager["applyOverrides"]>[0];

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

  get sessionManager(): SessionManager {
    return this.#session.sessionManager;
  }

  getAllTools(): { name: string }[] {
    return this.#session.getAllTools();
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

  /**
   * Opens the native session a launch continues from, or creates a new one.
   *
   * A continuation names a session identity; the host resolves the file, so a
   * launch payload cannot point the session at an arbitrary path.
   */
  #sessionManagerFor(launch: SessionLaunch, cwd: string): SessionManager {
    if (launch.sourceSessionId === undefined) {
      return SessionManager.create(cwd, this.#options.sessionsDir);
    }
    const path = this.#options.resolveSessionPath?.(launch.sourceSessionId);
    if (path === undefined) {
      throw new Error(`the retained session is not resolvable: ${launch.sourceSessionId}`);
    }
    return SessionManager.open(path, this.#options.sessionsDir);
  }

  /**
   * Resolves the resource policy for a launch.
   *
   * The launch carries the scope reference; resolving it here is what makes the
   * scope per generation rather than a fixed list chosen at construction.
   */
  resolveResourceRequest(launch: SessionLaunch): ResolvedResourcePolicy {
    return this.#resources.resolve(this.#options.resolveResources(launch));
  }

  /** The application tools `createAgentSession` receives as `customTools`. */
  applicationToolDefinitions(launch: SessionLaunch): ToolDefinition[] {
    return (
      this.#options.applicationTools?.definitions({
        executionId: launch.executionId,
        generation: launch.generation,
      }) ?? []
    );
  }

  async open(launch: SessionLaunch): Promise<ControllableSession> {
    const profile = this.#profiles.resolve(launch.modelProfileRef);
    const policy = this.resolveResourceRequest(launch);

    const resolution = this.#options.providers.read(profile.provider);
    if (!resolution.ok) {
      throw refusalErrorOf(resolution.provider, resolution.refusal);
    }
    const credential = this.#options.readCredential(profile.credentialRef);
    if (credential === undefined) {
      throw new Error(`credential ${profile.credentialRef} is unavailable`);
    }

    const modelRuntime = await this.#runtime();
    // The host's provider configuration and credential are applied whether or not
    // the provider is built in. Guarding on `getProvider(...) === undefined` would
    // skip both for every builtin id, and the session would then authenticate from
    // Pi's global auth file instead of the protected host configuration.
    modelRuntime.registerProvider(profile.provider, { ...resolution.config, apiKey: credential });
    const model = modelRuntime.getModel(profile.provider, profile.model);
    if (model === undefined) {
      // The same fact onboarding's verification reports, so the same code: `docs/pi-integration.md`
      // §Model profile resolution makes it "an explicit launch failure rather than a fallback to a
      // neighbouring model", and the CLI classifies by code. A message-only error read as
      // `unexpected_failure`, which tells the caller to retry a launch that will fail the same way.
      throw Object.assign(
        new Error(`model_unavailable: ${profile.model} is not served by ${profile.provider}`),
        { code: "model_unavailable" },
      );
    }

    // The resolved settings are the session's settings. They are applied after
    // `loader.reload()`, because reload re-reads the manager and would otherwise
    // discard them before the session is created.
    const settingsManager = SettingsManager.inMemory();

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
      ...(policy.loaderOptions.extensionFactories === undefined
        ? {}
        : { extensionFactories: policy.loaderOptions.extensionFactories }),
      ...(policy.loaderOptions.appendSystemPrompt === undefined
        ? {}
        : { appendSystemPrompt: policy.loaderOptions.appendSystemPrompt }),
      ...(policy.loaderOptions.systemPrompt === undefined
        ? {}
        : { systemPrompt: policy.loaderOptions.systemPrompt }),
    });
    await loader.reload();
    // The keys were checked against the SDK's setting names when the policy was
    // resolved, so this is a narrowing of a validated record rather than an
    // unchecked assertion over arbitrary keys.
    settingsManager.applyOverrides(policy.settings as SettingsOverrides);

    const sessionManager = this.#sessionManagerFor(launch, policy.cwd);
    const customTools = this.applicationToolDefinitions(launch);

    const { session } = await createAgentSession({
      cwd: policy.cwd,
      agentDir: policy.agentDir,
      modelRuntime,
      model,
      // The SDK treats `tools` as an allowlist: a definition it was handed is refused at
      // call time unless its name is listed here, and the refusal reads `Tool <name> not
      // found` — which says the tool does not exist when it exists and was not named. A
      // host that registers an application tool has therefore to name it, and the names
      // come from the definitions themselves so the two cannot drift.
      tools: [...policy.tools, ...customTools.map((tool) => tool.name)],
      resourceLoader: loader,
      sessionManager,
      settingsManager,
      ...(customTools.length === 0 ? {} : { customTools }),
    });

    if (policy.extensions.length > 0) {
      await session.bindExtensions({});
    }

    return new PiControllableSession(session);
  }
}
