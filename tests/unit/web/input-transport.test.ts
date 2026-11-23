import { describe, expect, it } from "vitest";
import { readInputAnswer, inputRouteOf } from "../../../app/link/input-transport.js";

/**
 * The transport between `GET`/`PUT /api/inputs/:kind` and the panel derivation.
 *
 * `docs/views/workspace-editor.md` §Save and conflict decides what each answer means; this module
 * decides what each *response* is, and the two failure modes are different enough to be worth
 * separating. A reader who cannot reach the host has not been told their input is uneditable, and
 * a host that refuses the route has not gone offline.
 */
describe("inputRouteOf", () => {
  it("names the route for each of the two inputs", () => {
    expect(inputRouteOf("about-me")).toBe("/api/inputs/about-me");
    expect(inputRouteOf("whither")).toBe("/api/inputs/whither");
  });
});

describe("readInputAnswer", () => {
  it("reads a file the host returned", async () => {
    const answer = await readInputAnswer(Response.json({ kind: "about-me", revision: "r1", text: "I work on parsers." }));

    expect(answer).toEqual({ kind: "loaded", text: "I work on parsers.", revision: "r1" });
  });

  it("reads an input the reader has not created yet as absent, not empty", async () => {
    // The route answers `revision: null` for a file that does not exist. Reading that as `""`
    // would turn "create this" into "edit this", and the first save would be sent with an
    // expectation the file never had.
    const answer = await readInputAnswer(Response.json({ kind: "whither", revision: null, text: null }));

    expect(answer).toEqual({ kind: "loaded", text: null, revision: null });
  });

  it("reports 503 as a capability the host does not have", async () => {
    // "An absent capability is a different thing from a route that does not exist" — the same
    // distinction the configuration route makes. The editor says this host cannot edit inputs
    // rather than showing an empty document to type into.
    const answer = await readInputAnswer(
      Response.json({ code: "inputs_unavailable", message: "…" }, { status: 503 }),
    );

    expect(answer.kind).toBe("unavailable");
    expect((answer as { reason: string }).reason).toContain("inputs_unavailable");
  });

  it("reports a 404 as unavailable too, since this host has no such input", async () => {
    // A tab whose target this host cannot serve is not a tab with an empty document.
    const answer = await readInputAnswer(Response.json({ code: "not_found", message: "no such input" }, { status: 404 }));

    expect(answer.kind).toBe("unavailable");
  });

  it("reports any other failure as unavailable with the host's code", async () => {
    const answer = await readInputAnswer(Response.json({ code: "internal_error", message: "boom" }, { status: 500 }));

    expect(answer.kind).toBe("unavailable");
    expect((answer as { reason: string }).reason).toContain("internal_error");
  });

  it("reports a body that is not an answer as unavailable rather than throwing at the caller", async () => {
    // A malformed body is the host's defect, not the reader's. Surfacing it as a thrown error
    // would leave the editor tab blank with no explanation.
    const answer = await readInputAnswer(new Response("not json", { status: 200 }));

    expect(answer.kind).toBe("unavailable");
  });
});
