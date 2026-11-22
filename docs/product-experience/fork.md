# Fork and Chat

```lisp
(import run-workspace.md ("Run Workspace"))
```

## Start a Fork

```lisp
(intent "Show what the new execution starts from and whether it keeps the source task before the user submits.")

(local-state
  (source (displayed-control-target-and-revision))
  (direction retain-task)
  (chosen-checkpoint nil)
  (effective-checkpoint (if (= direction release-task) source.initial-checkpoint chosen-checkpoint))
  (question-draft (local-unsubmitted ""))
  (unsettled-request (restored-reference-for-this-form)))

(fork-form
  (show-source-execution source)
  (mode-picker (bind direction)
    (option retain-task "Keep task")
    (option release-task "Ask without the task"
      (enabled can-fork-from-initial-checkpoint-without-task)))
  (case direction
    (retain-task
      (choose-from-eligible-fork-checkpoints (bind chosen-checkpoint))
      (explain "The new Fork keeps the task; it does not continue the source execution."))
    (release-task
      (show-initial-checkpoint-as-source)
      (explain "Chat keeps permitted context, not the task or its pending deliveries.")))
  (input "Question" (bind question-draft))
  (button "Create Fork"
    (enabled (and (can-submit-fork source direction effective-checkpoint)
                  (nonblank question-draft) (not unsettled-request)))
    (on :click (submit-fork-via-run-control source direction effective-checkpoint question-draft)))
  (if (not can-fork-from-initial-checkpoint-without-task)
    (show-why-chat-from-source-is-unavailable)))

(on :source-mode-or-revision-changed
  (revalidate-checkpoint-before-next-submission)
  (keep question-draft))
(on :fork-record-confirmed-in-originating-interaction
  (open-or-focus-fork-tab-by-confirmed-identity)
  (keep-source-tab-and-execution-unchanged))

; A confirmed Fork record settles creation even if the Fork itself is still running.
(on :fork-outcome-recovered-by-request-lookup
  (if (authorized-confirmed-fork-reference-returned)
    (button "Open created Fork"
      (on :click (open-or-focus-fork-tab-by-confirmed-identity)))
    (show-reported-outcome-without-inventing-a-fork-reference)))
(on :fork-refused
  (keep question-draft)
  (show-refusal-and-allow-correction))
(on :fork-outcome-unknown
  (keep question-draft)
  (show "The Fork may already exist. Check this request before creating another.")
  (offer-lookup-of-original-request-not-another-fork))
```

## Fork View

```lisp
(intent "Make an independent conversation look like a conversation without turning it into a second execution type.")

(local-state
  (fork (by-own-execution-identity))
  (source-reference (from-fork-record))
  (task-mode (from-fork-record)))

(fork-view
  (header (if (= task-mode release-task) "Chat" "Task Fork")
    (source-link source-reference (on :click (open-source-at-recorded-position))))
  (if (= task-mode release-task)
    (conversation-mode
      ("Run Workspace" fork (show-source-as-reference-not-active-goal))
      (if (waiting-for-explicit-input fork) (text "Waiting for your next message."))
      (if (start-run-available)
        (button "Start a separate Run"
          (on :click (open-explicit-start-with-permitted-context)))))
    ("Run Workspace" fork (show-retained-task))))
```
