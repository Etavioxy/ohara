# Testing Rules

Rules for tests and test-supporting code in this project. They constrain how a check is built, not what the product does; product contracts live in `docs/`.

## Replace the decision source, not the state

A test may replace the thing that decides — a model response, a clock, a transport, a filesystem — at the seam that owns that decision. It may not inject a finished view model, a prebuilt projection or a component's internal state.

```text
allowed:    real host → real store → scripted decision → real projection → real render
forbidden:  real host → real store → fabricated projection → real render
```

A fixture that hands the UI a completed tree proves the UI can render that tree. It does not prove the product can produce it. When a check needs a recursive structure, the structure must be produced by the real modules from scripted decisions.

## One seam per substitute

A substitute sits at exactly one boundary and is named for it. A scripted session adapter replaces the session; a scripted model source replaces the model response beneath a real session. These are different seams with different evidence, and neither may be reported as proof of the other.

A substitute that also fakes a second boundary — a scripted session that writes records directly, a fake transport that also projects — hides the integration it was meant to exercise.

## Evidence is per lane

State what a check actually exercised, not what it resembles.

| Lane | Proves | Does not prove |
| --- | --- | --- |
| Unit | A module's contract in isolation | Integration, transport, persistence |
| Scripted session | Application behavior over real host, store and render | Native Pi compatibility |
| Scripted model beneath real Pi | Native session, tools, history, continuation | Provider compatibility |
| Real provider | Provider behavior and billing | Nothing about other providers |

A passing check in one lane is never cited as evidence in another. A simulated session is not provider compatibility; a recorded frame replay is not a live connection.

## No sleeps, no polling

Time is a seam. A check that waits for a duration is a check that will fail on a slow machine and pass on a fast one for the wrong reason.

Use an explicit gate: a latch the test releases, a promise it awaits, a logical clock it advances. If a check cannot be written without a sleep, the production code is missing a seam — add the seam rather than the sleep.

## Determinism is a property of the check

The same input yields the same output. No wall-clock reads, no random identities, no ordering that depends on filesystem enumeration or map iteration. Where a real identity is unavoidable, assert its shape rather than its value.

A flaky check is a defect in the check or in the seam it exercises, not something to retry.

## Fixtures own their resources

A fixture that creates a temporary directory, a database or a process removes it on every exit path, including setup failure. Cleanup targets only paths the fixture created; a cleanup that computes a path it did not verify is a deletion bug waiting to happen.

A fixture never writes to a real data root, never reads a user's credentials and never calls a paid provider.

## Assert the contract, not the implementation

A check names the behavior a caller depends on. It does not assert a private field, an internal call order or a log line, because those change without the contract changing.

When a check must observe an internal step, that step is a seam that deserves a name and a test of its own.

## Failure is a result

A check that expects failure asserts the specific failure: its code, its state, and what did not happen. "It threw" is not an assertion.

Unsupported and unavailable are distinct from failed. A check that cannot exercise a capability reports it as unsupported rather than passing on a weaker substitute.

## Documentation boundary

This directory holds how checks are built. A product behavior that a check verifies is documented where that behavior is owned, and the check links to it rather than restating it.

A test-supporting tool that is also a product surface — an isolated host a user can open — is documented as a product surface, with its test role described here.
