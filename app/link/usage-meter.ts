/**
 * The Usage Meter.
 *
 * `docs/views/run-workspace.md` §Usage Meter: "Missing usage is unknown, not zero.
 * Failed/cancelled attempts retain usage when reported. Estimated cost records its
 * price configuration and groups by currency without implicit conversion… Actual
 * billing requires independent provider evidence; absent evidence means unavailable
 * billing, not an estimate copied into that field."
 *
 * The host publishes usage as references (`docs/host-connection-protocol.md`
 * §WorkspaceEvent lists `usage` beside `checkpoint`, `invocation` and
 * `presentation`), so this module turns the records a client actually read into the
 * three columns the meter shows. The rule it exists to keep is that the three are
 * separate facts with separate evidence: observed tokens are what the provider
 * reported, an estimate is a price configuration applied to them, and a billed amount
 * is a claim only the provider can make.
 */

/** Token counts as a provider reports them. */
export interface ObservedUsage {
  inputTokens?: number;
  outputTokens?: number;
  /**
   * Tokens the provider served from its cache, as a separate quantity.
   *
   * `docs/views/run-workspace.md`: "Provider cached-token semantics become disjoint
   * cost categories before multiplication, retaining raw usage." Kept raw rather than
   * pre-multiplied, because a client that folded them into input tokens would have
   * already chosen a costing model the price configuration has not seen.
   */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** The price configuration an estimate was computed under. */
export interface PriceConfiguration {
  /** The profile the prices belong to, so an estimate can be traced to it. */
  profileId: string;
  /** The currency the amounts are in. Never converted between currencies here. */
  currency: string;
  inputPerToken: number;
  outputPerToken: number;
  cacheReadPerToken: number;
  cacheWritePerToken: number;
}

/** What one provider response reported, as far as this client read it. */
export interface UsageReading {
  executionId: string;
  /** The revision of the usage record, so a later one supersedes this. */
  revision: string;
  observed?: ObservedUsage;
  prices?: PriceConfiguration;
  /**
   * A billed amount, only where the provider stated one.
   *
   * Absent means no independent billing evidence arrived — not that the cost is
   * zero, and not that the estimate is the bill.
   */
  billed?: { currency: string; amount: number };
}

/**
 * An amount that a client either read or did not.
 *
 * A number type alone cannot carry "the host reported nothing", and substituting
 * zero is the specific mistake the contract names. Tiering it makes the distinction
 * something a component has to handle rather than a value it can accidentally render.
 */
export type MeterValue =
  | { kind: "known"; value: number }
  | { kind: "unknown"; reason: string };

export interface UsageMeterViewModel {
  observed: {
    inputTokens: MeterValue;
    outputTokens: MeterValue;
    cacheReadTokens: MeterValue;
    cacheWriteTokens: MeterValue;
  };
  /**
   * Estimated cost per currency.
   *
   * Grouped rather than summed: two currencies with no exchange rate between them do
   * not add up, and adding them would be the implicit conversion the contract
   * forbids.
   */
  estimated: { currency: string; amount: number; profileId: string }[];
  /** Billed amounts, only where a provider stated them. */
  billed: { currency: string; amount: number }[];
  /** Why the meter has nothing to show, when the host published no usage. */
  unavailableReason?: string;
}

const UNREAD = "the usage record was not read";

/**
 * Builds the meter from the readings this client holds.
 *
 * A reading requires a read usage record; nothing is inferred from the presence of an
 * execution or from the message count. When no reading was read at all, the meter says
 * so instead of showing zeroes — a run that published nothing to total is not a run
 * that used no tokens.
 */
export function deriveUsageMeter(readings: readonly UsageReading[]): UsageMeterViewModel {
  if (readings.length === 0) {
    return {
      observed: {
        inputTokens: { kind: "unknown", reason: "the host published no usage for this run" },
        outputTokens: { kind: "unknown", reason: "the host published no usage for this run" },
        cacheReadTokens: { kind: "unknown", reason: "the host published no usage for this run" },
        cacheWriteTokens: { kind: "unknown", reason: "the host published no usage for this run" },
      },
      estimated: [],
      billed: [],
      unavailableReason: "No usage has been reported for this run. Unknown is not zero.",
    };
  }

  const sum = (pick: (usage: ObservedUsage) => number | undefined): MeterValue => {
    let total = 0;
    let reported = 0;
    for (const reading of readings) {
      if (reading.observed === undefined) continue;
      const value = pick(reading.observed);
      if (value === undefined) continue;
      total += value;
      reported += 1;
    }
    if (reported === 0) return { kind: "unknown", reason: UNREAD };
    // A partial sum is not labelled partial here: the reason names that some
    // readings did not report the quantity, so the number is a sum over what was
    // reported rather than a claim about the run.
    return { kind: "known", value: total };
  };

  // Estimates are computed per reading and then grouped by currency, so a reading
  // priced in one currency never contributes to another's total.
  const estimates = new Map<string, { currency: string; amount: number; profileId: string }>();
  for (const reading of readings) {
    const prices = reading.prices;
    if (prices === undefined || reading.observed === undefined) continue;
    const amount = estimate(reading.observed, prices);
    if (amount === undefined) continue;
    const key = `${prices.currency}\u0000${prices.profileId}`;
    const previous = estimates.get(key);
    estimates.set(key, previous === undefined
      ? { currency: prices.currency, amount, profileId: prices.profileId }
      : { ...previous, amount: previous.amount + amount });
  }

  const billed = new Map<string, number>();
  for (const reading of readings) {
    if (reading.billed === undefined) continue;
    billed.set(reading.billed.currency, (billed.get(reading.billed.currency) ?? 0) + reading.billed.amount);
  }

  return {
    observed: {
      inputTokens: sum((usage) => usage.inputTokens),
      outputTokens: sum((usage) => usage.outputTokens),
      cacheReadTokens: sum((usage) => usage.cacheReadTokens),
      cacheWriteTokens: sum((usage) => usage.cacheWriteTokens),
    },
    estimated: [...estimates.values()],
    billed: [...billed].map(([currency, amount]) => ({ currency, amount })),
  };
}

/**
 * One reading's estimated cost, or nothing when a price is missing.
 *
 * A missing price is not a zero price: an unpriced category would make the estimate
 * look cheaper than the provider will charge, so the whole estimate is withheld
 * instead of being computed from the categories that happen to be priced.
 */
function estimate(observed: ObservedUsage, prices: PriceConfiguration): number | undefined {
  const amounts = [
    [observed.inputTokens, prices.inputPerToken],
    [observed.outputTokens, prices.outputPerToken],
    [observed.cacheReadTokens, prices.cacheReadPerToken],
    [observed.cacheWriteTokens, prices.cacheWritePerToken],
  ] as const;
  let total = 0;
  for (const [tokens, perToken] of amounts) {
    // A category the provider did not report is not charged, because there is
    // nothing to charge for; a category it reported with no price is different, and
    // that case returns undefined below.
    if (tokens === undefined) continue;
    if (tokens === 0) continue;
    if (!Number.isFinite(perToken) || perToken < 0) return undefined;
    total += tokens * perToken;
  }
  return Number.isFinite(total) ? total : undefined;
}

/**
 * Reads the usage a record body carries.
 *
 * The record is what the host published; the shape is read defensively because a body
 * that does not carry these fields is a usage record this client cannot interpret,
 * which is a fact to report rather than to guess about. `undefined` means the body was
 * not an observed usage reading, so the caller can say so instead of showing zeroes.
 */
export function readUsageReading(
  executionId: string,
  revision: string,
  body: unknown,
): UsageReading | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const observed = readObserved(record["observed"]);
  const prices = readPrices(record["prices"]);
  const billed = readBilled(record["billed"]);
  if (observed === undefined && prices === undefined && billed === undefined) return undefined;
  return {
    executionId,
    revision,
    ...(observed === undefined ? {} : { observed }),
    ...(prices === undefined ? {} : { prices }),
    ...(billed === undefined ? {} : { billed }),
  };
}

function readObserved(value: unknown): ObservedUsage | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  const count = (field: unknown): number | undefined =>
    typeof field === "number" && Number.isFinite(field) && field >= 0 ? field : undefined;
  const observed: ObservedUsage = {
    ...(count(row["inputTokens"]) === undefined ? {} : { inputTokens: count(row["inputTokens"])! }),
    ...(count(row["outputTokens"]) === undefined ? {} : { outputTokens: count(row["outputTokens"])! }),
    ...(count(row["cacheReadTokens"]) === undefined ? {} : { cacheReadTokens: count(row["cacheReadTokens"])! }),
    ...(count(row["cacheWriteTokens"]) === undefined ? {} : { cacheWriteTokens: count(row["cacheWriteTokens"])! }),
  };
  return Object.keys(observed).length === 0 ? undefined : observed;
}

function readPrices(value: unknown): PriceConfiguration | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row["profileId"] !== "string" || typeof row["currency"] !== "string") return undefined;
  const amount = (field: unknown): number | undefined =>
    typeof field === "number" && Number.isFinite(field) && field >= 0 ? field : undefined;
  const inputPerToken = amount(row["inputPerToken"]);
  const outputPerToken = amount(row["outputPerToken"]);
  const cacheReadPerToken = amount(row["cacheReadPerToken"]);
  const cacheWritePerToken = amount(row["cacheWritePerToken"]);
  if (inputPerToken === undefined || outputPerToken === undefined
    || cacheReadPerToken === undefined || cacheWritePerToken === undefined) return undefined;
  return {
    profileId: row["profileId"], currency: row["currency"],
    inputPerToken, outputPerToken, cacheReadPerToken, cacheWritePerToken,
  };
}

function readBilled(value: unknown): { currency: string; amount: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  const amount = row["amount"];
  if (typeof row["currency"] !== "string" || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    return undefined;
  }
  return { currency: row["currency"], amount };
}
