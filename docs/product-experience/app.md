# O'Hara App Workspace

```lisp
(import host-connection.md ("Host Connection"))
(import home-and-history.md (Home) ("Start a Run") ("Session History"))
(import onboarding.md ("First Use Guide"))
(import run-workspace.md ("Run Workspace"))
(import fork.md ("Fork View"))
(import search.md ("Unified Search"))
(import probe.md ("Probe Activity") ("Probe Detail"))
(import memory.md ("Memory Reader") ("Memory Subscriptions"))
(import editor.md ("Workspace Editor"))
(import toolset.md ("Toolset Browser"))
(import storage.md ("Storage Management"))
(import configuration.md ("Configuration Panel"))
(import presentation.md ("Published Report"))
```

## App Entry

```lisp
(intent "Return readers to their work without treating restored navigation as authorization or an execution command.")

(app-state
  (device-workspace (saved-windows tab-placements view-history draft-references))
  (host-contexts (keyed-by registered-host))
  (unsettled-submissions (keyed-by host-and-request)))

(on :launch-or-refresh
  (load-last-committed device-workspace)
  (if (recoverable-window-exists)
    (restore-selected-window)
    (open Home))
  (for host (hosts-referenced-by-open-views-or-unsettled-submissions)
    (establish-host-context host))
  (resolve-restored-targets-under-current-authorization)
  (if (first-use-path-applicable) (offer "First Use Guide")))

(view-routing
  (home Home)
  (run "Run Workspace")
  (fork "Fork View")
  (search "Unified Search")
  (probe (if (pinned-revision) "Probe Detail" "Probe Activity"))
  (memory (regions "Memory Reader" "Memory Subscriptions"))
  (editor "Workspace Editor")
  (toolset "Toolset Browser")
  (storage "Storage Management")
  (configuration "Configuration Panel")
  (presentation "Published Report"))

(on :authorized-host-ready-for-request-lookup
  (for reference (unsettled-submissions-for verified-host)
    (case (lookup-recorded-outcome reference.request)
      (pending (show-host-confirmed-pending reference))
      (unconfirmed (keep-reference-and-show-outcome-unknown))
      (settled
        (if (save-recovered-outcome-by-original-host-and-request)
          (do
            (show-outcome-in-origin-view-or-workspace-recovery)
            (retire-unsettled-reference))
          (keep-reference-and-report-local-save-failure))))))

; Lookup reads an existing request. It does not send its original action again.
(on :local-save-failed
  (keep-current-view-usable)
  (show-status "Workspace changes were not saved on this device."))
```

## Workspace Window

```lisp
(intent "Let the reader arrange work without changing what a view reads or what the host runs.")

(local-state
  (focused-tab-group (saved local))
  (sidebar-visible (saved local))
  (sidebar-mode (per-window initially index))
  (narrow-column (temporary main))
  (command-palette-open false))

(window
  (toolbar
    (toggle "Sidebar" (bind sidebar-visible)
      (on :hide (return-focus-to-toggle-if-focus-was-in-sidebar)))
    ("Host Connection" (host-of-focused-view))
    (if (default-document-group-collapsed-with-tabs)
      (button (if (= narrow-column documents) "Back to main" "Documents")
        (on :click (switch-visible-group-without-moving-tabs)))))
  (if sidebar-visible
    (sidebar
      (workspace-destinations-except-search)
      (button "New Run" (on :click (open "Start a Run")))
      (sidebar-panel-selector (single-selection) (bind this-window.sidebar-mode)
        (icon-button index "Index" (icon tree))
        (icon-button session-search "Find a session" (icon magnifier))
        (icon-button recent "Recent" (icon clock)))
      (case this-window.sidebar-mode
        (index ("Session History" browse))
        (session-search ("Session History" find))
        (recent
          (flat-list (from-device-profile) (within-configured-sidebar-scope)
            (for entry (authorized-unarchived-entries-by-last-explicit-open)
              (row entry.kind-icon entry.title (host-label-if-mixed)
                (on :open (open-revalidated-target entry)))))))))
  (tiled-workspace
    (for group (visible-tab-groups)
      (tab-group group
        (tab-strip
          (actions activate pin duplicate close close-others close-unpinned)
          ("Tab Placement" group.tabs))
        (active-view (render-by-kind group.active-view))))
    (if (no-open-tabs) (show-empty-workspace-with-new-tab-action)))
  (if command-palette-open
    (command-palette
      (commands (available-commands-of focused-tab-group))
      (on :choose (invoke-same-command-as-keyboard-binding)))))

(on :open-reference
  (case placement
    (tab (activate-matching-target-or-open-in-focused-group))
    (current (navigate-current-tab-unless-pinned))
    (explicit (create-independent-view-in-requested-placement)))
  (if (placement-unavailable)
    (explain-and-keep-original-view-in-place)
    (if (target-in-collapsed-document-group)
      (show-and-focus-document-group-temporarily))))
(on :navigate-tab
  (if (has-entry-in-direction requesting-tab direction)
    (restore-target-and-reading-position-in-requesting-tab-only)))
(on :new-navigation (clear-forward-history-of-requesting-tab-only))
(on :explicit-content-open-succeeded
  (if (eligible-recent-object)
    (move-object-to-top-of-device-recent-by-host-kind-and-logical-target)
    (leave-recent-unchanged)))

; Restoration, background updates and shell destinations do not count as opens.
(on :access-revoked (remove-affected-recent-labels-and-targets))
(on :restore-window
  (if (window-opened)
    (restore-its-tabs-and-reading-state)
    (keep-window-available-for-retry)))
(on :close-tab (save-closed-view-for-reopening) (release-only-its-observation-interest))
(on :reopen-tab (restore-view-target-and-reading-state))
(on :restore-target-unavailable (show-reason-and-offer-retry-remove-or-open-source))
(on :window-narrows (collapse-default-document-group-without-saving-a-layout-change))
(on :window-widens (restore-side-by-side-groups-with-their-reading-state))
```

### Tab Placement

```lisp
(intent "Let the reader move an existing tab to the destination they see, including a new window, without copying the view or interrupting its work.")

(local-state
  (phase idle)
  (source nil)
  (candidate nil)
  (transfer-reference nil))

(placement-inputs
  (tab-drag (on :start (begin-preview dragged-tab))
            (on :move (preview (destination-under-pointer)))
            (on :drop (commit-previewed-destination)))
  (keyboard-placement (choose insertion split-edge existing-window new-window)
    (on :start (begin-preview focused-tab))
    (on :choose (preview chosen-destination))
    (on :confirm (commit-previewed-destination)))
  (on :cancel-preview (if (= phase previewing) (clear-placement-state))))

(define begin-preview (tab)
  (if (= phase idle)
    (do (set source (view-identity-and-location tab)) (set phase previewing))))
(define preview (destination)
  (if (= phase previewing) (set candidate destination)))
(define clear-placement-state ()
  (set candidate nil) (set source nil) (set transfer-reference nil) (set phase idle))

(placement-preview
  (case candidate
    (insertion (show-target-group-and-insertion-point))
    (split-edge (show-target-group-and-split-direction))
    (existing-window (show-target-window-and-placement))
    (new-window (show-new-window-preview-when-dragged-outside-workspace-windows))
    (invalid (show-no-drop-target))))

(define commit-previewed-destination ()
  (if (= phase previewing)
    (if (source-and-candidate-are-still-valid)
      (case candidate
        (insertion (commit-local-move source candidate) (clear-placement-state))
        (split-edge (commit-new-group-and-move source candidate) (clear-placement-state))
        (existing-window (begin-handoff source candidate))
        (new-window
          (case (create-window-from-user-gesture)
            (created (begin-handoff source created-window))
            (refused (show-window-open-failure) (clear-placement-state)))))
      (do (show-invalid-destination) (clear-placement-state)))))
(define begin-handoff (source destination)
  (set transfer-reference (reserve-handoff source destination))
  (set phase awaiting-handoff)
  (show-placement-pending transfer-reference)
  (offer-view-to-destination-without-changing-source-ownership))
(on :handoff-result
  (if (matches-pending-transfer result transfer-reference)
    (case result
      (confirmed
        (commit-single-destination-placement-for transfer-reference)
        (focus-moved-tab)
        (collapse-vacated-group-if-needed-without-closing-source-window)
        (clear-placement-state))
      (refused
        (keep-tab-at-source)
        (close-only-unused-provisional-window)
        (show-placement-failure-and-allow-retry)
        (clear-placement-state))
      (unconfirmed
        (keep-pending-and-reconcile-transfer-without-opening-another-window)))))

(placement-feedback
  (previewing (track-target-without-moving-source))
  (committed (move-tab-to-confirmed-destination))
  (cancelled-or-refused (remove-preview-without-moving-source))
  (if (reduced-motion) (use-immediate-changes-with-same-target-focus-and-status)))

(invariant (preview-does-not-change-layout))
(invariant (one-logical-placement-per-moving-view-throughout-handoff))

(while (= phase awaiting-handoff)
  (disable-layout-actions-that-would-move-or-remove source)
  (keep-unrelated-layout-actions-available))

(invariant (move-preserves-view-identity-target-reading-state-and-draft-reference))
(invariant (placement-never-replays-or-stops-host-work))
```

## Local State Management

```lisp
(intent "Let the user see precisely which local state will change before confirming.")

(local-actions
  (action "Clear history" (affects navigation closed-views window-history activity-log recent search-history)
    (keeps drafts saved-views host-records))
  (action "Clear drafts" (affects local-unpublished-editor-drafts)
    (keeps view-history published-revisions))
  (action "Restore default layout" (affects window-and-tile-placement)
    (keeps open-views-and-reading-state-unless-explicitly-closed)))

(on :choose-local-action
  (show-confirmation-with-affected-categories-and-counts)
  (if (user-confirms)
    (case (commit-confirmed-local-change)
      (saved (report-actual-scope))
      (failed (report-not-saved)))))
(invariant (local-actions-do-not-change-host-records-or-executions))
```
