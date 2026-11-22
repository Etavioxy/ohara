# Probe Workspace

## Probe Activity

```lisp
(intent "Make reuse inspectable without mistaking visibility or reading for adoption.")

(local-state
  (activity-source (authorized-live-query-or-pinned-report-snapshot))
  (selection (per-view month timezone metric day tags tag-mode matrix-cell)))

(activity-view
  (filters (choose-month-timezone-and-metric published read adopted)
    (tag-picker (match-mode all any)))
  (case (activity-availability)
    (loading (show-loading))
    (unavailable (show-reason-and-offer-probe-search-when-available))
    (ready
      (calendar (bucket-by-event-date-in-selected-timezone)
        (count-distinct-revisions-per-day-and-metric)
        (on :choose-day (list-revisions-for-day-metric-and-tags))
        (distinguish-zero-from-unknown))
      (cards (show-brief-tags-and-applicability) (on :open (open-pinned-probe-detail)))
      (reuse-matrix
        (axes probe-revision consuming-execution)
        (omit-unreadable-pairs-without-exposing-identities)
        (on :choose-cell (show-adoption-reasons-findings-and-output-links))))))

(on :snapshot-unavailable (explain-and-do-not-substitute-live-totals))
(invariant (search-and-reading-do-not-record-adoption))
```

## Probe Detail

```lisp
(intent "Keep the report, its applicability, and decisions about reuse attached to one revision.")

(probe-detail
  (header (pinned-probe-revision) (brief-and-tags-or-explicit-unavailable))
  (sections report-and-sources applicability reuse-decisions revision-history)
  (reuse-records (distinguish-reuse-supplement-and-new-investigation))
  (on :open-evidence (open-authorized-record-and-revision))
  (on :read-failed (keep-card-list-and-offer-retry-same-revision))
  (on :archive-unavailable (offer-recovery-if-authorized)))

(on :save-tags
  (submit-tags-at-expected-revision)
  (case result
    (committed (show-new-published-revision))
    (conflict (keep-proposed-tags-and-show-current-revision))
    (refused (show-safe-reason-and-keep-permitted-draft))))
```
