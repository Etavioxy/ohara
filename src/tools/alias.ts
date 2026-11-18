/**
 * The model-side `alias` tool.
 *
 * Alias binds managed CLIs to a centrally maintained prompting template. It
 * does not rename commands, proxy Bash invocations or execute the CLIs it
 * describes, and it cannot create catalog nodes: catalog registration is a
 * host-user configuration write.
 *
 * `AliasOperation` is the required set, not a closed one. The host validates
 * every incoming operation against the declared set and rejects an undeclared
 * one rather than passing it through.
 */

export interface CliDescription {
  purpose: string;
  usage: string;
  inputs: string;
  outputs: string;
  dependencies: string[];
  sideEffects: string[];
  failureBehavior: string;
}

export interface CliCatalogNode {
  id: string;
  cliId: string;
  parentId?: string;
  classificationPath: string[];
  desc: CliDescription;
  traits: { effects: ("read" | "write" | "network" | "process")[]; resourceClasses: string[] };
  revision: string;
  /**
   * Whether the executable is present in the actual execution environment.
   *
   * `docs/tool-execution.md` §CLI descriptions: "Dependencies and availability
   * are resolved in the actual execution environment without exposing credential
   * values or private installation paths." `list` reports it, so a caller can
   * tell "not granted" from "not installed" — the two answers the contract says
   * must stay distinct.
   */
  available?: boolean;
}

export interface AliasBinding {
  cliId: string;
  promptTemplateRef: string;
  revision: string;
}

export interface AliasDescription {
  nodeId: string;
  desc: CliDescription;
  traits: CliCatalogNode["traits"];
  binding?: AliasBinding;
  renderedGuidance: string;
  catalogRevision: string;
}

export type AliasOperation =
  | { operation: "list"; parentId?: string }
  | { operation: "describe"; nodeId: string }
  | { operation: "bind"; cliId: string; promptTemplateRef: string; expectedRevision: string }
  | { operation: "unbind"; cliId: string; expectedRevision: string };

export interface AliasCatalog {
  nodes: CliCatalogNode[];
  bindings: AliasBinding[];
  revision: string;
}

export class AliasError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AliasError";
  }
}

const DECLARED_OPERATIONS: ReadonlySet<string> = new Set(["list", "describe", "bind", "unbind"]);

export interface AliasAuthority {
  /** Toolset configuration authority; reading a description does not grant it. */
  mayConfigureToolset: boolean;
}

/**
 * The authority a caller holds for one call.
 *
 * `docs/tool-execution.md` §Alias tool: "The host supplies the authenticated
 * execution identity; a request cannot choose another identity. `bind` and
 * `unbind` require explicit Toolset configuration authority." The authority is
 * therefore an argument to the call rather than state on the catalog: one
 * catalog serves every session, so an authority captured at construction would
 * answer for whichever session built it.
 */
export type AliasCallAuthority = AliasAuthority;

/**
 * Records a binding change.
 *
 * `docs/tool-execution.md` §Alias tool: `bind` and `unbind` "compare the expected
 * revision and record the mutation." A binding that lived only in this process
 * would be gone after a restart, and the catalog revision it advanced would
 * describe a change nothing holds.
 *
 * The recorder is awaited before the call returns. A recorder that ran in the
 * background would let a successful `bind` report a binding that was never
 * written, and a failure would arrive after the model had already been told the
 * change was accepted.
 */
export type AliasMutationRecorder = (mutation: AliasMutation) => Promise<void>;

export type AliasMutation =
  | { operation: "bind"; binding: AliasBinding; catalogRevision: string }
  | { operation: "unbind"; cliId: string; catalogRevision: string };

export class AliasTool {
  readonly #catalog: AliasCatalog;
  readonly #recordMutation: AliasMutationRecorder | undefined;

  constructor(catalog: AliasCatalog, recordMutation?: AliasMutationRecorder) {
    this.#catalog = catalog;
    this.#recordMutation = recordMutation;
  }

  /** The catalog revision a caller must compare against to edit a binding. */
  catalogRevision(): string {
    return this.#catalog.revision;
  }

  execute(operation: AliasOperation, authority: AliasCallAuthority): unknown {
    const name = (operation as { operation?: string }).operation;
    if (name === undefined || !DECLARED_OPERATIONS.has(name)) {
      throw new AliasError(`the alias tool does not declare the operation ${String(name)}`);
    }
    switch (operation.operation) {
      case "list":
        return this.list(operation.parentId);
      case "describe":
        return this.describe(operation.nodeId);
      case "bind":
        return this.bind(operation, authority);
      case "unbind":
        return this.unbind(operation, authority);
    }
  }

  list(parentId?: string): CliCatalogNode[] {
    return this.#catalog.nodes.filter((node) => (parentId === undefined ? true : node.parentId === parentId));
  }

  describe(nodeId: string): AliasDescription {
    const node = this.#catalog.nodes.find((candidate) => candidate.id === nodeId);
    if (node === undefined) {
      throw new AliasError(`unknown catalog node: ${nodeId}`);
    }
    const binding = this.#catalog.bindings.find((candidate) => candidate.cliId === node.cliId);
    return {
      nodeId: node.id,
      desc: node.desc,
      traits: node.traits,
      ...(binding === undefined ? {} : { binding }),
      renderedGuidance: renderGuidance(node, binding),
      catalogRevision: this.#catalog.revision,
    };
  }

  async bind(
    request: { cliId: string; promptTemplateRef: string; expectedRevision: string } & Record<string, unknown>,
    authority: AliasCallAuthority,
  ): Promise<AliasBinding> {
    if ("argv" in request || "code" in request) {
      throw new AliasError("an Alias binding accepts no executable code or argv mapping");
    }
    requireConfigurationAuthority(authority);
    this.#requireRevision(request.expectedRevision);

    // The record is written before the mutation is applied: a bind whose record
    // failed must not leave an in-memory binding the durable catalog does not
    // hold, nor a revision the next writer's expected revision cannot match.
    const revision = this.#nextRevision();
    const binding: AliasBinding = {
      cliId: request.cliId,
      promptTemplateRef: request.promptTemplateRef,
      revision,
    };
    await this.#recordMutation?.({ operation: "bind", binding, catalogRevision: revision });
    this.#catalog.revision = revision;
    const existing = this.#catalog.bindings.findIndex((candidate) => candidate.cliId === request.cliId);
    if (existing === -1) {
      this.#catalog.bindings.push(binding);
    } else {
      this.#catalog.bindings[existing] = binding;
    }
    return binding;
  }

  async unbind(
    request: { cliId: string; expectedRevision: string },
    authority: AliasCallAuthority,
  ): Promise<void> {
    requireConfigurationAuthority(authority);
    this.#requireRevision(request.expectedRevision);
    const index = this.#catalog.bindings.findIndex((candidate) => candidate.cliId === request.cliId);
    // `docs/tool-execution.md` §Alias tool: `bind` and `unbind` "compare the
    // expected revision and record the mutation." An unbind that removed nothing
    // is not a mutation, so it does not advance the revision: a revision that
    // moved without a change would make the next writer's expected revision
    // stale for a write that never happened.
    if (index === -1) {
      throw new AliasError(`no binding to remove for ${request.cliId}`);
    }
    const revision = this.#nextRevision();
    await this.#recordMutation?.({
      operation: "unbind",
      cliId: request.cliId,
      catalogRevision: revision,
    });
    this.#catalog.revision = revision;
    this.#catalog.bindings.splice(index, 1);
  }

  /**
   * The revision the next mutation carries, without moving the catalog yet.
   *
   * The revision is the mutation's identity. A revision that stays put accepts
   * the same expected revision twice, so two writers who read once both pass the
   * check and the second silently overwrites the first. It is computed before
   * the record is written and applied only after the record succeeds, so a
   * failed record leaves the catalog where the caller's expected revision can
   * still reach it.
   */
  #nextRevision(): string {
    return String(Number(this.#catalog.revision) + 1);
  }

  #requireRevision(expected: string): void {
    if (expected !== this.#catalog.revision) {
      throw new AliasError(`expected revision ${expected} but the catalog is at ${this.#catalog.revision}`);
    }
  }
}

/**
 * Refuses a binding change the caller holds no authority for.
 *
 * `docs/tool-execution.md` §Alias tool: "Merely reading a description does not
 * authorize editing a binding." The check is a function of the call rather than
 * of the catalog, so a caller that read a description still has to present
 * authority for the write.
 */
function requireConfigurationAuthority(authority: AliasCallAuthority): void {
  if (!authority.mayConfigureToolset) {
    throw new AliasError("binding changes need Toolset configuration authority; reading a description does not grant it");
  }
}

function renderGuidance(node: CliCatalogNode, binding: AliasBinding | undefined): string {
  const lines = [
    `Command: ${node.classificationPath.join("/")}`,
    `Purpose: ${node.desc.purpose}`,
    `Usage: ${node.desc.usage}`,
    `Inputs: ${node.desc.inputs}`,
    `Outputs: ${node.desc.outputs}`,
    `Dependencies: ${node.desc.dependencies.join(", ") || "none"}`,
    `Side effects: ${node.desc.sideEffects.join(", ") || "none"}`,
    `Failure: ${node.desc.failureBehavior}`,
  ];
  if (binding !== undefined) {
    lines.push(`Prompt template: ${binding.promptTemplateRef}`);
  }
  return lines.join("\n");
}
