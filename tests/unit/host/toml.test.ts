import { describe, expect, it } from "vitest";
import { parseToml } from "../../../src/host/toml.js";

/**
 * The parser exists for one document, so its checks are about the rules the contract
 * puts on that document rather than about TOML in general.
 *
 * `docs/views/app-configuration.md` §Raw file editing: "A parse error is reported
 * with its position and the file is not saved until it parses." A position that
 * points at the wrong line is worse than no position: the user goes to the wrong
 * place and the file keeps failing.
 */
describe("the TOML reader", () => {
  it("reads tables, dotted keys and the value kinds the defaults use", () => {
    const parsed = parseToml(
      [
        "[profiles.default]",
        'provider = "anthropic"',
        'credential_ref = "ohara://credential/anthropic"',
        "",
        "[limits]",
        "max_depth = 4",
        "ratio = 0.5",
        "enabled = true",
        "list = [1, 2]",
        "inline = { a = 1, b = \"two\" }",
        "",
        "[shortcuts]",
        '"Mod+\\\\" = "split_right"',
      ].join("\n"),
    );

    expect(parsed.errors).toEqual([]);
    const profiles = parsed.value["profiles"] as Record<string, Record<string, unknown>>;
    expect(profiles["default"]).toEqual({
      provider: "anthropic",
      credential_ref: "ohara://credential/anthropic",
    });
    const limits = parsed.value["limits"] as Record<string, unknown>;
    expect(limits).toMatchObject({ max_depth: 4, ratio: 0.5, enabled: true, list: [1, 2] });
    expect(limits["inline"]).toEqual({ a: 1, b: "two" });
    expect((parsed.value["shortcuts"] as Record<string, string>)["Mod+\\"]).toBe("split_right");
  });

  it("reports an unterminated string at the line it starts on", () => {
    const parsed = parseToml('[connection]\nport = "4511\n');

    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]?.line).toBe(2);
    // The column points at the value, not at the start of the line: the key is fine
    // and the value is the thing that is not.
    expect(parsed.errors[0]?.column).toBeGreaterThan(1);
  });

  it("reports a key defined twice at the second definition", () => {
    const parsed = parseToml("[connection]\nport = 4511\nport = 4512\n");

    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]?.line).toBe(3);
  });

  it("reports a table declared twice", () => {
    const parsed = parseToml("[connection]\nport = 4511\n[connection]\nheartbeat_ms = 1\n");

    // A repeated header would otherwise make "the last one wins" the rule for which
    // section the user is editing, and the file would not say which.
    expect(parsed.errors[0]?.line).toBe(3);
  });

  it("keeps every other line when one line fails", () => {
    const parsed = parseToml('[connection]\nport = "unterminated\n[limits]\nmax_depth = 4\n');

    // The panel shows the whole document beside the error, so a parser that stopped
    // at the first failure would leave the rest of the file looking wrong too.
    expect(parsed.errors).toHaveLength(1);
    expect((parsed.value["limits"] as Record<string, unknown>)["max_depth"]).toBe(4);
  });

  it("refuses an unknown escape rather than passing it through", () => {
    const parsed = parseToml('[appearance]\ntheme = "sys\\qtem"\n');

    expect(parsed.errors[0]?.message).toContain("unknown escape");
  });

  it("refuses an array of tables, which the document does not use", () => {
    const parsed = parseToml("[[profiles]]\nprovider = \"x\"\n");

    // Unsupported rather than silently accepted: a construct the reader does not
    // understand must not read as a value that was read.
    expect(parsed.errors[0]?.line).toBe(1);
  });

  it("ignores a comment after a value and a `#` inside a string", () => {
    const parsed = parseToml('[appearance]\ntheme = "light#1" # the theme\n');

    expect(parsed.errors).toEqual([]);
    expect((parsed.value["appearance"] as Record<string, string>)["theme"]).toBe("light#1");
  });
});
