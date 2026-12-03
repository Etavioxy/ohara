# Onboarding

> - **Document scope** — Defines the interactive `ohara onboard` command: its prompts, its verification step, its non-interactive mode and its resumability; the guidance path it presents belongs to [user-guide](user-guide.md), the configuration it writes belongs to [app-configuration](views/app-configuration.md), and the `ohara verify` subcommand that checks a written profile belongs here too.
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
  ├─ 2. library         list every declared profile, then say what this run will do
  ├─ 3. provider        choose from Pi's catalog, filtered by name
  ├─ 4. credential      paste a key, or sign in where the provider offers a page
  ├─ 5. model           choose from what that provider serves
  ├─ 6. inputs          offer to open About Me and Whither
  └─ 7. verify          one real completion, then report what was written
```

`ONBOARDING_STEPS` in `onboarding.ts` names these seven ids in this order, and the progress record stores those ids. The report is not an eighth step: it is what the verify step prints.

A run that only renames or removes a profile visits the library and its own confirmation, then reports: those two intents write a section's name or its presence, and neither asks a provider question.

`ONBOARDING_STEPS` holds the steps a run of the `add` intent walks. Rename and remove are entry points into the same document-writing machinery rather than shorter paths through the list, because a second list of step ids would let a resume point disagree with the flow it resumes.

Each step shows what it is about to write before writing it. A step that would overwrite an existing value says so and asks before replacing it.

Steps 3 and 5 present a choice rather than a blank prompt, and both read their candidates from the catalog instead of from a list written into this document. A provider added upstream appears without editing the command; one removed stops appearing.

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

Step 3 refuses a provider id the catalog does not contain, and step 5 refuses a model name `modelResolutionOf` does not resolve. Both refusals happen at the step that asked, name the value that was rejected, and leave the step reachable.

The model refusal is the one that matters. A written profile the host cannot resolve is an explicit launch failure, so accepting an unknown name would finish setup and then fail the first real run, where nothing points back to setup as the cause. The same reason makes a verification insufficient for this failure: retrying cannot fix a name no provider serves, so the failure offers the model step again.

A provider name the catalog does not contain is refused at step 3, before any credential is read, so a mistyped provider never leaves a credential file behind. The two refusals are separate because they are separate facts: one is about who serves the model at all, the other about whether this provider serves it.

## The library

Step 2 lists every profile the document declares and says of each whether it can launch. It then asks what this run does, because a document holding a profile is not a document asking to be overwritten: a person with three providers configured opens this command to add a fourth.

| Intent | Asks | Writes |
| --- | --- | --- |
| `add` | provider, credential, model | A new section |
| `change` | The one field chosen | That field |
| `rename` | Which profile, then an id | The section header |
| `remove` | Which profile, then a confirmation | Deleting the section |

`add` is the intent a run starts with, so a fresh data root reaches the provider list without being asked a question about profiles it does not have. The option that finishes at the library exists because a person who opened the command while already configured may have work to do that is not this.

A profile whose model the catalog no longer serves is marked not launchable rather than called a broken document. It is written, incomplete, and repairable by `change` to its model; a launch naming an id the document does not declare is the different state the startup gate refuses.

Renaming and removing live here because this surface is the one that collects credentials: a person correcting a stale or duplicated profile is already in the flow that decides which profile a launch uses, and requiring them to correct it by hand would put the file's structure out of reach of the command that writes it. Which surface may edit a section is [app-configuration §Configuration file](views/app-configuration.md#configuration-file)' fact, and it holds here too.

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

The store is `<data root>/secrets/`, one file per credential reference, mode `0600`. The configuration file holds the reference, never the value.

### One credential per provider, one reference per profile

A credential belongs to a provider; a reference belongs to a profile. The step writes the second kind of value and leaves the store to [app-configuration §Credentials and permissions](views/app-configuration.md#credentials-and-permissions), which also states why a provider holds several API keys but only one OAuth credential. That asymmetry is what decides which actions the step can offer.

A profile that names no reference of its own takes the provider's: `ohara://credential/<provider>`, which is what a first run writes. A second profile under the same provider may point at the same reference, in which case both use one credential and editing it changes both — which is the point of a reference rather than a copy.

The credential step therefore asks which credential to use, and the answers it can offer differ by kind:

```text
Step 4 of 7  Credential
deepseek already has a credential, written 3 days ago.
  ❯ Use it
    Use a different key
```

| Choice | Offered when | Effect |
| --- | --- | --- |
| Use it | the provider has a credential | the section points at the existing reference |
| Use a different key | the provider takes an API key | names and pastes a key into a new reference |
| Sign in again | the provider has an OAuth flow | replaces that provider's single OAuth credential |

`Sign in again` replaces rather than adds, because a provider holds one OAuth credential. The list shows the actions that exist rather than describing a rule the person cannot see.

A new reference is named by the person, not numbered. The reason is the one §The library gives for profile ids: a suffix states a relationship between two credentials that nobody chose — that they are two accounts for one purpose — when what the second key often is is a different account entirely. The reference is a name for the credential in this configuration, and a name the command invented would outlive the reason it was invented for.

### A key is checked before it replaces a working one

A key that turns out to be wrong must not consume the credential it was meant to replace. The step therefore stores a pasted key only after a completion with it succeeds, and a failure leaves the store exactly as it was: nothing is written, no partial file is left, and the previous credential still authenticates.

This is the one check the step can make. Whether a string is a valid key at a provider is a fact only that provider holds; a local check can reject an empty value and nothing more. Verification is what turns that fact into an answer, and until it answers, the candidate key is not the stored one.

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
  /**
   * `not_verified` is a rename, a removal or a run that finished at the library: it wrote the document
   * and sent no call, so it may not report the success a completion defines.
   */
  outcome: "succeeded" | "failed" | "not_verified";
  /** Present when the call failed; the provider's own error, not a paraphrase. */
  error?: { code: string; message: string };
  latencyMs: number;
}
```

A failed verification does not roll back the configuration. The profile stays written and inactive, and the run reports which of two things to retry, because they are not the same repair:

| Cause | Next action |
| --- | --- |
| The model name is one no provider serves | The model step again; a verification cannot fix a name that does not resolve |
| Anything else — a rejected credential, a rate limit, an outage | `ohara verify --profile <id>`, which checks that profile again |

Reporting success without a successful completion would mean the user discovers the problem on their first real run, with no indication that setup was the cause.

### What a verification costs

A verification reaches one failure before it spends anything and one after. Resolving the profile — registering its provider, finding the model in what that provider serves, and reading the credential — reaches the `verification_unavailable` and `provider_not_configured` refusals with no call made. Only a profile that resolves is sent a completion, and that call is billable.

The two halves are one command because the answer a person wants ("will this work") is only true of the whole. They are separate flags because the halves differ in what they spend: a check that resolves every profile in a document is free, and sending a completion to all of them is not.

| Invocation | Resolves | Sends |
| --- | --- | --- |
| `ohara verify` | every profile the document declares | nothing |
| `ohara verify --all --live` | every profile | one completion each |
| `ohara verify --profile <id>` | that profile alone | nothing |
| `ohara verify --profile <id> --live` | that profile | one completion |

`--live` is what spends, and it is the caller's word for it rather than a default. An `onboard` run that reaches its own verification step sends one completion because it was asked to establish a working install: a run that wrote a profile and reported only that the profile resolves would call the install finished on evidence it never gathered. That completion is part of finishing, not a separate check the command performs.

A verification reports what it found and changes nothing else. It does not write the profile, does not store a credential, and does not record progress: an onboarding record says whether the setup finished, and a check run afterwards is an event in the life of that configuration rather than a fact about the install.

### What the run prints

The interactive run is read by a person, so its ordinary output is text: what was written, where, and what to run next. It does not print the `OnboardingVerification` object.

That object is what a redirected run prints. [run-lifecycle §Output mode](run-lifecycle.md#output-mode) owns the rule — stdout decides, a flag does not — and this section only records that onboarding follows it rather than inventing a second switch. The prompts a piped run still needs go to stderr, so the piped stdout stays parseable.

## Non-interactive mode

Automation needs the same steps without prompts. Every value the interactive flow collects has a flag; the one question a flag cannot answer is the naming question, which a non-interactive run refuses rather than guesses (§What it writes).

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

A record is resumable while it holds no `verify` step. The verification is what finishes onboarding, so its presence is the difference between a run that stopped partway and one that completed: reading a completed record as a resume point would resume a run that has nothing left to do.

`interruptedAt` is not that judgement: it names the step a run stopped after, which a run killed by a signal or stopped by a refusal never writes. A resumption condition only the modelled interruption could satisfy would not resume the interruptions that happen.

Progress is device-local and separate from the configuration it writes. Deleting the progress does not delete a profile; it only makes the next run ask again.

## What it writes

Onboarding writes the same configuration the panel edits, through the same revision-checked path. It does not have a private store.

| Step | Writes |
| --- | --- |
| `data-root` | Nothing; it reports the resolved path |
| `library` | Nothing; it lists the declared profiles and records which intent the run carries |
| `provider` | Nothing yet; the value is written with the profile at the model step |
| `credential` | One file under `<data root>/secrets/`, mode `0600`, once a completion with it succeeds |
| `model` | One `[profiles.<id>]` section: provider, model and the credential reference |
| `inputs` | Offers to open the editor; writes only if the user saves |
| `verify` | Nothing; it records the outcome and reports it |

A run whose intent is `rename` writes the section's header; one whose intent is `remove` deletes the section. Neither writes a credential, and neither asks a provider question — the values they would collect are already in the document.

The profile id is the one the run composes from the provider and the model, and the user may replace it. A composed id that another profile already holds is not silently suffixed: the run asks for a name instead, because a suffix states a relationship between two profiles that nobody chose. The id is a name for *this model in this configuration*, which is why it comes from the pair rather than from the provider alone — `deepseek` serves `deepseek-flash` and `deepseek-v4-pro` alike.

A run that composes an id the document already holds is a run whose section would rewrite another profile's values. Interactive runs ask for a name instead. A non-interactive run asks for nothing, so it refuses: `profile_id_taken` names the id it composed, and nothing is written. The composed id is a function of the provider and the model, so the two runs that collide hold the same pair — a script that needs a second section under the same model is editing an existing profile, which is `change`, not a second `add` under a name the command would have had to invent.

Onboarding writes no document-level selection. A document declares profiles and chooses none of them ([app-configuration §Configuration file](views/app-configuration.md#configuration-file)), so the command that writes sections writes no choice between them: a launch names the profile it runs.

A rename and a removal touch one section. Renaming rewrites a header and leaves every value and every other section where it was; removing deletes a section and nothing else, because a profile is a document section rather than a pointer into one.

A change of one field rewrites that field and nothing else: the section keeps its id, its other values and its position in the file. A change to a field other than the credential collects none, because the reference the profile keeps already names the value it would have asked for.

The configuration file holds the credential reference, never the value. The value goes to the credential store, which is a separate file with mode `0600`.

## Failure and recovery

| Situation | Behaviour |
| --- | --- |
| Credential empty or rejected | The credential step fails with the provider's error; nothing is written |
| Browser sign-in times out | The flow's listener closes and the step reports the timeout; the user may retry or paste a key |
| Redirect does not match the attempt | Refused by the provider's flow; the listener stays open for the correct redirect until its timeout |
| Provider declares no `oauth` | The credential step offers the paste choice alone, and says the provider takes a key |
| Provider not in the catalog | The provider step refuses it and names the nearest catalogued id |
| Model not served by the provider | The model step refuses it and returns to that step, because a retry cannot fix a name no provider serves |
| Verification failed for any other reason | Configuration stays written and inactive; `ohara verify --live` retries the call |
| Interrupted | Resumes at the first incomplete step |
| Profile that cannot launch | The library marks it and offers `change`; it is a repairable state, not a refusal |
| Rename to an id the document declares | The name step refuses it, naming the profile that holds the id |
| A name outside §Configuration file's grammar | The naming step refuses it and states the grammar, because a name the parser cannot read back is never written |

## Observable checks

Checks use a stub provider, so no check makes a billable call.

A completed onboarding leaves one profile written, and reports the verification outcome. A failed verification leaves that profile inactive, and does not report success. `--non-interactive` without `--accept-risk` fails with that flag named. An interrupted run resumes at the first incomplete step. A credential is never present in the written configuration file, in stdout, or in the progress record. A credential written by onboarding is read in preference to an environment variable of the same reference.

The refusals are checked at the step that asks. A provider id absent from `cataloguedProviders()` is refused before a credential is read, and a model name `modelResolutionOf` does not resolve is refused before the configuration is written, so neither leaves a profile the host would fail to launch.

The library is checked for the interests the other intents could break: a run that adds a profile leaves the profiles already declared byte-for-byte, a rename rewrites one header and no value, and a removal deletes one section and no other. A document with no profile reaches the provider step without a question about profiles, and a document with one is never read as a request to replace it.

The output contract is checked against the stream, not the flag. A run with stdout attached to a terminal prints no JSON object, and a run with stdout redirected prints nothing but one.
