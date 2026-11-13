import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { ModelProfileResolver, type ModelProfileRecord } from "../../../src/pi/model-profile.js";
import { ResourcePolicyResolver } from "../../../src/pi/resource-policy.js";

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ohara-pi-integration-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const profile: ModelProfileRecord = {
  id: "profile-stub",
  revision: "1",
  provider: "ohara-stub",
  model: "stub-model",
  settings: {},
  credentialRef: "credential://stub",
  capabilities: ["tool_use"],
};

function assistantMessage(text: string) {
  return {
    role: "assistant" as const,
    content: [fauxText(text)],
    api: "openai-completions" as const,
    provider: "ohara-stub",
    model: "stub-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

describe("Pi session construction", () => {
  it("resolves a profile through the real resolver and opens a native session file", async () => {
    const root = await temporaryRoot();
    const sessionsDir = join(root, "sessions");
    const agentDir = join(root, "agent");

    const resolver = new ModelProfileResolver(
      {
        readProfile: (ref) =>
          ref === "ohara://configuration/profile-stub?revision=1" ? profile : undefined,
      },
      { isAvailable: () => true },
    );
    const resolved = resolver.resolve("ohara://configuration/profile-stub?revision=1", ["tool_use"]);

    const modelRuntime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
    modelRuntime.registerProvider("ohara-stub", {
      name: "O'Hara stub",
      api: "openai-completions",
      apiKey: "stub-key",
      baseUrl: "http://127.0.0.1:1/v1",
      models: [
        {
          id: "stub-model",
          name: "Stub Model",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: false,
          contextWindow: 8192,
          maxTokens: 1024,
        },
      ],
    });

    const model = modelRuntime.getModel(resolved.provider, resolved.model);
    expect(model).toBeDefined();

    const policy = new ResourcePolicyResolver().resolve({
      cwd: root,
      agentDir,
      tools: ["read"],
    });
    const loader = new DefaultResourceLoader({
      cwd: policy.loaderOptions.cwd,
      agentDir: policy.loaderOptions.agentDir,
      settingsManager: SettingsManager.inMemory(),
      noExtensions: policy.loaderOptions.noExtensions,
      noSkills: policy.loaderOptions.noSkills,
      noPromptTemplates: policy.loaderOptions.noPromptTemplates,
      noThemes: policy.loaderOptions.noThemes,
      noContextFiles: policy.loaderOptions.noContextFiles,
    });
    await loader.reload();

    const sessionManager = SessionManager.create(root, sessionsDir);
    const { session } = await createAgentSession({
      cwd: root,
      agentDir,
      modelRuntime,
      model,
      tools: policy.tools,
      resourceLoader: loader,
      sessionManager,
      settingsManager: SettingsManager.inMemory(),
    });

    try {
      const sessionFile = session.sessionManager.getSessionFile();
      expect(sessionFile).toBeDefined();
      expect(sessionFile!.startsWith(sessionsDir)).toBe(true);

      session.sessionManager.appendMessage(assistantMessage("first native entry"));

      const raw = await readFile(sessionFile!, "utf8");
      const header = JSON.parse(raw.split("\n")[0]!) as { type: string; id: string };
      expect(header.type).toBe("session");
      expect(header.id).toBe(session.sessionManager.getSessionId());

      const reopened = SessionManager.open(sessionFile!);
      expect(reopened.getSessionId()).toBe(session.sessionManager.getSessionId());
      expect(reopened.getEntries().length).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  }, 30_000);

  it("records a completed message in the native file without a billed provider call", async () => {
    const root = await temporaryRoot();
    const sessionsDir = join(root, "sessions");
    const agentDir = join(root, "agent");

    const modelRuntime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
    modelRuntime.registerProvider("ohara-stub", {
      name: "O'Hara stub",
      api: "openai-completions",
      apiKey: "stub-key",
      baseUrl: "http://127.0.0.1:1/v1",
      models: [
        {
          id: "stub-model",
          name: "Stub Model",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: false,
          contextWindow: 8192,
          maxTokens: 1024,
        },
      ],
    });
    const model = modelRuntime.getModel("ohara-stub", "stub-model")!;

    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager: SettingsManager.inMemory(),
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await loader.reload();

    const sessionManager = SessionManager.create(root, sessionsDir);
    const { session } = await createAgentSession({
      cwd: root,
      agentDir,
      modelRuntime,
      model,
      tools: ["read"],
      resourceLoader: loader,
      sessionManager,
      settingsManager: SettingsManager.inMemory(),
    });

    try {
      const appended: string[] = [];
      const unsubscribe = session.subscribe((event) => {
        if (event.type === "entry_appended") appended.push(event.entry.id);
      });

      session.sessionManager.appendMessage(assistantMessage("integration message") as never);

      unsubscribe();

      const sessionFile = session.sessionManager.getSessionFile()!;
      const lines = (await readFile(sessionFile, "utf8")).trim().split("\n");
      expect(lines.length).toBeGreaterThanOrEqual(2);
      const entries = lines.slice(1).map((line) => JSON.parse(line) as { type: string });
      expect(entries.some((entry) => entry.type === "message")).toBe(true);
    } finally {
      session.dispose();
    }
  }, 30_000);

  it("keeps a stub assistant message usable as a scripted response", () => {
    const message = fauxAssistantMessage([fauxText("scripted")]);

    expect(message.role).toBe("assistant");
    expect(message.content).toHaveLength(1);
  });
});
