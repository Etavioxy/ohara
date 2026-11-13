/**
 * Extracts and queries directed Memory Links.
 *
 * A link is a Markdown link whose URL has scheme `ohara`, host
 * `memory_revision` and a document UUID path. An optional `revision` query pins
 * a historical revision; otherwise navigation resolves the current
 * publication. Parsing uses a Markdown parser rather than regex extraction.
 *
 * Updating Markdown replaces that revision's outgoing-link set. Incoming queries
 * are computed by reversing the relation at read time rather than by writing a
 * reverse edge: the Markdown is the only stored form, so there is no index to
 * keep in step with it.
 */

import { unified } from "unified";
import remarkParse from "remark-parse";
import type { Root, RootContent } from "mdast";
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

/** Collects `ohara://memory_revision/<uuid>` targets from Markdown. */
export function extractLinkTargets(markdown: string): { targetId: string; revision?: string }[] {
  const tree = unified().use(remarkParse).parse(markdown);
  const targets: { targetId: string; revision?: string }[] = [];

  const visit = (node: Root | RootContent): void => {
    if (node.type === "link") {
      let url: URL;
      try {
        url = new URL(node.url);
      } catch {
        // Not a URL; not a Memory Link.
        return;
      }
      if (url.protocol === "ohara:" && url.hostname === "memory_revision") {
        // A malformed percent-escape is a broken link, not a non-link: the URL
        // parsed, so the target was meant to be a Memory document.
        let targetId: string;
        try {
          targetId = decodeURIComponent(url.pathname.replace(/^\//, ""));
        } catch {
          return;
        }
        if (targetId.length > 0) {
          const revision = url.searchParams.get("revision");
          targets.push(revision === null ? { targetId } : { targetId, revision });
        }
      }
    }
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };

  visit(tree);
  return targets;
}

export class MemoryLinks {
  readonly #memory: MemoryStore;

  constructor(memory: MemoryStore) {
    this.#memory = memory;
  }

  /**
   * Outgoing links of the document at its current published revision.
   *
   * Both the source and each target are authorized: a link does not grant access
   * to a target protected by the Identity Gate, and a restricted target's
   * identity is not disclosed by listing it.
   */
  outgoing(documentId: string): MemoryLink[] {
    if (!this.#memory.isReadable(documentId)) return [];
    const revision = this.#memory.currentRevision();
    const documents = this.#memory.documentsAt(revision, (id) => this.#memory.isReadable(id));
    const document = documents.get(documentId);
    if (document === undefined) return [];

    return extractLinkTargets(document.markdown)
      .filter((target) => this.#memory.isReadable(target.targetId))
      .map((target) => ({
        sourceId: documentId,
        targetId: target.targetId,
        sourceRevision: revision,
        ...(target.revision === undefined ? {} : { targetRevision: target.revision }),
      }));
  }

  /**
   * Incoming references, computed by reversing the stored directed relation.
   *
   * Both the source and the target are authorized before any count is exposed: a
   * restricted target does not leak its identity through the links that point at
   * it, and a restricted source is excluded.
   */
  incoming(documentId: string): MemoryLink[] {
    if (!this.#memory.isReadable(documentId)) return [];
    const revision = this.#memory.currentRevision();
    const documents = this.#memory.documentsAt(revision, (id) => this.#memory.isReadable(id));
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

  /**
   * Resolves a link target, reporting an unavailable target rather than
   * substituting one.
   *
   * The target is authorized before its body is returned: following a link is a
   * read of the target, so it goes through the same gate as a direct read, and a
   * target the caller may not read is reported as unavailable rather than
   * distinguished from one that does not exist.
   */
  navigate(sourceId: string, targetId: string): LinkNavigation {
    const link = this.outgoing(sourceId).find((candidate) => candidate.targetId === targetId);
    if (link === undefined) return { available: false, targetId };

    const revision = link.targetRevision ?? this.#memory.currentRevision();
    const documents = this.#memory.documentsAt(revision, (id) => this.#memory.isReadable(id));
    const document = documents.get(targetId);
    if (document === undefined) return { available: false, targetId };

    return { available: true, targetId, markdown: document.markdown };
  }
}
