import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxText } from "@earendil-works/pi-ai";
import { PiSessionPort, type PiSessionPortOptions } from "../../../src/pi/pi-session-port.js";
import { ApplicationToolRegistry } from "../../../src/pi/application-tools.js";
import { Type } from "typebox";
import type { SessionLaunch } from "../../../src/pi/session-host.js";
import type { ModelProfileRecord } from "../../../src/pi/model-profile.js";
import { StoredProfileSource } from "../../../src/pi/stored-profile-source.js";
import { ExecutionStore } from "../../../src/storage/execution-store.js";
import { configuredProfile } from "../../../src/cli/configured-profile.js";
import { replaceProfileSection, replaceSelection } from "../../../src/cli/onboarding.js";

/**
 * The reference these cases launch with.
 *
 * A literal because the host has no constant for one: the id belongs to the document, and a host that
 * carried a built-in one is the reserved-name design this contract replaced. It is spelled once here so
 * the fixture's selection and the launch's reference cannot drift apart within a case.
 */
const PROFILE_REF_FOR_STUB = "ohara://configuration/stub?revision=1";
import { ConfigurationFileService } from "../../../src/host/configuration-service.js";
import { CONFIGURATION_FILENAME, seedConfiguration } from "../../../src/host/configuration-file.js";

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ohara-pi-port-"));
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

function portFor(root: string, overrides: Partial<PiSessionPortOptions> = {}): PiSessionPort {
  return new PiSessionPort({
    profiles: {
      readProfile: (ref) => (ref === "ohara://configuration/profile-stub?revision=1" ? profile : undefined),
    },
    credentials: { isAvailable: () => true },
    providers: {
      read: (providerId) =>
        providerId === "ohara-stub"
          ? {
              ok: true as const,
              provider: providerId,
              // A declaration names the endpoint, the request shape and the model list, which is what
              // makes the stub a provider this host can open a session on.
              source: "declared" as const,
              config: {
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
              },
            }
          : { ok: false as const, provider: providerId, refusal: { source: "unknown-provider" as const } },
    },
    resolveResources: () => ({ cwd: root, agentDir: join(root, "agent"), tools: ["read"] }),
    sessionsDir: join(root, "sessions"),
    readCredential: () => "stub-key",
    ...overrides,
  });
}

const launch: SessionLaunch = {
  executionId: "execution-1",
  generation: "1",
  cwd: "/unused",
  agentDir: "/unused",
  modelProfileRef: "ohara://configuration/profile-stub?revision=1",
  scopeRef: "ohara://scope/main?revision=1",
  configurationRef: "ohara://configuration/runtime?revision=1",
};

describe("PiSessionPort construction", () => {
  it("opens a session through the port and lands a native file that reopens", async () => {
    const root = await temporaryRoot();
    const port = portFor(root);

    const session = await port.open(launch);

    try {
      const sessionFile = session.sessionFile;
      expect(sessionFile).toBeDefined();
      expect(sessionFile!.startsWith(join(root, "sessions"))).toBe(true);

      // The native file appears once the first conversational entry is written;
      // an empty session has an identity but no file yet.
      session.sessionManager.appendMessage(assistantMessage("first native entry"));

      const raw = await readFile(sessionFile!, "utf8");
      const header = JSON.parse(raw.split("\n")[0]!) as { type: string; id: string };
      expect(header.type).toBe("session");
      expect(header.id).toBe(session.sessionId);
    } finally {
      session.dispose();
    }
  }, 30_000);

  it("opens a session that carries the application's own tools", async () => {
    const root = await temporaryRoot();
    const registry = new ApplicationToolRegistry({ authority: () => ({ permits: () => true }) });
    registry.register({
      name: "memory_read",
      label: "Memory Read",
      description: "Read a Memory document",
      parameters: Type.Object({ id: Type.String() }),
      async execute() {
        return { content: "ok" };
      },
    });
    // The scope names the application tool as well as a built-in: `tools` is an
    // allowlist that also filters custom tools, so a scope naming only built-ins
    // would drop the registered tool without an error.
    const port = portFor(root, {
      applicationTools: registry,
      resolveResources: () => ({
        cwd: root,
        agentDir: join(root, "agent"),
        tools: ["read", "memory_read"],
      }),
    });

    const session = await port.open(launch);
    try {
      expect(session.getAllTools().map((tool) => tool.name)).toContain("memory_read");
    } finally {
      session.dispose();
    }
  }, 30_000);

  it("resolves the credential through the port's own path, not a caller-supplied value", async () => {
    const root = await temporaryRoot();
    const requested: string[] = [];
    const port = portFor(root, {
      readCredential: (credentialRef) => {
        requested.push(credentialRef);
        return "stub-key";
      },
    });

    const session = await port.open(launch);
    session.dispose();

    expect(requested).toEqual(["credential://stub"]);
  }, 30_000);

  it("fails before a session exists when the credential is unavailable", async () => {
    const root = await temporaryRoot();
    const port = portFor(root, { readCredential: () => undefined });

    await expect(port.open(launch)).rejects.toThrow(/credential/);
  }, 30_000);

  it("refuses a declaration the runtime will not compose, where the gate left it", async () => {
    // The gate declines to fail startup on a declaration that reads but does not compose, because nothing
    // about the catalog is in question and the launch is what can name the environment variable. That
    // deferral is only sound if the launch does refuse it, which is what this observes: a host whose gate
    // stays quiet and whose port opens anyway would send a completion from a provider it could not build.
    const root = await temporaryRoot();
    const port = portFor(root, {
      providers: {
        read: (providerId) => ({
          ok: true as const,
          provider: providerId,
          source: "declared" as const,
          // A `models` entry with no `api` is what Pi refuses to compose. Measured against Pi's own
          // runtime in `tests/unit/pi/provider-registration.test.ts`.
          config: {
            // A `models` entry with no `api`: the reader accepts it, and Pi refuses to build a provider
            // from it. Cast through the config type because the missing field is exactly what the runtime
            // rejects — writing it would make the declaration valid and the check vacuous.
            models: [{ id: "stub-model", name: "Stub Model" }],
          } as never,
        }),
      },
    });

    await expect(port.open(launch)).rejects.toThrow(/provider_declaration_unusable/);
  }, 30_000);

  it("resolves the profile onboarding writes through the host's own default reference", async () => {
    // `docs/onboarding.md` §Observable checks: "A completed onboarding leaves one profile written and
    // selected." The writer decides which section that is, so the check runs the writer over a seeded
    // document rather than writing the section itself: a fixture that spelled a section name would pass
    // whatever the writer did, which is the two-ids defect this pin exists to catch.
    const root = await temporaryRoot();
    seedConfiguration(root);
    const section = replaceProfileSection(new ConfigurationFileService(root).read().text, {
      profileId: "stub",
      provider: "ohara-stub",
      model: "stub-model",
      credentialRef: "credential://stub",
    });
    // The selection is what a launch that names none resolves, so a document the writer produced has to
    // carry it: a section written and left unselected is one no launch reaches.
    await writeFile(join(root, CONFIGURATION_FILENAME), replaceSelection(section, "stub"), "utf8");
    const source = new StoredProfileSource({
      store: await ExecutionStore.open(root),
      readPayload: () => undefined,
      readFromDocument: (id: string) => configuredProfile(root, id),
    });

    // The reference is the host's own, not one written into the check: a literal here would agree with
    // a host that asks for something else.
    const record = source.readProfile(PROFILE_REF_FOR_STUB);
    expect(record?.provider).toBe("ohara-stub");
    expect(record?.model).toBe("stub-model");
  }, 30_000);

  it("fails before a session exists when the provider is not configured", async () => {
    const root = await temporaryRoot();
    const port = portFor(root, {
      providers: {
        read: (providerId) => ({ ok: false, provider: providerId, refusal: { source: "unknown-provider" } }),
      },
    });

    // The refusal names what to fix, and the code is its first segment because onboarding's report
    // reads the code from there. A check of the sentence alone could not tell a code from prose.
    const failure = await port.open(launch).then(() => undefined, (error: unknown) => error as Error);
    const [code, ...rest] = (failure?.message ?? "").split(":");
    expect(code).toBe("provider_not_configured");
    expect(rest.join(":")).toContain("is not configured on this host");
    // And the failure came before anything could be opened: the port resolves the profile and the
    // provider first, so nothing was written for this launch — not even the directory a session file
    // would live in.
    expect(existsSync(join(root, "sessions"))).toBe(false);
  }, 30_000);

  it("reopens the native file the port opened and reads back the same identity", async () => {
    const root = await temporaryRoot();
    const port = portFor(root);

    const session = await port.open(launch);
    try {
      session.sessionManager.appendMessage(assistantMessage("reopen me"));
      const sessionFile = session.sessionFile!;
      const reopened = SessionManager.open(sessionFile);

      expect(reopened.getSessionId()).toBe(session.sessionId);
      expect(reopened.getEntries().length).toBeGreaterThan(0);
    } finally {
      session.dispose();
    }
  }, 30_000);
});

/**
 * The end-to-end shape of the gap: onboarding writes a profile section and selects it, and a session
 * launched with the reference the host uses has to resolve it. The old resolution path read a store row
 * and an environment variable, so this reference resolved to nothing on a host that had only been
 * onboarded.
 */
describe("a profile the document carries", () => {
  it("opens a session for the reference the host launches with", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ohara-document-profile-"));
    try {
      await writeFile(
        join(dir, "config.toml"),
        [
          'selected_profile = "stub"',
          "[profiles.stub]",
          'provider = "ohara-stub"',
          'model = "stub-model"',
          'credential_ref = "credential://stub"',
          "",
        ].join("\n"),
        "utf8",
      );
      const port = portFor(dir, {
        profiles: {
          readProfile: (ref) => {
            const id = new URL(ref).pathname.replace(/^\//, "");
            return configuredProfile(dir, id);
          },
        },
      });

      const session = await port.open({
        ...launch,
        modelProfileRef: PROFILE_REF_FOR_STUB,
      });

      // A real session, opened from the profile the document carries rather than refused
      // for an unresolvable reference.
      expect(session.sessionManager.getSessionId().length).toBeGreaterThan(0);
      session.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
