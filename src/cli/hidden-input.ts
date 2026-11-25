/**
 * Reading a credential from a terminal without echoing it.
 *
 * `docs/onboarding.md` §Credential: "**Pasting a key** reads without echo. An empty value
 * fails the step; a value is never echoed back, not even truncated."
 *
 * `node:readline` echoes, which is why the interactive run used to answer a paste with
 * "use `--non-interactive`" instead of asking for the key. That answer pushed the one
 * question a new user is most likely to answer onto a flag they have no reason to know,
 * so the read moves here: raw mode suppresses the terminal's own echo, and this module
 * composes the value itself.
 *
 * Raw mode is the whole cost and it is deliberately narrow. It is entered for this read
 * and left before the promise settles, because a terminal left raw would swallow the next
 * prompt's echo and its line editing. Nothing is written for the characters typed; the
 * only output is the newline that ends the line, which the caller's next prompt needs
 * anyway.
 *
 * The two editing keys are handled rather than ignored: a paste that the user corrects
 * has to reach the provider corrected, and Ctrl+C has to end the read — a reader that
 * treated it as another character would leave the run waiting for a line the user has
 * already abandoned.
 */

/** The part of a terminal this read uses. Narrow on purpose: a test supplies two objects. */
export interface HiddenInputTerminal {
  input: {
    /** A stream that is not a terminal has no echo to suppress and no raw mode to enter. */
    isTTY: boolean;
    setRawMode?(mode: boolean): void;
    on(event: "data", listener: (chunk: Buffer) => void): void;
    off(event: "data", listener: (chunk: Buffer) => void): void;
    resume?(): void;
    pause?(): void;
  };
  output: { write(chunk: string): void };
}

/** The user abandoned the read; the caller reports it rather than treating it as an empty value. */
export class HiddenInputCancelled extends Error {
  constructor() {
    super("hidden input cancelled");
    this.name = "HiddenInputCancelled";
  }
}

/**
 * Reads one line with the terminal's echo off.
 *
 * Returns the value as typed, including an empty string: `docs/onboarding.md` §Failure and
 * recovery makes an empty credential fail the step, and a rejection here would report a
 * cancelled run where the user pressed Enter on nothing.
 */
export function readHiddenLine(terminal: HiddenInputTerminal): Promise<string> {
  const { input, output } = terminal;
  return new Promise<string>((resolve, reject) => {
    // A stream that is not a terminal cannot be put in raw mode, and it has no echo to
    // suppress either; the read still works, which is what lets a test drive it and what
    // keeps a redirected stdin from turning a prompt into a crash.
    const setRawMode = input.isTTY ? input.setRawMode?.bind(input) : undefined;
    setRawMode?.(true);

    let value = "";
    // One decoder per read, and stateful: a character split across two chunks is carried
    // to the next chunk rather than turned into replacement characters.
    const decoder = new TextDecoder("utf-8");

    const finish = (outcome: "resolve" | "reject"): void => {
      input.off("data", onData);
      setRawMode?.(false);
      input.pause?.();
      // The newline the terminal would have echoed: the caller's next question is written
      // after this, and without it that question lands on the credential's line.
      output.write("\n");
      if (outcome === "resolve") resolve(value);
      else reject(new HiddenInputCancelled());
    };

    const onData = (chunk: Buffer): void => {
      // Decoded rather than read byte by byte: a multi-byte character can be split
      // across two chunks, and `stream: true` is what carries the partial sequence to the
      // next one instead of turning it into replacement characters.
      for (const character of decoder.decode(chunk, { stream: true })) {
        if (character === "\r" || character === "\n") {
          finish("resolve");
          return;
        }
        if (character === "\u0003") {
          finish("reject");
          return;
        }
        // End of transmission on an empty value is the user saying there is nothing to
        // type, which is a cancellation; anywhere else it ends the line it terminates.
        if (character === "\u0004") {
          finish(value.length === 0 ? "reject" : "resolve");
          return;
        }
        if (character === "\u007f" || character === "\b") {
          // By code point, not by code unit: deleting half a character would store a
          // string the user never typed.
          value = [...value].slice(0, -1).join("");
          continue;
        }
        value += character;
      }
    };

    input.on("data", onData);
    input.resume?.();
  });
}
