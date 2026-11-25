/**
 * Editing an input target: the draft, and the published text it is against.
 *
 * `docs/views/workspace-editor.md` §Drafts makes the division this module exists for. "A draft is written locally as
 * the reader types, keyed by target identity and base revision" — locally, so it survives the window, and by target
 * identity, so two views of one target share it. §Save and conflict sends the expected revision with the text and
 * treats a stale one as a conflict rather than a lost edit.
 *
 * Both halves were implemented and neither was wired: `app/link/editor-session.ts` had the whole draft protocol and
 * `app/link/workspace-persistence.ts` had the store, while the entry point kept drafts in a `Map` that died with the
 * window. A restart therefore showed the published text as if nothing had been typed. This module is the join — it
 * takes the store and a host, so a caller has nothing left to assemble, and a check can reopen it against the same
 * store and see what a reader would see.
 */

import { EditorRevisionConflict, openEditorSession } from "./editor-session.js";
import type { WorkspacePersistence } from "./workspace-persistence.js";

/** The host an editor target is published by. */
export interface InputOwner {
  read(recordRef: string): Promise<{ revision: string; text: string }>;
  save(request: { recordRef: string; text: string; expectedRevision: string }): Promise<{ revision: string; text: string }>;
}

export interface InputEditingOptions {
  /** The device profile whose drafts these are. */
  profileId: string;
  /** The store the drafts live in. Passed in so the entry point's one handle and a check's both work. */
  persistence: WorkspacePersistence;
  /** The host the targets are published by. */
  host: InputOwner;
  /**
   * Which host those targets belong to, as a draft key names it.
   *
   * `app/spec.md` §Data link: "Key record reads by host, reference, revision and authorization revision, so equal
   * references on different hosts or under revoked authority cannot collide." A draft is addressed by the same
   * reference and has to carry the same distinction: `ohara://input/about-me` names a different document on every
   * host that serves one, so a key built from the reference alone shows one host's typing in another host's editor.
   * This module used to state a fixed origin here, which meant every draft was attributed to it.
   */
  hostId: string;
  /** A timestamp source, so a stored draft is reproducible. */
  now(): string;
}

/** The host could not be asked, so there is no editing state to report. */
export class InputUnavailable extends Error {}

/** One target's editing state, as the editor panel reads it. */
export interface InputEditingState {
  text: string;
  status: "clean" | "dirty" | "unsaved" | "conflicted";
  published: { revision: string; text: string };
}

/**
 * The target a view id edits.
 *
 * By prefix, not by exact id: the shell names the second region's tab `editor-about-me-split` and can keep
 * splitting, so an exact-match table both missed the third view and, when it threw, took the whole workspace
 * restore with it. The input is the leading part of the id; what follows is the placement.
 */
function recordRefOf(viewId: string): string {
  if (viewId.startsWith("editor-about-me")) return "ohara://input/about-me";
  if (viewId.startsWith("editor-whither")) return "ohara://input/whither";
  throw new Error(`no input target for ${viewId}`);
}

/**
 * Opens the editor sessions one window needs.
 *
 * A session is created on demand and kept, because a view is edited repeatedly and `openEditorSession` reads the
 * published revision once — reopening it per keystroke would re-read the host and could report a conflict the reader
 * had already resolved.
 */
export async function openInputEditing(options: InputEditingOptions): Promise<{
  open(viewId: string): Promise<InputEditingState>;
  edit(viewId: string, text: string): Promise<boolean>;
  publish(viewId: string): Promise<boolean>;
  discard(viewId: string): Promise<boolean>;
}> {
  const persistence = options.persistence;
  const sessions = new Map<string, Awaited<ReturnType<typeof openEditorSession>>>();

  async function sessionOf(viewId: string) {
    const recordRef = recordRefOf(viewId);

    // Keyed by target, not by view: §Drafts keys a draft by target identity, so a split that shows the same
    // editor shows the same draft. Keying by view gave each one its own session over one stored draft, and the
    // second read the published text because the first had not written yet.
    const existing = sessions.get(recordRef);
    if (existing !== undefined) return existing;

    const owner = {
      read: async () => {
        try {
          return await options.host.read(recordRef);
        } catch (error) {
          throw new InputUnavailable((error as Error).message);
        }
      },
      save: async (request: { text: string; expectedRevision: string }) => {
        try {
          return await options.host.save({ recordRef, text: request.text, expectedRevision: request.expectedRevision });
        } catch (error) {
          if (error instanceof EditorRevisionConflict) throw error;
          throw new InputUnavailable((error as Error).message);
        }
      },
    };
    const session = await openEditorSession({
      document: { hostId: options.hostId, recordRef },
      profileId: options.profileId,
      owner: {
        read: owner.read,
        save: async (request) => {
          try {
            return await owner.save(request);
          } catch {
            // The host answered the conflict, and the session carries it as a decision rather than a failure.
            throw new EditorRevisionConflict(await owner.read());
          }
        },
      },
      persistence,
      now: options.now,
    });
    sessions.set(recordRef, session);
    return session;
  }

  return {
    async open(viewId) {
      return (await sessionOf(viewId)).state();
    },
    async edit(viewId, text) {
      return await (await sessionOf(viewId)).edit(text);
    },
    async publish(viewId) {
      return await (await sessionOf(viewId)).publish();
    },
    async discard(viewId) {
      return await (await sessionOf(viewId)).discardDraft();
    },
  };
}
