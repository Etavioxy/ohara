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

## Help does not run a step

`ohara onboard --help` prints this command's usage and runs nothing. A request for help is a question about the surface, and a question must not read a data root, write a profile or begin a listener.

The surface-wide rule and the usage text live in [run-lifecycle §Run Executable](run-lifecycle.md); this document only states that onboarding obeys it.

## Flow

```text
ohara onboard
  │
  ├─ 1. data-root       report the resolved path, then confirm or change it
  ├─ 2. provider        choose from Pi's catalog, filtered by name
  ├─ 3. credential      paste a key, or sign in where the provider offers a page
  ├─ 4. model           choose from what that provider serves
  ├─ 5. inputs          offer to open About Me and Whither
  └─ 6. verify          one real completion, then report what was written
```

`ONBOARDING_STEPS` in `onboarding.ts` names these six ids in this order, and the progress record stores those ids. The report is not a seventh step: it is what the verify step prints.

Each step shows what it is about to write before writing it. A step that would overwrite an existing value says so and asks before replacing it.

Steps 2 and 4 present a choice rather than a blank prompt, and both read their candidates from the catalog instead of from a list written into this document. A provider added upstream appears without editing the command; one removed stops appearing.

```typescript
// src/pi/model-catalog.ts
cataloguedProviders(): string[]        // the provider ids Pi's catalog serves

// src/pi/provider-configuration.ts
modelResolutionOf(resolution, model): Promise<"resolved" | "unserved" | "unusable-declaration">
```

`cataloguedProviders()` is `getBuiltinProviders()` from `@earendil-works/pi-ai/providers/all`, and the models one provider serves are that package's `getBuiltinModels(provider)`. Both read the installed package, so neither is fetched and a list that could not be fetched is not a state this command can reach.

A model name is accepted only when `modelResolutionOf` returns `resolved`. That check goes through the runtime rather than comparing ids, because a declared entry can pass an id comparison and still fail `getModel` — and `getModel` is the call a launch makes.

The catalog does not say which providers work with a key alone and which need a deployment first. `amazon-bedrock`, `azure`, `google-vertex` and the gateway providers authenticate against an account with endpoints of its own; the rest take a key. This document does not enumerate them — the catalog is the list — but the order presents the ones that work with a key first, so the common case is the first row rather than a search result.

### Ones the catalog does not serve

Step 2 refuses a provider id the catalog does not contain, and step 4 refuses a model name `modelResolutionOf` does not resolve. Both refusals happen at the step that asked, name the value that was rejected, and leave the step reachable.

The model refusal is the one that matters. A written profile the host cannot resolve is an explicit launch failure, so accepting an unknown name would finish setup and then fail the first real run, where nothing points back to setup as the cause. The same reason makes `--verify-only` insufficient for this failure: retrying cannot fix a name no provider serves, so the failure offers the model step again.

A provider name the catalog does not contain is refused at step 2, before any credential is read, so a mistyped provider never leaves a credential file behind. The two refusals are separate because they are separate facts: one is about who serves the model at all, the other about whether this provider serves it.

## Credential

Step 3 offers the ways to obtain a credential that the chosen provider declares, and stores it either way. The user never handles a variable name.

```text
? How do you want to authenticate?          ← the provider declares both
  ❯ Sign in with ChatGPT
    Paste an API key

? How do you want to authenticate?          ← the provider declares apiKey only
  ❯ Paste an API key
```

The choices come from the provider's own `auth` declaration in the catalog, not from a table this command keeps. A provider whose declaration has `oauth` offers browser sign-in; one with only `apiKey` does not; one with both offers both, browser sign-in first, because a subscription holder has no key to paste.

```typescript
// The catalog entry, one per provider id
interface ProviderAuth {
  apiKey?: ApiKeyAuth;   // { name, login?, check?, resolve }
  oauth?: OAuthAuth;     // { name, isSubscription?, loginLabel?, login, refresh, toAuth }
}
```

Where a provider declares both, browser sign-in comes first, because a subscription holder has no key to paste. Where it declares `oauth` alone — `openai-codex` is the one such entry — the paste choice is absent rather than shown and refused. The rest declare `apiKey` alone and show that choice by itself.

The label the choice carries is the declaration's own: `loginLabel` where the provider sets one — `Sign in with ChatGPT`, `Sign in with OpenRouter`, `Sign in with SuperGrok or X Premium` — and `name` where it does not, which is how Anthropic's choice reads as `Anthropic (Claude Pro/Max)`. A label written here would be a second name for a flow the catalog already named.

No set is enumerated in this document. A provider that gains `oauth` upstream gains the choice, and one that drops it loses the choice, without an edit here.

**Browser sign-in** runs the provider's own flow through `Models.login`. The flow asks what it needs and tells the command what to open; the command does not construct an authorization URL, because a URL assembled from a guess is a URL that leads nowhere:

```typescript
interface AuthInteraction {
  prompt(prompt: AuthPrompt): Promise<string>;  // text | secret | select
  notify(event: AuthEvent): void;               // info | auth_url | device_code
}
```

An `auth_url` event carries the address to open; a `device_code` event carries a `userCode` and a `verificationUri` for a flow that is confirmed elsewhere. Both are provider-owned: the exchange, the token refresh and the shape of the stored credential stay in the flow that knows them.

**Pasting a key** reads without echo. An empty value fails the step; a value is never echoed back, not even truncated.

Either way the credential is written to the host's private credential store and the step reports only that it was stored:

```text
✓ Credential stored
```

The store is `<data root>/secrets/`, one file per credential reference, mode `0600`. The configuration file holds the reference, never the value.

### A provider with no page to open

A provider that declares `apiKey` alone shows the paste choice by itself. Offering a sign-in there would mean constructing an address the provider never issued, and the person sent to it would learn nothing about why it failed. The absence of the choice is the statement: this provider takes a key.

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

A failed verification does not roll back the configuration. The profile stays written and inactive, and the run reports which of two things to retry, because they are not the same repair:

| Cause | Next action |
| --- | --- |
| The model name is one no provider serves | The model step again; `--verify-only` cannot fix a name that does not resolve |
| Anything else — a rejected credential, a rate limit, an outage | `ohara onboard --verify-only`, which reuses the selected profile |

```console
$ ohara onboard --verify-only
$ ohara onboard --verify-only --profile anthropic   # when nothing is selected
```

`--verify-only` verifies the selected profile, and `--profile <id>` names one instead. The flag exists because a failed verification leaves the profile written and unselected: the run that repairs it must therefore be able to name what it is repairing, or the repair has nothing to verify. A `--verify-only` with no selection and no name fails with the selection named, rather than picking a profile to test.

Reporting success without a successful completion would mean the user discovers the problem on their first real run, with no indication that setup was the cause.

### What the run prints

The interactive run is read by a person, so its ordinary output is text: what was written, where, and what to run next. It does not print the `OnboardingVerification` object.

That object is what a redirected run prints. [run-lifecycle §Output mode](run-lifecycle.md#output-mode) owns the rule — stdout decides, a flag does not — and this section only records that onboarding follows it rather than inventing a second switch. The prompts a piped run still needs go to stderr, so the piped stdout stays parseable.

## Non-interactive mode

Automation needs the same steps without prompts. Every value the interactive flow asks for has a flag.

```console
$ ohara onboard --non-interactive \
    --provider anthropic \
    --model claude-sonnet-4-5 \
    --credential-stdin \
    --accept-risk
```

`--credential-stdin` reads the value from standard input, so a script passes it without putting it in an argument list where the process table would expose it. `--credential-env <name>` names an existing variable instead, for a caller that already has one.

`--accept-risk` is required and is not implied by `--non-interactive`. An agent with full system access is a real capability, and a script that grants it without saying so is a script whose author did not read what it does.

A missing required flag fails with the flag named, rather than falling back to a default the caller did not choose.

## Modes

`--mode` selects how much is asked.

| Mode | Asks | Writes |
| --- | --- | --- |
| `quickstart` | Provider, credential and model only | Everything else takes its seeded value |
| `local` | The same three | `quickstart`, plus a loopback-only bind |
| `manual` | Every value, including port, bind address and authentication | What the answers name |

`local` is the default. `manual` is the canonical name and `advanced` is accepted as its alias; both are recorded as `manual`, because two names for one mode in the configuration would be two things a reader has to compare. A mode that is not one of these is rejected with the accepted values listed.

`quickstart` and `local` take the bind address from the mode rather than from a question the mode skips, so a skipped field is one the mode decided, not one this flow left to a guess.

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
| `data-root` | Nothing; it reports the resolved path |
| `provider` | Nothing yet; the value is written with the profile at the model step |
| `credential` | One file under `<data root>/secrets/`, mode `0600` |
| `model` | One `[profiles.<id>]` section: provider, model and the credential reference |
| `inputs` | Offers to open the editor; writes only if the user saves |
| `verify` | Nothing; it records the outcome and reports it |

The profile id is the one the step writes: the provider's id when the document has no other profile, and a name the user confirms otherwise, because two providers configured side by side cannot both be `anthropic`. A document that already declares the id presents that section's current values, and replacing them is a question rather than an overwrite. Onboarding is the only writer of the first profile, because which provider a data root uses is a fact about that instance rather than a product decision, so the model step is what makes a launch possible at all.

Onboarding also sets the document's `selected_profile` to the id it wrote, because the run it just verified is the one a launch that names no profile should use. It does so once the verification succeeds: a profile that failed verification stays written and unselected, so a later launch does not inherit a configuration this run already knows does not work.

The configuration file holds the credential reference, never the value. The value goes to the credential store, which is a separate file with mode `0600`.

## Failure and recovery

| Situation | Behaviour |
| --- | --- |
| Credential empty or rejected | Step 3 fails with the provider's error; nothing is written |
| Browser sign-in times out | The flow's listener closes and the step reports the timeout; the user may retry or paste a key |
| Redirect does not match the attempt | Refused by the provider's flow; the listener stays open for the correct redirect until its timeout |
| Provider declares no `oauth` | Step 3 offers the paste choice alone, and says the provider takes a key |
| Provider not in the catalog | Step 2 refuses it and names the nearest catalogued id |
| Model not served by the provider | Step 4 refuses it and returns to that step, because a retry cannot fix a name no provider serves |
| Verification failed for any other reason | Configuration stays written and inactive; `--verify-only` retries |
| Interrupted | Resumes at the first incomplete step |
| Existing profile | Shows the current value and asks before replacing |

## Observable checks

Checks use a stub provider, so no check makes a billable call.

A completed onboarding leaves one profile written and selected, and reports the verification outcome. A failed verification leaves that profile inactive and unselected, and does not report success. `--non-interactive` without `--accept-risk` fails with that flag named. An interrupted run resumes at the first incomplete step. A credential is never present in the written configuration file, in stdout, or in the progress record. A credential written by onboarding is read in preference to an environment variable of the same reference.

The refusals are checked at the step that asks. A provider id absent from `cataloguedProviders()` is refused before a credential is read, and a model name `modelResolutionOf` does not resolve is refused before the configuration is written, so neither leaves a profile the host would fail to launch.

The output contract is checked against the stream, not the flag. A run with stdout attached to a terminal prints no JSON object, and a run with stdout redirected prints nothing but one.
