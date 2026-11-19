import { expect, it } from "vitest";
import { hitTestTimeline, layoutTimeline, moveTimelineMark, zoomTimelineRange, type TimelineLayoutInput } from "../../../app/link/timeline-layout.js";

it("lays out recorded child marks against the same clock without inventing missing times", () => {
  const start = "2026-01-02T09:00:00Z";
  const middle = "2026-01-02T09:01:00Z";
  const end = "2026-01-02T09:02:00Z";
  const input: TimelineLayoutInput = {
    window: {
      truncated: false,
      lanes: [
        { executionId: "child", parentExecutionId: "main", role: "child", depth: 1, state: "waiting", marks: [
          { markId: "child-message", executionId: "child", kind: "message", at: middle, state: "settled", label: "Message" },
          { markId: "untimed", executionId: "child", kind: "checkpoint", state: "settled", label: "Checkpoint" },
        ] },
        { executionId: "main", role: "main", depth: 0, state: "running", marks: [
          { markId: "main-message", executionId: "main", kind: "message", at: middle, state: "settled", label: "Message" },
        ] },
      ],
    },
    viewport: { from: start, to: end, widthPx: 240, topPx: 0, heightPx: 64, rowHeightPx: 32 },
    laneOrder: "start",
  };

  const frame = layoutTimeline(input);
  expect(frame.rows.map(({ lane, marks }) => [lane.executionId, marks.map(({ mark, position }) => [mark.markId, position])])).toEqual([
    ["main", [["main-message", { kind: "point", x: 120 }]]],
    ["child", [["child-message", { kind: "point", x: 120 }], ["untimed", { kind: "unknown" }]]],
  ]);
  expect(layoutTimeline(input)).toEqual(frame);
  expect(hitTestTimeline(frame, { x: 120, y: 48 })).toEqual({ kind: "mark", executionId: "child", markId: "child-message" });
  expect(hitTestTimeline(frame, { x: 124, y: 48, radius: 5 })).toEqual({ kind: "mark", executionId: "child", markId: "child-message" });
  expect(hitTestTimeline(frame, { x: 0, y: 48 })).toEqual({ kind: "lane", executionId: "child" });
  expect(hitTestTimeline(frame, { x: 120, y: 64 })).toBeNull();
  expect(moveTimelineMark(frame, "main-message", "down")).toBe("child-message");
  expect(moveTimelineMark(frame, "child-message", "right")).toBe("untimed");
  expect(moveTimelineMark(frame, "untimed", "right")).toBeUndefined();
  const scrolled = layoutTimeline({ ...input, viewport: { ...input.viewport, topPx: 32, heightPx: 32 } });
  expect(scrolled.rows.map(({ lane }) => lane.executionId)).toEqual(["child"]);
  expect(scrolled.totalHeightPx).toBe(64);
  const zoomed = zoomTimelineRange({ from: start, to: end }, "minute", middle);
  const zoomedFrame = layoutTimeline({ ...input, viewport: { ...input.viewport, ...zoomed } });
  expect(zoomedFrame.rows[1]?.marks.map(({ position }) => position)).toEqual([
    { kind: "point", x: 120 }, { kind: "unknown" },
  ]);
  expect(Date.parse(zoomed.to) - Date.parse(zoomed.from)).toBe(60_000);
});
