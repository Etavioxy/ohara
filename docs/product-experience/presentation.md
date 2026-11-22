# Result Presentations

```lisp
(import probe.md ("Probe Activity"))
```

## Published Report

```lisp
(intent "Keep an interactive result tied to its revision, evidence, and authorized execution.")

(local-state
  (report (pinned-identity-and-revision))
  (source (run-and-evidence-references))
  (reader-state (per-view selection filters sort reading-anchor))
  (action-status (from-workspace-requests-for-host-report-revision-and-action)))

(report-view
  (header report source (on :open-source (open-authorized-reference)))
  (case (report-state)
    (loading (show-loading))
    (unavailable (show-safe-reason-and-retry))
    (render-failed (offer-source-or-another-presentation))
    (readable
      (if (partial-data) (label-missing-sources))
      (if (empty-data) (show-empty-result))
      (if (reuse-heatmap)
        ("Probe Activity" recorded-authorized-source-snapshot)
        (render-registered-report-content))
      (on :sort-filter-or-select (change reader-state only))
      (for action (authorized-registered-actions)
        (action-control action
          (status (action-status action))
          (enabled (and (current-authorization action) (not (unsettled action))))
          (on :activate (activate-report-action action))))))
  (if (newer-revision-available)
    (offer-explicit-refresh-or-side-by-side-without-moving-reading-position)))

(define activate-report-action (action)
  (case (registered-action-kind action)
    (inspect (open-authorized-evidence))
    (prompt (submit-mutation action explicit-user-input))
    (control
      (show-target-and-effects)
      (if (user-confirms) (submit-mutation action confirmed-input)))))
(define submit-mutation (action input)
  (if (and (can-submit-at-visible-revision action) (not (unsettled action)))
    (if (record-workspace-request-with-originating-report-and-action)
      (do (show-pending-at-origin) (dispatch-registered-action action input))
      (show-not-sent-because-local-save-failed))))
(on :action-conflict (settle-with-conflict) (offer-refresh-not-resubmit))
(on :action-refused (settle-with-reason))
(on :action-outcome-unknown (keep-pending-and-offer-workspace-lookup))
(on :action-settled-or-recovered
  (show-outcome-at-exact-originating-control-or-in-workspace-recovery))
(on :refresh-confirmed (clear-selection-missing-from-new-revision))
(on :access-withdrawn (clear-report-content-and-derived-previews))
(invariant (opening-or-restoring-report-does-not-regenerate-or-repeat-action))
```
