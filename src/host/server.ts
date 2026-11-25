/**
 * Serves the local HTTP control surface and the built SPA assets.
 *
 * Mutating operations require a matching Origin. Host validation rejects
 * non-loopback hostnames to resist DNS rebinding. JSON failures contain a
 * `code`, a safe `message` and an optional request ID.
 */

import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { HostEndpoint, type PublishedEndpoint } from "./endpoint.js";
import { originTrustOf, type OriginTrust } from "./origin-trust.js";
import type { ExecutionStore } from "../storage/execution-store.js";
import type { PolicyStore } from "../storage/policies.js";
import type { DiagnosticStore, RecordedOutcome } from "../storage/diagnostics.js";
import type { ConfigurationFileService } from "./configuration-service.js";
import type { AuthenticatedUser, EditableInput, InputRevision } from "./inputs.js";
import {
  parseUnifiedSearchRequest,
  UnifiedCursorError,
  UnifiedRequestError,
  type UnifiedSearch,
  type UnifiedResult,
} from "../search/unified.js";
import { parseScenarioDevelopmentCommand, type ScenarioDevelopmentSurface } from "../scenarios/development-protocol.js";
import {
  parseSessionSelection,
  QueryCursorError,
  QueryRequestError,
  WorkspaceQuery,
} from "./workspace-query.js";
import { authorizesPolicy, executionPolicyRef } from "./execution-policy.js";
import {
  ControlError,
  type ControlFailureCode,
  type ControlOutcome,
  type ControlService,
  type ExecutionAction,
} from "../run/control.js";

export interface AuthorizedRecordBody {
  id: string;
  revision: string;
  kind: string;
  encoding: "utf8" | "base64";
  body: string;
}

export interface HostServerOptions {
  port: number;
  control: ControlService;
  runtimeDirectory?: string;
  assetsDirectory?: string;
  /** The durable store, when the host has one; used to persist control state. */
  store?: ExecutionStore;
  /**
   * The policy store the session list authorizes against.
   *
   * `docs/host-connection-protocol.md` §HTTP surface requires a workspace query's rows to be
   * "filtered before pagination or projection", so the route needs a grant per execution rather
   * than the mere existence of a row. A host given a store but no policy store cannot answer that
   * question, and it says so instead of listing rows no grant was checked against.
   */
  policies?: PolicyStore;
  /**
   * Issues a one-time pairing token for a browser to exchange.
   *
   * The host writes the token into the workspace URL; the browser posts it back
   * once and receives the session bearer token. A token is consumed on first use,
   * so a leaked URL cannot be replayed.
   */
  pairing?: PairingTokens;
  /** Installed only by the isolated local scenario host factory. */
  development?: ScenarioDevelopmentSurface;
  /** Resolves metadata and content only after authorizing this principal at a concrete revision. */
  readRecord?(principalId: string, id: string, revision: string): Promise<AuthorizedRecordBody | undefined>;
  /**
   * The Unified Search this host serves.
   *
   * `docs/host-connection-protocol.md` §HTTP surface lists `POST /api/search`
   * and §Negotiation names `unified_search` as a capability. The route and the
   * advertisement arrive together: a host that advertised the capability
   * without serving the route would make a client's feature check succeed where
   * the request then fails, which is the one thing negotiation exists to
   * prevent.
   */
  search?: Pick<UnifiedSearch, "search">;
  /**
   * Settles a stop the host accepted, once the work it owns has been cancelled.
   *
   * The host owns this step: a caller that had to settle its own stop would be
   * doing the host's work, and a real client never calls it.
   */
  settleStop?(executionId: string): Promise<void>;
  /**
   * Records what the host did while serving a request.
   *
   * `docs/storage.md` §Diagnostic records gives this store two sources and says
   * `source: "host"` covers "errors, failed reads, rejected writes and unexpected
   * states". The host is the only writer that can observe those, so it writes them
   * itself rather than leaving the store to a caller who would have to reconstruct
   * what happened from a status code.
   */
  diagnostics?: DiagnosticStore;
  /**
   * The durable host identity, when the caller has one to give.
   *
   * `GET /api/host` reports it alongside the process's own `instanceId`, so a
   * client that reconnects after a restart knows it is the same host and a
   * different instance. A caller with no identity gets a fresh one, which is the
   * honest answer for a host that has never written one down.
   */
  hostId?: string;
  /**
   * The configuration revision `GET /api/host` reports.
   *
   * The hello carries it so a client can tell whether the configuration it holds is
   * the one the host is serving; a host with no configuration store reports the
   * initial revision rather than omitting the field.
   */
  configurationRevision?(): string;
  /**
   * Client origins this host admits besides its own.
   *
   * `docs/host-connection-protocol.md` §Discovery and trust: enrolled origins are matched
   * exactly against `trustedClientOrigins`, and everything else is refused with
   * `forbidden_origin`. Configuration rather than a flag, because the desktop's fixed
   * application origin is what a user enrols.
   */
  trustedClientOrigins?: readonly string[];
  /**
   * The configuration document, when the host has one to serve.
   *
   * `docs/host-connection-protocol.md` §HTTP surface lists both the read and the
   * revision-checked update. A host without the service answers 503 for both rather
   * than 404: the capability is absent, which is a different thing from a route that
   * does not exist.
   */
  configuration?: ConfigurationFileService;
  /**
   * Records a configuration save in the audit log.
   *
   * `docs/storage.md` §Audit log lists `configuration` as a subject kind and requires that
   * the entry commit with the change: a save the panel performed is a change to a durable
   * record, and the log is what answers who changed it.
   */
  auditConfigurationSave?(input: { revision: string; previousRevision: string }): void;
  /**
   * The user's own inputs, when this host serves them for editing.
   *
   * `docs/views/workspace-editor.md` §Target routing gives `about_me` and `whither` one write path:
   * "Whole-file replacement of a user-authored input". A host without the store answers 503 rather
   * than 404 — the capability is absent, which is a different thing from a route that does not
   * exist.
   */
  inputs?: InputEditor;
}

/** What the host reads and writes for an input edit. */
export interface InputEditor {
  read(kind: EditableInput, user: AuthenticatedUser): InputRevision | undefined;
  save(
    kind: EditableInput,
    user: AuthenticatedUser,
    expectedRevision: string,
    text: string,
  ): { kind: "saved"; current: InputRevision } | { kind: "conflict"; current: InputRevision | undefined };
}

/** One-time pairing tokens, consumed atomically on exchange. */
export interface PairingTokens {
  /** Issues a token and records it as unused. */
  issue(): string;
  /** Consumes a token; returns false when it is unknown or already used. */
  consume(token: string): boolean;
}

/**
 * The two inputs, by the segment a caller types.
 *
 * A closed map rather than a lookup by filename: `docs/run-lifecycle.md` §Inputs keeps the
 * reference segment and the filename apart on purpose, and matching the whole segment is what
 * stops the route from reading a file whose name merely resembles one of these.
 */
const INPUT_KINDS: Readonly<Record<string, EditableInput>> = { "about-me": "about-me", whither: "whither" };

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export class HostServer {
  readonly #options: HostServerOptions;
  readonly #endpoint: HostEndpoint;
  #server: Server | undefined;
  /**
   * The durable host identity `GET /api/host` reports.
   *
   * `docs/host-connection-protocol.md` §Negotiation names `hostId` and `instanceId`
   * separately: a restart changes the instance and not the host, which is why the
   * two cannot be one value. It is stable for the process because the identity it
   * describes outlives any one request; the data root is its home when one is named.
   */
  readonly #hostId: string;
  /**
   * The origin decision, built once because the same set answers HTTP and observation.
   *
   * It is created in `listen()` rather than in the constructor: the host's own origin is
   * whatever port it actually bound, which is not known until the socket is open.
   */
  #trust: OriginTrust | undefined;

  constructor(options: HostServerOptions) {
    this.#options = options;
    this.#endpoint = new HostEndpoint({
      port: options.port,
      ...(options.runtimeDirectory === undefined ? {} : { runtimeDirectory: options.runtimeDirectory }),
    });
    this.#hostId = options.hostId ?? `host-${randomUUID()}`;
  }

  async listen(): Promise<PublishedEndpoint> {
    const published = await this.#endpoint.listen();
    this.#trust = originTrustOf({
      ownOrigin: published.origin,
      ...(this.#options.trustedClientOrigins === undefined
        ? {}
        : { trustedClientOrigins: this.#options.trustedClientOrigins }),
    });
    const server = this.#endpoint.server!;
    server.on("request", (request, response) => {
      void this.#handle(request, response, published.origin);
    });
    this.#server = server;
    return published;
  }

  /** The underlying HTTP server, used to install the observation upgrade handler. */
  get server(): Server | undefined {
    return this.#server;
  }

  /**
   * The origin decision this host made, for the observation endpoint.
   *
   * The upgrade runs the same decision as an HTTP request; handing the endpoint this object
   * rather than its own copy is what makes "the same decision" literally true.
   */
  get originTrust(): OriginTrust {
    if (this.#trust === undefined) throw new Error("the host has not bound yet, so it has no origin to trust");
    return this.#trust;
  }

  /** The host-only local credential a CLI client authenticates with. */
  get credential(): string {
    return this.#endpoint.credential;
  }

  async close(): Promise<void> {
    await this.#endpoint.close();
    this.#server = undefined;
  }

  async #handle(request: IncomingMessage, response: ServerResponse, origin: string): Promise<void> {
    const url = new URL(request.url ?? "/", origin);

    if (!this.#isLoopbackHost(request.headers.host)) {
      this.#json(response, 403, { code: "forbidden_host", message: "the host serves loopback only" });
      return;
    }

    // `docs/host-connection-protocol.md` §Discovery and trust: the host's own origin is
    // always allowed, an enrolled client origin is matched exactly, anything else is refused.
    // A request that carries no Origin is not a browser request — the CLI sends none and
    // authenticates with the host-only credential — so it is admitted to the same
    // authentication the rest of the surface applies, not treated as a trusted origin.
    const requestOrigin = request.headers.origin;
    // `docs/host-connection-protocol.md` §Discovery and trust: the host's own origin is always allowed,
    // an enrolled client origin is matched exactly, anything else is refused. Two cases are not
    // origins, and the document names both.
    //
    // `Origin: null` is what a sandboxed frame and a `file://` page send, and it "is not a trusted
    // desktop identity" — refused for every method, not only for mutations. Admitting it for reads
    // would make every sandboxed document the desktop for every read the bearer token reaches.
    //
    // No Origin at all is a native client: "Native CLI requests without Origin use the host-only local
    // credential, not browser-session privileges." The credential admits it, and that includes a
    // mutation — otherwise the lane the document describes is one the host refuses.
    if (requestOrigin !== undefined && !this.originTrust.admits(requestOrigin)) {
      this.#json(response, 403, {
        code: "forbidden_origin",
        message: requestOrigin === "null"
          ? "the null origin is not a trusted identity"
          : "the request origin is not enrolled",
      });
      return;
    }
    // The reply an enrolled origin receives names it, because a browser will not hand the body
    // back without this header. Set before any route so every answer carries it, including the
    // refusals — a 403 with no header is what a browser reports as a network failure rather than
    // as the refusal the host meant.
    if (requestOrigin !== undefined) {
      for (const [name, value] of Object.entries(this.originTrust.responseHeadersFor(requestOrigin))) {
        response.setHeader(name, value);
      }
    }
    if (request.method === "OPTIONS") {
      // A preflight is answered for an enrolled origin and is not a request of its own: it
      // carries no bearer token, has no effect, and is answered before any routing.
      //
      // An unenrolled origin never reaches this branch — the gate above refused it, which is also what
      // a host with no CORS support would answer, since the origin policy is not the CORS layer. What
      // falls through here is a request with no Origin: a native client asking the question browsers
      // ask. There is no origin to allow, so the router's own answer stands.
      const headers = this.originTrust.preflightHeadersFor(requestOrigin);
      if (Object.keys(headers).length > 0) {
        for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
        response.writeHead(204);
        response.end();
        return;
      }
    }

    // The pairing exchange is how a browser obtains a token, so it cannot itself
    // require one. It consumes a one-time pairing token and returns the session
    // bearer token; the token is never accepted as a query parameter.
    if (url.pathname === "/auth/exchange" && request.method === "POST") {
      await this.#handlePairingExchange(request, response);
      return;
    }

    // Every API call carries the host-only local credential. A loopback socket is
    // not authentication: any local process can reach it. The principal is
    // resolved here rather than assumed later: a record read authorizes against
    // the caller, so a literal principal would authorize against nobody.
    const principalId = url.pathname.startsWith("/api/") ? this.#principalOf(request) : undefined;
    if (url.pathname.startsWith("/api/") && principalId === undefined) {
      this.#json(response, 401, { code: "unauthenticated", message: "a valid bearer token is required" });
      return;
    }

    try {
      if (url.pathname === "/api/requests" && request.method === "POST") {
        await this.#handleControl(request, response);
        return;
      }
      if (url.pathname.startsWith("/api/requests/") && request.method === "GET") {
        this.#handleRequestLookup(url.pathname.slice("/api/requests/".length), response);
        return;
      }
      if (url.pathname === "/api/host" && request.method === "GET") {
        this.#handleHostHello(response);
        return;
      }
      if (url.pathname === "/api/configuration") {
        await this.#handleConfiguration(request, response);
        return;
      }
      if (url.pathname.startsWith("/api/inputs/")) {
        await this.#handleInputs(url.pathname.slice("/api/inputs/".length), request, response, principalId!);
        return;
      }
      if (url.pathname === "/api/search") {
        await this.#handleSearch(request, response);
        return;
      }
      if (url.pathname === "/api/query") {
        await this.#handleQuery(request, response, principalId!);
        return;
      }
      if (url.pathname === "/api/development/scenario") {
        await this.#handleDevelopment(request, response);
        return;
      }
      if (url.pathname.startsWith("/api/records/") && request.method === "GET") {
        await this.#handleRecord(url, response, principalId!);
        return;
      }
      if (url.pathname.startsWith("/api/executions/") && request.method === "GET") {
        this.#handleExecution(url.pathname.split("/")[3] ?? "", response);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        this.#json(response, 404, { code: "not_found", message: "no such endpoint" });
        return;
      }
      await this.#serveAsset(url.pathname, response);
    } catch (error) {
      this.#json(response, 500, { code: "internal_error", message: (error as Error).message });
    }
  }

  async #handleDevelopment(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const surface = this.#options.development;
    if (surface === undefined) {
      this.#json(response, 404, { code: "scenario_controller_unavailable", message: "This host does not expose scenario controls." });
      return;
    }
    try {
      if (request.method === "GET") {
        this.#json(response, 200, surface.describe());
        return;
      }
      if (request.method !== "POST") {
        this.#json(response, 405, { code: "unsupported_method", message: "Use GET or POST for scenario controls." });
        return;
      }
      let body: unknown;
      try { body = JSON.parse(await readBody(request)); } catch {
        this.#json(response, 400, { code: "malformed_input", message: "The scenario command must be JSON." });
        return;
      }
      const command = parseScenarioDevelopmentCommand(body);
      if (command === undefined) {
        this.#json(response, 400, { code: "malformed_input", message: "The scenario command is malformed." });
        return;
      }
      this.#json(response, 200, await surface.execute(command));
    } catch (error) {
      const candidate = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      // A scenario rejection is a rejected command, so it is reported with the
      // code the caller can act on rather than as an internal failure. The
      // status distinguishes "you asked for something invalid" from "the host
      // cannot do this now".
      const statuses = new Map<string, number>([
        ["scenario_control_busy", 409], ["scenario_closed", 503], ["scenario_unknown_pack", 400],
        ["scenario_unknown_gate", 422], ["scenario_recording_failed", 503],
        ["scenario_stopped", 409], ["scenario_unknown_feature", 400],
        ["scenario_missing_feature", 400], ["scenario_unreachable_action", 400],
      ]);
      const code = typeof candidate === "string" && candidate.startsWith("scenario_")
        ? candidate
        : "scenario_control_failed";
      this.#json(response, statuses.get(code) ?? 422, { code, message: "The scenario command could not be completed." });
    }
  }

  async #handleRecord(url: URL, response: ServerResponse, principalId: string): Promise<void> {
    let id: string;
    try {
      id = decodeURIComponent(url.pathname.slice("/api/records/".length));
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "The record identity is malformed." });
      return;
    }
    const revision = url.searchParams.get("revision");
    if (!id.trim() || !revision?.trim() || revision === "latest") {
      this.#json(response, 400, { code: "malformed_input", message: "A record identity and concrete revision are required." });
      return;
    }
    if (this.#options.readRecord === undefined) {
      this.#json(response, 503, { code: "record_reads_unavailable", message: "The host cannot read records." });
      return;
    }
    let record: AuthorizedRecordBody | undefined;
    const traceId = this.#beginTrace("record.read");
    try {
      record = await this.#options.readRecord(principalId, id, revision);
    } catch {
      // Recorded before the response, because the reader this store exists for is
      // the one asking why a read failed: their client saw a status code, and this
      // is the only place that knows which read it was.
      this.#recordFailure(traceId, "record_read_failed", "The record could not be read.", {
        recordId: id,
        revision,
      });
      this.#json(response, 503, { code: "record_read_failed", message: "The record could not be read." });
      return;
    }
    if (record === undefined) {
      this.#recordFailure(traceId, "record_unavailable", "The record is unavailable.", {
        recordId: id,
        revision,
      });
      this.#json(response, 404, { code: "resource_unavailable", message: "The record is unavailable." });
      return;
    }
    this.#endTrace(traceId, "completed");
    this.#json(response, 200, record);
  }

  /**
   * Answers a Unified Search request.
   *
   * `docs/views/global-search.md` §Query and result gives the request and
   * response shapes; `docs/host-connection-protocol.md` §HTTP surface says an
   * absent capability "returns an explicit unavailable capability" rather than
   * a not-found, so a client can tell "this host cannot search" from "this host
   * does not know the route". The query text is user content: it is passed to
   * the search as a value and never compiled here.
   */
  /**
   * Answers a workspace read model query.
   *
   * `docs/host-connection-protocol.md` §HTTP surface owns the envelope and names the kinds; the
   * `runs` selection is `docs/run-lifecycle.md` §Session listing. Only `runs` is served: the other
   * eight kinds answer `unsupported_query` rather than an empty collection, because an empty list
   * is a claim about what exists and this host has not looked.
   */
  async #handleQuery(request: IncomingMessage, response: ServerResponse, principalId: string): Promise<void> {
    if (request.method !== "POST") {
      this.#json(response, 405, { code: "unsupported_method", message: "Use POST for a query request." });
      return;
    }
    if (this.#options.store === undefined) {
      this.#json(response, 503, {
        code: "workspace_queries_unavailable",
        message: "This host has no durable store to read sessions from.",
      });
      return;
    }
    if (this.#options.policies === undefined) {
      // Without the policy store the host cannot say which rows this principal may read, and
      // listing them anyway would answer a narrower question than the contract asks.
      this.#json(response, 503, {
        code: "workspace_queries_unavailable",
        message: "This host cannot authorize sessions, so it will not list them.",
      });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(await readBody(request)) as Record<string, unknown>;
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "The query request must be JSON." });
      return;
    }

    const kind = payload["kind"];
    if (typeof kind !== "string") {
      this.#json(response, 400, { code: "malformed_input", message: "The query request needs a kind." });
      return;
    }
    if (kind !== "runs") {
      this.#json(response, 400, {
        code: "unsupported_query",
        message: `This host does not serve the ${kind} query kind.`,
      });
      return;
    }

    // `docs/host-connection-protocol.md` §HTTP surface spells the envelope
    // `{queryId, kind, selection, cursor?, pageSize}`: only `cursor` is marked optional, so a
    // request omitting the other two is not this shape. Defaulting them would answer a request the
    // contract does not describe and hide the client bug that produced it.
    const pageSize = payload["pageSize"];
    if (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize <= 0) {
      this.#json(response, 400, { code: "malformed_input", message: "pageSize must be a positive integer." });
      return;
    }
    const cursor = payload["cursor"];
    if (cursor !== undefined && typeof cursor !== "string") {
      this.#json(response, 400, { code: "malformed_input", message: "cursor must be a string." });
      return;
    }
    const queryId = payload["queryId"];
    if (typeof queryId !== "string" || queryId.length === 0) {
      this.#json(response, 400, { code: "malformed_input", message: "queryId must be a non-empty string." });
      return;
    }

    let result;
    try {
      const policies = this.#options.policies;
      result = new WorkspaceQuery({
        store: this.#options.store,
        hostId: this.#hostId,
        access: {
          // The same evaluation the observation reader performs: an execution's records are
          // readable under the policy that names it, so a session the reader may observe is a
          // session this list may show.
          authorizeExecution: (principal, executionId) =>
            authorizesPolicy(policies, principal, executionPolicyRef(executionId)),
          policyRevision: () => policies.currentRevision(),
        },
      }).runs({
        selection: parseSessionSelection(payload["selection"]),
        queryId,
        ...(cursor === undefined ? {} : { cursor }),
        pageSize,
        principalId,
      });
    } catch (error) {
      if (error instanceof QueryRequestError) {
        this.#json(response, 400, { code: "malformed_input", message: error.message });
        return;
      }
      if (error instanceof QueryCursorError) {
        // `docs/host-connection-protocol.md` §HTTP surface binds a cursor to the request it was
        // issued for. A refused cursor is a restart request, so the client learns to start a new
        // list rather than page from a position that belongs to another one.
        this.#json(response, 409, { code: "query_cursor_invalid", message: error.message });
        return;
      }
      this.#json(response, 503, {
        code: "workspace_queries_unavailable",
        message: "the session rows could not be read",
      });
      return;
    }
    this.#json(response, 200, result);
  }

  async #handleSearch(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "POST") {
      this.#json(response, 405, { code: "unsupported_method", message: "Use POST for a search request." });
      return;
    }
    if (this.#options.search === undefined) {
      this.#json(response, 503, {
        code: "unified_search_unavailable",
        message: "This host cannot search its objects.",
      });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = (await readBody(request).then((body) => JSON.parse(body))) as Record<string, unknown>;
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "The search request must be JSON." });
      return;
    }
    // The request shape is the view contract's, not a permissive superset:
    // `docs/host-connection-protocol.md` §HTTP surface says the search schema is
    // owned by `docs/views/global-search.md`, and an unknown kind is invalid input
    // rather than a filter that silently matches nothing.
    const parsed = parseUnifiedSearchRequest(payload);
    if (parsed === undefined) {
      this.#json(response, 400, { code: "malformed_input", message: "The search request is malformed." });
      return;
    }
    let result: UnifiedResult;
    try {
      result = this.#options.search.search({
        text: parsed.text,
        ...(parsed.queryId === undefined ? {} : { queryId: parsed.queryId }),
        ...(parsed.kinds === undefined ? {} : { kinds: parsed.kinds }),
        ...(parsed.tagKeys === undefined ? {} : { tagKeys: parsed.tagKeys }),
        ...(parsed.tagMode === undefined ? {} : { tagMode: parsed.tagMode }),
        ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
        // §Ngram storage: the date range's instants are "derived from the
        // selected timezone". A calendar day is local midnight in that zone, so
        // the bounds are converted where the request is validated rather than
        // forwarded as bare dates the filter would read as UTC.
        ...(parsed.date === undefined
          ? {}
          : {
              recordedFrom: parsed.date.instantFrom ?? parsed.date.from,
              recordedUntil: parsed.date.instantUntil ?? parsed.date.until,
            }),
        ...(parsed.pageSize === undefined ? {} : { pageSize: parsed.pageSize }),
      });
    } catch (error) {
      if (error instanceof UnifiedRequestError) {
        this.#json(response, 400, { code: "malformed_input", message: error.message });
        return;
      }
      if (error instanceof UnifiedCursorError) {
        // A cursor the search refuses is a restart request, not a server fault:
        // `docs/views/global-search.md` §Ordering and snapshots wants the client to
        // start a new query rather than page from a superseded one.
        this.#json(response, 409, { code: "search_cursor_invalid", message: error.message });
        return;
      }
      // Anything else is the index being unreadable. `docs/host-connection-protocol.md`
      // §HTTP surface: 503 is "unavailable host capability", and answering it here
      // keeps a storage failure from being reported as a malformed request or as
      // a stale cursor, either of which would send the client to the wrong remedy.
      this.#json(response, 503, {
        code: "unified_search_unavailable",
        message: "the search index could not be read",
      });
      return;
    }
    this.#json(response, 200, result);
  }

  /**
   * Opens a trace for one host operation.
   *
   * A host with no diagnostic store is the ordinary case for the tests that only
   * exercise HTTP, so tracing is optional rather than a second required dependency:
   * requiring it would make every caller construct a store it never reads.
   */
  #beginTrace(operation: string): string | undefined {
    const diagnostics = this.#options.diagnostics;
    if (diagnostics === undefined) return undefined;
    const traceId = randomUUID();
    diagnostics.begin(traceId, operation, new Date().toISOString());
    return traceId;
  }

  /** Records one host entry against a trace, then closes the trace as failed. */
  #recordFailure(
    traceId: string | undefined,
    code: string,
    message: string,
    context: Record<string, string | number | boolean>,
  ): void {
    const diagnostics = this.#options.diagnostics;
    if (diagnostics === undefined || traceId === undefined) return;
    const at = new Date().toISOString();
    diagnostics.record({
      entryId: diagnostics.nextEntryId(),
      at,
      source: "host",
      level: "error",
      code,
      message,
      context,
      traceId,
    });
    diagnostics.end(traceId, "failed", at);
  }

  /** Closes a trace that ended without an error. */
  #endTrace(traceId: string | undefined, outcome: RecordedOutcome): void {
    const diagnostics = this.#options.diagnostics;
    if (diagnostics === undefined || traceId === undefined) return;
    diagnostics.end(traceId, outcome, new Date().toISOString());
  }

  /**
   * Answers the negotiation hello.
   *
   * `docs/host-connection-protocol.md` §Negotiation: the capabilities list is a
   * promise about routes, so it is written next to the routes it describes rather
   * than derived from a registrations table this host does not have. `workspace_searches`
   * and the tags capability are absent because these surfaces do not serve them
   * yet: advertising one would make the client's feature check succeed where the
   * request would then fail.
   */
  #handleHostHello(response: ServerResponse): void {
    this.#json(response, 200, {
      hostId: this.#hostId,
      instanceId: this.#endpoint.published?.instanceId ?? this.#endpoint.instanceId,
      protocol: { major: 1, minor: 0 },
      // `resource_edit` is deliberately absent: it names
      // `POST /api/resources/:id/revisions` (`docs/host-connection-protocol.md` §HTTP
      // surface), and this host serves no such route. Advertising it would make a
      // client's feature check succeed where the request would then answer 404 — the
      // exact failure the comment above warns about.
      capabilities: [
        "run_control",
        "observe",
        // Advertised only when the route below is served.
        ...(this.#options.search === undefined ? [] : ["unified_search"]),
        // `POST /api/query` reads sessions from the durable store and authorizes each row, so the
        // capability follows both: a host without either cannot answer the route.
        ...(this.#options.store === undefined || this.#options.policies === undefined
          ? []
          : ["workspace_queries"]),
      ],
      configurationRevision: this.#options.configurationRevision?.() ?? "1",
    });
  }

  /**
   * Reads or writes one of the user's own inputs.
   *
   * `docs/views/workspace-editor.md` §Target routing gives this one write path — whole-file
   * replacement of a user-authored input — and §Save and conflict gives the exchange: "A save
   * submits the target's expected revision together with the text. A stale expected revision
   * returns a conflict; the editor keeps the draft, shows the current revision and offers a diff
   * between the draft and the current content."
   *
   * The conflict body therefore carries the current text as well as its revision. A bare failure
   * would satisfy "returns a conflict" and leave the editor unable to show what the reader is
   * choosing between.
   *
   * The kind is matched against the two names and nothing else. A route that resolved an arbitrary
   * segment would be a general file read under the host's own authorization; `readInputFor` refuses
   * an unknown reference for the same reason, and this is the boundary that decides it.
   */
  async #handleInputs(
    segment: string,
    request: IncomingMessage,
    response: ServerResponse,
    principalId: string,
  ): Promise<void> {
    const inputs = this.#options.inputs;
    if (inputs === undefined) {
      this.#json(response, 503, { code: "inputs_unavailable", message: "This host does not serve its inputs for editing." });
      return;
    }
    const kind = INPUT_KINDS[segment];
    if (kind === undefined) {
      this.#json(response, 404, { code: "not_found", message: "no such input" });
      return;
    }
    const user: AuthenticatedUser = { kind: "host-user", principalId };

    if (request.method === "GET") {
      let current: InputRevision | undefined;
      try {
        current = inputs.read(kind, user);
      } catch (error) {
        // `docs/host-connection-protocol.md` §HTTP surface: a resource the host cannot read is 404 where
        // the caller named it, and 503 where the host itself is the one that cannot reach it. The caller
        // named this one and the host is what cannot read it, so it is the host's inability — not a 500,
        // which says the host broke, and not an empty 200, which would present an unreadable document as
        // one with no text.
        this.#json(response, 503, {
          code: "input_unreadable",
          message: `${kind}: ${(error as Error).message}`,
        });
        return;
      }
      // An absent file is not an empty one: `docs/user-guide.md` treats missing input and empty
      // input as different facts, and `revision: null` is what says the reader will create it.
      this.#json(response, 200, current === undefined
        ? { kind, revision: null, text: null }
        : { kind, revision: current.revision, text: current.text });
      return;
    }

    if (request.method !== "PUT") {
      this.#json(response, 405, { code: "method_not_allowed", message: "Use GET or PUT." });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(await readBody(request)) as Record<string, unknown>;
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "The request body is not JSON." });
      return;
    }
    const expectedRevision = payload["expectedRevision"];
    const text = payload["text"];
    // The expectation is required even when it is empty. An omitted field would be read by the
    // model as "there is no file yet" and overwrite whatever is there, which is the one thing the
    // revision check exists to prevent.
    if (typeof expectedRevision !== "string") {
      this.#json(response, 400, { code: "malformed_input", message: "expectedRevision is required." });
      return;
    }
    if (typeof text !== "string") {
      this.#json(response, 400, { code: "malformed_input", message: "text is required." });
      return;
    }

    // The save compares revisions by reading first, so an unreadable document fails it before any write.
    // Read here to tell that apart from a write that failed: `docs/host-connection-protocol.md` §HTTP
    // surface gives 503 to the host's own inability to reach a resource, and a write the host was not
    // allowed to make is a different answer that must not be reported as "could not read".
    try {
      inputs.read(kind, user);
    } catch (error) {
      this.#json(response, 503, {
        code: "input_unreadable",
        message: `${kind}: ${(error as Error).message}`,
      });
      return;
    }
    let result: ReturnType<InputEditor["save"]>;
    try {
      result = inputs.save(kind, user, expectedRevision, text);
    } catch (error) {
      // The read above succeeded, so what failed here is the write: a permission the host does not have,
      // or a filesystem that refused it. `docs/host-connection-protocol.md` §HTTP surface gives 503 to the
      // host's own inability to reach a resource, and answering "could not read" would name the wrong
      // cause for the same status.
      this.#json(response, 503, {
        code: "input_unwritable",
        message: `${kind}: ${(error as Error).message}`,
      });
      return;
    }
    if (result.kind === "saved") {
      this.#json(response, 200, { kind, revision: result.current.revision, text: result.current.text });
      return;
    }
    this.#json(response, 409, {
      code: "input_conflict",
      message: "The input changed since this edit was based on it.",
      current: result.current === undefined ? null : { revision: result.current.revision, text: result.current.text },
    });
  }

  /**
   * Reads or revision-checks the configuration document.
   *
   * `docs/views/app-configuration.md` §Save and effect: "Read responses include an
   * immutable configuration revision. Save submits the expected revision and request
   * ID." The request ID is required rather than optional, because a save retried
   * after a timeout is the same save and a caller with no identity for it cannot say
   * so.
   */
  async #handleConfiguration(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const configuration = this.#options.configuration;
    if (configuration === undefined) {
      this.#json(response, 503, { code: "configuration_unavailable", message: "This host serves no configuration." });
      return;
    }

    if (request.method === "GET") {
      const view = configuration.read();
      // A document this host cannot read is not a document with no text. Answering 200 with empty text
      // would hand the panel a blank document it can save, which would overwrite the file it could not
      // read — the replacement-with-defaults that `docs/views/app-configuration.md` §Configuration file
      // forbids, one surface further along.
      if (view.unreadable !== undefined) {
        this.#json(response, 503, {
          code: "configuration_unreadable",
          message: `${view.path}: ${view.unreadable}`,
        });
        return;
      }
      this.#json(response, 200, {
        path: view.path,
        revision: view.revision,
        text: view.text,
        parseErrors: view.parseErrors,
      });
      return;
    }

    if (request.method !== "PUT") {
      this.#json(response, 405, { code: "method_not_allowed", message: "Use GET or PUT." });
      return;
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(await readBody(request)) as Record<string, unknown>;
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "The request body is not JSON." });
      return;
    }
    // The Origin was already checked before this handler ran: `#handle` refuses a
    // mutating request whose Origin is not the published one, which is also what
    // stops another page from pointing this host at its own model provider.
    const requestId = payload["requestId"];
    const expectedRevision = payload["expectedRevision"];
    const text = payload["text"];
    if (typeof requestId !== "string" || requestId.length === 0) {
      this.#json(response, 400, { code: "malformed_input", message: "requestId is required." });
      return;
    }
    if (typeof expectedRevision !== "string" || expectedRevision.length === 0) {
      this.#json(response, 400, { code: "malformed_input", message: "expectedRevision is required." });
      return;
    }
    if (typeof text !== "string") {
      this.#json(response, 400, { code: "malformed_input", message: "text is required." });
      return;
    }

    const result = configuration.save(expectedRevision, text);
    if (result.ok) {
      // Recorded after the write succeeded and before the answer: an entry for a save that
      // did not happen would be a log of a change nobody made, and an answer without one
      // would be a change the log cannot account for.
      this.#options.auditConfigurationSave?.({
        revision: result.revision,
        previousRevision: expectedRevision,
      });
      this.#json(response, 200, { requestId, revision: result.revision });
      return;
    }
    if (result.code === "configuration_conflict") {
      // The edited text is not echoed back: the client already has it, and a stale
      // save that returned the file would be indistinguishable from a successful one.
      this.#json(response, 409, {
        code: "revision_conflict",
        message: "The configuration changed since it was read.",
        requestId,
        currentRevision: result.currentRevision,
      });
      return;
    }
    if (result.code === "configuration_unreadable") {
      // The same answer the GET gives the same document: the host cannot read it, so it is not a
      // document this save can compare a revision against or write over.
      this.#json(response, 503, {
        code: "configuration_unreadable",
        message: `${configuration.read().path}: ${result.message}`,
        requestId,
      });
      return;
    }
    this.#json(response, 422, { code: "configuration_invalid", message: "The configuration does not parse.", parseErrors: result.parseErrors });
  }

  /**
   * Resolves the principal a request authenticates as.
   *
   * The host issues one local credential, so a matching token is the host user.
   * Returning the identity rather than a boolean is what lets a caller authorize
   * against the actual principal instead of a literal.
   */
  #principalOf(request: IncomingMessage): string | undefined {
    const header = request.headers.authorization;
    if (header === undefined) return undefined;
    const [scheme, token] = header.split(" ");
    if (scheme !== "Bearer" || token === undefined) return undefined;
    return token === this.#endpoint.credential ? "host-user" : undefined;
  }

  /**
   * Exchanges a one-time pairing token for the session bearer token.
   *
   * The token is consumed before the response is written, so two concurrent
   * exchanges of the same token cannot both succeed. A token that is unknown or
   * already used is refused without saying which, so a caller cannot probe for
   * issued tokens.
   */
  async #handlePairingExchange(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const pairing = this.#options.pairing;
    if (pairing === undefined) {
      this.#json(response, 404, { code: "not_found", message: "pairing is not configured on this host" });
      return;
    }
    const body = await readBody(request);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body) as Record<string, unknown>;
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "the request body is not JSON" });
      return;
    }
    const token = payload["token"];
    if (typeof token !== "string" || !pairing.consume(token)) {
      this.#json(response, 401, { code: "unauthenticated", message: "the pairing token is not valid" });
      return;
    }
    this.#json(response, 200, { token: this.#endpoint.credential });
  }

  #isLoopbackHost(host: string | undefined): boolean {
    if (host === undefined) return true;
    const hostname = host.split(":")[0] ?? "";
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
  }

  async #handleControl(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body) as Record<string, unknown>;
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "the request body is not JSON" });
      return;
    }

    const requestId = payload["requestId"];
    const action = payload["action"];
    if (typeof requestId !== "string" || typeof action !== "object" || action === null) {
      this.#json(response, 400, { code: "malformed_input", message: "requestId and action are required" });
      return;
    }

    // The HTTP body is the untrusted boundary: the action is validated into the
    // discriminated union here rather than asserted into it.
    const parsed = parseExecutionAction(action as Record<string, unknown>);
    if (parsed === undefined) {
      this.#json(response, 400, { code: "malformed_input", message: "the action is not a known control action" });
      return;
    }

    // Opened outside the `try` so a refused action still closes the trace it opened.
    // The operation is named by the action the caller asked for, so a reader looking
    // at a failed submission can find it by the verb they used rather than by a
    // number.
    const traceId = this.#beginTrace(`control.${parsed.kind}`);
    try {
      const outcome = await this.#options.control.submit({
        requestId,
        actor: { principalId: "host-user" },
        action: parsed,
        ...(typeof payload["expectedRevision"] === "number"
          ? { expectedRevision: payload["expectedRevision"] as number }
          : {}),
      });
      // The row is written after the action is accepted, because the execution
      // identity comes from the control service. A failure to persist it must not
      // be reported as a failed action: the action already happened, so the
      // response says so and the persistence failure is reported separately.
      let persistenceFailure: string | undefined;
      try {
        this.#persistExecutionRow(parsed, outcome);
        // The request was recorded before the execution existed, so the reference
        // is attached once the row is there.
        if (outcome.executionId !== undefined) {
          this.#options.store?.attachRequestExecution(requestId, outcome.executionId);
        }
      } catch (error) {
        persistenceFailure = error instanceof Error ? error.message : String(error);
        this.#recordFailure(traceId, "control_persistence_failed", "The accepted action could not be recorded.", {
          requestId,
          action: parsed.kind,
        });
      }
      // The work starts only after the row exists: a session that writes an event
      // before the row would fail the foreign key.
      if (persistenceFailure === undefined && outcome.executionId !== undefined) {
        this.#options.control.startPending(outcome.executionId);
      }
      // An accepted stop is settled by the host once the work it owns has been
      // cancelled. A caller that had to settle it would be doing the host's
      // work, and a real client never calls it.
      if (persistenceFailure === undefined && parsed.kind === "stop" && outcome.executionId !== undefined) {
        void this.#options.settleStop?.(outcome.executionId);
      }
      if (persistenceFailure === undefined) this.#endTrace(traceId, "completed");
      this.#json(response, 202, {
        ...outcome,
        ...(persistenceFailure === undefined ? {} : { persistenceFailure }),
      });
    } catch (error) {
      if (error instanceof ControlError) {
        // A refused action is a host-side fact the caller cannot see: they got a
        // code and a message, and the entry is what says which submission produced
        // it.
        this.#recordFailure(traceId, "control_rejected", "The control action was rejected.", {
          requestId,
          action: parsed.kind,
          reason: error.code,
        });
        this.#json(response, statusOfControlFailure(error.code), {
          code: error.code,
          message: error.message,
          requestId,
        });
        return;
      }
      throw error;
    }
  }

  /**
   * Writes the durable row for an accepted action.
   *
   * Only a start creates an execution row, and only the first time it is
   * accepted: a replayed request returns the recorded outcome, so writing the row
   * again would restore the state that outcome recorded and undo a stop that
   * happened in between. A fork gets its own row with the fork role and the
   * source's root run, because it is not an Agent Run.
   */
  #persistExecutionRow(action: ExecutionAction, outcome: ControlOutcome): void {
    const store = this.#options.store;
    if (store === undefined || !outcome.accepted || outcome.executionId === undefined) return;
    if (store.readExecution(outcome.executionId) !== undefined) return;

    if (action.kind === "start") {
      const generation = this.#options.control.generationOf(outcome.executionId) ?? "1";
      store.recordExecution({
        id: outcome.executionId,
        rootRunId: outcome.executionId,
        role: "main",
        activeGeneration: generation,
        state: outcome.state,
        revision: outcome.revision ?? 1,
        // `docs/storage.md` §Database relations: an unnamed session is displayed by its start
        // time and first task summary. `docs/run-lifecycle.md` §Session listing makes the start
        // the instant the host accepted the action, so it comes from the recorded outcome and
        // never from this write's clock. A recorded outcome from a build that did not stamp one
        // leaves the field absent, which reads as unknown; substituting the write time would
        // date the session by however long the retry took.
        ...acceptedStartOf(outcome),
        ...(action.prompt === undefined ? {} : { firstTaskSummary: action.prompt }),
      });
      // An event row references its generation, so the generation row has to
      // exist before the session writes anything.
      store.recordGeneration({
        executionId: outcome.executionId,
        generation,
        sessionId: "",
        scopeRef: "ohara://scope/main?revision=1",
        configurationRef: "ohara://configuration/runtime?revision=1",
        readPolicies: [],
        state: outcome.state,
      });
      return;
    }
    if (action.kind === "fork") {
      const source = store.readExecution(action.executionId);
      store.recordExecution({
        id: outcome.executionId,
        rootRunId: source?.rootRunId ?? action.executionId,
        role: "fork",
        parentId: action.executionId,
        activeGeneration: this.#options.control.generationOf(outcome.executionId) ?? "1",
        state: outcome.state,
        revision: outcome.revision ?? 1,
        // A Fork is a session too: it appears in the same lists and sorts against the same key,
        // and its start is the acceptance instant for the same reason as a Run's. It has no
        // opening task of its own — it continues the source's — so that column stays absent.
        ...acceptedStartOf(outcome),
        // `docs/run-lifecycle.md` §Fork direction on the record: the direction is a column, not a
        // request field, because the application tells a conversation from a task by reading it
        // back. An accepted fork always names the direction it took.
        ...(outcome.direction === undefined ? {} : { direction: outcome.direction }),
      });
    }
  }

  /**
   * Reports what became of a submitted action.
   *
   * A caller that lost the response to a submission reconciles by the request
   * identity it chose, so this answers with the recorded outcome rather than
   * asking the caller to submit again.
   */
  #handleRequestLookup(requestId: string, response: ServerResponse): void {
    let id: string;
    try {
      id = decodeURIComponent(requestId);
    } catch {
      this.#json(response, 400, { code: "malformed_input", message: "The request identity is malformed." });
      return;
    }
    const store = this.#options.store;
    if (store === undefined) {
      this.#json(response, 503, { code: "request_lookup_unavailable", message: "The host cannot look up requests." });
      return;
    }
    const recorded = store.readRequest(id);
    if (recorded === undefined) {
      this.#json(response, 404, { code: "resource_unavailable", message: "The request is unavailable." });
      return;
    }
    // The request row names the execution it produced; the live control state
    // says where that execution is now, which is what a caller reconciles on.
    const executionId = store.readRequestExecution(id);
    const state = executionId === undefined ? undefined : this.#options.control.stateOf(executionId);
    // `docs/host-connection-protocol.md` §Request lookup: "Request lookup returns pending,
    // completed or failed outcome, with safe error and resulting references." So the recorded
    // disposition is reported, not just the request's identity: a request that was refused
    // never produced an execution, and answering with only its id leaves the caller with no
    // way to learn what happened. A failed row's payload is the refusal the submitter saw;
    // its `code` and `message` are the safe error the contract names.
    this.#json(response, 200, {
      requestId: id,
      state: recorded.state,
      ...(executionId === undefined ? {} : { executionId }),
      ...(state === undefined ? {} : { liveState: state }),
      ...(executionId === undefined ? {} : { revision: this.#options.control.revisionOf(executionId) }),
      ...this.#failureOf(recorded),
    });
  }

  /**
   * The safe error a failed request recorded, or nothing for a request that did not fail.
   *
   * Only the refusal's own `code` and `message` are surfaced. The rest of the payload is an
   * internal record and is not part of the lookup contract.
   */
  #failureOf(recorded: { state: string; resultRef: string }): { error?: { code: string; message: string } } {
    if (recorded.state !== "failed") return {};
    try {
      const payload = JSON.parse(recorded.resultRef) as { code?: unknown; message?: unknown };
      if (typeof payload.code !== "string" || typeof payload.message !== "string") return {};
      return { error: { code: payload.code, message: payload.message } };
    } catch {
      return {};
    }
  }

  #handleExecution(executionId: string, response: ServerResponse): void {
    const live = this.#options.control.stateOf(executionId);
    // `docs/storage.md` §Events and native history: a restart "reconciles request/result
    // positions and publishes missing metadata before accepting resume". The row is what
    // the restart reads, so an execution this process did not start is answered from it
    // rather than reported absent — the alternative would make a stopped execution look
    // like one that never existed.
    const stored = this.#options.store?.readExecution(executionId);
    if (live === undefined && stored === undefined) {
      this.#json(response, 404, { code: "not_found", message: "no such execution" });
      return;
    }
    const state = live ?? stored!.state;
    this.#json(response, 200, {
      id: executionId,
      state,
      revision: this.#options.control.revisionOf(executionId),
      generation: this.#options.control.generationOf(executionId),
      ...(stored === undefined ? {} : { role: stored.role, rootRunId: stored.rootRunId }),
    });
  }

  async #serveAsset(pathname: string, response: ServerResponse): Promise<void> {
    const directory = this.#options.assetsDirectory;
    if (directory === undefined) {
      this.#json(response, 404, { code: "not_found", message: "no assets are configured" });
      return;
    }
    const root = resolve(directory);
    const requested = pathname === "/" ? "/index.html" : pathname;
    const target = resolve(join(root, normalize(requested)));
    if (!target.startsWith(root)) {
      this.#json(response, 403, { code: "forbidden_path", message: "the asset path escapes the root" });
      return;
    }

    const exists = await stat(target).then(
      () => true,
      () => false,
    );
    const file = exists ? target : join(root, "index.html");
    try {
      const content = await readFile(file);
      response.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
      response.end(content);
    } catch {
      this.#json(response, 404, { code: "not_found", message: "the asset is unavailable" });
    }
  }

  #json(response: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(payload),
    });
    response.end(payload);
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Validates an untrusted action payload into the control union.
 *
 * The HTTP body is the only place a caller can invent an action, so the shape is
 * checked field by field here instead of being asserted into the union.
 */
function parseExecutionAction(payload: Record<string, unknown>): ExecutionAction | undefined {
  const kind = payload["kind"];
  switch (kind) {
    case "start": {
      const aboutMeRef = payload["aboutMeRef"];
      const whitherRef = payload["whitherRef"];
      if (typeof aboutMeRef !== "string" || typeof whitherRef !== "string") return undefined;
      const prompt = payload["prompt"];
      return {
        kind: "start",
        aboutMeRef,
        whitherRef,
        ...(typeof prompt === "string" ? { prompt } : {}),
      };
    }
    case "wake": {
      const executionId = payload["executionId"];
      const prompt = payload["prompt"];
      if (typeof executionId !== "string" || typeof prompt !== "string") return undefined;
      return { kind: "wake", executionId, prompt };
    }
    case "stop": {
      const executionId = payload["executionId"];
      if (typeof executionId !== "string") return undefined;
      return { kind: "stop", executionId };
    }
    case "resume": {
      const executionId = payload["executionId"];
      const checkpointId = payload["checkpointId"];
      if (typeof executionId !== "string" || typeof checkpointId !== "string") return undefined;
      return { kind: "resume", executionId, checkpointId };
    }
    case "fork": {
      const executionId = payload["executionId"];
      const checkpointId = payload["checkpointId"];
      const question = payload["question"];
      if (typeof executionId !== "string" || typeof checkpointId !== "string" || typeof question !== "string") {
        return undefined;
      }
      // `docs/run-lifecycle.md` §Fork: "`direction` defaults to `retain_task`". A value
      // outside the two the contract names is rejected rather than defaulted, because a
      // caller who asked for something else would get a Fork that quietly retained the
      // task they asked to release.
      const direction = payload["direction"];
      if (direction !== undefined && direction !== "retain_task" && direction !== "release_task") {
        return undefined;
      }
      return {
        kind: "fork",
        executionId,
        checkpointId,
        question,
        ...(direction === undefined ? {} : { direction }),
      };
    }
    default:
      return undefined;
  }
}

/**
 * The `startedAt` an execution row is written with.
 *
 * `docs/run-lifecycle.md` §Session listing: the start is "the instant the host accepted the
 * action, not when its row was written", because a retried request reproduces the recorded
 * outcome. A recorded outcome from a build that predates the stamp carries none, and the honest
 * value is then absent — an unknown start reads as unknown, while the write clock would name a
 * moment that is provably not the start.
 */
function acceptedStartOf(outcome: ControlOutcome): { startedAt?: string } {
  return outcome.acceptedAt === undefined ? {} : { startedAt: outcome.acceptedAt };
}

/** Maps a control failure to its HTTP status. */
function statusOfControlFailure(code: ControlFailureCode): number {
  switch (code) {
    case "revision_conflict":
      return 409;
    case "unknown_execution":
      return 404;
    case "unreadable_input":
      return 404;
    case "request_payload_mismatch":
      return 409;
    case "rejected_action":
      return 400;
    case "unresolved_request":
      // The action was accepted and its outcome was never recorded: the caller cannot be
      // told it succeeded, and the request cannot be re-run without duplicating it.
      return 409;
  }
}
