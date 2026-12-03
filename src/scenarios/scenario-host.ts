import { ScenarioError } from "./scenario-error.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostServer, type HostServerOptions } from "../host/server.js";
import { ObservationEndpoint, type ObservationEndpointOptions } from "../host/observation.js";
import { connectionLimitsFrom } from "../host/connection-limits.js";
import { InMemoryPairingTokens } from "../host/pairing.js";
import { inputEditorFor, seedInputs } from "../host/inputs.js";
import { seedConfiguration } from "../host/configuration-file.js";
import { replaceProfileSection } from "../cli/onboarding.js";
import { profileRefFor } from "../cli/configured-profile.js";
import { ConfigurationFileService, configurationRevision } from "../host/configuration-service.js";
import { AuditLog } from "../storage/audit-log.js";
import { CursorCodec } from "../storage/cursor.js";
import { ScenarioKernel } from "./scenario-kernel.js";
import { loadScenarioPack } from "./feature-packs.js";
import { publishStoredEvents } from "../host/observation-events.js";
import type { ScenarioDevelopmentCommand } from "./development-protocol.js";

export interface ScenarioHostOptions {
  packId: string;
  seed: string;
  port: number;
  /** An owned temporary root; the factory never reuses a real data root. */
  root?: string;
  /** The built web assets; without them the host serves no page. */
  assetsDirectory?: string;
}

/**
 * The isolated development host.
 *
 * It composes the same host, observation and control surfaces an ordinary host
 * uses, and replaces only the session decision source. The data root is a
 * temporary directory the factory owns and removes, so a scenario can never
 * write into the user's real data.
 *
 * Loading another pack replaces the kernel behind the same origin, so a browser
 * keeps its enrollment while the dataset it observes is rebuilt.
 */
export class ScenarioHost {
  readonly #root: string;
  readonly #ownsRoot: boolean;
  readonly #pairing: InMemoryPairingTokens;
  readonly #server: HostServer;
  readonly #observation: ObservationEndpoint;
  #kernel: ScenarioKernel;
  #packId: string;
  #seed: string;
  /** Which dataset generation is serving; a reset starts a new one. */
  #dataset = 0;
  readonly #origin: string;
  #closed = false;
  /** Settlements in flight, so a caller can await one instead of polling. */
  readonly #settlements = new Map<string, Promise<void>>();

  private constructor(options: {
    root: string; ownsRoot: boolean; server: HostServer; observation: ObservationEndpoint;
    kernel: ScenarioKernel; origin: string; packId: string; seed: string; pairing: InMemoryPairingTokens;
  }) {
    this.#root = options.root;
    this.#ownsRoot = options.ownsRoot;
    this.#server = options.server;
    this.#observation = options.observation;
    this.#kernel = options.kernel;
    this.#origin = options.origin;
    this.#packId = options.packId;
    this.#seed = options.seed;
    this.#pairing = options.pairing;
  }

  static async open(options: ScenarioHostOptions): Promise<ScenarioHost> {
    const ownsRoot = options.root === undefined;
    const root = options.root ?? await mkdtemp(join(tmpdir(), "ohara-scenario-host-"));
    let server: HostServer | undefined;
    let observation: ObservationEndpoint | undefined;
    let host: ScenarioHost | undefined;
    let kernel: ScenarioKernel | undefined;
    try {
      kernel = await ScenarioKernel.open({ root, packId: options.packId, seed: options.seed });
      const pairing = new InMemoryPairingTokens();
      // Every option reads through the host's current kernel rather than
      // capturing the one that existed at open time. A replacement closes the
      // previous kernel, so a captured reference would answer every later
      // request from a closed database.
      const current = (): ScenarioKernel => {
        if (host === undefined) throw new ScenarioError("scenario_closed");
        return host.kernel;
      };
      // First run writes the two input placeholders and the configuration document, which is what
      // `docs/views/app-configuration.md` §Configuration file makes one act. Without it the host
      // serves a data root the application can read but that holds nothing to read: the input editor
      // would open on a missing file and the New Run dialog would report an unresolved profile for
      // every scenario, which is a fact about this harness rather than about the scenario.
      //
      // The scenario harness supplies the profile the seed no longer declares. A compiled seed cannot:
      // which provider a data root uses is a fact about the instance, and §Configuration file says so.
      // A scenario is the one host that can state it, because it is itself the instance — a scripted
      // run needs a launchable profile for the reader to reach the behaviour under test.
      seedInputs(root);
      seedConfiguration(root);
      seedScenarioProfile(root);
      const hostOptions: HostServerOptions = {
        port: options.port,
        pairing,
        ...(options.assetsDirectory === undefined ? {} : { assetsDirectory: options.assetsDirectory }),
        // `docs/views/workspace-editor.md` §Target routing gives the two inputs one write path.
        // The scenario host serves the same route a real host does, over its own data root, so an
        // editor opened against a scripted host is not claiming a capability it lacks.
        inputs: inputEditorFor(root),
        // `docs/host-connection-protocol.md` §HTTP surface lists the read and the
        // revision-checked update, and `docs/views/app-configuration.md` makes the file the only
        // representation: the panel edits it and the host reads it. Serving the route over the
        // same root the inputs live in is what lets a scenario reach a resolved model profile.
        configuration: new ConfigurationFileService(root),
        configurationRevision: () => configurationRevision(new ConfigurationFileService(root).read().text),
        // `docs/storage.md` §Audit log makes `configuration` a subject kind whose entry commits
        // with the change, and a scenario host that served a save without recording one would be
        // claiming a guarantee this build does not keep on that path.
        auditConfigurationSave: ({ revision, previousRevision }) => {
          const log = new AuditLog(current().store);
          log.append({
            subjectKind: "configuration",
            subjectId: "config.toml",
            revision,
            actorId: "host-user",
            at: new Date().toISOString(),
            change: { previousRevision },
          });
        },
        get control() { return current().control; },
        get store() { return current().store; },
        // The session list authorizes each row against the execution's own policy, and the scenario
        // publishes those into the kernel's store; a host given none would refuse to list anything.
        get policies() { return current().policies; },
        get development() {
          return {
            describe: () => current().describe(),
            execute: (command: ScenarioDevelopmentCommand) => ScenarioHost.#execute(host!, command),
          };
        },
        readRecord: (principal, id, revision) => current().readRecord(principal, id, revision),
        settleStop: (executionId) => {
          // The settlement is recorded so a caller can await it rather than
          // poll for the state to change.
          const pending = current().settleStops();
          // The host starts the settlement without awaiting it, so a rejection
          // would surface as an unhandled rejection and take the process down.
          // Attaching a handler here marks it handled; the awaiter still sees
          // the failure, because it awaits the original promise.
          void pending.catch(() => undefined);
          // The entry is dropped once the settlement finishes: a host that kept
          // every settlement it ever ran would grow without bound, and the
          // settled state is already readable from the control service.
          const forget = (): void => {
            if (host!.#settlements.get(executionId) === pending) host!.#settlements.delete(executionId);
          };
          void pending.then(forget, forget);
          host!.#settlements.set(executionId, pending);
          return pending;
        },
      };
      server = new HostServer(hostOptions);
      const published = await server.listen();
      const cursors = await CursorCodec.open(join(root, "runtime"));
      const observationOptions: ObservationEndpointOptions = {
        server: server.server!,
        cursors,
        origin: published.origin,
        authenticate: (token) => (token === server!.credential ? "host-user" : undefined),
        authorize: (principal, runId) => current().authorizeExecution(principal, runId),
        authorizationRevisionOf: () => current().authorizationRevision,
        readSnapshot: (principal, runId) => current().snapshot(principal, runId),
        readEvents: (principal, runId, afterSequence, throughSequence) =>
          current().events(principal, runId, afterSequence, throughSequence),
        // Events are published under the run, so a connection attached to a
        // child has to match them against the run that child belongs to.
        rootRunOf: (runId) => current().rootRunOf(runId),
        // The scenario host has no configuration document of its own, so it serves the
        // protocol's defaults rather than reading a second source.
        limits: connectionLimitsFrom(),
        get store() { return current().store; },
      };
      observation = new ObservationEndpoint(observationOptions);
      host = new ScenarioHost({
        root, ownsRoot, server, observation, kernel, origin: published.origin,
        packId: options.packId, seed: options.seed, pairing,
      });
      // The event wiring belongs to the kernel that is serving, so it is
      // installed per kernel rather than once for the host.
      host.#wireEvents(kernel);
      return host;
    } catch (error) {
      await observation?.close().catch(() => undefined);
      await server?.close().catch(() => undefined);
      // The kernel is closed through the host when the host exists, and
      // directly when the failure came before it was assigned: a store left
      // open holds the host lease, so the next attempt would fail.
      if (host !== undefined) await host.kernel.close().catch(() => undefined);
      else await kernel?.close().catch(() => undefined);
      // The cleanup targets only a root this factory created, and only one under
      // the temporary directory: a computed path is not a path to delete.
      if (ownsRoot && root.startsWith(join(tmpdir(), "ohara-scenario-host-"))) {
        await rm(root, { recursive: true, force: true });
      }
      throw error;
    }
  }

  /**
   * Publishes one kernel's events over the host's socket.
   *
   * A replacement kernel is a different store, so it needs its own wiring; the
   * previous kernel's listener dies with it.
   */
  #wireEvents(kernel: ScenarioKernel): void {
    publishStoredEvents(kernel.store, this.#observation);
  }

  static async #execute(host: ScenarioHost, command: ScenarioDevelopmentCommand): Promise<unknown> {
    switch (command.kind) {
      case "step": await host.#kernel.step(); return host.#kernel.describe();
      case "run_until": await host.#kernel.runUntil(command.gate); return host.#kernel.describe();
      case "release": host.#kernel.release(command.gate); return host.#kernel.describe();
      case "reset": await host.#load(host.#packId, host.#seed); return host.#kernel.describe();
      case "load": await host.#load(command.packId, command.seed); return host.#kernel.describe();
    }
  }

  /**
   * Replaces the dataset behind the same origin.
   *
   * The replacement opens the same data root, and opening a store takes the host
   * lease, so the previous kernel must release it first. A failed load leaves the
   * previous dataset serving: a host with no kernel would answer every request
   * with an internal error.
   *
   * Each load gets its own dataset directory. `docs/testing/agent-scenario-generator.md`
   * §Development controller: "Reset cancels only owned fixture work and replaces
   * only that fixture's isolated state." Reopening the same directory kept every
   * persisted row, so a reset replayed the program against the previous run's
   * invocations and goals — the fixture's state was not replaced, and a replay
   * could not reach the position the first run had.
   */
  async #load(packId: string, seed: string): Promise<void> {
    if (this.#closed) throw new ScenarioError("scenario_closed");
    // Validate before tearing anything down, so an unknown pack is a rejected
    // command rather than a host that lost its dataset.
    loadScenarioPack(packId, { seed });
    const previous = this.#kernel;
    await previous.close();
    this.#dataset += 1;
    try {
      this.#kernel = await ScenarioKernel.open({ root: this.#datasetRoot(), packId, seed });
    } catch (error) {
      // The previous kernel is already closed; reopen it so the host keeps
      // serving something rather than failing every later request.
      this.#kernel = await ScenarioKernel.open({
        root: this.#datasetRoot(),
        packId: this.#packId,
        seed: this.#seed,
      });
      this.#wireEvents(this.#kernel);
      throw error;
    }
    this.#wireEvents(this.#kernel);
    this.#packId = packId;
    this.#seed = seed;
  }

  /** The directory one dataset generation owns. */
  #datasetRoot(): string {
    return join(this.#root, `dataset-${this.#dataset}`);
  }

  /**
   * Waits for the settlement of a stop the host accepted.
   *
   * The in-flight promise is the only thing this map holds; once it finishes the
   * settled state is read from the control service rather than kept here, so
   * the host does not grow a second ledger of what it already reports.
   *
   * A stop that was never accepted is an error, not a silent success: awaiting
   * nothing would resolve immediately and let a caller conclude the stop had
   * settled when nothing had run. An execution that reached `stopped` through
   * an accepted stop is the one case that answers without a promise, because
   * the settlement it is asking about already happened.
   */
  async settled(executionId: string): Promise<void> {
    const pending = this.#settlements.get(executionId);
    if (pending !== undefined) {
      await pending;
      return;
    }
    // Only `stopped` means a stop settled. `completed`, `failed` and
    // `interrupted` are terminal too, but none of them is the settlement of a
    // stop this host accepted, so reporting them as one would answer a
    // question the caller did not ask.
    if (this.#kernel.control.stateOf(executionId) === "stopped") return;
    throw new ScenarioError("scenario_stop_not_accepted");
  }

  get origin(): string { return this.#origin; }
  get kernel(): ScenarioKernel { return this.#kernel; }

  /** The enrollment URL a browser opens; the pairing token is in the fragment. */
  workspaceUrl(): string {
    const token = this.#pairing.issue();
    // The run is named in the query so the page attaches to the scenario it was
    // enrolled for; the token stays in the fragment and never reaches a referrer.
    return `${this.#origin}/?run=${encodeURIComponent(this.#kernel.runId)}#pair=${encodeURIComponent(token)}`;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#observation.close();
    await this.#server.close();
    await this.#kernel.close();
    if (this.#ownsRoot) {
      if (!this.#root.startsWith(join(tmpdir(), "ohara-scenario-host-"))) throw new Error("invalid scenario host cleanup path");
      await rm(this.#root, { recursive: true, force: true });
    }
  }
}

/**
 * Declares the profile a scripted run launches with, and names it for the host.
 *
 * A scenario is the one host that can state which provider a data root uses: the compiled seed cannot,
 * because `docs/views/app-configuration.md` §Configuration file makes that a fact about the instance
 * rather than a product decision. Here the instance is the scenario, and a reader opening it reaches
 * the behaviour under test rather than a dialog reporting an unresolved profile.
 *
 * The values are ones the catalog serves, so the New Run dialog resolves rather than refusing: a
 * scenario harness that named an unserved one would fail every lane with a fact about Pi's catalog.
 * Written through the same helper onboarding uses, so the section and the launch's reference are
 * produced by one writer rather than two literals that could drift apart.
 *
 * The name reaches the launch through `OHARA_MODEL_PROFILE`, which is how a scripted host states one
 * profile for every launch it runs: a launch names the profile it runs, and this host has one name.
 */
function seedScenarioProfile(dataRoot: string): void {
  const service = new ConfigurationFileService(dataRoot);
  const current = service.read();
  if (current.unreadable !== undefined) return;
  // An existing file is never overwritten: §Configuration file says a data root's own writing is not
  // something the host may replace, and a scenario that did would discard the document under test.
  if (current.text.includes("[profiles.")) return;
  const withProfile = replaceProfileSection(current.text, {
    profileId: SCENARIO_PROFILE_ID,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    credentialRef: "ohara://credential/anthropic",
  });
  service.save(current.revision, withProfile);
  process.env["OHARA_MODEL_PROFILE"] = profileRefFor(SCENARIO_PROFILE_ID);
}

/** The section id a scenario declares. One name, so the writer and the launch's reference agree. */
const SCENARIO_PROFILE_ID = "anthropic";
