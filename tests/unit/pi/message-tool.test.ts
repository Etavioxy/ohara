import { describe, expect, it } from "vitest";
import { messageTool } from "../../../src/pi/message-tool.js";
import { Messaging } from "../../../src/rlm/messaging.js";
import type { ApplicationToolContext } from "../../../src/pi/application-tools.js";
import { testInbox } from "../../support/test-inbox.js";

/**
 * `docs/rlm-runtime.md` §Agent Messaging: "A message contains `messageId`,
 * sender, recipient, source-material references and content. The host
 * authenticates both endpoints and verifies content provenance against recipient
 * access." "Rejected delivery exposes no restricted source content in its error."
 */

const context: ApplicationToolContext = {
  toolCallId: "call-1",
  signal: undefined,
  scope: { executionId: "execution-1", generation: "1" },
};

function messaging(options: {
  live?: string[];
  readable?: string[];
  unknown?: string[];
} = {}): Messaging {
  const live = new Set(options.live ?? ["execution-1", "execution-2"]);
  const readable = new Set(options.readable ?? ["ohara://material/notes?revision=1"]);
  const unknown = new Set(options.unknown ?? []);
  return new Messaging({
    authenticateSender: (senderId) => live.has(senderId),
    authorizeRecipient: (recipientId) => live.has(recipientId),
    authorizeSource: (_recipientId, sourceRef) => (unknown.has(sourceRef) ? undefined : readable.has(sourceRef)),
    inbox: testInbox(),
  });
}

describe("messageTool", () => {
  it("takes the sender from the session, not from the tool's arguments", async () => {
    const accepted: string[] = [];
    const host = messaging();
    const send = host.send.bind(host);
    host.send = (request) => {
      accepted.push(request.senderId);
      return send(request);
    };
    const tool = messageTool({ messaging: host });

    await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the route is guarded",
      sourceRefs: ["ohara://material/notes?revision=1"],
      // A model that could name its own sender could speak as another
      // execution, so this value is ignored.
      senderId: "execution-2",
    } as never);

    expect(accepted).toEqual(["execution-1"]);
  });

  it("accepts a message whose provenance the recipient can read", async () => {
    const tool = messageTool({ messaging: messaging() });

    const result = await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the route is guarded",
      sourceRefs: ["ohara://material/notes?revision=1"],
    } as never);

    expect(result.isError).toBeUndefined();
    expect(result.details).toMatchObject({ state: "accepted" });
  });

  it("refuses a message with no stated provenance", async () => {
    const tool = messageTool({ messaging: messaging() });

    const result = await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the route is guarded",
    } as never);

    // An omitted source list is not a statement that the content derives from
    // nothing; treating it as one would let every per-source check be skipped.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("unknown provenance");
  });

  it("accepts a message that states it derives from no retained material", async () => {
    const tool = messageTool({ messaging: messaging() });

    const result = await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "starting the second pass",
      derivesFromNothing: true,
    } as never);

    expect(result.isError).toBeUndefined();
  });

  it("refuses a source the recipient cannot read without naming it", async () => {
    const tool = messageTool({ messaging: messaging({ readable: [] }) });

    const result = await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the restricted figure is 42",
      sourceRefs: ["ohara://material/restricted?revision=1"],
    } as never);

    expect(result.isError).toBe(true);
    // The refusal names the rule, never the restricted source or its content.
    expect(result.content).not.toContain("restricted");
    expect(result.content).not.toContain("42");
  });

  it("refuses a message whose provenance the host cannot resolve", async () => {
    const tool = messageTool({
      messaging: messaging({ unknown: ["ohara://material/missing?revision=1"] }),
    });

    const result = await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the route is guarded",
      sourceRefs: ["ohara://material/missing?revision=1"],
    } as never);

    // Unknown provenance is rejected rather than treated as public.
    expect(result.isError).toBe(true);
    expect(result.content).toContain("unknown provenance");
  });

  it("refuses a repeated messageId", async () => {
    const tool = messageTool({ messaging: messaging() });
    const message = {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the route is guarded",
      sourceRefs: ["ohara://material/notes?revision=1"],
    };

    await tool.execute(context, message as never);
    const second = await tool.execute(context, message as never);

    expect(second.isError).toBe(true);
    expect(second.content).toContain("already accepted");
  });

  it("forwards no field the tool does not declare", async () => {
    const host = messaging();
    const tool = messageTool({ messaging: host });

    const result = await tool.execute(context, {
      messageId: "message-1",
      recipientId: "execution-2",
      content: "the child's answer",
      derivesFromNothing: true,
      // `docs/rlm-runtime.md` §Agent Messaging: "Messages cannot resolve an
      // invocation result slot or merge a Fork." The tool rebuilds the request
      // from its declared fields, so a model cannot smuggle either one through
      // an undeclared argument.
      resolvesInvocation: "invocation-1",
      mergesFork: "fork-1",
    } as never);

    expect(result.isError).toBeUndefined();
    const accepted = host.pending("execution-2")[0] as Record<string, unknown> | undefined;
    expect(accepted).toBeDefined();
    expect(accepted).not.toHaveProperty("resolvesInvocation");
    expect(accepted).not.toHaveProperty("mergesFork");
  });
});
