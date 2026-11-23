# Host Connection

## Host Connection

```lisp
(intent "Show which host can answer and what it allows without silently switching to another host.")

(local-state
  (requested-host (from-view-or-explicit-choice))
  (verified-host nil)
  (transport connecting)
  (host-access checking)
  (capabilities unknown)
  (source-kind (from-host-metadata))
  (last-confirmed-position nil))

(connection-indicator
  (host-label (verified-identity-or-identified-serving-origin))
  (status transport host-access)
  (if (= source-kind simulated) (badge "Simulated"))
  (if (and (!= transport live) last-confirmed-position)
    (text "Last confirmed" last-confirmed-position))
  (if (recoverable-connection-failure host-access)
    (button "Retry" (on :click (reconnect-to requested-host))))
  (if (authenticated-session)
    (button "Sign out" (on :click (sign-out-of requested-host)))))

(on :connect
  (authenticate-session-for requested-host)
  (case host-verification
    (verified
      (retain-identity-and-announced-capabilities)
      (signal-authorized-host-ready-for-request-lookup))
    (authentication-required (offer-pairing-for-same-host))
    (identity-mismatch (block-connection-and-explain-trust-failure))
    (incompatible (disable-mutations-and-explain-incompatibility))
    (unreachable (show-requested-host-and-retry))))
(on :pairing-expired-or-used
  (show-pairing-no-longer-valid)
  (offer-fresh-pairing-for-same-host)
  (keep-protected-content-and-mutations-unavailable))
(on :sign-out
  (request-session-revocation-and-end-local-session)
  (clear-protected-content-and-previews)
  (keep-safe-tab-targets-marked-sign-in-required)
  (disable-mutations-and-request-lookup-until-reauthenticated))
(on :capability-needed
  (if (host-supports requested-capability)
    (enable-authorized-feature)
    (show-unavailable-with-capability-reason)))
(on :authorization-reset
  (clear-affected-bodies-previews-and-derived-content)
  (retain-navigation-references-only-when-safe)
  (resolve-targets-under-current-authorization))
```

## Host Ownership and Stopping

```lisp
(intent "Show who started this host, what continues when the interface exits, and what stopping will interrupt.")

(local-state
  (host-ownership nil)
  (executions-to-interrupt (from-the-host-interruptible-list))
  (stop-state idle))

(host-ownership-indicator
  (if (= host-ownership application-owned)
    (text "Started by this application"))
  (if (= host-ownership attached)
    (text "Already running; this application is attached")))

(exit-application
  (if (= host-ownership application-owned)
    (explain "Exiting does not stop this host; running executions continue."))
  (if (= host-ownership attached)
    (explain "Exiting does not affect this host.")))

(stop-host
  (enable (and (host-reachable) (= stop-state idle)))
  (on :click
    (confirm "Stopping this host interrupts its running executions."
      (show executions-to-interrupt)
      (button "Stop and interrupt" (on :click (submit-stop host)))
      (button "Cancel" (on :click (close-confirmation))))))
(on :stop-submitted
  (set stop-state pending)
  (show "Stopping" without implying the executions completed))
(on :stop-result
  (case result
    (stopped (mark-host-unreachable-and-offer-restart))
    (failed (explain-reason-and-keep-retryable-stop))
    (unconfirmed (reconcile-the-original-stop-without-resubmitting))))

(secure-storage-unavailable
  (explain-that-this-device-has-no-usable-secure-storage)
  (if (= host-ownership application-owned)
    (offer-connecting-without-persisting-a-credential)))

(invariant (exiting-the-application-never-stops-the-host-implicitly))
(invariant (a-stop-names-the-executions-it-will-interrupt-before-it-runs))
(invariant (interface-lifetime-and-host-lifetime-are-independent-states))
```

## Run Attachment

```lisp
(intent "Make it clear when a tab has no live observation, without suggesting that its execution stopped.")

(local-state
  (view-interests (keyed-by-view-and-run))
  (attached-run nil)
  (confirmed-position nil))

(on :start-reading-run
  (retain-interest-for-view)
  (attach-run-if-different)
  (show-unattached-state-in-views-for-different-runs))
(on :stop-reading-run
  (release-interest-for-view)
  (if (no-readers-for-attached-run)
    (attach-most-recent-run-still-read-or-detach)))
(on :connection-lost
  (show-reconnecting-with-last-confirmed-position)
  (disable-execution-mutations)
  (reauthenticate-against-same-host)
  (if (host-access-restored)
    (do
      (signal-authorized-host-ready-for-request-lookup)
      (reattach-to-same-run-and-restore-confirmed-history)
      (redeclare-valid-held-selection-and-presentation-interest))
    (show-authentication-or-connection-recovery))
  (case observation-result
    (caught-up (show-live-confirmed-state))
    (reset-required (discard-affected-projection) (request-fresh-snapshot-without-going-offline))
    (attachment-refused (show-target-unavailable-without-fallback))))
```
