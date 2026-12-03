#!/usr/bin/env node
/**
 * The `ohara` executable entry point.
 *
 * This is the executable's entry, not a client-only module: `serve` starts the
 * host in the foreground, while the control subcommands read the published
 * endpoint and local credential, submit one action and print one JSON object.
 * Exit codes follow [run-lifecycle](../../docs/run-lifecycle.md): `0` accepted or
 * read, `2` malformed arguments, `3` unavailable host, `4` revision conflict,
 * `5` rejected action.
 *
 * `serve` discovers an existing host before creating one: a live lease means the
 * host is already running, and starting a second one would give the data root
 * two writers.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { discoverHost, HostUnavailableError } from "./discovery.js";
import { providerRegistrationOf } from "../pi/provider-configuration.js";
import { verificationTargetOf } from "../pi/provider-target.js";
import { configuredProfile } from "./configured-profile.js";
import { declaredProfileIdsOf } from "./configuration-text.js";
import { startupConfigurationFailure } from "./configuration-gate.js";
import { resolveWorkspaceAssets } from "./workspace-assets.js";
import { prepareAgentPathEntry, interpreterScriptOf } from "./agent-path-entry.js";
import { runExecutable, EXIT_CODES, type CliDependencies, type CliRequest, type OnboardOptions, type VerifyOptions } from "./run-executable.js";
import type { ExtensionOperation } from "../pi/extensions.js";
import { ConfigurationFileService } from "../host/configuration-service.js";
import { AuditLog } from "../storage/audit-log.js";
import {
  configuredConnectionSettings,
  configuredDiagnosticRetention,
  configuredGoalRoundCeiling,
  configuredPort,
  configuredTrustedClientOrigins,
  configuredRcloneRemote,
  configuredRecursionLimits,
  DEFAULT_PORT,
} from "./host-settings.js";
import { resolveDataRoot } from "../storage/layout.js";
import { formatReference, parseReference } from "../storage/reference.js";
import { partitionContextManifest } from "../run/continuation-state.js";
import {
  composeResumeInput,
  readContinuationState,
  type ContinuationState,
  type ResolvedChildResult,
} from "../run/resume-input.js";
import { CredentialStore } from "../storage/credentials.js";
import { sessionFileIdentity } from "../pi/session-file.js";
import { publishStoredEvents } from "../host/observation-events.js";

function dataRoot(): string {
  return resolveDataRoot(process.env, homedir(), process.env["OHARA_DATA_ROOT"]);
}

/**
 * The profile a launch runs, from the name it was given.
 *
 * `docs/pi-integration.md` §Which profile a launch resolves: "A launch names the profile it runs. There is
 * no document-level selection: a document declares profiles and chooses none of them." The name reaches
 * this process as `--profile` on the command, which `run-executable.ts` puts in the environment entry this
 * reads — one name for the process rather than a parameter threaded through five call sites that all
 * resolve the same launch.
 *
 * `OHARA_MODEL_PROFILE` is the other way to name one, and it exists for a host with a single purpose: one
 * value stated once for every launch, rather than a flag repeated on each command. It is not a
 * document-level selection by another route — neither it nor the flag is written to the document.
 *
 * Throwing here rather than picking a profile is the point: a launch that inferred one would answer
 * "which model did I choose" with a guess, and the guess is the default this contract removed. The refusal
 * lists the declared ids, because the caller's next act is to name one of them.
 */
function modelProfileRef(): string {
  const fromEnvironment = process.env["OHARA_MODEL_PROFILE"];
  if (fromEnvironment !== undefined && fromEnvironment !== "") return fromEnvironment;
  throw Object.assign(
    new Error(
      `No profile was named, so this launch has no model to resolve. Name one with \`--profile <id>\`${
        declaredProfileIds(dataRoot()).length === 0
          ? "; the document declares none, so run `ohara onboard` first."
          : `. The document declares: ${declaredProfileIds(dataRoot()).join(", ")}.`
      }`,
    ),
    { code: "no_profile_named" },
  );
}

/** The ids the configuration document declares, for the refusal that has to list them. */
function declaredProfileIds(root: string): string[] {
  const document = new ConfigurationFileService(root).read();
  return document.unreadable === undefined ? declaredProfileIdsOf(document.value) : [];
}

/**
 * Reads a credential from standard input without echoing it.
 *
 * `docs/onboarding.md` §Non-interactive mode: "`--credential-stdin` reads the value
 * from standard input, so a script passes it without putting it in an argument list
 * where the process table would expose it."
 */
async function readStandardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

/**
 * The provider configuration the host holds for one provider id.
 *
 * Read from the environment for the same reason the session port reads it there: a
 * host that has not been given a configuration entry yet is still configured by its
 * environment, and onboarding's verification must send the call the way the first
 * real run will.
 */
function runtimeDirectory(): string {
  return join(dataRoot(), "runtime");
}

async function post(origin: string, credential: string, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, origin), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${credential}`, origin },
    body: JSON.stringify(body),
  });
}

const dependencies: CliDependencies = {
  // `docs/run-lifecycle.md` §Output mode decides the two output forms by where stdout goes. This is the
  // process that owns stdout, so the answer is taken here once rather than guessed again downstream.
  stdoutIsTerminal: process.stdout.isTTY === true,
  async submit(request: CliRequest) {
    const { endpoint, credential } = await discoverHost(runtimeDirectory());
    const response = await post(endpoint.origin, credential, "/api/requests", request);
    const body = (await response.json()) as Record<string, unknown>;
    if (response.status === 409) {
      throw Object.assign(new Error(String(body["message"] ?? "revision conflict")), { code: "revision_conflict" });
    }
    if (response.status === 404) {
      throw Object.assign(new Error(String(body["message"] ?? "not found")), {
        code: String(body["code"] ?? "unknown_execution"),
      });
    }
    return body;
  },

  async status(executionId: string) {
    const { endpoint, credential } = await discoverHost(runtimeDirectory());
    const response = await fetch(new URL(`/api/executions/${encodeURIComponent(executionId)}`, endpoint.origin), {
      headers: { authorization: `Bearer ${credential}`, origin: endpoint.origin },
    });
    if (response.status === 404) {
      throw Object.assign(new Error("no such execution"), { code: "unknown_execution" });
    }
    return (await response.json()) as Record<string, unknown>;
  },

  async serve(options: { port?: number }) {
    // `docs/host-connection-protocol.md` §Discovery and trust: "An unavailable endpoint
    // requires lease/liveness reconciliation before another host is started." Two
    // questions decide whether a host exists: whether the recorded process is still
    // there, and whether the store's lease is still held. `discoverHost` answers the
    // first; `ExecutionStore.open` takes the lease and refuses while another holder
    // has it, which is the answer to the second — so a start that gets past discovery
    // still cannot become a second writer.
    const existing = await discoverHost(runtimeDirectory()).catch(() => undefined);
    if (existing !== undefined) {
      return { origin: existing.endpoint.origin, port: existing.endpoint.port, alreadyRunning: true };
    }

    // `docs/tool-execution.md` §Invocation entry: "`_` is a single executable… It is on the
    // Agent's `PATH` and never on the user's: the host prepares the entry inside the session
    // environment the Agent's shell commands run in." That environment is this process's own —
    // the SDK's bash tool spawns with `getShellEnv()`, which is `process.env` plus its own `bin`
    // — so prefixing here reaches every Agent shell command and nothing else on the machine.
    // The entry is not a manifest `bin`, which is what would have put it on the user's `PATH`.
    //
    // `process.argv[1]` is the script only when an interpreter is what runs this entry. A
    // compiled binary reports the script inside the archive it was compiled into — a path that
    // resolves for the binary itself and nowhere else — so passing it on would make the entry
    // fail with `unknown subcommand: /$bunfs/root/ohara`.
    const mainScript = interpreterScriptOf({
      argv0: process.argv[0],
      argv1: process.argv[1],
      executablePath: process.execPath,
    });
    prepareAgentPathEntry({
      runtimeDirectory: runtimeDirectory(),
      executablePath: process.execPath,
      mainScript,
      environment: process.env,
    });

    const { HostServer } = await import("../host/server.js");
    const { ObservationEndpoint } = await import("../host/observation.js");
    const { ControlService } = await import("../run/control.js");
    const { OrchestrationService } = await import("../run/orchestration.js");
    const { CheckpointService } = await import("../run/checkpoints.js");
    const { ExecutionStore } = await import("../storage/execution-store.js");
    const { ContentObjectStore } = await import("../storage/content-objects.js");
    const { RecordService } = await import("../storage/records.js");
    const { PolicyStore } = await import("../storage/policies.js");
    const { CursorCodec } = await import("../storage/cursor.js");
    const { buildHostObservationReader } = await import("../host/host-observation-reader.js");
    const { connectionLimitsFrom } = await import("../host/connection-limits.js");
    const { readInputFor, seedInputs, inputEditorFor } = await import("../host/inputs.js");
    const { seedConfiguration } = await import("../host/configuration-file.js");
    const { ConfigurationFileService, configurationRevision } = await import("../host/configuration-service.js");
    const { hostIdentity } = await import("../host/host-identity.js");
    const { SessionHistory } = await import("../host/session-history.js");
    const { InMemoryPairingTokens } = await import("../host/pairing.js");
    // The one issuer this run uses, kept so the address `serve` prints carries a token that
    // `POST /auth/exchange` will actually consume.
    const pairing = new InMemoryPairingTokens();

    // First run writes the two input placeholders and the configuration file.
    // An existing file is never overwritten: the placeholder is guidance for a
    // person, and their own writing is not something the host may replace. The
    // three are one act — `docs/views/app-configuration.md` §Configuration file —
    // so a user who skips onboarding still has a file to open and a configuration
    // to edit.
    seedInputs(dataRoot());
    seedConfiguration(dataRoot());
    // Both startup failures are one judgement about one document, so they are decided in one place:
    // `configuration-gate.ts` reads the file once and reports the parser's own line and column, or the
    // model name the catalog does not serve.
    const configurationFailure = await startupConfigurationFailure(dataRoot(), process.env);
    if (configurationFailure !== undefined) {
      throw Object.assign(new Error(configurationFailure.message), { code: configurationFailure.code });
    }
    const store = await ExecutionStore.open(dataRoot());
    // `docs/storage.md` §Diagnostic records: `source: "host"` covers the host's own
    // errors, failed reads and rejected writes. The host is the only writer that
    // observes them, so the store is constructed here and handed to the server.
    const { DiagnosticStore } = await import("../storage/diagnostics.js");
    // The bound is deployment configuration, not a number invented here: a deployment
    // that configures `[diagnostics] max_entries` keeps that many, and one that does not
    // keeps everything, which is what `docs/storage.md` describes.
    const retention = configuredDiagnosticRetention(dataRoot());
    const diagnostics = new DiagnosticStore(store, retention === undefined ? {} : { maxEntries: retention });
    // Stop and resume invalidate the superseded generation's pending deliveries;
    // without this the scheduler would keep delivering to a generation that no
    // longer owns the execution.
    const orchestration = new OrchestrationService({ store });
    // Resume and fork preflight against the checkpoint service, so a request that
    // names a checkpoint that does not exist is refused instead of starting a
    // generation with nothing behind it.
    const records = new RecordService(store, new ContentObjectStore(join(dataRoot(), "objects")));
    const policies = new PolicyStore(store);
    // `docs/run-lifecycle.md` §Checkpoints names `configurationRef` among the references a
    // checkpoint has to resolve, and nothing published the configuration it points at — so
    // a checkpoint could not resolve it and reported itself non-resumable. What is recorded
    // is the configuration document itself: `docs/views/app-configuration.md` §Configuration
    // file, "One file, one truth — Configuration is a TOML document… There is no second
    // representation that could disagree with the file." A synthesized payload would be
    // exactly that second representation.
    const runtimeDocument = new ConfigurationFileService(dataRoot()).read();
    const runtimePayload = await new ContentObjectStore(join(dataRoot(), "objects")).write(
      Buffer.from(runtimeDocument.text, "utf8"),
    );
    store.recordConfiguration({
      id: "runtime",
      // The document's own revision, so a reference names the text that was published
      // rather than a constant that outlives an edit.
      revision: runtimeDocument.revision,
      kind: "runtime",
      payloadRef: `objects/${runtimePayload.sha256.slice(0, 2)}/${runtimePayload.sha256}`,
    });
    // `docs/storage.md` §Audit log: "An audit log is an append-only record of who changed
    // what and when." Constructed here so the table exists before anything writes to it and
    // so the server can record a configuration save; the policy and probe-tag subjects are
    // written where those changes happen.
    const audit = new AuditLog(store);
    const { authorizesPolicy, authorizesReference, ensureExecutionPolicy, rootRunOf } =
      await import("../host/execution-policy.js");
    const { parseReference } = await import("../storage/reference.js");
    // A managed document belongs to a collection and carries its own policy; the
    // effective access is the intersection of both with the execution scope. The
    // registry is the store, so a caller cannot name the policies it wants
    // evaluated.
    const { ManagedAccess } = await import("../storage/policies.js");
    const managedAccess = new ManagedAccess(policies, store);
    // `docs/probe-retrieval.md` §Probe publication: "the host resolves source
    // references before recording." A reference of the form
    // `ohara://<kind>/<id>?revision=<n>` resolves when that record revision
    // exists; anything else does not resolve.
    const resolvesSourceRef = (candidate: typeof store, sourceRef: string): boolean => {
      const match = /^ohara:\/\/[^/]+\/(.+?)\?revision=([^&]+)$/.exec(sourceRef);
      if (match === null) return false;
      return candidate.readRecordLocator(match[1]!, decodeURIComponent(match[2]!)) !== undefined;
    };
    // The Probe services are one unit: a record published through the store is
    // findable through the retrieval service, and the index is derived from the
    // same database.
    const { buildProbeServices } = await import("../probe/services.js");
    const probes = buildProbeServices({
      store,
      durableStore: store,
      // The revisions and their tags are written through the same record
      // service and object store the rest of the host publishes payloads to, so
      // a restart reads them back rather than an empty in-memory map.
      records,
      audit,
      // `docs/probe-retrieval.md` §Probe publication: "the host resolves source
      // references before recording" — a reference the store must resolve is one
      // a record exists for.
      // A source reference resolves when the record it names exists: the locator
      // is what a publication's citation must point at.
      resolveSource: (sourceRef) => resolvesSourceRef(store, sourceRef),
      // The producer is authorized for publication as a write on the record's own
      // policy. Publishing is not reading: a principal that may read a Probe is
      // not thereby allowed to publish one.
      authorizeProducer: (producerExecutionId, policyRef) =>
        managedAccess.authorizesStored(producerExecutionId, "host-user", "write", [
          { resourceId: policyRef, actions: ["write"] },
        ]) || policies.authorizes(policyRef, "host-user", policyRef, "write"),
      authorize: (probeId, policyRef) =>
        // A registered member is authorized through its collection and member
        // policies; an unregistered one falls back to the record's own policy, so
        // a record published before the registry existed is still readable by the
        // principal its policy names.
        managedAccess.authorizesStored(probeId, "host-user", "read", [
          { resourceId: probeId, actions: ["read"] },
        ]) || policies.authorizes(policyRef, "host-user", probeId, "read"),
    });
    // The Memory services are one unit: a document written through the store is
    // navigable through the link index and delivered to a subscription. The
    // memory policy is the shared collection's grant: `docs/memory.md`
    // §Access Interface — "An absent `policyRef` means ordinary shared Memory,
    // still subject to execution scope" — so a principal the collection grants
    // may read and write its documents, and a restricted document's own policy
    // tightens that per document when one exists.
    const { MEMORY_POLICY_REF: memoryPolicyRef, MEMORY_RESOURCE } = await import("../memory/services.js");
    if (policies.current(memoryPolicyRef) === undefined) {
      policies.publish({
        id: memoryPolicyRef,
        inheritedRefs: [],
        grants: [{ principalId: "host-user", resourceId: "memory", actions: ["read", "write"] }],
      });
    }
    const { buildMemoryServices } = await import("../memory/services.js");
    // `docs/memory.md` §Access Interface: "Identity Gate checks both the historical
    // resource policy and current authorization; referring to an old revision
    // cannot restore revoked access. An absent `policyRef` means ordinary shared
    // Memory, still subject to execution scope." One function answers for every
    // reader — the tool, link navigation, subscription delivery and the search
    // projection — so no path can pass a weaker gate than another.
    const memoryAuthorizes = (documentId: string, revision?: string): boolean => {
      const action = revision === undefined ? "write" : "read";
      if (!policies.authorizes(memoryPolicyRef, "host-user", MEMORY_RESOURCE, action)) return false;
      const documentPolicy = memory.policyOf(documentId, revision);
      if (documentPolicy === undefined) return true;
      return revision === undefined
        ? policies.authorizes(documentPolicy, "host-user", documentId, action)
        : policies.authorizesRevision(documentPolicy, revision, "host-user", documentId, action);
    };
    const memory = buildMemoryServices({
      repositoryDirectory: join(dataRoot(), "memory"),
      // `docs/storage.md` §Policies: "Effective access intersects the resource
      // grant with execution scope. User access authenticated by the host and Agent
      // identities are distinct." A delivered batch is content an execution
      // receives, so it is judged as that execution — the collection grant, the
      // document's own policy, and the execution's own scope.
      subscriberAuthority: (executionId, documentId, revision) => {
        const principalId = principalOfExecution(executionId);
        if (principalId === undefined) return false;
        const action = revision === undefined ? "write" : "read";
        if (!policies.authorizes(memoryPolicyRef, principalId, MEMORY_RESOURCE, action)) return false;
        const documentPolicy = memory.policyOf(documentId, revision);
        if (documentPolicy === undefined) return true;
        return revision === undefined
          ? policies.authorizes(documentPolicy, principalId, documentId, action)
          : policies.authorizesRevision(documentPolicy, revision, principalId, documentId, action);
      },
      // `docs/storage.md` declares `subscriptions`, and
      // `docs/testing/verification.md` §Memory workspace requires a paused
      // subscription to resume from its retained position: both live in the
      // host's own database rather than a process's memory.
      subscriptionStore: store,
      // `docs/memory.md` §Access Interface: "Identity Gate checks both the
      authorize: memoryAuthorizes,
    });
    // One composition function rather than an inline literal, so a check can build this
    // and resume through it: the inline version was missing `constructBranch` and every
    // resume died on the service's own guard while the tests, each injecting its own
    // constructor, stayed green.
    const { buildCheckpointService, buildSnapshotPublisher } = await import(
      "../host/checkpoint-composition.js"
    );
    const checkpoints = buildCheckpointService({
      store,
      records,
      policies,
      liveSessionManager: (sessionId) => sessions.liveSessionManager(sessionId),
    });
    // The archive service moves inactive payloads into bundles and records where
    // they went; its authorization and policy both come from the store.
    const { buildArchiveService } = await import("../storage/archive-services.js");
    const { executionOfPolicy } = await import("../host/execution-policy.js");
    const archive = buildArchiveService({
      root: dataRoot(),
      store,
      objects: new ContentObjectStore(join(dataRoot(), "objects")),
      records,
      policies,
      resourceOfPolicy: executionOfPolicy,
    });

    // The session port resolves a Model Profile from the configuration store and
    // reads the credential at request time. Provider configuration comes from the
    // host's own environment, never from a launch payload.
    const { PiSessionPort } = await import("../pi/pi-session-port.js");
    const { StoredProfileSource } = await import("../pi/stored-profile-source.js");
    const { SessionHost } = await import("../pi/session-host.js");
    const { ExecutionDriver } = await import("../run/execution-driver.js");
    const { captureCheckpoint, captureInitialCheckpoint } = await import("../run/checkpoint-capture.js");
    const { ApplicationToolRegistry } = await import("../pi/application-tools.js");
    const { ScopeStore } = await import("../storage/scopes.js");
    const { hostScopeResolution } = await import("../host/scope-resolution.js");
    const scopes = new ScopeStore(store);
    // The main scope is the one the host's own launches name. It is published
    // here so a reference in a launch names a scope the host can resolve, rather
    // than a string the host compares against itself.
    const mainScopeRef = "ohara://scope/main?revision=1";
    scopes.publish(mainScopeRef, {
      id: mainScopeRef,
      principalId: "host-user",
      // The native tools are the host's own delegation to its launches, as the
      // Web Search tools are; a child that narrows its scope narrows this list
      // with them. Whether the extension is installed is availability, which
      // the launch decides — a deployment without the package loads no
      // extension rather than a stub.
      toolNames: [
        "read",
        "bash",
        "edit",
        "write",
        "rlm",
        "context",
        "goal",
        "message",
        "alias",
        "memory",
        "rag",
        "web_search",
        "fetch_content",
        "get_search_content",
        "source_check",
      ],
      commandPaths: [],
      resources: [],
      mayInvoke: true,
      // `docs/presentation-harness.md` §Recipients: `messageRecipientIds` names
      // principals. This host has one principal, so the main scope may message
      // it; a child that narrows its scope narrows this list with it.
      messageRecipientIds: ["host-user"],
      presentationRecipientIds: [],
    });
    const scopeResolution = hostScopeResolution({ store, scopes });
    // The registry is built before the runtime it will carry: the runtime launches
    // children through the driver, which opens sessions through the port that
    // carries this registry.
    //
    // The authority reads the session's own scope rather than permitting
    // everything. `docs/tool-execution.md` §Capability enforcement: "Scope
    // controls both Pi model-side tools and permitted resource operations." A
    // registry that answered `true` for every name made `toolNames` a declaration
    // nothing consulted, so a narrowed child still reached every tool.
    const tools = new ApplicationToolRegistry({
      authority: (scope) => ({
        permits: (toolName) => {
          const scopeRef = scopeResolution.callerScopeOf(scope.executionId);
          if (scopeRef === undefined) return false;
          try {
            return scopes.require(scopeRef).toolNames.includes(toolName);
          } catch {
            // A reference that resolves to nothing authorizes nothing; an empty
            // scope would report "denied" where the real answer is "the host
            // holds no such scope", and both are refusals here.
            return false;
          }
        },
      }),
    });
    const profiles = new StoredProfileSource({
      store,
      readPayload: (payloadRef) => store.readRecordLocator(payloadRef, "1"),
      // The document is the authority for host configuration, so a profile onboarding
      // wrote to `[profiles.default]` resolves here. Without this a completed onboarding
      // reported success and the first real run resolved nothing: the check called the
      // provider directly rather than through the path a launch uses.
      readFromDocument: (profileId) => configuredProfile(dataRoot(), profileId),
      // A host configured through its environment can still resolve a profile, which is
      // what a scenario needs before there is a document to read.
      readFromEnvironment: (profileId) => process.env[`OHARA_PROFILE_${profileId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`],
    });
    // `docs/onboarding.md` §Credential: the store is `<data root>/secrets/` and it
    // wins over an environment variable of the derived name. Both paths go through
    // the store so the precedence is decided in one place: a resolver that read
    // `process.env` directly would make the user's chosen credential the weaker of
    // the two.
    const credentials = new CredentialStore(dataRoot());
    // `docs/tool-execution.md` §Web Search extension: "Before loading the
    // extension, host startup sets `PI_WEB_ACCESS_CACHE_ROOT` to a private cache
    // directory for that host instance under runtime storage." The setting is
    // process-wide, so it is set once here rather than per session.
    //
    // The directory is created with owner-only permissions rather than left for
    // the extension to create: the contract says the cache is private, and a
    // directory the extension made under its own umask would be readable by
    // whatever the process umask allows.
    const webSearchCacheRoot = join(dataRoot(), "runtime", "web-access-cache");
    mkdirSync(webSearchCacheRoot, { recursive: true, mode: 0o700 });
    process.env["PI_WEB_ACCESS_CACHE_ROOT"] = webSearchCacheRoot;
    const webSearchExtensionPath = resolveWebSearchExtension();
    // `docs/tool-execution.md` §Data-flow labels: "External disclosure also
    // requires authorization for the receiving service." The service policy is
    // that grant: the host user holds it, and an execution whose principal does
    // not cannot send a query or fetch to the extension at all — the tool
    // grant alone is not the disclosure grant.
    const webSearchServicePolicyRef = "ohara://policy/web-search?revision=1";
    if (policies.current(webSearchServicePolicyRef) === undefined) {
      policies.publish({
        id: webSearchServicePolicyRef,
        inheritedRefs: [],
        grants: [{ principalId: "host-user", resourceId: "web-search", actions: ["invoke"] }],
      });
    }
    // The cache root is process-wide, so it cannot tell one session's fetched
    // content from another's. `docs/tool-execution.md` §Web Search extension
    // requires the host to record which execution and policies own each returned
    // response ID and to reject unauthorized cached-content requests before the
    // extension runs. Both are answered from the store, so the guard is loaded as
    // an extension factory beside the extension it guards — a file on disk could
    // reach neither the store nor the policy store.
    const { webSearchCacheGuard } = await import("../pi/web-search-cache-guard.js");
    const webSearchAuthorization = {
      recordResponse: (responseId: string, executionId: string) => {
        store.recordWebSearchResponse({
          responseId,
          executionId,
          policyRef: ensureExecutionPolicy(policies, executionId),
          recordedAt: new Date().toISOString(),
        });
      },
      // `docs/tool-execution.md` §Web Search extension: the host "rejects
      // unauthorized cached-content requests before extension invocation, and
      // rechecks material policy before disclosure". An unrecorded response ID
      // is refused rather than served: it is either another session's or one
      // this host did not produce.
      authorizesRead: (responseId: string, executionId: string) => {
        const owner = store.readWebSearchResponse(responseId);
        if (owner === undefined) return false;
        if (owner.executionId !== executionId) return false;
        const principalId = principalOfExecution(executionId);
        if (principalId === undefined) return false;
        return authorizesPolicy(policies, principalId, owner.policyRef);
      },
      // `docs/tool-execution.md` §Capability enforcement: "Scope controls both
      // Pi model-side tools and permitted resource operations." The session's
      // tool list is built once at launch, so a scope narrowed or revoked
      // mid-session is answered here, per call, before the extension runs.
      authorizesToolCall: (toolName: string, executionId: string) => {
        const scopeRef = scopeResolution.callerScopeOf(executionId);
        if (scopeRef === undefined) return false;
        try {
          return scopes.require(scopeRef).toolNames.includes(toolName);
        } catch {
          return false;
        }
      },
      // `docs/tool-execution.md` §Data-flow labels: "External disclosure also
      // requires authorization for the receiving service; granting a search
      // tool does not declassify private query content." The service policy is
      // the receiving service's grant, so an execution whose principal does not
      // hold it cannot send a query or fetch to the extension at all. The check
      // reads the grant directly: the service policy names no execution owner,
      // so the execution-policy helper — which derives one and checks `read` —
      // would answer false for every call.
      authorizesOutbound: (executionId: string) => {
        const principalId = principalOfExecution(executionId);
        if (principalId === undefined) return false;
        return policies.authorizes(webSearchServicePolicyRef, principalId, "web-search", "invoke");
      },
    };
    // The session's tool list is the execution's scope intersected with what
    // the host can load: `docs/tool-execution.md` §Capability enforcement,
    // "Scope controls both Pi model-side tools and permitted resource
    // operations." An execution whose scope resolves to nothing is restricted,
    // not trusted.
    const scopeToolNamesOf = (executionId: string): readonly string[] => {
      const scopeRef = scopeResolution.callerScopeOf(executionId);
      if (scopeRef === undefined) return [];
      try {
        return scopes.require(scopeRef).toolNames;
      } catch {
        return [];
      }
    };
    const sessionPort = new PiSessionPort({
      profiles,
      credentials: { isAvailable: (ref) => credentials.isAvailable(ref, process.env) },
      // The same reader onboarding's verification uses, so a provider the host can open a
      // session on is a provider onboarding can verify against. A second copy of the variable
      // convention would let the two disagree on the next provider — and so would a second copy of
      // the catalog rule, which is why a built-in provider resolves here without a declaration too.
      // The resolution, not the config alone: the port has to name the variable when a declaration is
      // set and unreadable, and only the refusal says which of the two absences it is.
      providers: { read: (providerId) => providerRegistrationOf(providerId, process.env) },
      resolveResources: (launch) => ({
        cwd: launch.cwd,
        agentDir: launch.agentDir,
        // `docs/tool-execution.md` §Web Search extension names the extension's
        // native tools. The SDK's `tools` list is an allowlist, so a tool the
        // extension registers is denied unless it is named here — loading the
        // extension without listing its tools would report Web Search as
        // available while every call was refused. The list is the execution's
        // scope intersected with what the host can load, and "A tool path
        // lacking enforceable cache authorization is unavailable to restricted
        // sessions."
        tools: sessionTools({
          scopeToolNames: scopeToolNamesOf(launch.executionId),
          webSearchExtensionPath,
        }),
        // `docs/tool-execution.md` §Web Search extension: "Load the existing
        // pi-web-access extension through the SDK resource loader." The
        // extension is named by its installed directory rather than by a copy of
        // its tool declarations, so its schemas stay its own. A deployment
        // without the package loads no extension rather than a stub.
        //
        // The guard is bound to this launch's execution, so a call it answers is
        // answered for the session that made it rather than for whichever session
        // the port was built for.
        ...(webSearchExtensionPath === undefined
          ? {}
          : {
              webSearch: {
                extensionPath: webSearchExtensionPath,
                cacheGuard: webSearchCacheGuard({
                  executionId: launch.executionId,
                  authorization: webSearchAuthorization,
                }),
              },
            }),
      }),
      sessionsDir: join(dataRoot(), "sessions"),
      readCredential: (ref) => credentials.resolve(ref, process.env),
      // The registry is built before the runtime it will carry, because the
      // runtime launches children through the driver that opens sessions through
      // this port. The tool is registered once the runtime exists.
      applicationTools: tools,
    });
    const sessions = new SessionHost(sessionPort);
    // The driver needs the control service to settle executions, and the control
    // service needs the driver to start them. The driver is created first with a
    // late-bound control reference, which is set before any action can arrive.
    let control: InstanceType<typeof ControlService>;
    // `docs/storage.md` §Events and native history: "`native_entries` indexes their
    // identities and parent relations… A Trajectory read joins both by session and entry
    // identity." Nothing in the serving host composed that indexing, so a checkpoint
    // captured here had no native position to branch from and a trajectory read found no
    // entries. The recorders are per execution and per generation, replaced when a resume
    // moves the execution onto its branch.
    const publishSnapshot = buildSnapshotPublisher({
      records,
      policyOfExecution: (id) => ensureExecutionPolicy(policies, id),
      now: () => new Date().toISOString(),
    });
    /**
     * Publishes the continuation state a checkpoint's `continuationRef` names.
     *
     * `docs/run-lifecycle.md` §Checkpoints lists what the reference resolves: the call
     * graph, pending child results, goal counters, inbox and orchestration positions, and
     * the context manifest. Each of those has a durable home in the store, so the record is
     * assembled from them rather than described — a reference that named nothing was why
     * every capture reported itself non-resumable.
     *
     * The revision is the generation, because a continuation belongs to the generation it
     * was captured from and a later generation must not resolve through an earlier one.
     */
    /**
     * Reads a child's result, authorized by the record's own policy.
     *
     * `docs/tool-execution.md` §Data-flow labels keeps a child's read-set restrictions with
     * what it produced, so authority over the caller is not authority over the child's
     * result. One helper rather than the call repeated: the rule is the same at every site,
     * and a site that quietly used a different principal would be a second home for it.
     */
    const readResultOf = (resultRef: string) => {
      // The grant is keyed by the record's own logical id, not by the reference string:
      // `Policies.authorizes` matches `grant.resourceId === resourceId` exactly, and a
      // reference carries `ohara://kind/id?revision=…`, so passing it would deny every
      // legitimate grant. Every other call site in this file passes the id.
      let id: string;
      try {
        id = parseReference(resultRef).id;
      } catch {
        // A reference the grammar rejects names nothing, and no authority can make it
        // resolve; reporting "not readable" is the same answer as a missing record.
        return undefined;
      }
      return readInvocationResult(resultRef, store, dataRoot(), (policyRef) =>
        policies.authorizes(policyRef, "host-user", id, "read"),
      );
    };

    /**
     * The result a stored invocation row names, or a thrown refusal.
     *
     * Unlike `readResultOf`, a missing payload here is not "no result": the row says the
     * invocation settled with one, so a reference that does not resolve, does not parse or
     * names a different invocation is corrupt state. Reconciliation that adopted it anyway
     * would report a delivery the caller never received.
     */
    const resultOfRow = (invocationId: string, resultRef: string) => {
      const result = readResultOf(resultRef);
      if (result === undefined) {
        throw new Error(`the stored invocation result does not resolve or is not readable: ${resultRef}`);
      }
      if (result.invocationId !== invocationId) {
        throw new Error(
          `the stored invocation result names ${result.invocationId}, not ${invocationId}: ${resultRef}`,
        );
      }
      return result;
    };
    const publishContinuationState = async (executionId: string, generation: string): Promise<string> => {
      const { formatReference } = await import("../storage/reference.js");
      const invocations = store.readInvocationsOf(executionId);
      const goal = store.readGoal(executionId);
      const orchestration = store.readOrchestrationOf(executionId);
      // Read once: the inbox and the manifest are both views of the same rows.
      const inbox = store.readInbox(executionId);
      // The payloads this generation's own recorded events published. Read once: the
      // manifest is assembled from them below.
      const eventPayloadRefs = store
        .readEvents(executionId, (policyRef) => policies.authorizes(policyRef, "host-user", executionId, "read"), {
          generation,
        })
        .flatMap((row) => (row.payloadRef === undefined ? [] : [row.payloadRef]));
      /**
       * Whether this principal may read the record a reference names.
       *
       * A reference the grammar does not accept stays out: it names nothing, and a manifest
       * entry no reader can resolve reads as material that was lost rather than as a
       * citation the runtime never wrote. Authorization is asked of the record's own policy
       * and keyed by its logical id — the grant form `Policies.authorizes` matches.
       *
       * A read that fails is *not* the same as a reference that names nothing, so the two
       * are separated: only the parse is guarded here, and a `describe` that throws is left
       * to propagate. Swallowing it would drop a citation because storage was unavailable,
       * which reports an incomplete manifest as a complete one.
       */
      const readableReference = (reference: string): boolean => {
        let parsed: { id: string; revision: string };
        try {
          parsed = parseReference(reference);
        } catch {
          return false;
        }
        return records.describe(parsed.id, parsed.revision, (policyRef) =>
          policies.authorizes(policyRef, "host-user", parsed.id, "read"),
        ) !== undefined;
      };
      // Annotated with the reader's type, not alongside it: the composer needs every field
      // this object writes, and two manually synchronized shapes would let a field the
      // reader requires go missing from the producer without the compiler saying so.
      const state: ContinuationState = {
        executionId,
        generation,
        // The call graph and the results still owed: an invocation the host started but
        // never settled is a child this continuation has to reconcile rather than re-run.
        //
        // A row with no `childExecutionId` is a call whose child never launched, which the
        // store keeps so a restart can reconcile the reservation instead of starting a
        // second child. It has no child execution to name, so it is carried by
        // `unresolved` rather than given an invented identity here.
        calls: invocations.flatMap((row) =>
          row.childExecutionId === undefined
            ? []
            : [{
              invocationId: row.invocationId,
              childExecutionId: row.childExecutionId,
              depth: row.depth,
              state: row.state,
              parentToolCallId: row.parentToolCallId,
              ...(row.resultRef === undefined ? {} : { resultRef: row.resultRef }),
            }],
        ),
        unresolved: invocations.filter((row) => row.state !== "settled").map((row) => row.invocationId),
        // Invocations whose child never launched: the composer names these so a resumed
        // generation knows work was reserved and never began, rather than reading the
        // absence as no work at all.
        unlaunched: invocations
          .filter((row) => row.childExecutionId === undefined)
          .map((row) => ({ invocationId: row.invocationId, requestId: row.requestId, state: row.state })),
        goal: goal === undefined ? undefined : { roundsConsumed: goal.roundsConsumed, roundCeiling: goal.roundCeiling },
        orchestration: orchestration.map((row) => ({ id: row.id, conditionJson: row.conditionJson, state: row.state })),
        // The inbox is the durable one: `docs/run-lifecycle.md:140` lists "inbox and
        // orchestration positions" among the facts a continuation resolves, and the inbox
        // table is where accepted messages live, each with the `sourceRefs` and
        // `derivedFrom` the manifest is assembled from. Reading the requests instead
        // answered a different question — a request is a control action, not a delivery.
        inbox: inbox.map((row) => ({
          id: row.id,
          kind: row.kind,
          state: row.state,
          payloadRef: row.payloadRef,
          sourceRefs: row.sourceRefs,
          ...(row.derivedFrom.length === 0 ? {} : { derivedFrom: row.derivedFrom }),
        })),
        // `docs/run-lifecycle.md:140`: "a context manifest of task/finding/source
        // references up to the observed position". Two durable sources make up "up to the
        // observed position": the references accepted deliveries cite, and the payloads the
        // generation's own recorded events published. Reading only the inbox answered a
        // narrower question — a finding this execution produced and no message happened to
        // cite was omitted from the manifest that is supposed to be behind it. Both are
        // recorded facts rather than re-derivation.
        //
        // The partition is by the reference's own kind, which `parseReference` validates: a
        // `report` or `probe` reference is a finding, an `execution` or `goal` reference is
        // a task, and everything else cited is a source.
        // Every reference is admitted by the target record's own policy before it enters
        // the manifest. `docs/tool-execution.md` §Data-flow labels makes derived content
        // retain its source restrictions, and a manifest naming a record this principal may
        // not read would publish that record's existence under the execution's policy —
        // the aggregation would disclose what a direct read refuses.
        contextManifest: partitionContextManifest(
          [...inbox.flatMap((row) => row.sourceRefs), ...eventPayloadRefs].filter(readableReference),
        ),
      };
      const id = executionId;
      await records.publish(
        {
          id,
          revision: generation,
          kind: "context",
          content: JSON.stringify(state),
          policyRef: ensureExecutionPolicy(policies, executionId),
          recordedAt: new Date().toISOString(),
        },
        () => true,
      );
      return formatReference({ kind: "context", id, revision: generation });
    };
    /**
     * The prompt a resumed generation is started with.
     *
     * `docs/run-lifecycle.md` §Checkpoints: the host "supplies the context manifest and
     * persisted child outcomes as ordinary input", and §Session-branch construction adds
     * that the safe-leaf case supplies "selected results and pending-call descriptors".
     * Those facts are the ones the checkpoint's `continuationRef` resolves, so they are read
     * back through the record service — which is also where the policy check happens — and
     * the child results are read out of the records their invocation rows name.
     *
     * Every way of failing to read them is a refusal, not a thinner prompt. Starting the
     * generation with a generic sentence would give a continuation nobody could read *less*
     * context than a readable one, and `docs/memory.md:65` states the rule this would
     * break: revoked documents "contribute no content", they do not become a smaller batch
     * that proceeds anyway. A resume whose continuation cannot be supplied therefore fails
     * the execution; the alternative is a running generation that silently repeats work.
     */
    const resumeInputFor = async (executionId: string, continuationRef: string | undefined): Promise<string> => {
      if (continuationRef === undefined) {
        throw new Error("the resumed checkpoint carries no continuation reference; there is nothing to supply");
      }
      const reference = parseReference(continuationRef);
      const payload = await records.read(reference.id, reference.revision, (policyRef) =>
        policies.authorizes(policyRef, "host-user", executionId, "read"),
      );
      if (payload === undefined) {
        throw new Error(`the continuation does not resolve or is not readable: ${continuationRef}`);
      }
      const continuation = readContinuationState(JSON.parse(payload.toString("utf8")));
      if (continuation === undefined) {
        throw new Error(`the continuation is not a recorded continuation state: ${continuationRef}`);
      }
      // Read before composing: a child whose result cannot be read is a fact the caller must
      // answer for, and answering it here by omission is what the finding named.
      const { readInvocationResult } = await import("../rlm/invocation-result.js");
      const resolvedResults: ResolvedChildResult[] = [];
      for (const call of continuation.calls) {
        if (call.resultRef === undefined) continue;
        const result = readResultOf(call.resultRef);
        if (result === undefined) {
          throw new Error(`the child result does not resolve or is not readable: ${call.resultRef}`);
        }
        // The payload has to be the result *of this call*. `docs/run-lifecycle.md:140`
        // makes `continuationRef` resolve the call graph and its pending child results, so a
        // payload bound to another invocation — a corrupt record, or a reference written
        // against the wrong id — is not this call's outcome. Accepting it would attach one
        // child's answer to another child's line, which is worse than reporting it missing:
        // a reader would act on work that belongs elsewhere.
        if (result.invocationId !== call.invocationId) {
          throw new Error(
            `the child result names invocation ${result.invocationId}, not ${call.invocationId}: ${call.resultRef}`,
          );
        }
        resolvedResults.push({
          invocationId: result.invocationId,
          childExecutionId: call.childExecutionId,
          outcome: result.outcome,
          ...(result.reportRef === undefined ? {} : { reportRef: result.reportRef }),
          supportedFindingRefs: result.supportedFindingRefs ?? [],
          unresolvedQuestions: result.unresolved,
          ...(result.error === undefined ? {} : { error: result.error }),
        });
      }
      return composeResumeInput({ ...continuation, resolvedResults });
    };
    /**
     * Publishes the Memory revision a checkpoint's `memoryVersionRef` names.
     *
     * `docs/run-lifecycle.md` §Checkpoints requires the reference to resolve, and
     * `docs/memory.md:47` makes the current published revision a fact Git decides. The
     * reference therefore names that revision rather than a fixed `?revision=1`: a
     * reference to a revision the repository never published would resolve to nothing,
     * and `#isResumable` refuses a checkpoint whose references do not resolve.
     */
    const publishMemoryRevision = async (): Promise<string> => {
      const { formatReference } = await import("../storage/reference.js");
      const revision = memory.store.currentRevision();
      await records.publish(
        {
          // `docs/storage.md:47`: "A Memory revision is its Git commit." The identity is
          // the commit itself rather than a mutable label like `current` — the source also
          // says application IDs are UUIDs and that the latest is resolved to a concrete
          // reference before use, so naming one here is the resolution, not a second
          // convention.
          id: revision,
          revision,
          kind: "memory_revision",
          // The record names the commit it is; a reader that resolves the reference learns
          // which published revision this checkpoint saw without copying Memory's contents.
          content: JSON.stringify({ commit: revision }),
          policyRef: memoryPolicyRef,
          recordedAt: new Date().toISOString(),
        },
        () => true,
      );
      return formatReference({ kind: "memory_revision", id: revision, revision });
    };
    const history = new SessionHistory({
      store,
      records,
      policies,
      now: () => new Date().toISOString(),
    });
    // The goal harness is per execution, and its round ceiling is the one the
    // configuration document prints. A literal here would make the user's own
    // `[limits] goal_round_ceiling` a number the host ignored.
    //
    // Spent rounds are read back from the store, so a restart resumes the budget
    // the goal had already used rather than handing it a fresh ceiling.
    const { GoalHarnesses } = await import("../host/goal-harnesses.js");
    const goalHarnesses = new GoalHarnesses({
      roundCeiling: configuredGoalRoundCeiling(dataRoot()),
      store,
    });
    // `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
    // recipient inbox and are delivered at a settled input boundary without
    // interrupting a tool call." The settled turn is that boundary, and the
    // messaging service is built later in this composition, so the delivery is
    // late-bound rather than captured.
    let deliverMessages: ((executionId: string) => string | undefined) | undefined;
    let confirmDelivered: ((executionId: string) => void) | undefined;
    const driver = new ExecutionDriver({
      host: sessions,
      control: () => control,
      // A failure a stop survives is invisible to the caller, so the record is the only
      // evidence it happened. `docs/storage.md` §Diagnostic records: `source: "host"` covers
      // "errors, failed reads, rejected writes and unexpected states", and a missed
      // checkpoint is one of them.
      recordFailure: ({ code, operation, executionId, generation }) => {
        // One failure is one operation: a trace that collected every failure of a run would
        // report the first one's outcome for all of them, and `ended_at` would stop meaning
        // anything. The entry id is the store's own identity generator for the same reason.
        const traceId = `driver:${executionId}:${generation}:${operation}:${randomUUID()}`;
        diagnostics.begin(traceId, operation, new Date().toISOString());
        diagnostics.record({
          entryId: diagnostics.nextEntryId(),
          at: new Date().toISOString(),
          source: "host",
          level: "error",
          code,
          message: "A checkpoint could not be captured before the execution stopped.",
          // Identifiers only: `docs/storage.md` makes a content-bearing field a defect in the
          // call site, and the error's own text can quote what failed.
          context: { executionId, generation },
          traceId,
        });
        diagnostics.end(traceId, "failed", new Date().toISOString());
      },
      // The recorder writes on the SDK's own boundary — `message_end`, `entry_appended`,
      // `settled` — because those are the only events that are themselves a persistence
      // boundary.
      recordEvent: (_executionId, _generation, event) => history.observe(event),
      // The recorder is installed from the launch boundary, before the first prompt: an
      // index built after the prompt would miss the entries the prompt appended, and
      // those are what a resume branches from.
      onLaunched: (session, generation) => history.open({
        executionId: session.executionId,
        rootRunId: session.executionId,
        generation,
        policyRef: ensureExecutionPolicy(policies, session.executionId),
        manager: session.sessionManager,
      }),
      // A settled turn is the Goal Harness's boundary: the assessment the agent
      // staged during the turn is settled here, before the execution's state
      // moves, so a continuation is decided against the turn that just ended.
      //
      // A continuation the harness decides on is returned as the prompt to
      // deliver, and the round it spent is written before the prompt goes out:
      // a round recorded after delivery would be lost by a crash between the two,
      // and the goal would get the same round twice.
      onTurnSettled: (executionId) => {
        // Messages first: a settled turn is the boundary they were waiting for,
        // and a continuation the goal asks for should carry them rather than
        // leave them queued behind another round.
        const delivered = deliverMessages?.(executionId);
        const harness = goalHarnesses.find(executionId);
        if (harness === undefined) return delivered;
        harness.settleTurn();
        const next = harness.next();
        if (next.kind !== "continue") return delivered;
        goalHarnesses.persist(executionId);
        return delivered === undefined ? next.nextDirection : `${delivered}\n\n${next.nextDirection}`;
      },
      // The claimed message deliveries are consumed once the follow-up that
      // carries them is accepted: `docs/rlm-runtime.md` §Agent Messaging has
      // delivery IDs prevent duplicate injection, and a claim that was never
      // injected stays pending instead of being lost.
      onContinuationDelivered: (executionId) => {
        confirmDelivered?.(executionId);
      },
      // A stop is the observable task transition the checkpoint hook listens for.
      // The capture runs before the abort, so the position it records is one the
      // session actually reached.
      captureCheckpoint: async (executionId, generation, session) => {
        // `docs/storage.md` §Events and native history: "Before publishing a checkpoint's
        // native prefix descriptor, the host flushes the referenced session file and
        // verifies the complete-entry prefix hash." The flush is the first half: an index
        // built after the capture would leave the position it names unrecorded, and
        // `constructBranch` would then find no entry to branch from — a checkpoint that is
        // readable and un-resumable for a reason nothing reports.
        await history.flush(executionId);
        // `docs/run-lifecycle.md`: "`continuationRef` resolves the call graph, pending child
        // results, goal counters, inbox and orchestration positions, and a context manifest
        // of task/finding/source references up to the observed position." The reference was
        // composed at the call site and nothing published it, so a checkpoint named a
        // continuation no reader could resolve and `resumable` was false for every capture.
        const continuationRef = await publishContinuationState(executionId, generation);
        await captureCheckpoint({
          checkpoints,
          manager: session.sessionManager,
          // `docs/run-lifecycle.md` §Checkpoints: "`snapshotRef` resolves an immutable
          // descriptor of the source session, complete-entry byte length and prefix hash."
          // The descriptor is published and the reference it answers with is the one the
          // checkpoint names — a reference composed at the call site named nothing.
          publishSnapshot: (descriptor) => publishSnapshot(executionId, descriptor),
          runId: executionId,
          generation,
          continuationRef,
          memoryVersionRef: await publishMemoryRevision(),
          configurationRef: `ohara://configuration/runtime?revision=${runtimeDocument.revision}`,
        });
      },
    });

    // The recursive runtime launches children through the driver, which is built
    // below; the resolver keeps the two from having to be constructed in order.
    const { buildRlmRuntime } = await import("../rlm/services.js");
    const { invocationStateOf } = await import("../rlm/runtime.js");
    const { readInvocationResult } = await import("../rlm/invocation-result.js");
    const rlm = buildRlmRuntime({
      // The ceilings the configuration document prints, not a literal beside them: the
      // host writes `[limits] max_depth = 4` on first run, and serving `3` made the user's
      // own file state a ceiling the host did not honour.
      limits: configuredRecursionLimits(dataRoot()),
      resolveProfile: (profileRef) => {
        const profile = profiles.readProfile(profileRef);
        if (profile === undefined) {
          throw new Error(`the model profile is not resolvable: ${profileRef}`);
        }
        return {
          profileId: profile.id,
          provider: profile.provider,
          model: profile.model,
          capabilities: profile.capabilities,
        };
      },
      // A caller's authority comes from its execution identity, never from the
      // request: a request that named its own authority could widen it. The
      // scope is read from the stored scope its generation names — an earlier
      // version compared the requested reference against the generation id,
      // which are two namespaces that never intersect.
      callerScopeOf: scopeResolution.callerScopeOf,
      intersectScope: scopeResolution.intersectScope,
      parentChainOf: scopeResolution.parentChainOf,
      // `docs/rlm-runtime.md` §Invocation Interface: "After host restart, the old
      // tool callback no longer exists. Reconciliation ... delivers a persisted
      // result to the reconstructed caller as ordinary follow-up input." A record
      // that only lives in this process cannot be reconciled against, so every
      // state the runtime reaches is written to the store.
      recordInvocation: (record) => {
        // The row is upserted, so one write carries the state the runtime just
        // reached. A separate update after the insert would write the same
        // fields twice and leave the row at its first state if the second write
        // were ever dropped.
        store.recordInvocation({
          invocationId: record.invocationId,
          requestId: record.requestId,
          callerExecutionId: record.callerExecutionId,
          ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
          depth: record.depth,
          state: record.state,
          parentToolCallId: record.parentToolCallId,
          payloadHash: record.payloadHash,
        });
      },
      // The result is published before the row settles. `docs/rlm-runtime.md`
      // §Invocation Interface has `finish` "stage" the result, and a row that
      // says settled must carry a reference that resolves: a publish that fails
      // fails the settlement, leaving the row at its last pending state for
      // reconciliation instead of a settled row nothing can deliver.
      settleInvocation: async (record) => {
        const resultRef = `ohara://invocation/${record.invocationId}?revision=1`;
        await records.publish(
          {
            // The record row is keyed by the bare domain id; the `ohara://`
            // form is the reference that names it, which is what the reader
            // parses back before it looks the locator up.
            id: record.invocationId,
            revision: "1",
            kind: "invocation",
            content: JSON.stringify(record.result),
            policyRef: ensureExecutionPolicy(policies, record.callerExecutionId),
            recordedAt: new Date().toISOString(),
          },
          () => true,
        );
        store.recordInvocation({
          invocationId: record.invocationId,
          requestId: record.requestId,
          callerExecutionId: record.callerExecutionId,
          ...(record.childExecutionId === undefined ? {} : { childExecutionId: record.childExecutionId }),
          depth: record.depth,
          state: record.state,
          parentToolCallId: record.parentToolCallId,
          payloadHash: record.payloadHash,
          resultRef,
        });
      },
      // `docs/rlm-runtime.md` §Invocation Interface: "After host restart, the old
      // tool callback no longer exists. Reconciliation ... delivers a persisted
      // result to the reconstructed caller as ordinary follow-up input." Reading
      // the row back is what makes that possible: without it the runtime only
      // knows the invocations this process started, and a request the previous
      // process already ran would launch its child a second time.
      findInvocation: (requestId) => {
        const row = store.readInvocationByRequest(requestId);
        if (row === undefined) return undefined;
        return {
          invocationId: row.invocationId,
          requestId: row.requestId,
          callerExecutionId: row.callerExecutionId,
          ...(row.childExecutionId === undefined ? {} : { childExecutionId: row.childExecutionId }),
          depth: row.depth,
          // A stored state this runtime does not define names no protocol
          // position, so it is refused rather than asserted into the union: an
          // unknown value adopted as a decided slot would deliver a result the
          // runtime never recorded.
          state: invocationStateOf(row.state),
          parentToolCallId: row.parentToolCallId,
          payloadHash: row.payloadHash,
          // The result is read back with the row. `docs/rlm-runtime.md`
          // §Invocation Interface: reconciliation "delivers a persisted result to
          // the reconstructed caller as ordinary follow-up input." A row adopted
          // without its payload would be delivered as an empty completion, which
          // reports a result the caller never received.
          //
          // The payload must be *this* row's result. A reference that does not resolve,
          // does not parse or names another invocation is corrupt stored state, and
          // adopting the row without it would let reconciliation report a delivery that
          // never happened. `docs/storage.md` §Identities and content makes references and
          // their revisions validated values, so a broken one is refused rather than read as
          // an ordinary absence — the resume path already treats it the same way.
          ...(row.resultRef === undefined ? {} : { result: resultOfRow(row.invocationId, row.resultRef) }),
        };
      },
      launchChild: async (request) => {
        const childExecutionId = randomUUID();
        store.recordExecution({
          id: childExecutionId,
          rootRunId: store.readExecution(request.callerExecutionId)?.rootRunId ?? request.callerExecutionId,
          role: "child",
          parentId: request.callerExecutionId,
          activeGeneration: "1",
          state: "running",
          revision: 1,
        });
        // The child's scope is recorded with the launch below rather than here: a
        // generation row needs the session it names, and `execution_generations.session_id`
        // is unique, so an empty placeholder collides with every other execution that has
        // not opened a session yet. `callerScopeOf` falls back to the scope the caller was
        // granted for an execution that holds no generation row, which is where the child
        // stands until its session exists.
        // `docs/run-lifecycle.md` §Lifecycle: "Before driving a host-created child or a
        // reconciled retained execution, the host internally registers its authoritative
        // identity, opaque generation, state and revision with the control service.
        // Registration does not prompt, resume or create a task; an existing identity cannot
        // be overwritten through registration." Without it the child's settlement has no
        // control record to move, so `driver.stop` on a child could not settle it and a
        // child that failed would leave nothing to reconcile against.
        control.registerHostedExecution({
          executionId: childExecutionId,
          generation: "1",
          state: "running",
          revision: 1,
        });
        // `docs/rlm-runtime.md` §Model Input: "Input assembly resolves ... selected
        // Memory and Probe material ... Every included resource is checked against
        // the child's resolved scope. The initial input carries a concise Memory
        // selection and source references, not all persistent content." The
        // selection is the caller's, so it stays concise; what enters the child's
        // input is the content of the references that survived the check against
        // the child's own scope, each with its source reference — not the whole
        // store and not the parent's transcript.
        const childPrincipal = scopes.require(request.scopeRef).principalId;
        const admitted = (request.selectedMaterialRefs ?? []).filter(
          (reference) => authorizesReference(store, policies, childPrincipal, reference) === true,
        );
        const readSelected = (reference: string): string | undefined => {
          const parsed = parseReferenceOrUndefined(reference);
          if (parsed === undefined) return undefined;
          const row = store.readRecord(parsed.id, parsed.revision, () => true);
          if (row === undefined) return undefined;
          const locator = store.readRecordLocator(parsed.id, parsed.revision);
          if (locator === undefined) return undefined;
          try {
            return readFileSync(join(dataRoot(), locator), "utf8");
          } catch {
            return undefined;
          }
        };
        // A reference whose content cannot be read is not selected material
        // with a blank body: it is omitted, so the child's input never
        // represents an unavailable source as selected-and-empty.
        const selection =
          admitted.length === 0
            ? ""
            : `\n\nSelected material:\n${admitted
                .map((reference) => ({ reference, content: readSelected(reference) }))
                .filter((entry): entry is { reference: string; content: string } => entry.content !== undefined)
                .map((entry) => `- ${entry.reference}\n${entry.content}`)
                .join("\n\n")}`;
        await driver.start(
          {
            executionId: childExecutionId,
            generation: "1",
            cwd: dataRoot(),
            agentDir: join(dataRoot(), "agent"),
            modelProfileRef: request.modelProfileRef,
            scopeRef: request.scopeRef,
            configurationRef: `ohara://configuration/runtime?revision=${runtimeDocument.revision}`,
          },
          `${request.task}${selection}`,
        );
        await driver.waitForSettlement(childExecutionId);
        return { childExecutionId, probeRecordRefs: [], unresolved: [] };
      },
    });
    // The tool is registered once the runtime exists; a session that starts after
    // this point carries it.
    const { rlmTool } = await import("../pi/rlm-tool.js");
    tools.register(
      rlmTool({
        runtime: rlm,
        // Resolved when a child is launched, not when the host starts: §Configuration file makes a
        // document that selects nothing legal, so the host starts, serves and edits — only the launch
        // needs a model. Resolving here would make `ohara serve` fail on a fresh data root, which is
        // the state the contract says it starts in.
        childProfileRef: () => modelProfileRef(),
        // `docs/rlm-runtime.md` §Invocation Interface: "A `finish` that carries a
        // report, sources, a brief and tags also publishes a Probe Record ... the
        // host owns IDs, publication time, producer and effective policy." The
        // host reads the report through the record service (so the reference
        // resolves and the policy is checked), publishes the Probe through the
        // store that keeps its revisions and tags, and reports back the identity
        // the finish carries.
        publishProbe: async (publication) => {
          const reference = parseReference(publication.reportRef);
          const report = await records.read(reference.id, reference.revision, (policyRef) =>
            policies.authorizes(policyRef, "host-user", reference.id, "read"),
          );
          if (report === undefined) {
            throw new Error(`the report reference does not resolve: ${publication.reportRef}`);
          }
          // The producer is the child that did the investigation, which is what
          // the invocation row records; a child-less invocation falls back to the
          // caller that owns the result slot.
          const invocation = store.readInvocation(publication.invocationId);
          const producerExecutionId = invocation?.childExecutionId ?? invocation?.callerExecutionId;
          if (producerExecutionId === undefined) {
            throw new Error(`the invocation does not resolve: ${publication.invocationId}`);
          }
          const record = await probes.probes.publish({
            // A retry of the same finish publishes once: the request identity is
            // the invocation's, not the call's.
            requestId: `finish-${publication.invocationId}`,
            inquiry: publication.brief,
            brief: publication.brief,
            report: report.toString("utf8"),
            tags: publication.tags,
            // The sources are references the report already names; the store
            // re-checks that each one resolves.
            sources: publication.sources.map((sourceRef) => ({
              sourceRef,
              retrievedAt: new Date().toISOString(),
            })),
            applicability: { premises: [], coverage: [] },
            producerExecutionId,
            policyRef: ensureExecutionPolicy(policies, producerExecutionId),
          });
          return { probeId: record.probeId, revision: record.revision };
        },
      }),
    );

    // The goal tool reads the harness the settled-turn hook already owns, so a
    // round the agent spends and a round the host counts are the same budget.
    const { goalTool } = await import("../pi/goal-tool.js");
    tools.register(
      goalTool({
        harnessOf: (context) => {
          // The harness belongs to a live session: an execution the host did not
          // launch has no turns to assess, and handing it a fresh harness would
          // reset a ceiling by being asked about the wrong execution.
          if (!sessions.isLive(context.scope.executionId)) return undefined;
          return goalHarnesses.for(context.scope.executionId);
        },
      }),
    );

    // Messaging authenticates both endpoints against the host's own records and
    // checks provenance against the recipient's read policy, so the tool carries
    // no authorization of its own.
    //
    // The principal a policy grants to is not the execution id: a grant names
    // `host-user`, while an execution id names a session. The scope carries the
    // principal, so it is read from there rather than assumed.
    const principalOfExecution = (executionId: string): string | undefined => {
      const scopeRef = scopeResolution.callerScopeOf(executionId);
      if (scopeRef === undefined) return undefined;
      try {
        return scopes.require(scopeRef).principalId;
      } catch {
        return undefined;
      }
    };
    const { Messaging } = await import("../rlm/messaging.js");
    const { storeInbox } = await import("../rlm/store-inbox.js");
    const { replayAliasBindings } = await import("../tools/alias-replay.js");
    const { sessionTools } = await import("../pi/session-tools.js");
    const messaging = new Messaging({
      authenticateSender: (senderId) => sessions.isLive(senderId),
      // `docs/rlm-runtime.md` §Agent Messaging: "The host authenticates both
      // endpoints ... Recipient authorization is checked again at delivery."
      //
      // `concepts.md` §4g: "Agent Messaging is governed by Capability Scope."
      // The scope's `messageRecipientIds` names principals
      // (`docs/presentation-harness.md` §Recipients), while an execution id names
      // a session, so the recipient's principal is what the list is compared
      // against — not its execution id, which is a different namespace.
      authorizeRecipient: (senderId, recipientId) => {
        if (!sessions.isLive(recipientId)) return false;
        const senderScopeRef = scopeResolution.callerScopeOf(senderId);
        if (senderScopeRef === undefined) return false;
        const recipientPrincipal = principalOfExecution(recipientId);
        if (recipientPrincipal === undefined) return false;
        try {
          return scopes.require(senderScopeRef).messageRecipientIds.includes(recipientPrincipal);
        } catch {
          return false;
        }
      },
      // The recipient is an execution; a policy grants to a principal. Passing
      // the execution id here would compare two namespaces that never intersect,
      // so the principal is resolved the same way the context tool resolves it.
      authorizeSource: (recipientId, sourceRef) => {
        const principalId = principalOfExecution(recipientId);
        if (principalId === undefined) return undefined;
        return authorizesReference(store, policies, principalId, sourceRef);
      },
      // `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a
      // durable recipient inbox." The inbox is the store's own table, so a
      // message the host accepted survives a restart and its delivery is not
      // repeated. The row is keyed by the message identity, so the store's
      // primary key refuses a repeated send and the identity a recipient reads
      // back is the sender's, not a per-acceptance receipt.
      inbox: storeInbox({
        store,
        dataRoot: dataRoot(),
        publishPayload: async (message, payloadRef) => {
          // Awaited, not fired and forgotten: an acceptance whose payload could
          // not be published is a failed send, not a durable row whose content
          // resolves as empty.
          //
          // `docs/tool-execution.md` §Data-flow labels: "Child inputs, messages,
          // reports ... inherit the producer's read-set restrictions." The
          // payload points at a derived policy that inherits the policies of the
          // material the content was derived from, so a source whose access is
          // revoked takes the derived content with it (`docs/storage.md`
          // §Policies: "Derived policies retain inherited policy references and
          // require all of them to authorize access; evaluation resolves their
          // current revisions, so revocation propagates to derived content").
          const inheritedRefs = [...message.sourceRefs, ...(message.derivedFrom ?? [])].flatMap((reference) => {
            const parsed = parseReferenceOrUndefined(reference);
            if (parsed === undefined) return [];
            return [store.readRecord(parsed.id, parsed.revision, () => true)?.policyRef ?? reference];
          });
          const recipientPrincipal = principalOfExecution(message.recipientId);
          const payloadPolicyRef =
            recipientPrincipal === undefined
              ? ensureExecutionPolicy(policies, message.recipientId)
              : `ohara://policy/message/${message.messageId}?revision=1`;
          if (recipientPrincipal !== undefined && policies.current(payloadPolicyRef) === undefined) {
            policies.publish({
              id: payloadPolicyRef,
              inheritedRefs,
              grants: [{ principalId: recipientPrincipal, resourceId: message.messageId, actions: ["read"] }],
            });
          }
          await records.publish(
            {
              // The record row is keyed by the bare message identity; the
              // reference is what the inbox row holds and the delivery path
              // parses back.
              id: message.messageId,
              revision: "1",
              kind: "message",
              content: message.content,
              policyRef: payloadPolicyRef,
              recordedAt: new Date().toISOString(),
            },
            () => true,
          );
        },
      }),
    });
    // `docs/rlm-runtime.md` §Agent Messaging: "Accepted messages enter a durable
    // recipient inbox and are delivered at a settled input boundary without
    // interrupting a tool call." This is that boundary's delivery: the messages
    // waiting for the execution are handed back as the prompt the driver
    // delivers, so they arrive as ordinary input rather than mid-turn. The rows
    // are claimed here and consumed only when the driver reports the injection
    // accepted — a follow-up that fails leaves the messages waiting instead of
    // losing rows that were never delivered.
    const claimedDeliveries = new Map<string, string[]>();
    deliverMessages = (executionId) => {
      const waiting = messaging.deliver(executionId, { atSettledBoundary: true });
      if (waiting.length === 0) return undefined;
      claimedDeliveries.set(executionId, waiting.map((message) => message.deliveryId));
      return waiting.map((message) => message.content).join("\n\n");
    };
    confirmDelivered = (executionId) => {
      const claimed = claimedDeliveries.get(executionId);
      if (claimed === undefined) return;
      claimedDeliveries.delete(executionId);
      messaging.confirmDelivered(claimed);
    };
    const { messageTool } = await import("../pi/message-tool.js");
    tools.register(messageTool({ messaging }));

    // The context tool reads retained material through the host's own record
    // service and policy store, so a handle resolves a revision the host holds
    // and a read is authorized against the caller's policy rather than against
    // the reference string.
    const { ContextTool } = await import("../rlm/context-tool.js");
    const contextToolInstance = new ContextTool({
      // The caller is the execution the tool call belongs to, so the read is
      // authorized against that execution's principal rather than against a
      // fixed one. `docs/tool-execution.md` §Capability enforcement: "Host checks
      // run at tool invocation and application resource access."
      readMaterial: (reference, callerExecutionId) => {
        const parsed = parseReferenceOrUndefined(reference);
        if (parsed === undefined) return undefined;
        const principalId = principalOfExecution(callerExecutionId);
        if (principalId === undefined) return undefined;
        const row = store.readRecord(parsed.id, parsed.revision, (policyRef) =>
          authorizesPolicy(policies, principalId, policyRef),
        );
        if (row === undefined) return undefined;
        const locator = store.readRecordLocator(parsed.id, parsed.revision);
        if (locator === undefined) return undefined;
        try {
          return { content: readFileSync(join(dataRoot(), locator), "utf8"), format: "text/plain" };
        } catch {
          return undefined;
        }
      },
      authorize: (reference, callerExecutionId) => {
        const principalId = principalOfExecution(callerExecutionId);
        if (principalId === undefined) return false;
        return authorizesReference(store, policies, principalId, reference) === true;
      },
      // The computation capability is injected separately from AgentSession
      // construction, and an in-process SDK session is not a sandbox. Until a
      // capability that can enforce the requested scope exists, the tool refuses
      // rather than falling back to unrestricted execution.
      compute: async () => {
        throw new Error("the host provides no computation capability that can enforce the requested scope");
      },
      // The recursive-call bridge is the runtime's own `invoke`, so a child a
      // program launches creates the same invocation record as a direct tool
      // call and replay reuses the recorded result instead of launching a
      // duplicate. The caller comes from the session the computation runs on,
      // never from a value the program supplied.
      invoke: async (request) => {
        // `docs/rlm-runtime.md` §Model Input: "child requests derive idempotency
        // from computation ID and an explicit call key, so replay reuses
        // recorded child results instead of launching duplicates." The
        // computation id is the compute tool call the program runs inside, and
        // the call key is the program's own: together they are the request
        // identity, so a replayed program's call reuses the recorded result.
        const requestId = `context-${request.computationId}-${request.callKey}`;
        const result = await rlm.invoke({
          requestId,
          callerExecutionId: request.callerExecutionId,
          task: request.task,
          modelProfileRef:
            modelProfileRef(),
          selectedMaterialRefs: [],
          requestedScopeRef: request.requestedScopeRef,
          parentToolCallId: requestId,
        });
        return {
          ...(result.reportRef === undefined ? {} : { reportRef: result.reportRef }),
          unresolved: result.unresolved,
        };
      },
    });
    const { contextTool } = await import("../pi/context-tool.js");
    tools.register(contextTool({ context: contextToolInstance }));

    // The alias tool reads the catalog the same root `_` reads, so the two entry points cannot
    // disagree about what is registered. It loads once and shares the view: a second walk could see a
    // different catalog than the one the alias tool lists.
    const { AliasTool } = await import("../tools/alias.js");
    const { loadCatalogView } = await import("../tools/catalog-view.js");
    const toolsetRoot = process.env["OHARA_TOOLSET_ROOT"] ?? join(dataRoot(), "toolset");
    // A binding is host configuration, so its record is governed by a policy that
    // names the host user rather than by an execution's policy: attaching it to
    // whichever execution made the change would let that execution's revocation
    // take the catalog with it.
    const toolsetPolicyRef = "ohara://policy/toolset?revision=1";
    if (policies.current(toolsetPolicyRef) === undefined) {
      policies.publish({
        id: toolsetPolicyRef,
        inheritedRefs: [],
        grants: [{ principalId: "host-user", resourceId: "toolset", actions: ["read", "write"] }],
      });
    }
    const aliasToolInstance = (() => {
      try {
        const view = loadCatalogView(toolsetRoot);
        // The bindings are replayed from the recorded mutations, not rebuilt
        // empty: `docs/tool-execution.md` §Alias tool has `bind` and `unbind`
        // "record the mutation", so the records are the durable half of the
        // catalog. A host that restarted from an empty list would report
        // bindings it does not hold, and a revision that restarted from "1"
        // would accept a writer whose expected revision the durable catalog
        // had already moved past.
        const { bindings, revision } = replayAliasBindings(store, dataRoot());
        return new AliasTool(
          {
            nodes: [...view.executables].map((path) => ({
              id: path,
              cliId: path,
              classificationPath: path.split("/"),
              desc: {
                purpose: `the managed CLI at ${path}`,
                usage: `_ ${path} [arguments]`,
                inputs: "the arguments the CLI accepts",
                outputs: "the CLI's own output",
                dependencies: [],
                sideEffects: [],
                failureBehavior: "exits non-zero on failure",
              },
              traits: view.traits.get(path) ?? { effects: [], resourceClasses: [] },
              revision: "1",
              // The catalog view lists only files that exist under the toolset
              // root, so a listed node is present. A node whose traits cannot be
              // resolved is still unavailable, which is the distinction `list`
              // has to report.
              available: view.traits.has(path),
            })),
            bindings,
            revision,
          },
          // `docs/tool-execution.md` §Alias tool: `bind` and `unbind` "compare
          // the expected revision and record the mutation." A binding that lived
          // only in this process would be gone after a restart, and the catalog
          // revision it advanced would describe a change nothing holds.
          //
          // The record is governed by the host's own toolset policy rather than
          // by an execution's: a binding is host configuration, and attaching it
          // to whichever execution happened to make the change would let that
          // execution's revocation take the catalog with it.
          async (mutation) => {
            const revision = mutation.catalogRevision;
            // Awaited, not fired and forgotten: a `bind` that returned before
            // its record was written would report a binding the host does not
            // hold, and a restart would rebuild an empty list.
            await records.publish(
              {
                id: "toolset-bindings",
                revision,
                kind: "configuration",
                content: JSON.stringify(mutation),
                policyRef: toolsetPolicyRef,
                recordedAt: new Date().toISOString(),
              },
              () => true,
            );
          },
        );
      } catch {
        // A root that does not exist or holds no entries is not an error — it reads as no registered
        // CLIs — so what reaches here is a root the host cannot read. The alias tool is then absent
        // rather than empty: a tool that lists nothing looks like a working catalog while every path
        // it names is unavailable, and the readability check belongs to `_` and `ohara tool`, which
        // report it per invocation.
        return undefined;
      }
    })();
    const { aliasTool } = await import("../pi/alias-tool.js");
    tools.register(
      aliasTool({
        aliasOf: () => aliasToolInstance,
        // `docs/tool-execution.md` §Alias tool: "`bind` and `unbind` require
        // explicit Toolset configuration authority." Catalog registration is a
        // host-user configuration write, so the authority is the caller's
        // principal being the host user — not a constant chosen when the catalog
        // was built, which would answer the same for every session.
        mayConfigureToolset: (context) => principalOfExecution(context.scope.executionId) === "host-user",
      }),
    );

    // The memory tool reads and writes the host's own Memory repository, and the
    // host answers whether the caller's principal may touch each document:
    // `docs/memory.md` §Access Interface — "The authenticated identity and scope
    // are supplied by the host."
    const { memoryTool } = await import("../pi/memory-tool.js");
    const { ReuseHarness } = await import("../probe/reuse.js");
    tools.register(
      memoryTool({
        memoryOf: () => memory,
        authorizeDocument: (context, documentId, action, revision) => {
          const principalId = principalOfExecution(context.scope.executionId);
          if (principalId === undefined) return false;
          // `docs/storage.md` §Memory: effective access intersects the collection
          // grant and the document's own member policy, and `docs/memory.md` §Access
          // Interface has the Identity Gate check both the historical policy and
          // current authorization — as the *calling execution's* principal, not the
          // host user's. Checking only the collection would let an execution read a
          // restricted document's body.
          if (!policies.authorizes(memoryPolicyRef, principalId, MEMORY_RESOURCE, action)) return false;
          const documentPolicy = memory.policyOf(documentId, revision);
          if (documentPolicy === undefined) return true;
          return revision === undefined
            ? policies.authorizes(documentPolicy, principalId, documentId, action)
            : policies.authorizesRevision(documentPolicy, revision, principalId, documentId, action);
        },
      }),
    );

    // The rag tool searches, reads, assesses and adopts over the host's own
    // Probe records; the reuse harness records its adoptions through the same
    // store the retrieval service reads, so one adoption carries the decision
    // id, the candidate check and its own time.
    const reuse = new ReuseHarness({
      authorize: (probeId, revision) => {
        const record = probes.probes
          .publishedRevisions()
          .find((candidate) => candidate.probeId === probeId && candidate.revision === revision);
        if (record === undefined) return false;
        return (
          managedAccess.authorizesStored(probeId, "host-user", "read", [{ resourceId: probeId, actions: ["read"] }]) ||
          policies.authorizes(record.policyRef, "host-user", probeId, "read")
        );
      },
      probes: probes.probes,
    });
    const { ragTool } = await import("../pi/rag-tool.js");
    tools.register(
      ragTool({
        retrievalOf: () => probes.retrieval,
        reuseOf: () => reuse,
        executionOf: (context) => context.scope.executionId,
        // `docs/probe-retrieval.md` §Adoption records: the full-record read is
        // its own event. The actor is the host user and the request is the tool
        // call's, so a retried call records one read rather than two.
        recordRead: async (context, pair) => {
          await probes.probes.read({
            actorId: "host-user",
            requestId: `rag-open-${context.toolCallId}`,
            probeId: pair.probeId,
            revision: pair.revision,
          });
        },
      }),
    );

    // The unified search indexes the object kinds this build has: published
    // Probe records, current Memory documents and the registered toolset
    // catalog. Run titles and native entries join when their text is queryable;
    // published presentations join in the presentation phase.
    const { UnifiedSearch } = await import("../search/unified.js");
    // The key continuity is authenticated with. It lives in the private runtime
    // directory beside the host's cursor key, created 0600 on first use, so a
    // restart keeps its own continuations readable and no caller can mint one.
    const { readFile: readKeyFile, writeFile: writeKeyFile, mkdir: makeKeyDirectory } = await import("node:fs/promises");
    const { randomBytes: freshKey } = await import("node:crypto");
    const searchCursorKeyPath = join(runtimeDirectory(), "search-cursor.key");
    const searchCursorKey = await readKeyFile(searchCursorKeyPath).catch(async (error: NodeJS.ErrnoException) => {
      // Only a missing key is created. Any other read failure — permissions,
      // I/O, a truncated file — is reported rather than masked by writing a new
      // key over continuations the host already issued.
      if (error.code !== "ENOENT") throw error;
      await makeKeyDirectory(runtimeDirectory(), { recursive: true, mode: 0o700 });
      const created = freshKey(32);
      await writeKeyFile(searchCursorKeyPath, created, { mode: 0o600 });
      return created;
    });
    // A catalog entry carries no recorded instant of its own — the catalog file
    // is rewritten rather than versioned — so its recorded time is when this
    // host read it. It is stated once for every entry rather than recomputed per
    // entry, which would give entries read in the same reindex different times.
    const catalogRecordedAt = new Date().toISOString();
    const unifiedSearch = new UnifiedSearch({
      store,
      workCeiling: 500,
      pageSize: 20,
      cursorKey: searchCursorKey,
      sources: () => {
        // The Memory revision this projection pass indexes at. Every row is bound to
        // it, including its query-time authorization, so a body is never served
        // under a revision it was not indexed at.
        const indexedRevision = memory.store.currentRevision();
        return [
        ...probes.probes.publishedRevisions().map((record) => ({
          kind: "probe" as const,
          reference: `ohara://probe/${record.probeId}`,
          revision: record.revision,
          title: record.inquiry,
          body: `${record.brief}\n${record.report}`,
          recordedAt: record.recordedAt,
          // `docs/views/global-search.md` §Ngram storage: tags are structured
          // revision-bound relations, so the unified search filters by the
          // published tag set rather than by words in the report.
          tags: record.tags,
          authorize: () =>
            managedAccess.authorizesStored(record.probeId, "host-user", "read", [
              { resourceId: record.probeId, actions: ["read"] },
            ]) || policies.authorizes(record.policyRef, "host-user", record.probeId, "read"),
        })),
        // `docs/views/global-search.md` §Indexed material: the index includes
        // "current Memory titles/body" and excludes "inaccessible records", and
        // `docs/storage.md` has each managed document carry a member policy whose
        // effective access intersects the collection grant. Checking only the
        // collection would index a restricted document's body.
        ...[...memory.store
          .documentsAt(indexedRevision, (documentId, revision) =>
            memoryAuthorizes(documentId, revision),
          )
          .entries()].map(([documentId, document]) => ({
          kind: "memory" as const,
          reference: `ohara://memory_revision/${documentId}`,
          revision: indexedRevision,
          title: document.markdown.split("\n")[0]?.replace(/^#\s*/, "") ?? documentId,
          body: document.markdown,
          // "Date filters use the object's recorded/created timestamp"
          // (`docs/views/global-search.md` §Query and result). A Memory
          // revision's recorded instant is its commit's own time; the commit
          // identity is not a time and sorting by it compares hash prefixes.
          recordedAt: memory.store.recordedAtOf(indexedRevision) ?? "",
          // Re-evaluated at query time against the revision this row was indexed at,
          // not the repository's current one: `docs/views/global-search.md`
          // §Ordering and snapshots has revocation invalidate results, and
          // `docs/memory.md` §Access Interface forbids "referring to an old
          // revision" from restoring access. Authorizing the current revision while
          // serving an older body would let a policy change make stale content
          // readable.
          authorize: () => memoryAuthorizes(documentId, indexedRevision),
        })),
        ...[...loadCatalogView(process.env["OHARA_TOOLSET_ROOT"] ?? join(dataRoot(), "toolset")).executables].map(
          (path) => ({
            // `docs/views/global-search.md` §Query and result allows `toolset`
            // as a kind and no `cli`; a registered command is a toolset object.
            kind: "toolset" as const,
            reference: `ohara://toolset/${path}`,
            revision: "1",
            title: path,
            body: `the managed CLI at ${path}`,
            recordedAt: catalogRecordedAt,
            authorize: () => true,
          }),
        ),
        ];
      },
    });
    // The unified search's Probe sources are the published revisions, which a
    // process that published nothing reads back from the durable rows.
    await probes.probes.ready();
    unifiedSearch.reindex();
    // `docs/views/global-search.md` §Ordering and snapshots: "Source publication and
    // metadata changes enqueue revision-specific index updates." A Memory edit
    // publishes a new revision, and a projection built once at startup would keep
    // serving the body the edit replaced.
    //
    // The returned unsubscribe is not kept: the Memory store and this index are
    // built by the same composition root and live as long as it does, so there is
    // no lifetime in which the listener outlives the thing it calls.
    memory.store.subscribe(() => unifiedSearch.reindex());

    control = new ControlService({
      readInput: readInputFor(dataRoot()),
      // `docs/storage.md` §Durability: the execution's state is authoritative, so a host
      // that restarts reads the row rather than losing the state with the process. Without
      // this the row keeps the state it was created with, and a stopped execution reads as
      // `running` in a second process.
      persistExecution: (executionId, state, revision, generation) => {
        const existing = store.readExecution(executionId);
        if (existing === undefined) return;
        store.recordExecution({
          id: existing.id,
          rootRunId: existing.rootRunId,
          role: existing.role,
          ...(existing.parentId === undefined ? {} : { parentId: existing.parentId }),
          activeGeneration: generation,
          state,
          revision,
        }, {
          // A state transition is a change, and a change is announced: `store.recordExecution`
          // writes the event a viewer's `execution` frame is built from, and a row written
          // without this metadata is setup that must not be announced. Omitting it here left
          // every transition — including `stopping` and `stopped` — invisible on the
          // observation socket, so a client could read the state only by polling the HTTP
          // endpoint. `docs/host-connection-protocol.md` §Observation delivers changes to an
          // attached connection; a stop that only the next poll reveals is not delivered.
          policyRef: ensureExecutionPolicy(policies, executionId),
          recordedAt: new Date().toISOString(),
        });
      },
      // An accepted start is what makes the execution run; without this the
      // execution stays running with no session behind it.
      startExecution: (request) => {
        // `docs/run-lifecycle.md` §Checkpoints: "Before delivering the task's initial
        // input, the host records an `initial` checkpoint". It is published before
        // the driver opens a session, so a fork taken while the first turn is running
        // starts from the resolved task rather than from a half-delivered one.
        void captureInitialCheckpoint({
          checkpoints,
          runId: request.executionId,
          generation: request.generation,
          // The task was resolved from these two inputs, and nothing has read a
          // session yet, so the reference names them and no native position.
          initialContextRef: `ohara://context/${request.executionId}/initial?revision=1`,
        }).then(() =>
          // A launch that fails must settle the execution as failed, not take the
          // host down: an unhandled rejection here would kill the process and every
          // other execution with it.
          driver
          .start(
            {
              executionId: request.executionId,
              generation: request.generation,
              cwd: dataRoot(),
              agentDir: join(dataRoot(), "agent"),
              modelProfileRef:
                modelProfileRef(),
              scopeRef: "ohara://scope/main?revision=1",
              configurationRef: `ohara://configuration/runtime?revision=${runtimeDocument.revision}`,
            },
            request.prompt,
          )
          .catch((error: unknown) => {
            const message = error instanceof Error ? error.message : String(error);
            process.stderr.write(`the execution could not start: ${message}\n`);
            control.recordFailure(request.executionId);
          }),
        ).catch((error: unknown) => {
          // The initial checkpoint could not be published, so the task must not be
          // delivered: a start without its fork source is a start nothing can fork.
          const message = error instanceof Error ? error.message : String(error);
          process.stderr.write(`the initial checkpoint could not be recorded: ${message}\n`);
          control.recordFailure(request.executionId);
        });
      },
      invalidateDeliveries: (executionId, generation) =>
        orchestration.invalidateGeneration(executionId, generation),
      // Stop disables new deliveries and then requests cancellation of the work
      // the execution owns. Without this the second half of the stop order has
      // no implementation and the execution stays `stopping`.
      //
      // The rejection is reported rather than dropped. `void` here would turn a
      // failed cancellation into a silent one: the caller has already been told
      // the stop was accepted, and nothing would ever say that the work it named
      // is still running.
      // `docs/run-lifecycle.md` §Lifecycle: "`wake` on a running execution queues a
      // follow-up at the next delivery boundary; on a waiting execution it activates
      // work." The driver holds the live session, so it is what can deliver.
      deliver: (executionId, prompt) => {
        // Reported as not-delivered rather than queued somewhere: a queue the host does not
        // have would be a promise it cannot keep, and the response says which happened.
        if (!driver.isRunning(executionId)) return false;
        void driver.deliver(executionId, prompt).catch((error: unknown) => {
          process.stderr.write(`the wake prompt could not be delivered: ${
            error instanceof Error ? error.message : String(error)
          }\n`);
        });
        return true;
      },
      cancelOwnedWork: (executionId) => {
        orchestration.invalidateAllFor(executionId);
        void driver.stop(executionId).catch((error: unknown) => {
          process.stderr.write(`stop failed for ${executionId}: ${
            error instanceof Error ? error.message : String(error)
          }\n`);
        });
      },
      // A resume or fork that names a checkpoint the caller may not read is
      // refused here, before the active generation is disturbed. The policy is
      // resolved from the execution the checkpoint belongs to, so the check is
      // a real authorization rather than an existence test.
      preflightResume: (executionId, checkpointId, actor) => {
        checkpoints.resolve(checkpointId, (policyRef) =>
          policies.authorizes(policyRef, actor.principalId, executionId, "control"),
        );
      },
      // `docs/run-lifecycle.md` §Checkpoints: resume is the checkpoint service's own
      // operation. It checks resumability (references resolve, anchors hold, pending
      // effects reconciled), refuses `initial` with `initial_not_resumable`, and
      // builds the native branch through `createBranchedSession`. Running anything
      // less here would be a second, weaker copy of that rule.
      resumeCheckpoint: async (executionId, checkpointId, actor, currentRevision) => {
        // `resume` runs the authority check itself, so the resolve that used to sit here
        // existed only to throw first — the same refusal, twice.
        const resumed = await checkpoints.resume({
          checkpointId,
          expectedRevision: currentRevision,
          currentRevision,
          authorize: () =>
            policies.authorizes(
              checkpoints.policyRefOf(checkpointId),
              actor.principalId,
              executionId,
              "control",
            ),
          // `docs/run-lifecycle.md` §Checkpoints: "It then stops that generation and
          // creates a new one", and `:160`: "failures must not partially activate a
          // generation". Detaching rather than `driver.stop`, because stop settles the
          // execution as `stopped` and advances its revision — the state the resume is
          // about to move to `running`. What the contract requires here is that the
          // superseded generation takes no further work once the branch exists, and
          // detaching establishes that synchronously, before the branch is built.
          stopGeneration: () => driver.abandon(executionId),
          // The branch path is what travels back; the generation row is written by
          // `publishGeneration` once the number exists.
          startGeneration: () => undefined,
        });
        // `docs/run-lifecycle.md` §Checkpoints: resume "supplies the context manifest and
        // persisted child outcomes as ordinary input". The checkpoint's `continuationRef`
        // names the record those facts were published into, so the reference travels back
        // with the branch rather than being looked up again by the call site that opens the
        // session.
        // `docs/run-lifecycle.md` §Session-branch construction: "Failed construction does not publish an
        // active generation", and §Checkpoints: "failures must not partially activate a generation". The
        // constructor just wrote this file, so a file naming no session is a corrupt branch; refusing
        // here — before the control service increments the generation and moves the execution to
        // `running` — is what keeps the row and the file agreeing.
        if (sessionFileIdentity(resumed.branchSessionPath) === "") {
          // The checkpoint service has already stopped the superseded generation by the time it returns
          // the branch, so this refusal is a partial effect rather than a no-op: the row must be moved to
          // `stopped`, or it names work that is not happening. `effect` is how a refusal says which of
          // the two happened, and dropping it is the defect `control.ts` records above its catch.
          throw Object.assign(
            new Error(`the resumed branch names no session: ${resumed.branchSessionPath}`),
            { code: "rejected_action", effect: { supersededGenerationStopped: true } },
          );
        }
        return { branchSessionPath: resumed.branchSessionPath, continuationRef: resumed.continuationRef };
      },
      publishGeneration: (executionId, generation, branch) => {
        // The branch arrives only after the superseded writer was awaited to a stop, so what
        // runs here is the new generation's own setup.
        // The row and the file have to agree: an event names its generation, and a
        // generation row that pointed at a session the branch did not produce would
        // make every later observation disagree with the file on disk.
        // The identity is read once more and recorded unchecked, which is safe only because
        // `resumeCheckpoint` already refused an empty one before the execution moved: a refusal here would
        // leave a `running` row for a generation with no session, which is the partial activation the
        // lifecycle forbids.
        store.recordGeneration({
          executionId,
          generation,
          // The branch file is the identity the new generation continues from, so the
          // row names it rather than the source session the branch was cut out of.
          sessionId: sessionFileIdentity(branch.branchSessionPath),
          scopeRef: "ohara://scope/main?revision=1",
          configurationRef: `ohara://configuration/runtime?revision=${runtimeDocument.revision}`,
          readPolicies: [],
          state: "running",
        });
        // `docs/run-lifecycle.md` §Session-branch construction: "The host opens the
        // resulting file with a separate SessionManager, creates an AgentSession with the
        // resolved scope/profile/resources, and installs its observation before
        // activation." A row without a session is a `running` execution nothing will ever
        // prompt or settle: the resume would be accepted and then hold forever.
        void (async () => {
          // The task the source generation was working on. Repeating the original prompt
          // would re-deliver a task the branch already contains, and the session would
          // answer it a second time.
          const prompt = await resumeInputFor(executionId, branch.continuationRef);
          await driver.start(
            {
              executionId,
              generation,
              cwd: dataRoot(),
              agentDir: join(dataRoot(), "agent"),
              modelProfileRef:
                modelProfileRef(),
              scopeRef: "ohara://scope/main?revision=1",
              configurationRef: `ohara://configuration/runtime?revision=${runtimeDocument.revision}`,
              // The branch is the session: opening it by path is what continues the
              // conversation rather than starting a second, unrelated one.
              sourceSessionId: branch.branchSessionPath,
            },
            prompt,
          );
        })().catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          process.stderr.write(`the resumed generation could not start: ${message}\n`);
          control.recordFailure(executionId);
        });
      },
      // `docs/run-lifecycle.md` §Fork: a fork from a continuation checkpoint uses the
      // session-branch construction, a fork from an initial one constructs a fresh
      // session from its context manifest — and `release_task` is allowed only at an
      // initial checkpoint. All three live in the service, so the service runs.
      forkCheckpoint: async (executionId, checkpointId, actor, request) => {
        const forked = await checkpoints.fork({
          checkpointId,
          question: request.question,
          ...(request.direction === undefined ? {} : { direction: request.direction }),
          authorize: () =>
            policies.authorizes(
              checkpoints.policyRefOf(checkpointId),
              actor.principalId,
              executionId,
              "control",
            ),
        });
        return {
          executionId: forked.executionId,
          direction: forked.direction,
          ...(forked.branchSessionPath === undefined ? {} : { branchSessionPath: forked.branchSessionPath }),
        };
      },
      // `docs/run-lifecycle.md` §Fork: "Each Fork has its own session, control revision and
      // state, a source link and no parent-result slot." Opening that session is what makes
      // the Fork a running execution rather than a row.
      startForked: (request) => {
        void driver
          .start(
            {
              executionId: request.executionId,
              generation: "1",
              cwd: dataRoot(),
              agentDir: join(dataRoot(), "agent"),
              modelProfileRef:
                modelProfileRef(),
              scopeRef: "ohara://scope/main?revision=1",
              configurationRef: `ohara://configuration/runtime?revision=${runtimeDocument.revision}`,
              // A continuation fork continues the branch; an initial fork starts a fresh
              // session, which is the absence of a source.
              ...(request.branchSessionPath === undefined ? {} : { sourceSessionId: request.branchSessionPath }),
            },
            request.question,
          )
          .catch((error: unknown) => {
            // A Fork that could not start is a failed execution, not a silent one: the
            // caller was told the Fork was accepted.
            const message = error instanceof Error ? error.message : String(error);
            process.stderr.write(`the fork could not start: ${message}\n`);
            control.recordFailure(request.executionId);
          });
      },
      requests: {
        read: (requestId) => store.readRequest(requestId),
        // The identity is written before the effect and completed after it: a row written
        // only once the action returned cannot survive a crash in between, and the replay
        // would then run the action a second time.
        claim: (entry) =>
          store.recordRequest({
            id: entry.requestId,
            actorId: entry.actorId,
            payloadRef: entry.requestId,
            payloadHash: entry.payloadHash,
            state: "claimed",
            // No outcome yet, and the column is filled by `complete`.
            resultRef: "{}",
          }),
        complete: (requestId, entry) => {
          store.completeRequest(requestId, entry.state, entry.resultRef);
          // The request row names the execution it produced, and the outcome is what names
          // it: the claim happens before the effect, when there is no execution yet. Without
          // this the row's `execution_id` stays null and the request-status endpoint reports
          // a request that never became anything.
          try {
            const outcome = JSON.parse(entry.resultRef) as { executionId?: unknown };
            if (typeof outcome.executionId === "string") store.recordRequestExecution(requestId, outcome.executionId);
          } catch {
            // A result that is not JSON still completed the request; it simply names no
            // execution, and the column stays null rather than being guessed at.
          }
        },
      },
    });

    // `docs/host-connection-protocol.md:11`: "The local host binds `127.0.0.1` starting
    // at the configured port, default `4511`." The flag wins, then the document, then
    // the default: a flag is this invocation's choice and the document is the install's.
    const server = new HostServer({
      port: options.port ?? configuredPort(dataRoot()) ?? DEFAULT_PORT,
      control,
      // `docs/views/app-configuration.md` §Sections puts trusted origins in Connection, and the
      // document is what the host reads. The desktop's fixed application origin is what a user
      // enrols here; without it the shell reaches an endpoint that is present but refuses it.
      trustedClientOrigins: configuredTrustedClientOrigins(dataRoot()),
      runtimeDirectory: runtimeDirectory(),
      store,
      // The browser obtains its session token by exchanging a one-time pairing
      // token, so the host must be able to issue and consume them.
      pairing,
      // `docs/host-connection-protocol.md` §HTTP surface: `POST /api/search` is
      // Unified Search. The composition supplies the same index the CLI search
      // reads, so a client and the CLI do not answer from different projections.
      search: unifiedSearch,
      diagnostics,
      // `docs/host-connection-protocol.md` §HTTP surface: `POST /api/query` answers the workspace
      // read model, and §HTTP surface requires its rows to be filtered before pagination. The
      // query therefore authorizes against the same policy store the observation reader uses, so
      // a session the reader may observe is a session the list may show.
      policies,
      // `docs/host-connection-protocol.md` §HTTP surface: the panel reads the
      // document and saves it against a revision. The store and the writer are the
      // same file, so there is no second representation to disagree with.
      configuration: new ConfigurationFileService(dataRoot()),
      // `docs/views/workspace-editor.md` §Target routing gives `about_me` and `whither` one write
      // path: whole-file replacement of a user-authored input. The store is the same file the
      // execution read path resolves, so an edit here is what the next run starts from and there
      // is no second representation to disagree with.
      inputs: inputEditorFor(dataRoot()),
      configurationRevision: () => configurationRevision(new ConfigurationFileService(dataRoot()).read().text),
      // `docs/storage.md` §Audit log: `configuration` is a subject kind, and the entry
      // commits with the change. The panel's save is a change to a durable record, so it is
      // recorded rather than left to be inferred from the file.
      auditConfigurationSave: ({ revision, previousRevision }) => {
        audit.append({
          subjectKind: "configuration",
          subjectId: "config.toml",
          revision,
          actorId: "host-user",
          at: new Date().toISOString(),
          change: { previousRevision },
        });
      },
      // The durable identity, written down once so a restart reports the same host
      // with a new instance rather than a new host.
      hostId: hostIdentity(dataRoot()),
      // `docs/views/run-workspace.md:28`: "The host serves built Web assets". Without
      // this the host answers `/` with `no assets are configured`, so an installed
      // package or a compiled binary would start a host that has no workspace to open.
      ...workspaceAssets(),
    });
    const published = await server.listen();
    // The observation socket is served by the same HTTP server: the endpoint
    // installs the upgrade listener, so without this the host answers HTTP but
    // never accepts a WebSocket and the workspace can never attach.
    const cursors = await CursorCodec.open(runtimeDirectory());
    const observationReader = buildHostObservationReader({
      store,
      policies,
      activeEntryIdsOf: (sessionId) => store.readNativeEntries(sessionId).map((entry) => entry.entryId),
      isResumable: (checkpointId) => checkpoints.isResumable(checkpointId),
    });
    const observation = new ObservationEndpoint({
      server: server.server!,
      store,
      cursors,
      origin: published.origin,
      // The same origin decision the HTTP surface uses: an enrolled client origin that reaches
      // `/api/requests` must reach its own live connection too, or the workspace loads and then
      // reports no host.
      originTrust: server.originTrust,
      // The host's own local credential is the only bearer token it issues, so a
      // token that matches it authenticates as the host user.
      authenticate: (token) => (token === server.credential ? "host-user" : undefined),
      // The host user may observe the runs it started. This is the check that
      // decides whether an attachment is allowed at all, so it is a real
      // authorization rather than a constant: a constant here would let any
      // authenticated principal attach to any run, and the reader's own filter
      // would then be the only thing standing between a viewer and the facts.
      authorize: (principal, runId) => principal === "host-user" && store.readExecution(runId) !== undefined,
      // The authorization revision a cursor is bound to. It advances when the
      // policy store publishes, so a cursor issued under an older revision is
      // refused rather than replayed.
      authorizationRevisionOf: () => policies.currentRevision(),
      // The snapshot is read through the authorized reader rather than from
      // the raw row: a host that answered with unfiltered facts would attach a
      // viewer to executions it may not observe. The wiring lives in one module
      // so a test runs the same composition this host runs.
      readSnapshot: (principal, runId) => observationReader.snapshot(principal, runId),
      readEvents: (principal, runId, afterSequence, throughSequence) =>
        observationReader.events(principal, runId, afterSequence, throughSequence),
      // Events are published under the run, so a connection attached to a child
      // has to be matched against the run that child belongs to. Without this a
      // child attachment receives its snapshot and then no events at all.
      rootRunOf: (runId) => rootRunOf(store, runId),
      // The limits a viewer is held to, read from the configuration document. The
      // heartbeat window doubles as the authentication deadline, so an unidentified
      // socket cannot outlive it, and it is the same value the file says it is.
      limits: connectionLimitsFrom(configuredConnectionSettings(dataRoot())),
    });
    // An appended event is what the endpoint publishes. Without this the socket
    // accepts attachments but never sends an event frame. The projection reads
    // the execution row and the native entry index, so a frame carries the same
    // facts a snapshot would rather than a second copy that could disagree.
    publishStoredEvents(store, observation);
    // `docs/pi-integration.md` §Session ownership: "Host shutdown cancels and disposes its
    // sessions." The serving process outlives this call, so the handler that brings it down
    // belongs here, where the sessions are in scope. Without it every live AgentSession went
    // un-aborted and un-disposed on SIGINT: its listeners stayed attached and its native
    // writer was never brought to rest. The process exit hid the omission, because the
    // operating system reclaims the handles and nothing reports the session that was never
    // cancelled.
    const shutdown = (): void => {
      void sessions
        .shutdown()
        .catch(() => undefined)
        .then(() => server.close())
        .finally(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    // `docs/run-lifecycle.md` §Run Executable: `workspaceUrl` "carries a pairing token, so a
    // browser or a command-line user opens the workspace without assembling a pairing itself. It
    // appears only when this run issued a token." This run issued one, so the address is reported
    // with it; an endpoint that already existed returns earlier and reports `alreadyRunning`
    // instead, because it issued none of its own.
    const { workspaceUrlOf } = await import("./serve-report.js");
    const workspaceUrl = workspaceUrlOf(published.origin, pairing.issue());
    return {
      origin: published.origin,
      port: published.port,
      instanceId: published.instanceId,
      ...(workspaceUrl === undefined ? {} : { workspaceUrl }),
    };
  },

  async backup(destination: string) {
    const { BackupService } = await import("../storage/backup.js");
    const { ContentObjectStore } = await import("../storage/content-objects.js");
    const { ExecutionStore } = await import("../storage/execution-store.js");
    const { HostBackupSources } = await import("../storage/host-backup-sources.js");
    const { RcloneExporter } = await import("../storage/rclone-exporter.js");

    // A backup is a read-only export: it does not need the host lease, and
    // requiring it would make a backup impossible while the host is running.
    const store = ExecutionStore.openReadOnly(dataRoot());
    try {
      const objects = new ContentObjectStore(join(dataRoot(), "objects"));
      const sources = new HostBackupSources({
        store,
        sessionsDirectory: join(dataRoot(), "sessions"),
        memoryDirectory: join(dataRoot(), "memory"),
      });
      // "It snapshots SQLite using the backup API and copies immutable objects, native
      // sessions and reachable Memory commits… A manifest binds the database cut, files,
      // hashes and policy metadata." The objects and the policy fingerprint are what the
      // caller can obtain and the service cannot: it holds the object store but not the
      // policy table. Passing empty values here produced a manifest that claimed a
      // complete backup and carried no payloads and no policy state.
      const { PolicyStore } = await import("../storage/policies.js");
      const policies = new PolicyStore(store);
      const storedObjects = await objects.list();
      const policyRevision = policies.currentRevision();
      const policyMetadata: Record<string, string> = policyRevision.length === 0 ? {} : { revision: policyRevision };
      // The host is the only writer, so a cut is reached by waiting for the
      // database to be idle rather than by stopping it.
      const service = new BackupService(dataRoot(), objects, async () => true);
      // `docs/storage.md`: "Remote export invokes rclone against a user-configured crypt
      // remote… Remote failure marks that export failed without blocking execution or
      // deleting the local bundle." The remote is configuration, so a host with none
      // performs the local export and says so rather than pretending to have copied.
      const remote = configuredRcloneRemote(dataRoot());
      const exported = remote === undefined
        ? await service.export({
          destination: "local",
          outputDirectory: destination,
          objects: storedObjects,
          policyMetadata,
          sources,
        })
        : await service.export({
          destination: "remote",
          outputDirectory: destination,
          objects: storedObjects,
          policyMetadata,
          sources,
          remote: new RcloneExporter("rclone", remote),
        });
      return { bundlePath: exported.bundlePath, state: exported.state, manifest: exported.manifest };
    } finally {
      await store.close();
    }
  },

  /**
   * Verifies a backup bundle into a root the caller names.
   *
   * `docs/storage.md` §Storage Extension and backup: "Restore verifies all hashes into a
   * new private root, refuses an active destination and requires explicit user activation.
   * It does not merge histories or activate restored work automatically." The service owns
   * every one of those rules, so this reads the bundle and hands the destination over
   * rather than re-deriving the checks; the destination is deliberately not the current
   * data root, because the service refuses its own root.
   */
  async restore(bundlePath: string, destination: string) {
    const { BackupService } = await import("../storage/backup.js");
    const { ContentObjectStore } = await import("../storage/content-objects.js");

    // The service's root is what it refuses to restore over, so the caller's own root is
    // the one it must be built with. Nothing is read from it.
    const service = new BackupService(dataRoot(), new ContentObjectStore(join(dataRoot(), "objects")), async () => true);
    const restoredRoot = await service.restore(bundlePath, destination);
    return { destination: restoredRoot, state: "restored" };
  },

  async probe(terms: string[]) {
    const { ExecutionStore } = await import("../storage/execution-store.js");
    const { PolicyStore } = await import("../storage/policies.js");
    const { buildProbeServices } = await import("../probe/services.js");

    // A search rebuilds the lexical index, which is a write to a derived table
    // rather than to the host's own state: it needs a writable handle but not the
    // host lease.
    const store = ExecutionStore.openForReader(dataRoot());
    try {
      const policies = new PolicyStore(store);
      const { ContentObjectStore } = await import("../storage/content-objects.js");
      const { RecordService } = await import("../storage/records.js");
      const services = buildProbeServices({
        store,
        // A reader resolves the published revisions from the durable rows: the
        // in-memory map is empty in a process that published nothing.
        durableStore: store,
        records: new RecordService(store, new ContentObjectStore(join(dataRoot(), "objects"))),
        authorize: (probeId, policyRef) => policies.authorizes(policyRef, "host-user", probeId, "read"),
      });
      await services.probes.ready();
      // The index is derived from the store, so a search over a database the host
      // has been writing needs the index brought up to date first.
      services.retrieval.reindex();
      const page = services.retrieval.search({
        need: terms.join(" "),
        queryTerms: terms,
        matchPolicy: { tolerance: "strict", desiredCandidates: 10 },
        temporalWeight: {
          basis: "recorded",
          referenceTime: new Date().toISOString(),
          influence: "prefer_near",
        },
      });
      return {
        queryId: page.queryId,
        total: page.total,
        truncated: page.truncated,
        // Probe records are held in memory by the store, so a search from a new
        // process finds nothing even when the host published records. Saying so is
        // better than returning an empty page that looks like "no matches".
        note:
          page.total === 0
            ? "Probe records are not persisted yet; a search from a separate process cannot see records the host published."
            : undefined,
        candidates: page.candidates.map((candidate) => ({
          probeId: candidate.probeId,
          revision: candidate.revision,
          brief: candidate.brief,
          matchedTerms: candidate.matchedTerms,
          occurrences: candidate.occurrences,
        })),
      };
    } finally {
      await store.close();
    }
  },

  async memory(action: string, rest: string[]) {
    const { buildMemoryServices, MEMORY_POLICY_REF, MEMORY_RESOURCE } = await import("../memory/services.js");
    const { PolicyStore } = await import("../storage/policies.js");
    const { ExecutionStore } = await import("../storage/execution-store.js");

    // Memory is a file-backed repository: it does not need the database. The
    // policy store does, and a data root with no database yet has no policies, so
    // the store is opened only when it exists and the policy check falls back to
    // the host user's own access.
    const hasDatabase = existsSync(join(dataRoot(), "state.sqlite"));
    const store = hasDatabase ? ExecutionStore.openReadOnly(dataRoot()) : undefined;
    try {
      const policies = store === undefined ? undefined : new PolicyStore(store);
      // `docs/memory.md` §Access Interface: the collection grant is the floor and "an
      // absent `policyRef` means ordinary shared Memory", while a document's own
      // policy is checked beside it and a historical revision is evaluated through
      // `authorizesRevision`. A reader that only asked the collection would serve a
      // restricted document's body, so this reuses the same gate as the host rather
      // than a weaker ID-only callback of its own.
      const memoryAuthorizes = (documentId: string, revision?: string): boolean => {
        if (policies === undefined) return true;
        const action = revision === undefined ? "write" : "read";
        if (!policies.authorizes(MEMORY_POLICY_REF, "host-user", MEMORY_RESOURCE, action)) return false;
        const documentPolicy = memory.policyOf(documentId, revision);
        if (documentPolicy === undefined) return true;
        return revision === undefined
          ? policies.authorizes(documentPolicy, "host-user", documentId, action)
          : policies.authorizesRevision(documentPolicy, revision, "host-user", documentId, action);
      };
      const memory = buildMemoryServices({
        repositoryDirectory: join(dataRoot(), "memory"),
        subscriptionStore: store,
        authorize: memoryAuthorizes,
      });

      if (action === "read") {
        const documentId = rest[0];
        if (documentId === undefined) {
          throw new Error("memory read needs a document ID");
        }
        const read = await memory.store.read({ documentId });
        return {
          ...read,
          // The store keeps its history in memory, so a read from a separate
          // process cannot see a document another process wrote. Saying so is
          // better than returning "unavailable", which reads as "no such document".
          ...(read.available
            ? {}
            : {
                note: "Memory is not persisted yet; a read from a separate process cannot see documents another process wrote.",
              }),
        };
      }
      if (action === "links") {
        const documentId = rest[0];
        if (documentId === undefined) {
          throw new Error("memory links needs a document ID");
        }
        return {
          outgoing: await memory.links.outgoing(documentId, {
            authorize: (targetId: string, targetRevision?: string) => memoryAuthorizes(targetId, targetRevision),
          }),
          incoming: await memory.links.incoming(documentId, {
            // `docs/memory.md` §Documents and links: "Queries authorize the source
            // and target before exposing link metadata or counts." The sources are
            // checked through the same gate as every other reader, at the revision
            // the query resolves, rather than by the collection alone.
            authorize: (sourceId: string, sourceRevision?: string) => memoryAuthorizes(sourceId, sourceRevision),
          }),
        };
      }
      if (action === "change") {
        const documentId = rest[0];
        const markdown = rest[1];
        if (documentId === undefined || markdown === undefined) {
          throw new Error("memory change needs a document ID and the new Markdown");
        }
        const revision = await memory.store.change({
          requestId: `cli-${Date.now()}`,
          expectedRepositoryRevision: memory.store.currentRevision(),
          edits: [{ documentId, markdown }],
          rationale: "changed from the command line",
        });
        return { ...revision };
      }
      throw new Error(`unknown memory action: ${action}`);
    } finally {
      await store?.close();
    }
  },

  async archive(reference: string) {
    const { ExecutionStore } = await import("../storage/execution-store.js");
    const { ContentObjectStore } = await import("../storage/content-objects.js");
    const { RecordService } = await import("../storage/records.js");
    const { PolicyStore } = await import("../storage/policies.js");
    const { buildArchiveService } = await import("../storage/archive-services.js");
    const { parseReference } = await import("../storage/reference.js");
    const { executionOfPolicy } = await import("../host/execution-policy.js");

    // Archiving writes: it moves a payload and records where it went, so it needs
    // a writable handle. It does not need the host lease, because it does not
    // change the host's own state.
    const store = ExecutionStore.openForReader(dataRoot());
    try {
      const objects = new ContentObjectStore(join(dataRoot(), "objects"));
      const records = new RecordService(store, objects);
      const policies = new PolicyStore(store);
      const archive = buildArchiveService({
        root: dataRoot(), store, objects, records, policies, resourceOfPolicy: executionOfPolicy,
      });

      const parsed = parseReference(reference);
      const row = records.describe(parsed.id, parsed.revision, () => true);
      if (row === undefined) {
        throw new Error(`the record is not published: ${reference}`);
      }
      const entry = await archive.archive({
        reference,
        sha256: row.sha256,
        active: false,
        originalLocator: row.sha256,
      });
      return { reference: entry.reference, bundleLocator: entry.bundleLocator, state: entry.state };
    } finally {
      await store.close();
    }
  },

  /**
   * The first-use path.
   *
   * `docs/run-lifecycle.md` §Run Executable: "`onboard` does not submit a control
   * action: it writes configuration and verifies it." The interactive flow asks one
   * question at a time; `--non-interactive` takes every answer from a flag, and the
   * credential arrives on standard input so it never appears in the process table.
   */
  /**
   * The `ohara pi` family.
   *
   * `docs/pi-extensions.md` §Command family: the host defines the operations, validates
   * each argument and owns the help text. The service behind this is where the fetch
   * policy and the grant are enforced, so a missing grant is refused here and a
   * disallowed host is refused there.
   */
  async extension(operation: ExtensionOperation): Promise<Record<string, unknown>> {
    const { ExtensionService } = await import("../pi/extensions.js");
    const { GrantRegistry } = await import("../pi/installation-grant.js");
    const { readFetchPolicy } = await import("./extension-policy.js");
    // One registry per process, and no issuer: a CLI run can drain grants another
    // component of the same process issued, but nothing in this process issues any. That
    // is the honest shape while the application's assisted flow is unbuilt.
    const grants = new GrantRegistry({ clock: () => new Date().toISOString() });
    const service = new ExtensionService({
      dataRoot: dataRoot(),
      // The policy is "configured explicitly in the configuration file, not inherited
      // from an environment variable the host happens to have", so it is read from the
      // document rather than from `process.env`.
      fetchPolicy: readFetchPolicy(dataRoot()),
      // No grant survives the CLI process: a grant "lives for the conversation that
      // requested it and is discarded when that conversation ends", so a write from a
      // shell has nothing to present and is refused.
      // `docs/pi-extensions.md` §Installation credential: "The grant is issued when the
      // application opens the assisted-installation conversation… It lives for the
      // conversation that requested it and is discarded when that conversation ends."
      //
      // The registry is process-local for that reason: an `ohara pi` invocation is not the
      // `docs/pi-extensions.md` §Installation credential: "The grant is issued when the
      // application opens the assisted-installation conversation… It lives for the
      // conversation that requested it and is discarded when that conversation ends."
      //
      // The registry is process-local for that reason, and an `ohara pi` invocation has no
      // issuer: nothing in this process calls `issue`, so `allows` refuses on its first
      // line. That is the contract working, and it is stated plainly here rather than
      // dressed up as a rule the process could satisfy. The assisted path is the
      // application's, and its UI does not exist yet (recorded in the plan).
      conversationId: `cli-${process.pid}`,
      grantAllows: (grantId, extensionId, field, conversationId) =>
        grants.allows(grantId, extensionId, field, conversationId),
      runCommand: async (command) => {
        const { spawn } = await import("node:child_process");
        return await new Promise((resolve) => {
          const child = spawn(command, { shell: true, cwd: join(dataRoot(), "pi-extensions") });
          let stdout = "";
          child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
          child.on("error", () => resolve({ exitCode: 127, stdout }));
          child.on("close", (code) => resolve({ exitCode: code ?? 1, stdout }));
        });
      },
    });
    return { ...await service.execute(operation) };
  },

  async onboard(options: OnboardOptions): Promise<Record<string, unknown>> {
    const { OnboardingService } = await import("./onboarding.js");

    const service = new OnboardingService({
      dataRoot: dataRoot(),
      environment: process.env,
      // "One real completion on the chosen model", through the runtime `provider-target.ts` builds from
      // the same registration a launch makes — the same library, its own instance, because the session
      // port owns the runtime its sessions run on and a verification must not open one on it. The
      // credential the run was handed; a resumed run was not handed one,
      // so the step that needs it is skipped and the store's value is used instead.
      //
      // Which provider and model the completion goes to is decided in `provider-target.ts`,
      // and that is where a check belongs: the refusals a launch can reach are facts about
      // resolution, and a check of them there never reaches this network call.
      verify: async (profile) => {
        const { runtime, model } = await verificationTargetOf(profile, process.env);
        try {
          const message = await runtime.completeSimple(model, {
            messages: [{ role: "user", content: "Reply with the single word: ready", timestamp: Date.now() }],
          });
          // A failure reported inside the response is still a failure: the provider
          // answered, and what it answered was that the call did not work.
          if (message.stopReason === "error") {
            throw new Error(`verification_failed: ${message.errorMessage ?? "the provider reported an error"}`);
          }
        } catch (error) {
          // The provider's own message, rethrown rather than paraphrased: the whole
          // point of step 6 is that the user sees what the provider said.
          if (error instanceof Error) throw error;
          throw new Error(`verification_failed: ${String(error)}`);
        }
      },
    });

    // §Resumability: "An interrupted run resumes at the first incomplete step." The
    // resuming happens inside `complete`, which reads the progress record and skips the
    // steps already in it — the record outlives the process that wrote it, so a second
    // CLI run continues rather than restarting.

    if (options.nonInteractive) {
      const credential = options.credentialStdin === true
        ? await readStandardInput()
        : process.env[options.credentialEnv ?? ""] ?? "";
      return {
        ...await service.complete({
          provider: options.provider ?? "",
          model: options.model ?? "",
          credential,
          mode: options.mode,
        }),
      };
    }

    // The interactive flow: one question at a time, and nothing written until the
    // answers are complete. A terminal that is not interactive cannot answer, so the
    // run says so instead of blocking on a prompt nobody will see.
    if (!process.stdin.isTTY) {
      return {
        // No profile id: this run wrote nothing, so naming one would report a section it never made.
        profileId: "",
        model: "",
        outcome: "failed",
        error: { code: "not_interactive", message: "No terminal is attached; use --non-interactive." },
        latencyMs: 0,
        nextCommand: "ohara onboard --non-interactive --accept-risk --provider <id> --model <id> --credential-stdin",
      };
    }
    // `docs/run-lifecycle.md` §Output mode: the report is text when stdout is a terminal and one object when
    // it is not, and "the prompts a piped run still needs go to the terminal's stderr". So the session writes
    // to whichever stream the person is reading, and a redirected stdout carries nothing but the object.
    const { runOnboardingSession } = await import("./onboarding-session.js");
    const { createStyle, colourWanted } = await import("./terminal-style.js");
    const toTerminal = process.stdout.isTTY === true ? process.stdout : process.stderr;
    return {
      ...await runOnboardingSession({
        service,
        terminal: { input: process.stdin, output: toTerminal },
        dataRoot: dataRoot(),
        environment: process.env,
        style: createStyle({ colour: colourWanted(toTerminal, process.env) }),
      }),
    };
  },

  /**
   * Checks whether a declared profile works, and reports what resolving it found.
   *
   * `docs/run-lifecycle.md` §Run Executable: "`verify` asks whether a profile the document already holds
   * will work. It is not a control action and writes no run." `docs/onboarding.md` §What a verification
   * costs owns the difference `--live` makes: resolving is free, and only a resolved profile is sent the
   * billable completion.
   */
  async verify(options: VerifyOptions) {
    const { OnboardingService } = await import("./onboarding.js");
    const service = new OnboardingService({
      dataRoot: dataRoot(),
      environment: process.env,
      // The same completion a launch makes, through the runtime `provider-target.ts` builds from the same
      // registration. A verification that used a second construction would prove a different path works.
      verify: async (profile) => {
        const { runtime, model } = await verificationTargetOf(profile, process.env);
        const message = await runtime.completeSimple(model, {
          messages: [{ role: "user", content: "Reply with the single word: ready", timestamp: Date.now() }],
        });
        if (message.stopReason === "error") {
          throw new Error(`verification_failed: ${message.errorMessage ?? "the provider reported an error"}`);
        }
      },
    });

    // `--all` and a bare run both check the document, and both answer with one row per profile. Only a
    // named profile is a single answer, which is what `--profile` asked for.
    const report = await service.verify({
      ...(options.profile === undefined ? {} : { profileId: options.profile }),
      live: options.live,
    });
    const reports = Array.isArray(report) ? report : [report];

    if (options.interactiveOutput === true) {
      const { reportVerify } = await import("./onboarding-session.js");
      const { createStyle, colourWanted } = await import("./terminal-style.js");
      reportVerify({
        terminal: { input: process.stdin, output: process.stdout },
        style: createStyle({ colour: colourWanted(process.stdout, process.env) }),
        reports,
        live: options.live,
      });
    }
    return { reports };
  },

  async scenario(options: { packId: string; seed: string; port?: number }) {
    const { ScenarioHost } = await import("../scenarios/scenario-host.js");
    // The built SPA is what a browser opens; without it the host would answer
    // the enrollment URL with a 404 and look like a broken scenario.
    const host = await ScenarioHost.open({
      packId: options.packId, seed: options.seed, port: options.port ?? 0,
      ...workspaceAssets(),
    });
    // The host stays alive for the browser session; the process is the host.
    const shutdown = (): void => { void host.close().finally(() => process.exit(0)); };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return {
      origin: host.origin,
      workspaceUrl: host.workspaceUrl(),
      packId: options.packId,
      seed: options.seed,
      source: "scripted-session",
    };
  },

  async tool(path: string, argv: string[]) {
    const { InvocationEntry } = await import("../tools/invocation-entry-runner.js");
    const { loadCatalogView } = await import("../tools/catalog-view.js");
    // The catalog comes from the toolset root, the same root `_` reads, so the two entry points cannot
    // disagree about what is registered. The scope does not: `docs/tool-execution.md` §Capability
    // enforcement makes it the execution's grant, and a scope the catalog derived from the traits it
    // checks admits everything they declare. The subcommand names no execution, so there is no scope to
    // pass, and this entry point runs what the catalog registers without claiming a grant for it. The
    // docs' "checks the resolved path against the execution's `commandPaths`" is therefore unimplemented
    // here, and is recorded as this phase's open gap rather than faked by a permissive scope.
    const view = loadCatalogView(process.env["OHARA_TOOLSET_ROOT"] ?? join(dataRoot(), "toolset"));
    const entry = new InvocationEntry(view);
    const result = await entry.run(path, argv);
    // A child killed by a signal has no exit code. The CLI contract reports one
    // number, so a terminated child is reported as a rejected action rather than
    // as an arbitrary code that would look like the child's own.
    //
    // `docs/tool-execution.md` §Capability enforcement: "Output limits,
    // truncation flags and authorized result references apply to native tool
    // results as well as application tools." The flag travels with the output,
    // because a caller that cannot see it reads a cut result as the child's
    // whole output.
    return {
      exitCode: result.exitCode ?? EXIT_CODES.rejected,
      stdout: result.truncated === true
        ? `${result.stdout}\n[ohara: output truncated at the configured ceiling]`
        : result.stdout,
    };
  },
};

const result = await runExecutable(process.argv.slice(2), dependencies).catch((error: unknown) => {
  const message = error instanceof HostUnavailableError ? error.message : String(error);
  return { exitCode: 3, stdout: JSON.stringify({ code: "host_unavailable", message }) };
});

process.stdout.write(`${result.stdout}\n`);
process.exitCode = result.exitCode;

/**
 * Parses a record reference, or reports that it names nothing.
 *
 * A reference that does not parse is not an error to report to the model: it
 * names no record, which is the same answer as a reference to a record the host
 * does not hold.
 */
function parseReferenceOrUndefined(reference: string): { id: string; revision: string } | undefined {
  try {
    return parseReference(reference);
  } catch {
    return undefined;
  }
}

/**
 * The asset directory to hand a host, or no option at all when there is none.
 *
 * The host reports a missing directory rather than serving an empty one, so the
 * option is left out instead of being passed as `undefined`: an unconfigured host
 * answers every asset request with `no assets are configured`.
 */
function workspaceAssets(): { assetsDirectory?: string } {
  const directory = resolveWorkspaceAssets({ moduleDirectory: import.meta.dirname, executablePath: process.execPath });
  return directory === undefined ? {} : { assetsDirectory: directory };
}

/**
 * The installed Web Search extension's directory, or `undefined` when absent.
 *
 * `docs/tool-execution.md` §Web Search extension names `pi-web-access` as the
 * upstream extension. A deployment without the package loads no extension
 * rather than a stub: a stub would report the tool as present and then fail
 * every call, which is the "absent tool" the contract says not to report.
 */
function resolveWebSearchExtension(): string | undefined {
  const candidate = join(process.cwd(), "node_modules", "pi-web-access", "dist");
  return existsSync(candidate) ? candidate : undefined;
}
