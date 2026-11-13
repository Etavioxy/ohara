import { describe, expect, it } from "vitest";
import {
  ModelProfileResolver,
  ProfileResolutionError,
  type ModelProfileRecord,
  type ModelProfileSource,
} from "../../../src/pi/model-profile.js";

function sourceOf(records: ModelProfileRecord[]): ModelProfileSource {
  return {
    readProfile(profileRef) {
      return records.find((record) => `ohara://configuration/${record.id}?revision=${record.revision}` === profileRef);
    },
  };
}

const record: ModelProfileRecord = {
  id: "profile-main",
  revision: "3",
  provider: "stub",
  model: "stub-model",
  settings: { temperature: 0 },
  credentialRef: "credential://stub",
  capabilities: ["tool_use"],
};

describe("ModelProfileResolver", () => {
  it("resolves the pinned revision rather than the latest one", () => {
    const resolver = new ModelProfileResolver(
      sourceOf([record, { ...record, revision: "4", model: "newer-model" }]),
      { isAvailable: () => true },
    );

    const resolved = resolver.resolve("ohara://configuration/profile-main?revision=3");

    expect(resolved.model).toBe("stub-model");
    expect(resolved.revision).toBe("3");
  });

  it("carries provider, settings, credential reference and capabilities", () => {
    const resolver = new ModelProfileResolver(sourceOf([record]), { isAvailable: () => true });

    const resolved = resolver.resolve("ohara://configuration/profile-main?revision=3");

    expect(resolved).toEqual({
      profileId: "profile-main",
      revision: "3",
      provider: "stub",
      model: "stub-model",
      settings: { temperature: 0 },
      credentialRef: "credential://stub",
      capabilities: ["tool_use"],
    });
  });

  it("never puts a credential value into the resolved profile", () => {
    const resolver = new ModelProfileResolver(sourceOf([record]), { isAvailable: () => true });

    const serialized = JSON.stringify(resolver.resolve("ohara://configuration/profile-main?revision=3"));

    expect(serialized).not.toContain("sk-");
    expect(serialized).toContain("credential://stub");
  });

  it("fails explicitly on an unresolvable reference", () => {
    const resolver = new ModelProfileResolver(sourceOf([record]), { isAvailable: () => true });

    expect(() => resolver.resolve("ohara://configuration/absent?revision=1")).toThrow(ProfileResolutionError);
  });

  it("fails before construction when a required capability is absent", () => {
    const resolver = new ModelProfileResolver(sourceOf([record]), { isAvailable: () => true });

    let failure: ProfileResolutionError | undefined;
    try {
      resolver.resolve("ohara://configuration/profile-main?revision=3", ["vision"]);
    } catch (error) {
      failure = error as ProfileResolutionError;
    }

    expect(failure?.failure).toEqual({ code: "missing_capability", capability: "vision", profileId: "profile-main" });
  });

  it("does not substitute another provider when the credential is revoked", () => {
    const resolver = new ModelProfileResolver(sourceOf([record]), { isAvailable: () => false });

    let failure: ProfileResolutionError | undefined;
    try {
      resolver.resolve("ohara://configuration/profile-main?revision=3");
    } catch (error) {
      failure = error as ProfileResolutionError;
    }

    expect(failure?.failure).toEqual({ code: "revoked_credential", credentialRef: "credential://stub" });
  });
});
