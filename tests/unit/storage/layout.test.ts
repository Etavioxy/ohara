import { describe, expect, it } from "vitest";
import { resolveDataRoot } from "../../../src/storage/layout.js";

describe("resolveDataRoot", () => {
  it("uses XDG_DATA_HOME when set", () => {
    expect(resolveDataRoot({ XDG_DATA_HOME: "/xdg/data" }, "/home/user")).toBe("/xdg/data/ohara");
  });

  it("falls back to ~/.local/share/ohara", () => {
    expect(resolveDataRoot({}, "/home/user")).toBe("/home/user/.local/share/ohara");
  });

  it("lets a configured absolute root override both", () => {
    expect(
      resolveDataRoot({ XDG_DATA_HOME: "/xdg/data" }, "/home/user", "/srv/ohara-data"),
    ).toBe("/srv/ohara-data");
  });

  it("rejects a relative configured root", () => {
    expect(() => resolveDataRoot({}, "/home/user", "relative/root")).toThrow(/absolute/);
  });

  it("ignores an empty XDG_DATA_HOME", () => {
    expect(resolveDataRoot({ XDG_DATA_HOME: "" }, "/home/user")).toBe("/home/user/.local/share/ohara");
  });
});
