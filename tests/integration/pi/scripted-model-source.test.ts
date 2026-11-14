import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { ApplicationToolRegistry } from "../../../src/pi/application-tools.js";
import { normalizeSessionEvent } from "../../../src/pi/session-events.js";
import { NativeHistoryRecorder } from "../../../src/host/native-history-recorder.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { ContentObjectStore } from "../../../src/storage/content-objects.js";
import { RecordService } from "../../../src/storage/records.js";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { ScenarioPlayer, type AgentScenario } from "../../../src/scenarios/scenario-controller.js";
import { ScriptedModelSource } from "../../../src/scenarios/scripted-model-source.js";
import { afterEach, describe, expect, it } from "vitest";

/** Roots created by a fixture; a failed setup must not leak one. */
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const scenario: AgentScenario = {
  id: "native-scripted", seed: "repeatable", epoch: "2026-01-02T09:00:00.000Z", timeZone: "UTC",
  actors: [{ key: "main", role: "main", scopeFixture: "read-only" }],
  initialDataRef: "fixture://empty", covers: [],
  steps: [
    { kind: "say", actor: "main", text: "A response from the scripted model." },
    { kind: "settle", actor: "main", outcome: "completed" },
  ],
};

async function nativeSession(root: string, source: ScriptedModelSource, tools?: ApplicationToolRegistry) {
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, "auth.json"), modelsPath: null, modelsStorePath: join(root, "models.json"),
    allowModelNetwork: false, refreshOnCreate: false,
  });
  modelRuntime.registerProvider("ohara-scenario", {
    name: "Scripted fixture", api: "ohara-scenario", apiKey: "local-fixture-not-a-secret", baseUrl: "http://127.0.0.1:1",
    streamSimple: source.streamFor("main"),
    models: [{
      id: "scripted", name: "Scripted fixture", input: ["text"], reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024,
    }],
  });
  const model = modelRuntime.getModel("ohara-scenario", "scripted");
  if (model === undefined) throw new Error("missing fixture model");
  const settingsManager = SettingsManager.inMemory();
  const agentDir = join(root, "agent");
  const resourceLoader = new DefaultResourceLoader({
    cwd: root, agentDir, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  const customTools = tools?.definitions({ executionId: "native-root", generation: "1" }) ?? [];
  return createAgentSession({
    cwd: root, agentDir, modelRuntime, model, tools: customTools.map((tool) => tool.name), resourceLoader, settingsManager,
    sessionManager: SessionManager.create(root, join(root, "sessions")),
    customTools,
  });
}

describe("scripted decisions beneath real Pi", () => {
  it("records actual Pi public notifications only after their native entries exist", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-native-scenario-"));
    roots.push(root);
    const source = new ScriptedModelSource(scenario, { maxQueuedSteps: 16, identityOf: () => ({ executionId: "native-root", generation: "1" }) });
    const player = new ScenarioPlayer(scenario, { effects: source, maxSteps: 100 });
    const store = await ExecutionStore.open(root);
    let cleanupSession: Awaited<ReturnType<typeof nativeSession>>["session"] | undefined;
    try {
      store.recordExecution({ id: "native-root", rootRunId: "native-root", role: "main", activeGeneration: "1", state: "running", revision: 1 });
      const { session } = await nativeSession(root, source);
      cleanupSession = session;
      const recorder = new NativeHistoryRecorder({
        identity: { executionId: "native-root", rootRunId: "native-root", generation: "1", policyRef: "fixture-policy" },
        store, records: new RecordService(store, new ContentObjectStore(join(root, "objects"))),
        manager: session.sessionManager, authorizePublish: () => true, now: () => scenario.epoch,
      });
      session.subscribe((event) => recorder.observe(normalizeSessionEvent({ executionId: "native-root", generation: "1" }, event)));
      const turn = session.prompt("Persist the real native turn.");
      await player.step();
      await player.step();
      await turn;
      await recorder.flush();

      const nativeEntries = session.sessionManager.getEntries();
      expect(store.readNativeEntries(session.sessionManager.getSessionId()).map((entry) => entry.entryId))
        .toEqual(nativeEntries.map((entry) => entry.id));
      expect(store.readEvents("native-root", () => true).map((event) => event.nativeEntryId))
        .toEqual(nativeEntries.map((entry) => entry.id));
    } finally {
      await cleanupSession?.abort();
      cleanupSession?.dispose();
      await source.reset();
      await store.close();
      if (!root.startsWith(join(tmpdir(), "ohara-native-scenario-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);

  it("lets real Pi execute a scripted tool and joins its observed result before continuing", async () => {
    const program: AgentScenario = { ...scenario, steps: [
      { kind: "say", actor: "main", text: "I will check the stored findings." },
      { kind: "call", actor: "main", tool: "lookup", callKey: "lookup-1", parameters: {} },
      { kind: "await_result", actor: "main", callKey: "lookup-1" },
      { kind: "say", actor: "main", text: "The findings are available." },
      { kind: "settle", actor: "main", outcome: "completed" },
    ] };
    const source = new ScriptedModelSource(program, { maxQueuedSteps: 16, identityOf: () => ({ executionId: "native-root", generation: "1" }) });
    source.observe("main", {
      executionId: "native-root", generation: "1", kind: "tool_execution_end", durable: false,
      toolCallId: "prior-call", toolName: "lookup", isError: false,
    });
    const root = await mkdtemp(join(tmpdir(), "ohara-native-scenario-"));
    roots.push(root);
    const player = new ScenarioPlayer(program, { effects: source, maxSteps: 100 });
    const tools = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) });
    tools.register({
      name: "lookup", label: "Lookup", description: "Read fixture findings", parameters: Type.Object({}),
      async execute(context) { return { content: `findings for ${context.scope.executionId}` }; },
    });
    const { session } = await nativeSession(root, source, tools);
    try {
      let toolFinished!: () => void;
      const actualToolCompletion = new Promise<void>((resolve) => { toolFinished = resolve; });
      session.subscribe((event) => {
        source.observe("main", normalizeSessionEvent({ executionId: "native-root", generation: "1" }, event));
        if (event.type === "tool_execution_end") toolFinished();
      });
      const turn = session.prompt("Check the fixture findings.");
      await player.step();
      const invocation = await player.step();
      if (invocation.blockedOn !== undefined) throw new Error(invocation.blockedOn);
      await actualToolCompletion;
      expect(await player.step()).toEqual({ position: 3 });
      await player.step();
      await player.step();
      await turn;

      expect(session.sessionManager.buildSessionContext().messages).toContainEqual(expect.objectContaining({
        role: "toolResult", toolCallId: "lookup-1", isError: false,
        content: [{ type: "text", text: "findings for native-root" }],
      }));
    } finally {
      await session.abort();
      session.dispose();
      await source.reset();
      if (!root.startsWith(join(tmpdir(), "ohara-native-scenario-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);

  it("streams and settles a real Pi turn and retains its native history without network calls", async () => {
    const root = await mkdtemp(join(tmpdir(), "ohara-native-scenario-"));
    roots.push(root);
    const source = new ScriptedModelSource(scenario, { maxQueuedSteps: 16, identityOf: () => ({ executionId: "native-root", generation: "1" }) });
    const player = new ScenarioPlayer(scenario, { effects: source, maxSteps: 100 });
    const { session } = await nativeSession(root, source);
    try {
      const turn = session.prompt("Please answer the fixture question.");
      await player.step();
      await player.step();
      await turn;
      await session.waitForIdle();

      expect(session.sessionManager.buildSessionContext().messages).toContainEqual(expect.objectContaining({
        role: "assistant", content: [{ type: "text", text: "A response from the scripted model." }],
        stopReason: "stop", provider: "ohara-scenario", model: "scripted",
      }));
      const file = session.sessionManager.getSessionFile();
      expect(file).toBeDefined();
      const reopened = SessionManager.open(file!, join(root, "sessions"));
      expect(reopened.buildSessionContext().messages).toEqual(session.sessionManager.buildSessionContext().messages);
    } finally {
      await session.abort();
      session.dispose();
      await source.reset();
      if (!root.startsWith(join(tmpdir(), "ohara-native-scenario-"))) throw new Error("invalid fixture cleanup path");
      await rm(root, { recursive: true, force: true });
    }
  }, 5_000);
});
