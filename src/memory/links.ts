/**
 * Extracts and queries directed Memory Links.
 *
 * A link is a Markdown link whose URL has scheme `ohara`, host
 * `memory_revision` and a document UUID path. An optional `revision` query pins
 * a historical revision; otherwise navigation resolves the current
 * publication. Parsing uses a Markdown parser rather than regex extraction.
 *
 * Updating Markdown replaces that revision's outgoing-link set; incoming
 * queries reverse the stored directed relation without writing a reverse edge.
 */

import { unified } from "unified";
import remarkParse from "remark-parse";
import type { MemoryStore } from "./store.js";

export interface MemoryLink {
  sourceId: string;
  targetId: string;
  sourceRevision: string;
  targetRevision?: string;
}

export interface LinkNavigation {
  available: boolean;
  targetId: string;
  markdown?: string;
}

interface MarkdownNode {
  type: string;
  url?: string;
  children?: MarkdownNode[];
}

/** Collects `ohara://memory_revision/<uuid>` targets from Markdown. */
export function extractLinkTargets(markdown: string): { targetId: string; revision?: string }[] {
  const tree = unified().use(remarkParse).parse(markdown) as unknown as MarkdownNode;
  const targets: { targetId: string; revision?: string }[] = [];

  const visit = (node: MarkdownNode): void => {
    if (node.type === "link" && typeof node.url === "string") {
      try {
        const url = new URL(node.url);
        if (url.protocol === "ohara:" && url.hostname === "memory_revision") {
          const targetId = decodeURIComponent(url.pathname.replace(/^\//, ""));
          if (targetId.length > 0) {
            const revision = url.searchParams.get("revision");
            targets.push(revision === null ? { targetId } : { targetId, revision });
          }
        }
      } catch {
        // Not a URL; not a Memory Link.
      }
    }
    for (const child of node.children ?? []) visit(child);
  };

  visit(tree);
  return targets;
}

export class MemoryLinks {
  readonly #memory: MemoryStore;

  constructor(memory: MemoryStore) {
    this.#memory = memory;
  }

  /** Outgoing links of the document at its current published revision. */
  outgoing(documentId: string): MemoryLink[] {
    const revision = this.#memory.currentRevision();
    const documents = this.#memory.documentsAt(revision);
    const document = documents.get(documentId);
    if (document === undefined) return [];

    return extractLinkTargets(document.markdown).map((target) => ({
      sourceId: documentId,
      targetId: target.targetId,
      sourceRevision: revision,
      ...(target.revision === undefined ? {} : { targetRevision: target.revision }),
    }));
  }

  /**
   * Incoming references, computed by reversing the stored directed relation.
   *
   * Restricted sources are excluded before any count is exposed.
   */
  incoming(documentId: string): MemoryLink[] {
    const revision = this.#memory.currentRevision();
    const documents = this.#memory.documentsAt(revision);
    const links: MemoryLink[] = [];

    for (const [sourceId, document] of documents) {
      if (sourceId === documentId) continue;
      const targets = extractLinkTargets(document.markdown);
      if (!targets.some((target) => target.targetId === documentId)) continue;
      // A restricted source is excluded before any count is exposed.
      if (!this.#memory.isReadable(sourceId)) continue;
      links.push({ sourceId, targetId: documentId, sourceRevision: revision });
    }
    return links;
  }

  /** Resolves a link target, reporting an unavailable target rather than substituting one. */
  navigate(sourceId: string, targetId: string): LinkNavigation {
    const link = this.outgoing(sourceId).find((candidate) => candidate.targetId === targetId);
    if (link === undefined) return { available: false, targetId };

    const revision = link.targetRevision ?? this.#memory.currentRevision();
    const documents = this.#memory.documentsAt(revision);
    const document = documents.get(targetId);
    if (document === undefined) return { available: false, targetId };

    return { available: true, targetId, markdown: document.markdown };
  }
}
