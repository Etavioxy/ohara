# Run Workspace

```lisp
(import host-connection.md ("Run Attachment"))
(import fork.md ("Start a Fork"))
(import trajectory.md ("Trajectory Inspector"))
```

## Run Workspace

```lisp
(intent "Keep the result, its conversation, and the target of an intervention distinguishable.")

(local-state
  (observed-execution (per-view default-root))
  (control-target (per-view labeled-execution-and-revision))
  (held-control-selection (from-connection))
  (follow-up-draft (per-view local-unsubmitted))
  (following-live-output true)
  (trajectory-open false)
  (expanded-reasoning (per-view set-of-entry-refs)))

("Run Attachment" run)

(if (not (attachment-available-for run))
  (show-attachment-status-and-next-action)
  (workspace
    (execution-context (goal-if-present) (execution-state observed-execution)
      (execution-tree
        (on :choose (set observed-execution chosen-execution)))
      (if (or (!= observed-execution control-target.execution)
              (!= observed-execution held-control-selection))
        (button "Use this execution's controls"
          (enabled (can-declare-control-selection observed-execution))
          (on :click
            (declare-control-selection observed-execution)
            (set control-target declared-target-for-this-view))))
      (control-target-label control-target)
      (if (held-by-different-target held-control-selection control-target)
        (status "Controls are unavailable for this tab's target."))
      (execution-feedback (confirmed-state-and-reason observed-execution)
        (case (recorded-child-outcome observed-execution)
          (limited (show-limit-and-unresolved-work-without-marking-run-complete))
          (failed (show-recorded-failure-and-available-next-step))))
      (usage
        (observed-counts (show-unreported-as-unknown-not-zero))
        (estimated-cost (show-by-currency-when-available))
        (billed-cost (show-only-independently-reported-amount-or-unavailable))))
    (side-by-side
      (main-display (show-progress-published-result-or-explicit-empty)
        (on :open-report (open-referenced-report-in-own-tab))
        (button "Trajectory" (enabled recorded-structure-for-observed-execution)
          (on :click (restore-inspector-reading-for-this-tab-and-execution)
            (set trajectory-open true))))
      (session (turns-of observed-execution)
        (turn (show-role-and-body)
          (if (has-reasoning turn)
            (reasoning (collapsed-by-default)
              (on :expand (set reading.expanded-reasoning turn.entry-ref true))
              (if (reasoning.redacted)
                (describe "The provider withheld this reasoning; only a signature is stored.")
                (show-reasoning-text))
              (if (reasoning.streaming)
                (describe "Reasoning is arriving."))))
          (if (turn.streaming)
            (describe "The answer is still arriving.")))
        (on :scroll-away (set following-live-output false))
        (if (not following-live-output)
          (button "Jump to latest" (on :click (follow-latest-output))))))
    (if trajectory-open
      (read-only-modal ("Trajectory Inspector" run observed-execution)
        (on :close (retain-inspector-reading-state) (set trajectory-open false)
                   (return-focus-to-trajectory-button))))
    ("Execution Controls" control-target)
    ("Follow-up Input" control-target)))

(on :held-selection-changed
  (keep-each-tab-reading-and-its-labeled-control-target)
  (disable-controls-in-views-with-nonmatching-targets))
(on :tab-focused (keep-reading-and-control-selection-unchanged))
(on :control-selection-refused (show-refusal) (disable-affected-controls-without-retargeting))

; To regain the controls, select the intended execution for reading, then explicitly use its controls.
```

## Execution Controls

```lisp
(intent "Let the user verify the execution and revision before an action changes work.")

(local-state
  (resume-checkpoint nil)
  (resume-implications-acknowledged false))

(control-group (show-target-and-revision control-target)
  (button "Stop" (enabled (can-submit stop control-target))
    (on :click (submit-action stop control-target)))
  (resume-form
    (choose-checkpoint (resumable-checkpoints-of control-target) (bind resume-checkpoint))
    (explain "Resume does not roll back external effects or shared Memory.")
    (checkbox "I have read what resuming implies" (bind resume-implications-acknowledged))
    (button "Resume"
      (enabled (and (can-submit resume control-target) resume-checkpoint resume-implications-acknowledged))
      (on :click (submit-action resume control-target resume-checkpoint))))
  (if (fork-capability-available)
    ("Start a Fork" control-target (checkpoints-of control-target))
    (show-fork-unavailable-reason))
  (show-pending-and-settled-outcomes-by-request-and-target))

(on :selection-or-target-changed
  (if (resume-choice-no-longer-valid-for-target-and-revision)
    (do (clear-resume-choice) (clear-resume-acknowledgement))))
(define can-submit (action displayed-target)
  (and (live-and-current)
       (matches-held-selection-and-displayed-revision displayed-target)
       (permitted action displayed-target)
       (execution-state-allows action displayed-target)))
(define submit-action (action displayed-target &optional payload)
  (if (can-submit action displayed-target)
    (do
      (record-local-request-reference-before-sending action originating-view-and-form)
      (if (request-reference-saved)
        (if (can-submit action displayed-target)
          (submit-to-host-with-displayed-target-and-revision action payload)
          (do (retire-unsent-reference) (show-target-changed-and-require-new-action)))
        (show-not-sent-because-local-save-failed)))
    (show-changed-or-unavailable-target-and-require-new-action)))
(on :host-accepted (show-accepted-not-completed))
(on :host-rejected (show-reason-and-end-pending))
(on :submission-disconnected (keep-outcome-unknown-until-reconciled))
(on :host-settled (show-result-for-original-target))
```

## Follow-up Input

```lisp
(intent "Distinguish an unsubmitted draft, a queued message, and an accepted new turn.")

(composer
  (input (bind follow-up-draft))
  (show-draft-as-local-unsubmitted)
  (case target-state
    (running (describe "The message queues for the next delivery boundary."))
    (waiting (describe "The message activates work."))
    (unavailable (show-why-this-execution-cannot-accept-a-message)))
  (button "Send"
    (enabled (and (nonblank follow-up-draft) (can-submit wake control-target)))
    (on :click (submit-action wake control-target follow-up-draft)))
  (on :host-accepted (show-queued-or-accepted-as-reported))
  (on :refused-or-outcome-unknown (keep-draft-and-show-status-without-automatic-resend)))
```
