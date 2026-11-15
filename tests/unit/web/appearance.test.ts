import { describe, expect, it } from "vitest";
import {
  applyAppearance, readAppearance, writeAppearance,
  type Appearance,
} from "../../../app/link/appearance.js";

function storage(initial: Record<string, string> = {}): Pick<Storage, "getItem" | "setItem"> & { saved: Record<string, string> } {
  const saved = { ...initial };
  return {
    saved,
    getItem: (key) => saved[key] ?? null,
    setItem: (key, value) => { saved[key] = value; },
  };
}

/** The attribute surface `applyAppearance` needs, without a DOM dependency. */
interface AttributeTarget {
  attributes: Map<string, string>;
  removeAttribute(name: string): void;
  setAttribute(name: string, value: string): void;
}

function root(): AttributeTarget {
  const attributes = new Map<string, string>();
  return {
    attributes,
    removeAttribute: (name) => { attributes.delete(name); },
    setAttribute: (name, value) => { attributes.set(name, value); },
  };
}

describe("appearance preference", () => {
  it("defaults to following the platform at comfortable density", () => {
    expect(readAppearance(storage())).toEqual({ theme: "system", density: "comfortable" });
  });

  it("reads back what it saved", () => {
    const store = storage();
    const appearance: Appearance = { theme: "deep-charcoal", density: "compact" };

    writeAppearance(appearance, store);

    expect(readAppearance(store)).toEqual(appearance);
  });

  it("ignores a saved value it does not recognise", () => {
    // A stale or hand-edited value must not leave the application unstyled.
    const store = storage({ "ohara.appearance": JSON.stringify({ theme: "neon", density: "tiny" }) });

    expect(readAppearance(store)).toEqual({ theme: "system", density: "comfortable" });
  });

  it("survives a value that is not JSON", () => {
    expect(readAppearance(storage({ "ohara.appearance": "not json" })))
      .toEqual({ theme: "system", density: "comfortable" });
  });

  it("removes the theme attribute when following the platform", () => {
    // Naming a preset would pin the theme; `system` has to let the stylesheet
    // resolve it, so the attribute is absent rather than set to a preset.
    const element = root();

    applyAppearance({ theme: "system", density: "comfortable" }, element as unknown as Parameters<typeof applyAppearance>[1]);

    expect(element.attributes.has("data-theme")).toBe(false);
    expect(element.attributes.get("data-density")).toBe("comfortable");
  });

  it("pins a preset by naming it", () => {
    const element = root();

    applyAppearance({ theme: "warm-paper", density: "compact" }, element as unknown as Parameters<typeof applyAppearance>[1]);

    expect(element.attributes.get("data-theme")).toBe("warm-paper");
    expect(element.attributes.get("data-density")).toBe("compact");
  });

  it("clears a pinned preset when switching back to the platform", () => {
    const element = root();
    applyAppearance({ theme: "deep-charcoal", density: "comfortable" }, element as unknown as Parameters<typeof applyAppearance>[1]);

    applyAppearance({ theme: "system", density: "comfortable" }, element as unknown as Parameters<typeof applyAppearance>[1]);

    expect(element.attributes.has("data-theme")).toBe(false);
  });
});
