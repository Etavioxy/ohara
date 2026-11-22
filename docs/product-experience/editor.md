# Workspace Editor

## Workspace Editor

```lisp
(intent "Keep local intent separate from publication and let the user decide how to resolve a conflict.")

(local-state
  (target (owner-host logical-resource))
  (base-revision nil)
  (draft (local-text keyed-by-target-and-base))
  (mode edit)
  (save-status idle))

(editor
  (header target base-revision)
  (case (target-access)
    (loading (show-target-without-editable-text))
    (offline (keep-draft-and-disable-editing))
    (unavailable (show-owner-or-resource-and-keep-draft))
    (read-only (explain-edit-permission-unavailable))
    (editable (text-editor (bind draft) (on :change (save-draft-on-device)))))
  (show-local-unpublished-or-local-save-failed)
  (button "Save to host"
    (enabled (and (authorized-target-editable) (draft-dirty) (not (save-in-flight-or-unconfirmed))))
    (on :click (submit-text-to-target-owner-with-expected-revision-and-request-reference)))
  (button "Discard draft" (on :click (confirm-before-removing-draft)))
  (if (conflicted)
    (conflict-view (compare-draft-with-current-authorized-revision)
      (offer-keep-and-rebase-discard-or-reload-without-silent-overwrite))))

(on :open (restore-matching-local-draft) (mark-conflict-if-baseline-changed))
(on :close (keep-local-draft))
(on :save-result
  (case result
    (published (show-new-revision-and-clear-submitted-draft))
    (conflict (retain-draft-and-load-current-revision))
    (unconfirmed (retain-draft-and-original-request-for-lookup))
    (refused-or-partial (show-owner-status-and-retain-draft))))
(on :compare (compare-revisions-only-of-same-authorized-target) (offer-inline-or-side-by-side))
(on :copy-selection-reference (bind-reference-to-target-revision-and-range-or-explain-unpublished))
(invariant (remote-targets-never-fall-back-to-local-file-writes))
```
