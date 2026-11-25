/**
 * O'Hara's credential files, presented to Pi as the store Pi expects.
 *
 * `docs/onboarding.md` §Credential says the credential is written to `<data root>/secrets/`, and
 * `docs/storage.md` §Data directory says that is the only place a provider credential lives. Pi's own
 * `CredentialStore` is the interface its login flows write through and its OAuth refresh reads through —
 * `Models.login` "persists a credential after login via `modify(provider.id, …)`", and `Models.getAuth()`
 * "runs OAuth refresh inside `modify` so concurrent requests cannot double-refresh a rotated token".
 *
 * So the two have to be the same files. A second store Pi writes into would be a credential the runtime can
 * refresh but the host's configuration does not name, and every first run would work until the first token
 * expired.
 *
 * The mapping is the reference: a credential reference is `ohara://credential/<provider>`, so the provider
 * id Pi asks about is the reference's own last segment: `credentialFileName` strips the prefix and the `.secret`
 * suffix, and `credentialRefOfProvider` puts them back. The derivation is stated once, in `src/storage`.
 *
 * Serialization is per provider and in-process. Pi's contract asks for "mutual exclusion per provider id,
 * cross-process too where the backing store supports it"; the host is the one process that writes, and a
 * second process writing the same provider's credential at the same moment is a rotation racing a login —
 * which the next read resolves to whichever file landed last, a credential that is wrong but not corrupt.
 */

import { mkdir, readdir, rename, unlink, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import {
  credentialOfDocument,
  credentialFileName,
  documentOfCredential,
  type StoredCredential,
} from "../storage/credentials.js";

/** The reference a provider id's credential lives under. */
export function credentialRefOfProvider(providerId: string): string {
  return `ohara://credential/${providerId}`;
}

/** The document to write, in the shape Pi's interface hands over. */
function storedOf(credential: Credential): StoredCredential {
  if (credential.type === "api_key") {
    return { type: "api_key", key: credential.key ?? "" };
  }
  return { ...credential, type: "oauth" };
}

/** The credential as Pi's interface expects it, or `undefined` for a document that is not one. */
function credentialOf(stored: StoredCredential): Credential {
  return stored.type === "api_key"
    ? { type: "api_key", key: stored.key }
    : {
        ...stored,
        type: "oauth",
        refresh: stored.refresh,
        access: stored.access,
        expires: stored.expires,
      };
}

/**
 * The store Pi's login and refresh write through, backed by `<data root>/secrets/`.
 *
 * One difference from `CredentialStore` in `src/storage`: this one is asynchronous and keyed by provider id
 * rather than by reference, because that is the shape the library asks for. Both read the same files, and
 * the file name derivation is shared rather than repeated.
 */
export function piCredentialStoreOf(dataRoot: string): CredentialStore {
  const directory = join(dataRoot, "secrets");
  /** Per-provider promises, so two `modify` calls for one provider cannot interleave their read and write. */
  const locks = new Map<string, Promise<unknown>>();

  const pathOf = (providerId: string): string => join(directory, credentialFileName(credentialRefOfProvider(providerId)));

  const readOne = async (providerId: string): Promise<Credential | undefined> => {
    try {
      const stored = credentialOfDocument(await readFile(pathOf(providerId), "utf8"));
      return stored === undefined ? undefined : credentialOf(stored);
    } catch {
      // Absent is absent: the contract says `read` "resolves `undefined` for missing entries" and rejects
      // only on storage failure, and a directory that does not exist yet is not a failure to report.
      return undefined;
    }
  };

  const withLock = async <T>(providerId: string, run: () => Promise<T>): Promise<T> => {
    const previous = locks.get(providerId) ?? Promise.resolve();
    const next = previous.then(run, run);
    // The lock is released by settling, not by deleting on success, so a rejection in one writer does not
    // leave the next one waiting on a promise that never resolves.
    locks.set(providerId, next.catch(() => undefined));
    return await next;
  };

  return {
    async read(providerId: string): Promise<Credential | undefined> {
      return await readOne(providerId);
    },
    async list(): Promise<readonly { providerId: string; type: Credential["type"] }[]> {
      let names: string[];
      try {
        names = await readdir(directory);
      } catch {
        return [];
      }
      const entries: { providerId: string; type: Credential["type"] }[] = [];
      for (const name of names) {
        if (!name.endsWith(".secret")) continue;
        const providerId = name.slice(0, -".secret".length);
        const credential = await readOne(providerId);
        // Listing metadata must not expose secrets, which is why only the two facts the contract names are
        // returned. An unreadable file is left out rather than listed as a credential that resolves to
        // nothing.
        if (credential !== undefined) entries.push({ providerId, type: credential.type });
      }
      return entries;
    },
    async modify(
      providerId: string,
      fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    ): Promise<Credential | undefined> {
      return await withLock(providerId, async () => {
        const current = await readOne(providerId);
        const next = await fn(current);
        if (next === undefined) return current;
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const path = pathOf(providerId);
        // Written to a neighbouring name and renamed into place, so a reader never sees half a JSON
        // document and the mode is set before the bytes become visible rather than after.
        const temporary = `${path}.${process.pid}.tmp`;
        await writeFile(temporary, documentOfCredential(storedOf(next)), { mode: 0o600 });
        await chmod(temporary, 0o600);
        await rename(temporary, path);
        return next;
      });
    },
    async delete(providerId: string): Promise<void> {
      await withLock(providerId, async () => {
        try {
          await unlink(pathOf(providerId));
        } catch {
          // Deleting an absent credential is the state the caller asked for.
        }
      });
    },
  };
}
