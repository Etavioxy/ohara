# Unified Search

## Unified Search

```lisp
(intent "Let users find authorized evidence and open exactly the revision and position that matched.")

(local-state
  (draft-criteria (per-view terms kinds date-range timezone probe-tags tag-mode))
  (query (submitted-criteria host snapshot identity continuation))
  (results nil))

(search-view
  (query-field (bind draft-criteria.terms)
    (if (empty draft-criteria.terms)
      (history (device-local submitted-text filters host-scope)
        (for entry (newest-submissions-first)
          (row entry.criteria
            (on :choose (restore-criteria-and-requery-under-current-access entry))
            (button "Remove" (on :click (remove-history-entry entry)))))
        (button "Clear Search History" (on :click (clear-device-search-history))))))
  (filters (bind draft-criteria))
  (if (probe-tags-selected) (explain-tag-filter-restricts-results-to-probes))
  (button "Search" (on :click (submit-new-query draft-criteria)))
  (on :filter-changed (submit-new-query draft-criteria))
  (case (result-status)
    (loading (show-loading))
    (complete-empty (show-no-matches))
    (partial (show-incomplete-coverage) (render-active-hits))
    (unavailable (distinguish-storage-failure-and-access-refusal))
    (ready (render-active-hits)))
  (if (active-continuation-available)
    (button "Load more" (on :click (continue-active-snapshot-and-keep-visible-hits)))))

(define render-active-hits ()
  (for hit results
    (result-card (kind host title snippet date)
      (on :open (open-target-at-exact-allowed-revision-and-anchor hit)))))
(define submit-new-query (criteria)
  (replace-active-query-identity criteria)
  (clear results query.continuation)
  (if (committed-query-with-text-or-filters)
    (move-matching-canonical-criteria-to-top-of-device-history))
  (show-loading-and-request-first-page))
(on :history-scope-unavailable (explain-and-offer-explicit-scope-change))
(invariant (typing-restoring-default-browsing-and-pagination-do-not-record-search-history))
(invariant (history-stores-no-hits-and-clearing-it-keeps-saved-views-and-active-query))
(on :reply
  (if (matches-active-query-and-authorized-snapshot)
    (apply-first-page-or-append-continuation)
    (discard-reply)))
(on :snapshot-expired (clear-affected-results-and-continuation) (offer-restart))
(on :authorization-changed (clear-affected-results-snippets-counts-and-facets))
(invariant (search-and-open-never-submit-execution-actions))
```
