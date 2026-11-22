# Configuration

```lisp
(import editor.md ("Workspace Editor"))
(import app.md ("Local State Management"))
```

## Configuration Panel

```lisp
(intent "Show which host or device a change affects, and which revision is actually in use.")

(local-state
  (section profiles)
  (target-host (from-view))
  (submitted-revision (from-owner))
  (draft (per-target-and-base-revision))
  (save-status idle))

(configuration-panel
  (header target-host submitted-revision)
  (section-navigation profiles pi limits tools prices connection appearance shortcuts notifications authority)
  (case (section-owner section)
    (device (show-device-local-preferences-and-scope))
    (host (show-authorized-nonsecret-fields-and-readiness)))
  (if (= section connection)
    (device-host-preferences
      (select "Default host" (from-registered-hosts) (bind draft.default-host))
      (choose "Sidebar scope" default-host-only mixed)
      (if (= draft.sidebar-scope mixed) (select-hosts draft.included-hosts))
      (explain "The default host starts new Runs; sidebar scope only changes what is listed.")))
  (if (= section authority) (show-effective-permissions-inheritance-and-refusals))
  (button "Edit configuration text"
    (on :click ("Workspace Editor" same-owner-and-revision)))
  (button "Save"
    (enabled (and (dirty draft) (owner-reachable) (can-edit section) (!= save-status pending)))
    (on :click (submit-to-owner-with-expected-revision-and-request-reference)))
  (if (offline) (show-last-confirmed-values-as-stale-and-disable-save))
  ("Local State Management"))

(on :save-result
  (case result
    (committed (show-new-revision-and-effect-boundary))
    (invalid (show-location-or-field-error-and-keep-draft))
    (conflict (keep-draft-and-show-current-versus-proposed) (offer-explicit-reload-or-reapply))
    (unconfirmed (keep-request-reference-for-lookup))
    (refused (show-safe-reason-and-keep-permitted-draft))))
(on :switch-host (keep-draft-with-original-owner) (load-new-host-separately))
(on :credentials-unavailable (show-host-side-setup) (do-not-request-secret-values))
(on :authority-revoked (clear-protected-content) (show-safe-unsaved-status))

(effect-boundaries immediate next-call-or-input stable-session-rebuild host-restart)

(invariant (running-work-keeps-its-fixed-revision))
```
