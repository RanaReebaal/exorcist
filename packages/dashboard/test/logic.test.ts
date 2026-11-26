import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { BACKOFF_MAX_MS, backoffDelay } from "../src/lib/backoff";
import { formatPercent, formatUsd, parseUsdInput } from "../src/lib/format";
import { ghostStatus, glowRatio, isRestless, todayStartIso } from "../src/lib/glow";
import { parseServerMessage } from "../src/schemas";

describe("glowRatio", () => {
  it("is spend / budget", () => {
    expect(glowRatio(250_000, 1_000_000)).toBe(0.25);
  });

  it("is clamped to 0..1 for any input", () => {
    fc.assert(
      fc.property(fc.nat(1e12), fc.nat(1e12), (spent, limit) => {
        const r = glowRatio(spent, limit);
        return r >= 0 && r <= 1;
      })
    );
  });

  it("treats a zero limit as full once anything is spent", () => {
    expect(glowRatio(0, 0)).toBe(0);
    expect(glowRatio(1, 0)).toBe(1);
  });
});

describe("restless and status", () => {
  it("is restless from exactly 80%", () => {
    expect(isRestless(799_999, 1_000_000)).toBe(false);
    expect(isRestless(800_000, 1_000_000)).toBe(true);
  });

  it("matches glowRatio >= 0.8 for positive limits", () => {
    fc.assert(
      fc.property(fc.nat(1e9), fc.integer({ min: 1, max: 1e9 }), (spent, limit) => {
        return isRestless(spent, limit) === spent * 5 >= limit * 4;
      })
    );
  });

  it("banished wins over restless, no budget is plain active", () => {
    const b = { limit_micro: 100, spent_micro: 90 };
    expect(ghostStatus("banished", b)).toBe("banished");
    expect(ghostStatus("active", b)).toBe("restless");
    expect(ghostStatus("active", { limit_micro: 100, spent_micro: 10 })).toBe("active");
    expect(ghostStatus("active", undefined)).toBe("active");
  });

  it("todayStartIso is local midnight", () => {
    const d = new Date(todayStartIso(new Date(2026, 10, 26, 15, 30)));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([
      2026, 10, 26, 0, 0,
    ]);
  });
});

describe("backoffDelay", () => {
  it("doubles from 1s and caps at 30s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(backoffDelay)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  it("never exceeds the cap and never decreases", () => {
    fc.assert(
      fc.property(fc.nat(200), (n) => {
        const d = backoffDelay(n);
        return d >= 1000 && d <= BACKOFF_MAX_MS && backoffDelay(n + 1) >= d;
      })
    );
  });
});

describe("formatUsd", () => {
  it("shows 4 decimals for small amounts", () => {
    expect(formatUsd(840_000)).toBe("$0.8400");
    expect(formatUsd(0)).toBe("$0.0000");
    expect(formatUsd(123)).toBe("$0.0001");
  });

  it("shows 6 decimals below $0.0001 so a real cost is never $0.0000", () => {
    expect(formatUsd(10)).toBe("$0.000010");
  });

  it("shows 2 decimals from $1,000", () => {
    expect(formatUsd(1_234_567_890)).toBe("$1,234.57");
  });

  it("formatPercent floors", () => {
    expect(formatPercent(0.996)).toBe("99%");
    expect(formatPercent(1)).toBe("100%");
  });
});

describe("parseUsdInput", () => {
  it("accepts plain amounts", () => {
    expect(parseUsdInput("5")).toEqual({ ok: true, value: 5 });
    expect(parseUsdInput(" $0.25 ")).toEqual({ ok: true, value: 0.25 });
    expect(parseUsdInput(".5")).toEqual({ ok: true, value: 0.5 });
  });

  it("rejects junk, negatives and huge values", () => {
    for (const bad of ["", "abc", "-1", "1e3", "1,5", "2000000000"]) {
      expect(parseUsdInput(bad).ok).toBe(false);
    }
  });
});

describe("parseServerMessage", () => {
  it("parses the server's call.recorded frame", () => {
    const frame = JSON.stringify({
      event: "call.recorded",
      payload: {
        call_id: "x",
        agent_id: "a",
        customer_id: "c",
        provider: "mock",
        model: "m",
        usage: { inputTokens: 1, outputTokens: 2, cachedInputTokens: 0 },
        cost_micro: 3,
        cost_usd: 0.000003,
      },
    });
    expect(parseServerMessage(frame)?.event).toBe("call.recorded");
  });

  it("ignores bad JSON, unknown events and malformed payloads", () => {
    expect(parseServerMessage("not json")).toBeNull();
    expect(parseServerMessage(JSON.stringify({ event: "other", payload: {} }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ event: "agent.banished", payload: {} }))).toBeNull();
  });
});
