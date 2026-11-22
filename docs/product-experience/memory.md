# Memory Workspace

```lisp
(import editor.md ("Workspace Editor"))
```

## Memory Reader

```lisp
(intent "Make shared knowledge traceable without treating an uncommitted draft as published Memory.")

(local-state
  (target (per-view document-and-optional-pinned-revision))
  (revision-pair nil))

(memory-reader
  (case (authorized-document-read target)
    (loading (show-loading))
    (empty-collection (explain-no-readable-documents))
    (unavailable (show-safe-reference-and-search-or-retry))
    (readable
      (document (published-body-and-revision))
      (links (separate outgoing backlinks)
        (on :open (resolve-target-under-current-authorization)))
      (execution-references (distinguish read modified)
        (on :open (open-authorized-trajectory-position)))
      (history (authorized-revisions-only)
        (on :choose-two (set revision-pair chosen-revisions) (compare-if-same-readable-document)))
      (button "Edit" (enabled can-edit-current-document)
        (on :click ("Workspace Editor" document-and-revision))))))

(on :comparison-unavailable (explain-and-keep-readable-revision-visible))
(on :new-publication (offer-refresh-without-moving-a-pinned-view))
```

## Memory Subscriptions

```lisp
(intent "Show what an execution will receive and what delivery position remains after a pause.")

(subscriptions
  (rows (authorized-document-and-execution-references)
    (show-enabled-state-delivered-revision-and-readable-pending-count)
    (on :enable (start-at-latest-published-revision))
    (on :pause (keep-delivered-position))
    (on :resume (continue-from-retained-position-under-current-authorization)))
  (if (pending-count-is-zero) (show-no-readable-pending-changes))
  (on :read-older-history (open-explicit-historical-read-without-moving-delivery-position)))
```
