import { describe, expect, it } from "vitest";
import { openConfigurationSession, type ConfigurationOwner } from "../../../app/link/configuration-view.js";

/**
 * The configuration panel's session rules.
 *
 * `docs/views/app-configuration.md` §Raw file editing: "A parse error is reported
 * with its position and the file is not saved until it parses… A stale revision
 * returns a conflict and keeps the edited text." Those two are the behaviours a
 * reader can see going wrong — an edit silently replaced or a rejected save shown as
 * success — so they are checked here rather than per component.
 */
function owner(overrides: Partial<ConfigurationOwner> = {}): ConfigurationOwner {
  return {
    async read() {
      return { path: "/data/configuration.toml", revision: "rev-1", text: "theme = \"system\"\n", parseErrors: [] };
    },
    async save() {
      return { kind: "saved", revision: "rev-2" } as const;
    },
    ...overrides,
  };
}

describe("configuration session", () => {
  it("keeps the draft and names the newer revision when a save conflicts", async () => {
    const session = await openConfigurationSession(owner({
      async save() { return { kind: "conflict", currentRevision: "rev-9" } as const; },
    }));
    session.edit("theme = \"warm-paper\"\n");

    const outcome = await session.save("request-1");

    expect(outcome).toEqual({ kind: "conflict", currentRevision: "rev-9" });
    // The edited text survives: the conflict is a comparison to make, not a reason
    // to discard what the reader wrote.
    expect(session.text()).toBe("theme = \"warm-paper\"\n");
    expect(session.edited()).toBe(true);
    expect(session.baseRevision()).toBe("rev-1");
  });

  it("reports a parse error with its position and does not treat the text as saved", async () => {
    const session = await openConfigurationSession(owner({
      async save() {
        return { kind: "invalid", parseErrors: [{ line: 3, column: 1, message: "unterminated string" }] } as const;
      },
    }));
    session.edit("theme = \"unterminated\n");

    const outcome = await session.save("request-1");

    expect(outcome).toEqual({ kind: "invalid", parseErrors: [{ line: 3, column: 1, message: "unterminated string" }] });
    expect(session.state.kind).toBe("ready");
    expect(session.state.kind === "ready" ? session.state.document.parseErrors : []).toHaveLength(1);
    expect(session.edited()).toBe(true);
  });

  it("adopts the new revision and clears the draft after a save", async () => {
    const session = await openConfigurationSession(owner());
    session.edit("theme = \"deep-charcoal\"\n");

    expect(await session.save("request-1")).toEqual({ kind: "saved", revision: "rev-2" });
    expect(session.edited()).toBe(false);
    expect(session.baseRevision()).toBe("rev-2");
    expect(session.text()).toBe("theme = \"deep-charcoal\"\n");
  });

  it("reports a host that serves no configuration instead of an empty document", async () => {
    // An empty editor would invite a save that replaces whatever is actually there.
    const session = await openConfigurationSession(owner({
      async read() { throw new Error("configuration_unavailable (503)"); },
    }));

    expect(session.state).toEqual({ kind: "unavailable", reason: "configuration_unavailable (503)" });
    expect(await session.save("request-1")).toEqual({ kind: "failed", reason: "configuration_unavailable" });
  });

  it("does not submit an unedited document", async () => {
    let writes = 0;
    const session = await openConfigurationSession(owner({
      async save() { writes += 1; return { kind: "saved", revision: "rev-2" } as const; },
    }));

    expect(await session.save("request-1")).toEqual({ kind: "failed", reason: "nothing_to_save" });
    expect(writes).toBe(0);
  });
});
