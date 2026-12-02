# Onboarding Command

## Onboarding

```lisp
(intent "Let someone who has just installed O'Hara reach a usable configuration in the terminal, without having to know a provider or a model name in advance.")

(local-state
  (step (first-incomplete-step))
  (mode local)
  (provider nil)
  (provider-query "")
  (credential nil)
  (credential-source nil)
  (model nil)
  (model-query "")
  (verification not-started)
  (progress (device-local versioned-completed-steps)))

(onboarding
  (text "O'Hara setup")
  (text "Data root" (data-root))
  (text "Step" step-number "of" step-total)
  ; The position stays visible: a person returning after an interruption wants to know how much is
  ; left before answering anything.

  (case step
    (data-root
      (text "Data root" (data-root))
      (choose
        (option use-this-location "Use this location" (advance provider))
        (option choose-another "Choose another" (input path)))
      (explain "The directory already exists; this reports where it resolves. Creating it is the host's first run."))

    (provider
      (input (bind provider-query) (placeholder "Filter"))
      (list
        (group directly-usable needs-extra-configuration aggregators
          (for candidate (matching catalogued-providers provider-query)
            (item
              (text candidate)
              (text (one-line-description candidate))
              (on :select (set provider candidate) (advance credential)))))
        (if (typed-a-name-outside-the-catalog)
          (show-provider-refusal "The host does not know this provider name"
            (suggest (nearest-catalogued-provider input))
            (stay-at provider)))))
    ; Candidates are read from the catalog rather than written here: a provider added to it appears,
    ; and one removed stops appearing.
    ; Status is never colour alone. Accent marks the current step and the choices that advance it,
    ; success a verified profile, danger a refusal and a provider's own error, warning a profile
    ; written but never verified, and muted a note, a path or a default. Each also carries a word or
    ; a symbol, so a terminal without colour, a pipe and a screen reader get the same state. Wrapping
    ; is preferred to truncation: a truncated path or error message is the one the reader needs whole.

    (credential
      (explain "The credential is entered here, not written into the configuration document, and not passed through the application window.")
      (choose
        (option paste-an-api-key "Paste an API key" (set credential-source paste))
        (if (provider-has-authorization-page)
          (option sign-in-with-browser "Sign in with browser" (set credential-source browser))))
      ; Only a provider with an authorization page offers the second choice. Offering it to the rest
      ; sends the person to a page that does not exist.
      (case credential-source
        (paste
          (input (bind credential) (without-echo))
          (if (empty credential)
            (show-credential-refusal "An empty value is not an answer" (stay-at credential))
            (advance model)))
        (browser
          (text "Waiting" (elapsed-wait))
          (cancellable)
          (explain "A redirect that does not match this attempt is refused; the listener stays open until its timeout rather than waiting forever."))))

    (model
      (list
        (for candidate (catalogued-models provider)
          (item
            (text candidate)
            (if (= candidate (recommended-model provider)) (badge "Recommended"))
            (on :select (set model candidate) (advance inputs)))))
      (input (bind model-query) (placeholder "Or type a model name"))
      (if (not (catalogued-model provider model))
        (show-model-refusal (served-model-names provider model)
          (suggest (nearest-catalogued-model provider model))
          (stay-at model))))
    ; A name the catalog does not serve never advances: written into configuration it fails at host
    ; startup, where nobody is watching for it.

    (inputs
      (explain "About Me and Whither are two files, editable at any time.")
      (text "About Me" (about-me-path))
      (text "Whither" (whither-path))
      (choose
        (option open-the-editor-now "Open the editor now" (open about-me))
        (option later "Later"))
      (record inputs skipped)
      (advance verification))
    ; Opening is not writing, so this step records skipped: completing it requires someone to save.

    (verification
      (explain "One real call to" provider model)
      (case verification
        (in-progress
          (text "Waiting" (elapsed-wait))
          (interruptible))
        (succeeded
          (badge "Connected")
          (text "Latency" (latency))
          (advance report))
        (failed
          (badge "Not connected")
          (explain "Configuration is written but no call has succeeded, so the host will not take work.")
          (text (provider-error-verbatim))
          (if (caused-by-the-model-name)
            (choose
              (option change-the-model "Change the model" (return model))
              (option keep-it-and-exit "Keep it and exit"))
            (choose
              (option retry "Retry" (resend verification))
              (option keep-it-and-exit "Keep it and exit"))))))

    (report
      (text "Written" (which-values-were-written) "to" (where-they-were-written))
      (text "Next" (next-command))))

  (case mode
    (quickstart (ask provider credential model))
    (local (ask provider credential model) (bind loopback))
    (manual (ask provider credential model port bind-address authentication))))
; The mode decides how much is asked and nothing else; a skipped value takes the default the mode
; states rather than a default this flow invents.

(on :launch
  (if (no-terminal)
    (show-no-terminal-refusal "No terminal is attached"
      (name-the-non-interactive-command))
    (begin-at (first-incomplete-step))))
; An interactive flow with nowhere to ask is not a flow that waits: it names the command a script or
; a pipe should use instead.

(on :help
  (print (usage-and-one-line-per-subcommand))
  (run-no-step))
; Asking what a step does and doing it are two things, so help never lands in a step.

(on :interrupted
  (record completed-steps)
  (record the-step-in-progress))

(on :run-again
  (resume-at first-incomplete-step)
  (show (already-written-values)))

(on :existing-configuration
  (show (current-value step))
  (choose
    (option keep "Keep" (record step complete))
    (option replace "Replace" (ask-again step))))
; Replacing an existing value is asked first: someone re-running setup is most afraid of overwriting
; a working configuration.

(invariant (the-candidate-lists-are-the-catalog))
(invariant (a-provider-or-model-name-the-catalog-does-not-serve-never-advances))
(invariant (the-credential-appears-in-no-configuration-document-progress-record-or-output))
(invariant (between-writing-and-a-successful-call-the-state-reads-written-unverified-and-never-ready))
(invariant (colour-carries-no-information-alone))
```

## Non-interactive

```lisp
(intent "Give automation the same steps without prompts, and refuse to guess the value a script left out.")

(non-interactive
  (require explicit-capability-grant)
  (case (missing-required-value)
    (missing (show-flag-refusal (name-the-flag)))
    (complete (output one-machine-readable-object))))
; A missing flag does not fall back to a default: the flag a script omitted is the one its author did
; not decide.

(invariant (the-machine-readable-object-is-the-only-output-automation-parses))
(invariant (the-interactive-flow-prints-no-such-object))
```
