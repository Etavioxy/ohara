import { describe, expect, it } from "vitest";
import { hostLaunchOf, startHost, type HostChild, type HostProcess } from "../../../desktop/src/host-start.js";

/**
 * Starting the host the shell owns.
 *
 * `docs/desktop-app.md` §Host discovery and ownership: "A host started by this application is `owned`; a
 * host discovered already running is `attached`." The word is a claim about *this* call, and it is the answer
 * that turns on the stop action, so two facts have to hold before it is given.
 *
 * The record has to name the pid of the process this call launched — a record that was already there belongs
 * to another client's host, and adopting it would report it as owned while skipping the hello, identity and
 * protocol checks that attaching requires. And the host answering at that origin has to report the
 * `instanceId` the record names: `docs/storage.md` §Runtime directory says a killed host leaves its record
 * behind and that the publication "answers only whether a host exists on this machine and where it is, not
 * which host it is; identity comes from an authenticated handshake". A pid can be inherited, so pid equality
 * alone would adopt a stale record.
 *
 * Two things are checked separately. What a launch means is a value (`hostLaunchOf`), so the command, its
 * arguments and the environment are asserted with no substitute at all. What startHost decides with a
 * process is then checked through one substitute — a scripted host process — whose two operations are
 * `launch` and `awaitPublication`.
 */
function processFor(
  pid: number | undefined,
  published: { origin: string; instanceId: string; pid?: number } | undefined,
  // `null` is "the origin answers nothing", which is not the same as leaving the argument out: a default
  // parameter would swallow an explicit `undefined` and answer with the record's own instance.
  answering: string | null = published?.instanceId ?? null,
) {
  const launched: { command: string; args: readonly string[]; environment: Record<string, string | undefined> }[] = [];
  const identified: string[] = [];
  const child: HostChild & { killed: boolean } = {
    ...(pid === undefined ? {} : { pid }),
    killed: false,
    on: () => undefined,
    kill() {
      child.killed = true;
    },
  };
  const host: HostProcess & { launched: typeof launched; child: typeof child } = {
    launched,
    child,
    launch(launch) {
      launched.push(launch);
      return child;
    },
    awaitPublication: async () => published,
  };
  // The handshake is a separate boundary from the process: discovery performs the same one at a host it did
  // not start, so this is the same seam, not a second way of faking the launch.
  const identify = async (origin: string): Promise<string | undefined> => {
    identified.push(origin);
    return answering ?? undefined;
  };
  return { host, identify, identified };
}

describe("what launching a host means", () => {
  it("is the bundled binary, the serve subcommand, and the shell's data root", () => {
    // No process: the launch is a value, so the three facts that make it the right host are asserted directly.
    const launch = hostLaunchOf({ binaryPath: "/bundle/Resources/ohara/ohara", dataRoot: "/data/ohara" });

    expect(launch.command).toBe("/bundle/Resources/ohara/ohara");
    expect(launch.args).toEqual(["serve"]);
    // The environment, not a flag: `OHARA_DATA_ROOT` is the executable's own configuration input, so the host
    // this shell starts publishes into the runtime directory the shell's discovery reads.
    expect(launch.environment["OHARA_DATA_ROOT"]).toBe("/data/ohara");
  });
});

describe("starting a host", () => {
  it("answers the host that published and then confirmed its identity", async () => {
    const { host, identify, identified } = processFor(4242, { origin: "http://127.0.0.1:4520", instanceId: "i-1", pid: 4242 });

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toEqual({ origin: "http://127.0.0.1:4520", instanceId: "i-1" });
    expect(host.launched).toHaveLength(1);
    expect(host.child.killed).toBe(false);
    // The handshake is at the published origin: that is the only place a host can be asked.
    expect(identified).toEqual(["http://127.0.0.1:4520"]);
  });

  it("refuses a publication that belongs to another host", async () => {
    // Another client's host holds this data root's lease. Discovery refused it a moment earlier for a reason;
    // adopting it here would call it owned and skip those checks.
    const { host, identify, identified } = processFor(77, { origin: "http://127.0.0.1:4540", instanceId: "i-other", pid: 9999 });

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toBeUndefined();
    // The process it did launch is this application's, so a start it cannot use is stopped rather than left.
    expect(host.child.killed).toBe(true);
    // A record for someone else's host is not even asked who it is.
    expect(identified).toEqual([]);
  });

  it("refuses a publication that names no process", async () => {
    // A record a host writes always carries its pid. One without it is unattributed, and an unattributed
    // record cannot establish `owned`.
    const { host, identify, identified } = processFor(77, { origin: "http://127.0.0.1:4541", instanceId: "i-unknown" });

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toBeUndefined();
  });

  it("refuses a record whose origin answers nothing", async () => {
    // The stale case from §Runtime directory: a killed host left its record behind. The pid matches because
    // the new child inherited the number, so the record looks live — only the handshake shows nothing is
    // there, which is why the publication is not identity.
    const { host, identify, identified } = processFor(77, { origin: "http://127.0.0.1:4550", instanceId: "i-gone", pid: 77 }, null);

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toBeUndefined();
    expect(host.child.killed).toBe(true);
  });

  it("refuses an origin whose host reports a different instance", async () => {
    // PID reuse pointing at a host that is real but is not the one the record describes. Reporting the record
    // as owned would name a host this application cannot vouch for.
    const { host, identify, identified } = processFor(77, { origin: "http://127.0.0.1:4551", instanceId: "i-recorded", pid: 77 }, "i-listening");

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toBeUndefined();
    expect(host.child.killed).toBe(true);
  });

  it("refuses when the launched process has no pid to attribute a publication to", async () => {
    // A pid is the only thing that ties a record to a process. Without it the start cannot answer `owned`
    // even if a record appears, and the child is stopped because nothing can reach it.
    const { host, identify, identified } = processFor(undefined, { origin: "http://127.0.0.1:4542", instanceId: "i-blind", pid: 1234 });

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toBeUndefined();
    expect(host.child.killed).toBe(true);
  });

  it("reports nothing when the publication never appears, and stops the child", async () => {
    const { host, identify, identified } = processFor(77, undefined);

    const started = await startHost({ binaryPath: "/bundle/ohara", dataRoot: "/data/ohara", process: host, identify });

    expect(started).toBeUndefined();
    expect(host.child.killed).toBe(true);
  });

  it("reports nothing when the binary is missing", async () => {
    // The failure Electron actually has: a bundle built without the host binary. It is a failed start, not an
    // exception that takes the window down with it.
    const host: HostProcess = {
      launch() {
        throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
      },
      awaitPublication: async () => undefined,
    };

    const started = await startHost({
      binaryPath: "/bundle/ohara",
      dataRoot: "/data/ohara",
      process: host,
      identify: async () => undefined,
    });

    expect(started).toBeUndefined();
  });
});
