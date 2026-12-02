# First Use

```lisp
(import host-connection.md ("Host Connection"))
(import configuration.md ("Configuration Panel"))
(import editor.md ("Workspace Editor"))
(import home-and-history.md ("Start a Run"))
```

## First Use Guide

```lisp
(intent "Let users see useful work before asking them to configure a real model.")

(local-state
  (path (device-local versioned-completed-and-skipped-steps))
  (route nil)
  (followed-run nil)
  (first-result nil))

(guide
  (button "Explore samples"
    (on :click (choose-route simulated) (open-isolated-sample-host)))
  (button "Connect to a host"
    (on :click (choose-route real) ("Host Connection" chosen-host)))
  (case route
    (simulated
      (badge "Simulated")
      (scenario-picker (on :choose (load-sample-in-isolation)))
      (if (scenario-controls-available) (offer-step-run-to-gate-release-and-reset))
      (if (sample-unavailable) (show-retry-or-host-start-instructions)))
    (real
      (case (host-readiness)
        (no-host (offer-samples-or-explicit-host-start-instructions))
        (existing-lease (attach-to-authenticated-holder))
        (unreachable (show-retry-for-chosen-host))
        (trusted
          ("Configuration Panel" nonsecret-profile-settings)
          (if (credentials-needed) (point-to-host-side-onboard))
          ("Workspace Editor" about-me)
          ("Workspace Editor" whither)
          ("Start a Run")))))
  (if first-result
    (result-links (show-source-label first-result)
      (on :open-run (open-producing-execution first-result))
      (on :open-trajectory (locate-exact-event first-result))
      (if (readable-related-probe-recorded) (offer-related-probe-link))
      (if (eligible-checkpoint-recorded) (offer-fork-from-checkpoint))))
  (button "Continue later" (on :click (save-progress) (close-guide))))

(on :route-changed (clear followed-run first-result))
(on :confirmed-run-for-current-route
  (set followed-run confirmed-run)
  (clear first-result)
  (read-authorized-published-results-in-record-order))
(on :published-results-read-or-updated
  (if (matches-route-host-and-followed-run)
    (set first-result (first-authorized-readable-result-with-source-identity))))
(on :result-access-revoked (clear-affected-result-and-links))
(on :completion-fact
  (if (and (declared-fact-holds step)
           (or (!= step model-profile) (successful-model-verification-exists)))
    (persist-completed-step step)))
(on :skip-optional-step (mark-skipped-not-completed))
(on :resume-or-version-change (keep-completed-steps) (reevaluate-and-resume-first-incomplete-step))
(on :run-waiting-limited-failed-or-interrupted (show-recorded-state-and-next-action-not-success))
```
