# Storage Management

> - **Document scope** — Defines the reader-facing surface for archival, backup, restore and index rebuild; the storage layout, archive format and backup procedure belong to [storage](../storage.md), and page placement belongs to [app-workspace](../app-workspace.md).
> - **Archive is not deletion** — Archiving changes where content lives and how it is read, never whether it exists or whether its analysis is valid.
> - **Backup is not a peer** — A backup target is an export destination, never a second active host.
> - **Restore is a new root** — Restoring materializes into a new private root and requires explicit activation; it never overwrites a live data root.

Terminology follows [concepts.md §Storage, §History Archive and §Storage Extension](../../concepts.md). This document owns what the reader sees and can do; [storage](../storage.md) owns the procedures and guarantees behind each action.

## Page contract

The interface below is the `viewState` payload of the `storage` view kind in [app-workspace §View identity and navigation](../app-workspace.md#view-identity-and-navigation) `ViewDescriptor`; view identity, placement and restoration are owned there and are not redeclared here.

```typescript
interface StorageManagementViewState {
  section: "usage" | "archive" | "backup" | "restore" | "index";
  selectedArchiveId?: string;
  selectedBackupId?: string;
  pendingAction?: { kind: StorageActionKind; requestId: string };
  scrollPx: number;
}

type StorageActionKind = "archive" | "restore_archive" | "backup"
  | "restore_backup" | "rebuild_index";
```

A pending action is shown with its request identity and reconciled by it after a reconnect; [app-workspace](../app-workspace.md) owns what that identity is. Restoring a page never re-sends a pending action.

## Usage

The usage section reports occupied bytes by category: database, native sessions, objects, Memory repository, archives and backups. Each figure names the category it measures and the time it was measured.

A category whose size cannot be determined shows unknown rather than zero. Totals exclude unknown categories and state that they are partial, so a partial total is never presented as complete.

## Archive

The archive section lists archived bundles with their manifest identity, member count, size and state.

```typescript
interface ArchiveEntryView {
  archiveId: string;
  manifestRef: string;
  memberCount: number;
  bytes: number;
  state: "verified" | "incomplete" | "failed";
  createdAt: string;
}
```

Archiving moves inactive payloads into a compressed bundle. The surface states, at the action, that archived records remain resolvable by identity and access policy, and that archiving is not deletion.

A record that a reader requests while archived is resolved through storage before it is shown. A failed restore of an archived member reports a retryable storage error and does not render an empty record.

An `incomplete` or `failed` bundle is shown with its state and is not offered as a source for restore until it verifies.

## Backup

The backup section lists export bundles with their manifest identity, cut position, size and state.

```typescript
interface BackupEntryView {
  backupId: string;
  manifestRef: string;
  cutSequence: number;
  bytes: number;
  destination: { kind: "local_directory"; path: string }
    | { kind: "remote"; remoteName: string };
  state: "complete" | "failed" | "in_progress";
  failureReason?: string;
}
```

A backup is a read-only export. The surface states that a backup target is not an active host and that a remote failure does not stop local execution.

A `failed` remote export is shown with its failure reason and retains its local bundle. The surface does not offer to delete the local bundle as part of reporting the failure.

An `in_progress` backup shows that mutations are paused for the cut and that the pause ends when the cut completes or the export fails.

## Restore

The restore section accepts a backup bundle and materializes it into a new private root.

The surface states three boundaries at the action: the destination must not be an active data root, the restored material is not activated automatically, and runtime locks, browser sessions and provider credentials are not restored as live authority.

A restore that fails verification reports which member failed and leaves the destination without a published locator. A restore into an active destination is refused rather than merged.

Activation is a separate explicit action after a verified restore. Until activation, the restored root is readable for inspection and is not the host's data root.

## Index rebuild

The index section reports the derived indexes and their state. Rebuilding reads published source revisions and preserves record identities.

A rebuild in progress shows which index is being rebuilt and that reads continue against the existing index until the new one is published. A failed rebuild leaves the previous index in place and reports the failure; it does not leave the reader with no index.

## Empty, failure and waiting states

| Situation | Presentation |
| --- | --- |
| No archives | Empty state explaining that nothing has been archived |
| No backups | Empty state with the backup entry point |
| Size unknown | Unknown figure, excluded from totals with a partial-total note |
| Archive incomplete | State shown, restore not offered |
| Backup failed | Failure reason shown, local bundle retained |
| Restore destination active | Refused with the active root named |
| Restore unverified | Member failure named, no locator published |
| Rebuild failed | Previous index retained, failure reported |
| Action pending | Request identity shown, reconciled after reconnect |

## Verification

Verification uses a temporary data root. An archived record remains readable by identity after archiving and its access policy is unchanged. A backup with an unreachable remote marks the export failed and leaves the local bundle intact. A restore into an active root is refused. A restore into a new root does not activate it. A failed index rebuild leaves the previous index serving reads. No verification step writes to the user's real data root.
