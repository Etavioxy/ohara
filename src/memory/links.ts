/**
 * The Memory links a document's Markdown carries.
 *
 * `docs/memory.md` §Documents and links: "Markdown links whose URL has scheme
 * `ohara`, host `memory_revision` and a document UUID path create Memory Links.
 * An optional `revision` query pins a historical revision; otherwise navigation
 * resolves the current publication. The fragment selects an anchor. Markdown
 * parsing uses remark-parse rather than regex extraction."
 *
 * The extractor lives beside the repository rather than in the composition
 * root: the link shape it produces is the Memory contract's own, and a second
 * copy of it in the CLI would drift from the contract.
 */

import remarkParse from "remark-parse";
import { unified } from "unified";
import type { MemoryStore } from "./store.js";

export interface MemoryLink {
  documentId: string;
  /** The pinned historical revision, when the link carries one. */
  revision?: string;
  /** The anchor the link selects, when it carries one. */
  fragment?: string;
}

const parser = unified().use(remarkParse);

function memoryLinkOf(url: string): MemoryLink | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "ohara:" || parsed.host !== "memory_revision") return undefined;
  const documentId = parsed.pathname.slice(1);
  if (documentId.length === 0) return undefined;
  const revision = parsed.searchParams.get("revision") ?? undefined;
  const fragment = parsed.hash.length > 1 ? parsed.hash.slice(1) : undefined;
  return {
    documentId,
    ...(revision === undefined ? {} : { revision }),
    ...(fragment === undefined ? {} : { fragment }),
  };
}

function walk(node: unknown, links: MemoryLink[]): void {
  if (typeof node !== "object" || node === null) return;
  const candidate = node as { type?: string; url?: unknown; children?: unknown[] };
  if (candidate.type === "link" && typeof candidate.url === "string") {
    const link = memoryLinkOf(candidate.url);
    if (link !== undefined) links.push(link);
  }
  for (const child of candidate.children ?? []) walk(child, links);
}

/** The Memory links a document's Markdown carries, in document order. */
export function memoryLinksOf(markdown: string): MemoryLink[] {
  const tree = parser.parse(markdown);
  const links: MemoryLink[] = [];
  walk(tree, links);
  return links;
}

export interface MemoryNavigation {
  available: boolean;
  documentId: string;
  /** The anchor the link asked the target to select, when it named one. */
  anchor?: string;
  markdown?: string;
  repositoryRevision?: string;
}

/**
 * Navigates one document's links through the store it was built with.
 *
 * `docs/memory.md` §Documents and links: a link "whose URL has scheme `ohara`,
 * host `memory_revision` and a document UUID path" navigates to that document;
 * a pinned revision reads the target there, an unpinned one at the current
 * publication. The index reads the store it was built with, so a document
 * written through the store is navigable through the index.
 */
export class MemoryLinks {
  readonly #store: MemoryStore;

  constructor(store: MemoryStore) {
    this.#store = store;
  }

  async navigate(documentId: string, targetDocumentId: string, repositoryRevision?: string): Promise<MemoryNavigation> {
    const source = await this.#store.read({ documentId, repositoryRevision });
    if (!source.available || source.markdown === undefined) {
      return { available: false, documentId: targetDocumentId };
    }
    const link = memoryLinksOf(source.markdown).find((candidate) => candidate.documentId === targetDocumentId);
    if (link === undefined) {
      return { available: false, documentId: targetDocumentId };
    }
    const target = await this.#store.read({
      documentId: targetDocumentId,
      ...(link.revision === undefined ? {} : { repositoryRevision: link.revision }),
    });
    return {
      available: target.available,
      documentId: targetDocumentId,
      // The fragment travelled with the link, so it travels with the navigation
      // result: dropping it would make the target open at its top rather than at
      // the anchor the link selected (`docs/memory.md` §Memory Links).
      ...(link.fragment === undefined ? {} : { anchor: link.fragment }),
      ...(target.markdown === undefined ? {} : { markdown: target.markdown }),
      ...(target.repositoryRevision === undefined ? {} : { repositoryRevision: target.repositoryRevision }),
    };
  }

  /**
   * The links a document carries whose targets the caller may read.
   *
   * `docs/memory.md` §Documents and links: "Queries authorize the source and
   * target before exposing link metadata or counts." A link whose target the
   * caller cannot read is omitted rather than named.
   */
  async outgoing(
    documentId: string,
    options: {
      repositoryRevision?: string;
      authorize(targetDocumentId: string, targetRevision?: string): boolean;
    },
  ): Promise<MemoryLink[]> {
    const source = await this.#store.read({ documentId, repositoryRevision: options.repositoryRevision });
    if (!source.available || source.markdown === undefined) return [];
    // The target is checked at the revision its own link names, when it names one:
    // `docs/memory.md` §Documents and links has the query authorize "the source and
    // each target", and an older target revision must satisfy the policy that
    // governed it.
    return memoryLinksOf(source.markdown).filter((link) => options.authorize(link.documentId, link.revision));
  }

  /**
   * The documents whose links name the target, with the links that name it.
   *
   * The sources are the documents the caller may read: a document the caller
   * cannot read is absent rather than named, so the incoming query does not
   * disclose the shape of material the caller has no access to.
   */
  async incoming(
    documentId: string,
    options: { repositoryRevision?: string; authorize(documentId: string, repositoryRevision?: string): boolean },
  ): Promise<{ documentId: string; link: MemoryLink }[]> {
    const revision = options.repositoryRevision ?? this.#store.currentRevision();
    const documents = this.#store.documentsAt(revision, options.authorize);
    const incoming: { documentId: string; link: MemoryLink }[] = [];
    for (const [sourceId, document] of documents) {
      if (sourceId === documentId) continue;
      for (const link of memoryLinksOf(document.markdown)) {
        if (link.documentId === documentId) incoming.push({ documentId: sourceId, link });
      }
    }
    return incoming;
  }
}
