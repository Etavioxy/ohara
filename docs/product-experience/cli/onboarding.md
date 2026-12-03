# Onboarding Command

## Onboarding

```lisp
(intent "Let someone who has just installed O'Hara reach a usable configuration in the terminal, without having to know a provider or a model name in advance.")

(local-state
  (step (first-incomplete-step))
  (mode local)
  (library-query "")
  (intent add)
  (target nil)
  (new-id "")
  (provider nil)
  (provider-query "")
  (credential nil)
  (credential-source nil)
  (credential-choice nil)
  (new-reference-id "")
  (model nil)
  (model-query "")
  (verification not-started)
  (progress (device-local versioned-completed-steps)))

(onboarding
  (text "O'Hara setup")
  (text "Step" step-number "of" step-total)
  ; The position stays visible: a person returning after an interruption wants to know how much is
  ; left before answering anything.

  (case step
    (data-root
      (text "Data root" (data-root))
      (explain "The directory already exists; this reports where it resolves. Creating it is the host's first run.")
      (advance library))

    (library
      (text "Profiles in this document")
      ; Every profile, not just the one a launch would use: a document holding two of them is the
      ; ordinary case here, and a reader deciding what to do next needs to see what is already there.
      (list
        (for profile (declared-profiles)
          (item
            (text profile.id)
            (text profile.provider)
            (text profile.model)
            (if (not (launchable profile)) (badge "not launchable")))
          ; "Not launchable" is a state of its own: the profile is written, and the model name is one
          ; the catalog no longer serves. It is not the same as a broken document, which is a file the
          ; host could not read.
          ; No row carries a "selected" badge: a launch names the profile it runs, so a preference
          ; between them is not a thing this document holds.
        )
        (if (no-declared-profile)
          (text "No profile yet. This run writes the first one.")))
      ; The library is where a run says what it is about to do before it asks anything about a
      ; provider. Without it the first question is a provider list, and a person who already had
      ; three profiles has no way to add a fourth — the only reading of "a profile exists" being
      ; "replace it".
      (choose
        (option add-a-profile "Add a profile" (set intent add) (advance provider))
        (if (any-declared-profile)
          (option change-a-profile "Change a profile" (set intent change) (advance choose-target)))
        (if (any-declared-profile)
          (option rename-a-profile "Rename a profile" (set intent rename) (advance choose-target)))
        (if (any-declared-profile)
          (option remove-a-profile "Remove a profile" (set intent remove) (advance choose-target)))
        (option finish "Finish here" (advance report)))
      (if (not (launchable-any-profile))
        (explain "Nothing here can launch yet. Add a profile, or change the one whose model is gone.")
        (explain "Adding one writes a new profile and leaves the others as they are."))
      ; The caption states the effect rather than the word "add": someone who has been burned by a
      ; setup command overwriting their file is asking what this run will do to it.

    (choose-target
      (text (case intent
        (change "Which profile to change?")
        (rename "Which profile to rename?")
        (remove "Which profile to remove?")))
      (list
        (for profile (declared-profiles)
          (item
            (text profile.id)
            (text profile.provider)
            (text profile.model)
            (on :select (set target profile) (advance (case intent
              (change change-fields)
              (rename rename-input)
              (remove remove-confirm)))))
        (option back "Back" (advance library))))
      ; Choosing the profile is a step of its own rather than a parameter on the option: the list of
      ; what can be renamed is the document's contents, and reading it is the same act as choosing.

    (change-fields
      (text "Changing" target.id)
      (choose
        (option provider "Provider" (advance provider))
        (option model "Model" (advance model))
        (option credential "Credential" (advance credential))
        (option id "Name" (advance rename-input)))
      (explain "Only the chosen value is rewritten; the rest of the profile and the rest of the file stay as they are."))
      ; Editing one field does not re-ask the others. A person changing a model has not asked to re-enter
      ; a key, and a flow that demanded one would be answering a question they did not ask.

    (rename-input
      (input (bind new-id) (placeholder target.id))
      (if (not (valid-profile-id new-id))
        (show-id-refusal "A profile name is lowercase letters, digits and dashes, and may not begin or end with a dash"
          (stay-at rename-input)))
      (if (and (not (= new-id target.id)) (declared-profile-p new-id))
        (show-id-refusal (name-the-profile-that-holds-it) (stay-at rename-input)))
      (choose
        (option rename "Rename" (advance commit-rename))
        (option cancel "Cancel" (advance library))))
      ; A rename that keeps the id is not a rename, and one that takes another profile's id is the
      ; duplicate the document already refuses. Both are answered here, where the value was typed.

    (remove-confirm
      (text "Removing" target.id)
      (text target.provider target.model)
      (choose
        (option remove "Remove it" (advance commit-remove))
        (option cancel "Cancel" (advance library)))
      (explain "Removing a profile deletes no run, no record and no probe. It deletes no credential file either."))
      ; What is *not* deleted is stated because a person about to delete a profile needs to know the
      ; blast radius, and a sentence that named only what goes would leave the rest to be guessed.

    (commit-rename
      (write (rename-profile target.id new-id))
      (text "Renamed" target.id "to" new-id)
      (advance report))

    (commit-remove
      (write (remove-profile target.id))
      (text "Removed" target.id)
      (advance report))

    (provider
      (input (bind provider-query) (placeholder "Filter"))
      (list
        (group directly-usable needs-extra-configuration aggregators
          (for candidate (matching catalogued-providers provider-query)
            (item
              (text candidate)
              (text (one-line-description candidate))
              (on :select (set provider candidate) (advance (case intent
                (add credential)
                (change credential)))))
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
      ; A change that keeps the credential skips this step: the value it would collect is the one
      ; already stored under the reference the profile keeps.
      ; A provider that already holds a credential is asked which one to use before how to supply it,
      ; because "keep the working one" is the answer most runs want and re-entering a key is the
      ; expensive answer. The list shows the actions that exist rather than a rule about scopes.
      (if (provider-has-credential)
        (list
          (for existing (credentials-of-provider)
            (item
              (text existing.reference)
              (text "written" (relative-age existing.written-at))
              (on :select (set credential-choice existing) (set credential-source keep) (advance model))))
          (if (provider-takes-api-key)
            (option use-a-different-key "Use a different key" (set credential-source paste) (advance new-reference)))
          (if (provider-has-authorization-page)
            (option sign-in-again "Sign in again" (set credential-source browser) (advance model))))
        ; "Sign in again" replaces that provider's single OAuth credential instead of adding one:
        ; the runtime keys its store by provider and refreshes only what that key holds.
        (choose
          (option paste-an-api-key "Paste an API key" (set credential-source paste))
          (if (provider-has-authorization-page)
            (option sign-in-with-browser "Sign in with browser" (set credential-source browser)))
        )
      ))
      ; Only a provider with an authorization page offers the sign-in choice. Offering it to the rest
      ; sends the person to a page that does not exist.

    (new-reference
      (text "Name this credential")
      (explain "The reference is this configuration's name for it, and two profiles pointing at one reference share it.")
      (input (bind new-reference-id) (placeholder (provider-id)))
      (if (not (valid-reference-id new-reference-id))
        (show-id-refusal "A reference is lowercase letters, digits and dashes, and may not begin or end with a dash"
          (stay-at new-reference))
        (if (credential-reference-declared new-reference-id)
          (show-id-refusal "The document already references that name" (stay-at new-reference))))
      ; Named rather than numbered: a suffix would state a relationship between two credentials that
      ; nobody chose.
      (choose
        (option continue "Continue" (advance credential-input))
        (option back "Back" (advance credential))))

    (credential-input
      (case credential-source
        (paste
          (input (bind credential) (without-echo))
          (if (empty credential)
            (show-credential-refusal "An empty value is not an answer" (stay-at credential-input))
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

(invariant (the-candidate-lists-are-the-catalog))
(invariant (a-provider-or-model-name-the-catalog-does-not-serve-never-advances))
(invariant (the-credential-appears-in-no-configuration-document-progress-record-or-output))
(invariant (between-writing-and-a-successful-call-the-state-reads-written-unverified-and-never-ready))
(invariant (colour-carries-no-information-alone))
(invariant (a-profile-not-named-by-the-run-is-never-rewritten))
(invariant (the-library-lists-every-declared-profile))
(invariant (a-key-replaces-a-working-credential-only-after-a-call-with-it-succeeds))
; A pasted key is checked by the one authority that holds the answer, and until that call succeeds
; the stored credential is the one that was already working.
```

## Non-interactive

```lisp
(intent "Give automation the same steps without prompts, and refuse to guess the value a script left out.")

(non-interactive
  (require explicit-capability-grant)
  (case (missing-required-value)
    (missing (show-flag-refusal (name-the-flag)))
    (complete (output one-machine-readable-object))))
; A missing flag does not fall back to a default: the flag the script omitted is the one its author did
; not decide.

(invariant (the-machine-readable-object-is-the-only-output-automation-parses))
(invariant (the-interactive-flow-prints-no-such-object))
```
