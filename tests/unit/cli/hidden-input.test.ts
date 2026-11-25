import { describe, expect, it } from "vitest";
import { readHiddenLine } from "../../../src/cli/hidden-input.js";

/**
 * A terminal whose input the test drives and whose raw-mode changes are recorded.
 *
 * The seam is the two streams rather than a pty: the rule under test is "nothing typed
 * reaches the terminal", and a pty would prove it by watching the same bytes the fake
 * output already collects.
 */
function terminal(): {
  input: Parameters<typeof readHiddenLine>[0]["input"];
  output: { written: string; write(chunk: string): void };
  rawModes: boolean[];
  send(text: string): void;
  listening(): number;
} {
  const listeners: ((chunk: Buffer) => void)[] = [];
  const rawModes: boolean[] = [];
  const input = {
    isTTY: true,
    setRawMode(mode: boolean): void {
      rawModes.push(mode);
    },
    on(_event: "data", listener: (chunk: Buffer) => void): void {
      listeners.push(listener);
    },
    off(_event: "data", listener: (chunk: Buffer) => void): void {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    resume(): void {},
    pause(): void {},
  };
  const output = {
    written: "",
    write(chunk: string): void {
      output.written += chunk;
    },
  };
  return {
    input: input as unknown as Parameters<typeof readHiddenLine>[0]["input"],
    output,
    rawModes,
    send(text: string): void {
      for (const listener of [...listeners]) listener(Buffer.from(text, "utf8"));
    },
    listening: () => listeners.length,
  };
}

/** Lets the read attach its listener before the test types into it. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * `docs/onboarding.md` §Credential: "**Pasting a key** reads without echo. An empty value
 * fails the step; a value is never echoed back, not even truncated."
 *
 * The rule is one sentence and it has a wrong half worth testing per character: a read
 * that echoed the value would satisfy "returns the key" and violate the sentence.
 */
describe("reading a credential without echo", () => {
  it("returns the value without writing it to the terminal", async () => {
    const tty = terminal();
    const pending = readHiddenLine({ input: tty.input, output: tty.output });
    await settled();
    tty.send("sk-secret-value\r");

    expect(await pending).toBe("sk-secret-value");
    // "a value is never echoed back, not even truncated": neither the whole value nor a
    // prefix of it may appear, so the assertion is on the exact string and on every
    // non-empty prefix of it.
    for (let length = 1; length <= "sk-secret-value".length; length += 1) {
      expect(tty.output.written).not.toContain("sk-secret-value".slice(0, length));
    }
  });

  it("returns an empty string for an empty line, so the step can fail on it", async () => {
    const tty = terminal();
    const pending = readHiddenLine({ input: tty.input, output: tty.output });
    await settled();
    tty.send("\r");

    // Not a rejection: `docs/onboarding.md` §Failure and recovery makes the empty value
    // fail the credential step, which needs a value to judge rather than an exception.
    expect(await pending).toBe("");
  });

  it("drops the last character when the terminal sends a backspace", async () => {
    const tty = terminal();
    const pending = readHiddenLine({ input: tty.input, output: tty.output });
    await settled();
    tty.send("sk-abX\u007f\r");

    // A deleted character must not survive in the value: the reader corrects a typo, and
    // the credential goes to the provider as it was typed last.
    expect(await pending).toBe("sk-ab");
  });

  it("rejects when the user interrupts, rather than waiting for a line that will not come", async () => {
    const tty = terminal();
    const pending = readHiddenLine({ input: tty.input, output: tty.output });
    await settled();
    tty.send("\u0003");

    await expect(pending).rejects.toThrow(/cancel/i);
  });

  it("restores line mode before it resolves, so the next question echoes normally", async () => {
    const tty = terminal();
    const pending = readHiddenLine({ input: tty.input, output: tty.output });
    await settled();
    tty.send("sk-secret-value\r");
    await pending;

    // Raw mode is the price of hiding the value, and it belongs to this read only: a
    // terminal left raw would swallow the next prompt's echo and its line editing.
    expect(tty.rawModes).toEqual([true, false]);
    expect(tty.listening()).toBe(0);
  });
});
