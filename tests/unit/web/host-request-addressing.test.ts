import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const mainPath = fileURLToPath(new URL("../../../app/main.ts", import.meta.url));

/**
 * Every request the workspace sends has to name the host.
 *
 * `docs/desktop-app.md` §Workspace origin puts the document on `app://ohara` and the data on the host origin,
 * so a relative request resolves against a scheme that serves documents and answers no API. §Credentials on
 * ordinary requests makes the second half worse: the shell attaches the bearer to requests bound for the host,
 * and a request that never leaves the workspace origin is not one of them — it is answered 404 by the scheme
 * handler, with no clue that the address was the problem.
 *
 * This is why the check is mechanical rather than a test per call site. `docs/testing/AGENTS.md` §Assert the
 * contract, not the implementation would rather have each caller exercise its own URL, and four of these call
 * sites have no test at all — search, the two record reads and the two input routes are reached through a
 * rendered surface, not through a function a unit lane can call. The shape was also already found once in this
 * entry point: `http.request` resolves against `servingHost()` and was moved to `requestUrlOf` for exactly this
 * reason, while six other `fetch` calls kept the relative form.
 *
 * What it can establish: that no request in this file is addressed relatively. What it cannot: that the origin
 * the request resolves to is the live host — that is a fact about a running shell, and belongs to the scenario.
 */
describe("host request addressing", () => {
  it("sends no request to a path relative to the workspace's own origin", async () => {
    const source = await readFile(mainPath, "utf8");
    const calls = [...source.matchAll(/\bfetch\(/g)].map((match) => match.index ?? 0);

    // If this drops to zero the check has stopped meaning anything.
    expect(calls.length).toBeGreaterThan(0);

    for (const at of calls) {
      /**
       * The argument as written, up to the first comma at the top level. A call whose argument starts with a
       * quote or a backtick is a literal path, and a literal path beginning with `/` is the defect: it resolves
       * against `app://ohara`. A call that passes a variable is fine — the two transports compute one.
       */
      const argument = source.slice(at + "fetch(".length, at + "fetch(".length + 80);
      expect(argument, `fetch near offset ${at} starts with a quoted relative path`).not.toMatch(/^[`"']\//);
    }
  });

  it("resolves the origin it sends to through the module that owns that decision", async () => {
    // The other half of the same rule, and the reason a call passing a variable is acceptable above: the
    // variable has to have come from `requestUrlOf`, which throws rather than falling back to the page origin.
    const source = await readFile(mainPath, "utf8");

    expect(source).toContain("requestUrlOf");
    // A `fetch` that rebuilds the address itself would pass the first case and still be wrong.
    expect(source, "a fetch appends a path to the host by hand").not.toMatch(/fetch\(\s*`\$\{[^}]*host[^}]*\}/i);
  });
});
