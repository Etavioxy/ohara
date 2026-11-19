export type TimelineMarkKind = "message" | "tool_call" | "tool_result" | "probe_published" | "checkpoint"
  | "invocation_start" | "invocation_end" | "control";
export type TimelineMarkState = "pending" | "running" | "waiting" | "limited" | "settled" | "failed" | "cancelled";

export interface TimelineMark {
  markId: string;
  executionId: string;
  kind: TimelineMarkKind;
  at?: string;
  interval?: { start?: string; end?: string };
  state: TimelineMarkState;
  label: string;
  recordRef?: string;
}

export interface TimelineLane {
  executionId: string;
  role: "main" | "child" | "fork";
  parentExecutionId?: string;
  depth: number;
  state: TimelineMarkState;
  startAt?: string;
  endAt?: string;
  marks: TimelineMark[];
}

export interface TimelineWindow {
  lanes: TimelineLane[];
  truncated: boolean;
  continuation?: string;
}

export interface TimelineLayoutInput {
  window: TimelineWindow;
  viewport: { from?: string; to?: string; widthPx: number; topPx: number; heightPx: number; rowHeightPx: number };
  laneOrder: "start" | "depth";
}

type MarkPosition = { kind: "point"; x: number } | { kind: "unknown" }
  | { kind: "interval"; left: number; right: number; openStart: boolean; openEnd: boolean };

export interface TimelineLayoutResult {
  rows: { lane: Omit<TimelineLane, "marks">; topPx: number; marks: { mark: TimelineMark; position: MarkPosition }[] }[];
  totalHeightPx: number;
  viewport: Pick<TimelineLayoutInput["viewport"], "widthPx" | "topPx" | "heightPx" | "rowHeightPx">;
  truncated: boolean;
  continuation?: string;
}

export type TimelineHit = { kind: "lane"; executionId: string }
  | { kind: "mark"; executionId: string; markId: string };

/** Resolves a point in timeline coordinates against the materialized rows. */
export function hitTestTimeline(frame: TimelineLayoutResult, { x, y, radius = 0 }: { x: number; y: number; radius?: number }): TimelineHit | null {
  const { widthPx, topPx, heightPx, rowHeightPx } = frame.viewport;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > widthPx || y < topPx || y >= topPx + heightPx) return null;
  const row = frame.rows.find((candidate) => y >= candidate.topPx && y < candidate.topPx + rowHeightPx);
  if (row === undefined) return null;
  const executionId = row.lane.executionId;
  let nearestPoint: (typeof row.marks)[number] | undefined;
  let nearestDistance = Infinity;
  for (const candidate of row.marks) {
    if (candidate.position.kind !== "point") continue;
    const distance = Math.abs(candidate.position.x - x);
    if (distance <= radius && distance < nearestDistance) {
      nearestPoint = candidate;
      nearestDistance = distance;
    }
  }
  const hit = nearestPoint ?? row.marks.find(({ position }) => position.kind === "interval" && x >= position.left && x <= position.right);
  return hit === undefined ? { kind: "lane", executionId } : { kind: "mark", executionId, markId: hit.mark.markId };
}

export function moveTimelineMark(
  frame: TimelineLayoutResult, markId: string, direction: "left" | "right" | "up" | "down",
): string | undefined {
  const laneIndex = frame.rows.findIndex((row) => row.marks.some(({ mark }) => mark.markId === markId));
  const lane = frame.rows[laneIndex];
  if (lane === undefined) return undefined;
  const markIndex = lane.marks.findIndex(({ mark }) => mark.markId === markId);
  if (direction === "left" || direction === "right") {
    return lane.marks[markIndex + (direction === "left" ? -1 : 1)]?.mark.markId;
  }
  const step = direction === "up" ? -1 : 1;
  for (let index = laneIndex + step; index >= 0 && index < frame.rows.length; index += step) {
    const destination = frame.rows[index]?.marks;
    if (destination?.length) return destination[Math.min(markIndex, destination.length - 1)]?.mark.markId;
  }
  return undefined;
}

function instant(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}

export interface TimelineRange { from: string; to: string }
export type TimelineZoom = "day" | "hour" | "minute";
const ZOOM_SPANS: Record<TimelineZoom, number> = { day: 86_400_000, hour: 3_600_000, minute: 60_000 };

export function recordedTimelineRange(window: TimelineWindow): TimelineRange | undefined {
  let first = Infinity;
  let last = -Infinity;
  const include = (timestamp: string | undefined) => {
    const value = instant(timestamp);
    if (value === undefined) return;
    first = Math.min(first, value);
    last = Math.max(last, value);
  };
  for (const lane of window.lanes) {
    include(lane.startAt);
    include(lane.endAt);
    for (const mark of lane.marks) {
      include(mark.at);
      include(mark.interval?.start);
      include(mark.interval?.end);
    }
  }
  return first === Infinity ? undefined : { from: new Date(first).toISOString(), to: new Date(last).toISOString() };
}

export function zoomTimelineRange(range: TimelineRange, unit: TimelineZoom, selectedAt?: string): TimelineRange {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const selected = instant(selectedAt);
  const anchor = selected !== undefined && selected >= from && selected <= to ? selected : from + (to - from) / 2;
  const fraction = from === to ? 0.5 : (anchor - from) / (to - from);
  const span = ZOOM_SPANS[unit];
  const limit = 8.64e15;
  const left = Math.max(-limit, Math.min(limit - span, Math.round(anchor - span * fraction)));
  return { from: new Date(left).toISOString(), to: new Date(left + span).toISOString() };
}

function compareTime(left: string | undefined, right: string | undefined): number {
  const a = instant(left) ?? Infinity;
  const b = instant(right) ?? Infinity;
  return a === b ? 0 : a < b ? -1 : 1;
}

function orderedLanes(lanes: TimelineLane[], order: TimelineLayoutInput["laneOrder"]): TimelineLane[] {
  const ids = new Set(lanes.map((lane) => lane.executionId));
  const roots: TimelineLane[] = [];
  const children = new Map<string, TimelineLane[]>();
  for (const lane of lanes) {
    const parent = lane.parentExecutionId;
    if (parent === undefined || !ids.has(parent)) roots.push(lane);
    else {
      const siblings = children.get(parent) ?? [];
      siblings.push(lane);
      children.set(parent, siblings);
    }
  }
  const compare = (a: TimelineLane, b: TimelineLane): number =>
    (order === "depth" ? a.depth - b.depth : 0) || compareTime(a.startAt, b.startAt)
      || a.executionId.localeCompare(b.executionId);
  const visited = new Set<string>();
  const ordered: TimelineLane[] = [];
  const visit = (group: TimelineLane[]): void => {
    const stack = [...group].sort(compare).reverse();
    while (stack.length > 0) {
      const lane = stack.pop()!;
      if (visited.has(lane.executionId)) continue;
      visited.add(lane.executionId);
      ordered.push(lane);
      stack.push(...[...(children.get(lane.executionId) ?? [])].sort(compare).reverse());
    }
  };
  visit(roots);
  visit(lanes);
  return ordered;
}

/** Maps recorded positions to one viewport, without assigning a clock to unknown marks. */
export function layoutTimeline({ window, viewport, laneOrder }: TimelineLayoutInput): TimelineLayoutResult {
  const { rowHeightPx, widthPx, topPx, heightPx } = viewport;
  const from = instant(viewport.from);
  const to = instant(viewport.to);
  const hasTimeRange = from !== undefined && to !== undefined;
  if ((viewport.from !== undefined || viewport.to !== undefined) && (!hasTimeRange || from > to)
    || !Number.isFinite(widthPx) || widthPx <= 0
    || !Number.isFinite(rowHeightPx) || rowHeightPx <= 0 || !Number.isFinite(topPx) || topPx < 0
    || !Number.isFinite(heightPx) || heightPx < 0) throw new RangeError("invalid_timeline_viewport");
  const lanes = orderedLanes(window.lanes, laneOrder);
  const first = Math.floor(topPx / rowHeightPx);
  const end = heightPx === 0 ? first : Math.ceil((topPx + heightPx) / rowHeightPx);
  const xAt = (at: number): number => !hasTimeRange || from === to ? widthPx / 2 : (at - from) / (to - from) * widthPx;
  const positionOf = (mark: TimelineMark): MarkPosition | undefined => {
    if (!hasTimeRange) return { kind: "unknown" };
    const start = instant(mark.interval?.start);
    const end = instant(mark.interval?.end);
    if (start !== undefined || end !== undefined) {
      if ((start !== undefined && start > to) || (end !== undefined && end < from)
        || (start !== undefined && end !== undefined && start > end)) return undefined;
      return { kind: "interval", left: xAt(Math.max(from, start ?? from)), right: xAt(Math.min(to, end ?? to)),
        openStart: start === undefined, openEnd: end === undefined };
    }
    const at = instant(mark.at);
    if (at === undefined) return { kind: "unknown" };
    return at >= from && at <= to ? { kind: "point", x: xAt(at) } : undefined;
  };
  return {
    rows: lanes.slice(first, end).map(({ marks, ...lane }, index) => ({
      lane, topPx: (first + index) * rowHeightPx,
      marks: [...marks].sort((a, b) => compareTime(a.interval?.start ?? a.at ?? a.interval?.end, b.interval?.start ?? b.at ?? b.interval?.end)
        || a.markId.localeCompare(b.markId)).flatMap((mark) => {
        const position = positionOf(mark);
        return position === undefined ? [] : [{ mark, position }];
      }),
    })),
    totalHeightPx: lanes.length * rowHeightPx,
    viewport: { widthPx, topPx, heightPx, rowHeightPx },
    truncated: window.truncated,
    ...(window.continuation === undefined ? {} : { continuation: window.continuation }),
  };
}
