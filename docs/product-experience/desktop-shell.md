# Desktop Shell

```lisp
(import host-connection.md ("Host Ownership and Stopping"))
```

## System Tray

```lisp
(intent "Let users reach actions without opening a window, without turning the tray into a second application or a dashboard.")

(local-state
  (recent-sessions (the-same-list-as-the-window))
  (connection-state (host-origin-and-whether-authenticated))
  (needs-attention (sessions-waiting-for-input-or-with-a-failed-control)))

(tray
  (menu-item "Open O'Hara" (on :click (focus-main-window)))
  (menu-item "Recent sessions" (show recent-sessions)
    (on :select (focus-main-window-and-open-that-session)))
  (menu-item "New execution" (on :click (focus-main-window-and-open-the-start-entry)))
  (separator)
  (menu-item "Connection" (read-only-show connection-state))
  (menu-item "Needs attention" (appears-only-when-something-does)
    (on :select (focus-and-open-the-named-session)))
  (menu-item "Quit" (on :click (exit-application))))

(on :recent-sessions-change
  (share-the-same-list-as-the-window)
  (keep-no-second-history))
(on :needs-attention-appears
  (show-the-indicator-and-name-the-session))
(on :needs-attention-clears
  (remove-that-indicator))

(invariant (the-tray-adds-no-action-the-window-lacks))
(invariant (the-tray-reports-no-execution-count-usage-total-or-progress-percentage))
(invariant (tray-state-and-window-state-read-one-source-and-one-design-token-set))

(tray-unavailable
  (keep-the-same-entries-reachable-in-the-main-window)
  (lose-no-capability))
```

## Notifications

```lisp
(intent "Tell a user who is not watching the window that something needs them, without making the lock screen a content outlet.")

(local-state
  (window-focused (per-the-window-the-session-belongs-to))
  (notification-preference (device-local-by-kind)))

(notification
  (trigger (session-reaches-a-terminal-state-fails-or-begins-waiting-for-input))
  (if (or (window-focused) (that-kind-is-disabled))
    nil
    (publish title body (pointing-at-that-session))))

(body (session-name outcome))
(publish-never (message-content report-content draft-content))

(on :activate-notification
  (focus-the-window)
  (open-the-session-it-names)
  (if (that-session-was-archived-since)
    (still-open-it))
  (a-notification-is-a-pointer-to-a-session-not-a-copy-of-its-state))

(on :disable-one-kind
  (stop-asking-the-operating-system-to-show-that-kind))
(on :disable-all
  (change-nothing-about-execution)
  (keep-the-entries-reachable-in-the-main-window))

(invariant (a-notification-is-raised-only-while-the-window-is-unfocused))
```

## Updates

```lisp
(intent "Separate replacing application code from executions the user is running, and never hide a restart in the background.")

(local-state
  (pending-application-update nil)
  (host-restart-required false)
  (interruptible-executions (from-the-host-interruptible-list)))

(update
  (on :new-version-found
    (show-the-available-update-and-whether-it-requires-a-host-restart)))

(on :apply-application-update
  (replace-application-code)
  (do-not-restart-the-host)
  (do-not-stop-running-executions)
  (do-not-roll-back-user-data)
  (if host-restart-required
    (do
      (present-it-as-an-explicit-action)
      (name-the-executions-it-will-interrupt-before-it-runs))))

(invariant (an-update-never-restarts-the-host-in-the-background))
(invariant (a-required-restart-is-never-performed-implicitly))
```
