# Home and Session History

## Home

```lisp
(intent "Help users find work they can inspect now and explain why scheduled work did not start.")

(local-state
  (today-activation (from-host))
  (attached-run (from-attachment))
  (recent-sessions (authorized-session-query-excluding-local-archives)))

(home
  (case attached-run
    (available
      (attached-run-card (execution-status attached-run)
        (button "Open attached Run" (on :click (open-execution attached-run)))))
    (none (text "No Run is attached."))
    (unavailable (show-attachment-reason)))
  (today
    (case today-activation
      (accepted (link-to-accepted-run))
      (deferred
        (explain "The previous automatic Run is still active.")
        (if (manual-start-available) (offer-explicit-manual-start)))
      (missed (show-due-time-and-explain-no-automatic-catch-up))
      (none (text "No activation is recorded for today."))
      (unavailable (explain-activation-status-unavailable))))
  (recent-work
    (case recent-sessions
      (loading (show-loading))
      (ready (show-recent-rows-or-empty) (on :open-row (open-execution row.target)))
      (unavailable (show-reason-and-offer-search))))
  (resource-links (open-search) (open-about-me) (open-whither))
  (button "New Run" (on :click (open-manual-start))))
```

## Start a Run

```lisp
(intent "Turn readiness blockers into a next step without treating a draft or a saved profile as a started Run.")

(local-state
  (launch-host (from-device-default))
  (readiness (from-authorized-launch-host))
  (optional-prompt (local-unsubmitted))
  (submission (tracked-by-host-and-request)))

(new-run-dialog (shared-by Home and Sidebar)
  (show-read-only-launch-host-resolved-profile-and-input-references "About Me" "Whither")
  (button "Configure host" (on :click (preserve-draft-and-open-connection-preferences)))
  (case readiness
    (checking (show-readiness-loading))
    (host-unavailable (offer-host-connection-recovery))
    (start-not-authorized (explain-why-the-current-user-cannot-start-on-this-host))
    (profile-missing-or-unverified (show-readiness-reason-and-link-to-setup))
    (credentials-unavailable (show-host-side-setup-instructions-without-requesting-secrets))
    (inputs-unreadable (open-authorized-input-editor-or-show-local-edit-instructions))
    (ready
      (if (inputs-empty) (warn-about-missing-context))
      (input "Optional opening prompt" (bind optional-prompt))
      (button "Start Run" (enabled no-unsettled-start)
        (on :click (submit-explicit-start-with-local-request-reference))))))

(on :configured-host-changed
  (show-new-host-and-recheck-readiness-before-enabling-start)
  (keep-draft-and-original-submission-reference))
(on :start-refused (show-blocker-and-keep-draft))
(on :start-outcome-unconfirmed (show-unknown-and-lookup-on-original-host-with-original-request))
(on :start-confirmed
  (if (originating-dialog-still-open)
    (open-new-tab-for-exact-returned-run)
    (offer-returned-run-reference-in-recovery-without-moving-focus)))
```

## Session History

```lisp
(intent "Find sessions by when they started and where they came from, without interrupting their work.")

(input panel browse-or-find)

(local-state
  (list-mode current)
  (session-pages (authorized-within-configured-scope keyed-by-panel))
  (expanded-groups (per-window keyed-by-panel))
  (filter (per-window text session-kind start-date-range))
  (local-archive (device-state keyed-by-host-and-execution)))

(case panel
  (browse
    (session-index (render-session-list browse)))
  (find
    (session-search
      (date-control "Any date" (always-visible) (bind filter.start-date-range) (day-or-range))
      (input "Find a session" (bind filter.text))
      (choose "Session type" (bind filter.session-kind) any run fork chat)
      (on :criteria-changed
        (clear-find-pages-and-continuation)
        (query-authorized-session-metadata-by-own-start-date-within-scope-and-archive-mode))
      (render-session-list find))))

(define render-session-list (panel)
  (switch "Archived sessions" (switch-between current archived))
  (case (coverage (pages-for panel))
    (loading (show-loading))
    (unavailable (show-reason-and-offer-search))
    (partial (show-partial-coverage) (render-session-groups panel))
    (ready (if (empty (pages-for panel)) (show-empty-for panel list-mode) (render-session-groups panel))))
  (case (earlier-page-state panel)
    (available (button "Show earlier" (on :click (request-older-page panel))))
    (loading (show-loading-with-existing-rows))
    (failed (button "Retry" (on :click (retry-same-page panel))))))
(define render-session-groups (panel)
  (for item (authorized-groups-and-rows-by-descending-start-time-with-stable-ties panel)
    (case item
      (run-group
        (if (source-row-in-list item) (render-session-row item.source)
          (non-opening-authorized-source-heading item.source))
        (toggle "Show Forks and Chats" (bind (expansion-for-active-list item)))
        (if (expanded-in-active-list item)
          (for fork (children-by-start-time item) (render-session-row fork))))
      (independent-session (render-session-row item)))))

; A Fork without a readable source can appear independently without source details.
; A source-only group is ordered by its newest child; continuation can add its Run row without relocating it.
(define render-session-row (row)
  (row (display-name-or-start-and-summary row) (execution-status row) (host-label-if-mixed)
    (on :open (open-execution row.target))
    (if (= list-mode archived)
      (button "Restore to session list"
        (on :click (set-local-archive row.key false) (report-restored-without-opening)))
      (button "Archive"
        (on :click (set-local-archive row.key true) (report-archived))))))
(on :archive-mode-or-host-scope-changed (invalidate-browse-and-find-pages))
(on :session-results-received
  (if (matches-requesting-panel-criteria-and-current-authorization)
    (apply-page-to-requesting-panel-without-moving-focus)
    (discard-reply)))
(on :filtered-group-first-shown
  (if (contains-matching-fork-or-chat) (expand-group-for-this-query-only)))
(on :clear-filters (reset-find-results-without-switching-panel-or-changing-browse-expansion))
(invariant (session-filter-matches-only-name-title-or-stored-summary))
(invariant (filtering-does-not-open-tabs-or-append-global-search-history))
(on :archive-state-committed
  (update-index-recent-and-home-without-archiving-related-sessions)
  (keep-open-tabs-and-searchable-records))
```
