# Storage Management

## Storage Management

```lisp
(intent "Make it clear what remains readable, where data goes, and what an operation will not activate or delete.")

(local-state
  (target-host (from-view))
  (section usage)
  (pending-operation (by-host-and-request)))

(storage-view
  (header target-host)
  (sections (bind section) usage archives backups restore indexes)
  (if (storage-capability-unavailable)
    (show-unavailable-not-empty)
    (case section
      (usage (show-category-bytes-and-measured-at) (show-unknown-for-unmeasured) (label-partial-total))
      (archives (show-bundle-state-and-members) (offer-eligible-archive-and-verified-recovery))
      (backups (show-cut-and-export-status) (offer-read-only-export-to-chosen-destination))
      (restore (show-package-and-new-private-destination) (offer-verification-then-explicit-restore))
      (indexes (show-index-state) (offer-rebuild-selected-index))))
  (show-pending-operation-with-lookup-reference))

(on :archive-requested
  (explain-archived-records-keep-identity-and-access-rules)
  (if (user-confirms) (archive-eligible-inactive-payloads)))
(on :archived-read-failed (offer-retry-without-showing-empty-record))
(on :backup
  (show-brief-write-pause-for-consistent-cut)
  (on :export-failed (show-reason-and-keep-local-bundle)))
(on :restore
  (case (validate-package-and-destination)
    (active-root (refuse-without-overwriting-or-merging))
    (invalid-package (show-failed-member-without-publishing-location))
    (verified
      (restore-to-new-private-root-without-activating)
      (offer-inspection-and-separate-explicit-activation))))
(on :index-rebuild (keep-existing-index-serving-until-replacement-published))
(on :index-rebuild-failed (report-failure-and-keep-existing-index))
(on :operation-unconfirmed (retain-original-request-for-lookup))
(invariant (restoration-does-not-reinstate-active-locks-sessions-or-provider-credentials))
```
