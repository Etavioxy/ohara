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
(intent "Answer three questions about one set of sessions in one place: what do I have, which one is this word, and what did I just touch.")

(local-state
  (mode from-containing-sidebar)
  (list-mode current)
  (index-pages (authorized-within-configured-scope))
  (search-pages (authorized-within-configured-scope))
  (index-expanded-groups (saved local per-window keyed-by-source-run))
  (filter (saved local per-window text session-kind start-date-range))
  (local-archive (device-state keyed-by-host-and-execution)))

; One region, three ways of reading it. A mode changes how rows are organised and where they come
; from; it does not move the region, replace its scroll container or change row height. The three
; therefore share a region and a state vocabulary, and share no row.
(case mode
  (index (switch "Archived sessions" (switch-between current archived)))
  (search
    (switch "Archived sessions" (switch-between current archived))
    (search-fields
      (date-control "Any date" (always-visible) (bind filter.start-date-range) (day-or-range))
      (input "Find a session" (bind filter.text))
      (choose "Session type" (bind filter.session-kind) any run fork chat))
    (on :criteria-changed
      (clear-search-pages-and-continuation)
      (query-authorized-session-metadata-by-own-start-date-within-scope-and-archive-mode)))
  (recent nil))

(case (coverage (pages-for mode))
  (loading (show-loading))
  (unavailable (show-reason-and-retry-here))
  (partial (show-partial-coverage) (session-list mode))
  (ready (if (empty (pages-for mode)) (show-empty-for mode list-mode) (session-list mode))))

(case (earlier-page-state mode)
  (available (button (if (= mode search) "More results" "Show earlier")
              (on :click (request-older-page mode))))
  (loading (show-loading-with-existing-rows))
  (failed (button "Retry" (on :click (retry-same-page mode))))
  (exhausted nil))

(define session-list (mode)
  (case mode
    (index
      (grouped-list (by-descending-start-time-with-stable-ties)
        (run-group
          (if (source-row-in-list)
            (session-row (display-name-or-start-and-summary) (execution-status)
              (host-label-if-mixed) (archive-action row))
            (non-opening-source-heading source-run))
          (toggle "Show Forks and Chats" (bind (expanded-group-for source-run)))
          (if (expanded-group-for source-run)
            (for fork (children-by-start-time) (session-row fork (indented-one-level)))))
        (independent-session (session-row (display-name-or-start-and-summary)
          (execution-status) (host-label-if-mixed) (archive-action row)))))
    (search
      (flat-list (by-descending-start-time)
        (session-row
          (display-name-or-start-and-summary (mark-matched-fragment))
          (execution-status) (host-label-if-mixed)
          (if (matched-field-is-not-shown) (detail (mark-matched-fragment-in matched-field)))
          (if (source-run-is-a-different-session) (detail "from" source-run))
          (archive-action row))))
    (recent
      (flat-list (by-last-explicit-open-on-this-device)
        (for entry (authorized-unarchived-entries-by-last-explicit-open)
          (row (kind-mark entry.kind) (title entry.title) (opened-at entry.at)
            (host-label-if-mixed)
            (on :open (open-revalidated-target entry))))))))

(define mark-matched-fragment ()
  ; Marked inside the text the row already shows, under the same normalisation global search uses.
  ; Each mark expands to whole original graphemes; a mark that sliced bytes would cut a character.
  (if (match-exists-in-shown-field)
    (mark-whole-graphemes-of-each-match)
    (if (match-exists-only-in-a-hidden-field)
      (show-that-field-as-detail (mark-whole-graphemes-of-each-match))
      ; A row that appears with no visible reason does not say why it is here.
      (show-no-row))))

; Index groups because the reader does not yet know which session they want, and the source relation
; is the clue the list can offer. Search is flat because the reader has already said what they want,
; and nesting each hit under its source would make them expand a group to reach one matching row.
; Recent is flat because its question is what this reader touched, not where a session came from.
; A Fork whose source is unreadable appears independently without disclosing the source; a source
; heading whose source is readable but outside the list does not open it.

(define archive-action (row)
  (if (= list-mode archived)
    (button "Restore to session list"
      (on :click (set-local-archive row.key false) (report-restored-without-opening)))
    (button "Archive"
      (on :click (set-local-archive row.key true) (report-archived)))))

(on :archive-mode-or-host-scope-changed (invalidate-index-and-search-pages))
(on :session-results-received
  (if (matches-requesting-mode-criteria-and-current-authorization)
    (apply-page-to-requesting-mode-without-moving-focus)
    (discard-reply)))
(on :clear-filters (reset-search-results-without-switching-mode-or-changing-index-expansion))
(invariant (session-filter-matches-only-name-title-or-stored-summary))
(invariant (search-here-does-not-open-a-tab-record-global-search-history-or-offer-global-search-as-its-way-out))
(on :archive-state-committed
  (update-index-recent-and-home-without-archiving-related-sessions)
  (keep-open-tabs-and-searchable-records))
```
