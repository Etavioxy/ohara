export type ProbeCalendarMetric = "published" | "read" | "adopted";

export function currentProbeMonth(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", { calendar: "gregory", year: "numeric", month: "2-digit", timeZone }).formatToParts(at);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

export function shiftProbeMonth(month: string, delta: -1 | 1): string {
  const instant = new Date(`${month}-01T00:00:00Z`);
  instant.setUTCMonth(instant.getUTCMonth() + delta);
  return instant.toISOString().slice(0, 7);
}

/** Calendar days are labels in a reader's time zone, not event timestamps. */
export function probeMonthCells(month: string): (string | undefined)[] {
  const date = new Date(`${month}-01T00:00:00Z`);
  const leadingDays = (date.getUTCDay() + 6) % 7;
  const cells: (string | undefined)[] = Array.from({ length: leadingDays });
  const monthIndex = date.getUTCMonth();
  while (date.getUTCMonth() === monthIndex) {
    cells.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return cells;
}
