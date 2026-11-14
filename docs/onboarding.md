# Onboarding

> - **Document scope** — Defines the interactive `ohara onboard` command: its prompts, its verification step, its non-interactive mode and its resumability; the guidance path it presents belongs to [user-guide](user-guide.md), and the configuration it writes belongs to [app-configuration](views/app-configuration.md).
> - **Guided configuration** — Configuration is elicited by the system, not supplied by the user. A user who has just installed O'Hara cannot write a correct profile, so the command asks for each value and proves the result.
> - **Guided, then verified** — Onboarding is not finished when the prompts end; it is finished when a real completion succeeds.
> - **Resumable** — An interrupted onboarding resumes at the first incomplete step rather than starting over.
> - **No secrets in history** — A credential is read without echo and never written to a log, a shell history or a transcript.

Terminology follows [concepts.md §User Guide](../concepts.md). Onboarding is the CLI presentation of the first-use path: it asks the questions that path declares and records the same completion facts.

## Why a command rather than a document

A user who has just installed O'Hara has no host, no profile and no credential. Telling them to edit a TOML file assumes they know what the file should contain, which is the thing they do not know yet.

`ohara onboard` asks one question at a time, shows the current value before asking, and refuses to report success until a real model call has succeeded. That last part is the difference between a setup wizard and a working install.

This is the shape OpenClaw's onboarding takes. O'Hara adopts it rather than inventing a second convention for the same problem.

## Flow

```text
ohara onboard
  │
  ├─ 1. data root        show the resolved path, confirm or change
  ├─ 2. provider         choose from known providers, or enter a custom one
  ├─ 3. credential       sign in with a browser, or paste a key
  ├─ 4. model            list the provider's models, choose one
  ├─ 5. inputs           offer to open About Me and Whither
  ├─ 6. verify           one real completion on the chosen model
  └─ 7. report           what was written, where, and what to run next
```

Each step shows what it is about to write before writing it. A step that would overwrite an existing value says so and asks before replacing it.

## Credential

Step 3 offers two ways to obtain a credential, and stores it either way. The user never handles a variable name.

```text
? How do you want to authenticate?
  ❯ Sign in with browser
    Paste an API key
```

**Browser sign-in** opens the provider's authorization page on a loopback listener. The user signs in there; the provider redirects back to the loopback address with a code, and onboarding exchanges it for a token. The `state` parameter is generated per attempt and consumed once, so a redirect that does not match the attempt is refused. A listener that receives nothing within its timeout closes and reports the timeout rather than waiting indefinitely.

**Pasting a key** reads without echo. An empty value fails the step; a value is never echoed back, not even truncated.

Either way the credential is written to the host's private credential store and the step reports only that it was stored:

```text
✓ Credential stored
```

The store is `<data root>/secrets/`, one file per credential reference, mode `0600`. The configuration file holds the reference, never the value.

### Environment override

A credential may also come from the environment, which is what a container or a CI job uses when no interactive terminal exists. The variable name is derived from the reference: `ohara://credential/anthropic` reads `OHARA_SECRET_ANTHROPIC`.

The store wins over the environment. A credential written by onboarding is not silently replaced by a variable that happens to be exported in the shell that started the host, because the user who ran onboarding chose that credential and did not choose the shell's.

The environment path exists for automation. It is not the path a new user is taught, and no step of the interactive flow asks for a variable name.

## Verification

Step 6 is the one that matters. Onboarding sends one real completion to the chosen model and waits for a response.

```typescript
interface OnboardingVerification {
  profileId: string;
  model: string;
  outcome: "succeeded" | "failed";
  /** Present when the call failed; the provider's own error, not a paraphrase. */
  error?: { code: string; message: string };
  latencyMs: number;
}
```

A failed verification does not roll back the configuration. The profile stays written and inactive, and onboarding prints the exact command to retry verification without re-entering everything:

```console
$ ohara onboard --verify-only
```

Reporting success without a successful completion would mean the user discovers the problem on their first real run, with no indication that setup was the cause.

## Non-interactive mode

Automation needs the same steps without prompts. Every value the interactive flow asks for has a flag.

```console
$ ohara onboard --non-interactive \
    --provider anthropic \
    --model claude-sonnet-4-20250514 \
    --credential-stdin \
    --accept-risk
```

`--credential-stdin` reads the value from standard input, so a script passes it without putting it in an argument list where the process table would expose it. `--credential-env <name>` names an existing variable instead, for a caller that already has one.

`--accept-risk` is required and is not implied by `--non-interactive`. An agent with full system access is a real capability, and a script that grants it without saying so is a script whose author did not read what it does.

A missing required flag fails with the flag named, rather than falling back to a default the caller did not choose.

## Modes

`--mode` selects how much is asked.

| Mode | Asks |
| --- | --- |
| `quickstart` | Provider, credential and model only; everything else takes its default |
| `manual` | Every value, including port, bind address and authentication |
| `local` | The default; `quickstart` plus a loopback-only bind |

`manual` is an alias of `advanced`. A mode that is not one of these is rejected with the accepted values listed.

## Resumability

Onboarding records each completed step. An interrupted run resumes at the first incomplete step and shows what is already configured.

```typescript
interface OnboardingProgress {
  completedStepIds: string[];
  /** The step that was in progress when the run stopped, if any. */
  interruptedAt?: string;
  updatedAt: string;
}
```

Progress is device-local and separate from the configuration it writes. Deleting the progress does not delete a profile; it only makes the next run ask again.

## What it writes

Onboarding writes the same configuration the panel edits, through the same revision-checked path. It does not have a private store.

| Step | Writes |
| --- | --- |
| Data root | Nothing; it reports the resolved path |
| Provider, credential, model | One Model Profile, and one credential file under `<data root>/secrets/` |
| Inputs | Offers to open the editor; writes only if the user saves |
| Verification | Nothing; it records the outcome and reports it |

The configuration file holds the credential reference, never the value. The value goes to the credential store, which is a separate file with mode `0600`.

## Failure and recovery

| Situation | Behaviour |
| --- | --- |
| Credential empty or rejected | Step 3 fails with the provider's error; nothing is written |
| Browser sign-in times out | The listener closes and the step reports the timeout; the user may retry or paste a key |
| Redirect does not match the attempt | Refused; the listener stays open for the correct redirect until its timeout |
| Model list unavailable | Step 4 offers manual entry and says the list could not be fetched |
| Verification failed | Configuration stays written and inactive; `--verify-only` retries |
| Interrupted | Resumes at the first incomplete step |
| Existing profile | Shows the current value and asks before replacing |

## Observable checks

Checks use a stub provider, so no check makes a billable call.

A completed onboarding leaves one profile written and reports the verification outcome. A failed verification leaves that profile inactive and does not report success. `--non-interactive` without `--accept-risk` fails with that flag named. An interrupted run resumes at the first incomplete step. A credential is never present in the written configuration file, in stdout, or in the progress record. A credential written by onboarding is read in preference to an environment variable of the same reference.
