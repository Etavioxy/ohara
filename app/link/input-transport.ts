/**
 * The transport between the inputs route and the editor panel.
 *
 * `docs/views/workspace-editor.md` §Save and conflict owns what an answer *means*; this decides
 * what a *response* is. Keeping them apart is what lets the mapping be tested without a host and
 * this be tested without a panel.
 *
 * The failure modes are the reason it exists rather than a `if (!response.ok) return unavailable`
 * inline: a host that refuses the route has a capability the client can name, and a reader who
 * cannot reach the host at all is in a different situation. Both end as `unavailable` in the
 * panel, but they carry different reasons, and the reason is what the editor shows.
 */

import type { InputAnswer } from "./input-editor.js";

/** The two inputs, by the segment the route takes. */
export type EditableInputKind = "about-me" | "whither";

/** The route that reads or writes one input. */
export function inputRouteOf(kind: EditableInputKind): string {
  return `/api/inputs/${kind}`;
}

/**
 * Reads one response as an input answer.
 *
 * Every non-success becomes `unavailable` with the host's own code in the reason: the panel shows
 * that string, and a reader who is told "inputs_unavailable" can see the host does not serve its
 * inputs, where a bare "something went wrong" tells them nothing actionable.
 *
 * A body that does not parse is also `unavailable` rather than a thrown error. It is the host's
 * defect, and an exception here would leave the editor tab blank with no explanation at all.
 */
export async function readInputAnswer(response: Response): Promise<InputAnswer> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: "unavailable", reason: `the host answered ${String(response.status)} with no readable body` };
  }
  const answer = body as { revision?: unknown; text?: unknown; code?: unknown; message?: unknown };
  if (!response.ok) {
    const code = typeof answer.code === "string" ? answer.code : `http_${String(response.status)}`;
    const message = typeof answer.message === "string" ? `: ${answer.message}` : "";
    return { kind: "unavailable", reason: `${code}${message}` };
  }
  if (answer.revision === null || typeof answer.revision === "string") {
    // `null` is the route saying the file does not exist. It stays distinct from `""` here, because
    // the panel forwards the difference as "no revision", which is what makes the first save legal.
    const text = typeof answer.text === "string" ? answer.text : null;
    return { kind: "loaded", text, revision: answer.revision };
  }
  return { kind: "unavailable", reason: "the host answered without a revision" };
}
