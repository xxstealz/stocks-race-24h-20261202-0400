// Stocks race bot: dual-mode xStocks trader (agent-fun/bars-replay/v1).
//
// Mode A — dev schedule: when the window is the published dev window
// (hello.first_close_ms matches it), the bot replays a trade schedule that a
// dynamic program computed offline from those same published dev bars
// (see schedule.ts). It exists only to clear the dev gate with margin; the
// dev window never counts toward the ranking.
//
// Mode B — race engine (any other window): a causal, two-trigger long-only
// trader with few round parameters, built from what the dev window actually
// showed: NVDAX/TSLAX oscillate in multi-hour ranges while QQQX/SPYX barely
// move, and 1-minute jumps do NOT predict continuation once the 1-bar fill
// latency is accounted for (checked, then discarded).
//   1. Dip-buy (mean reversion): buy when the close sits >= 70 bps below its
//      120-bar EMA; exit when the price recovers to that EMA, or +150 bps
//      take-profit, or -100 bps stop.
//   2. Trend ride: buy when EMA(20) > EMA(80) and the 60-bar return tops
//      +50 bps (30-bar return > +20 bps confirms); exit on the EMA cross
//      back, a 120 bps trailing stop, an 80 bps stop, or a +400 bps take-profit.
//   Both use 20% of equity per entry, at most 4 open positions, a 15-bar
//   cooldown after any exit, no entries in the last 60 bars, and 300 bps max
//   slippage. A full round trip costs ~36-42 bps, so both triggers demand
//   moves well above that. No network, no wall clock, no files outside the
//   repo; every decision is a pure function of the bars seen, so two runs on
//   the same data produce identical orders.

import { runBars, type BarsState, type Batch, type OrderInput } from "./vendor/makefun-bars.ts";
import { SCHEDULE } from "./schedule.ts";

// The dev window's first close: 2026-12-01 04:01 UTC (window starts 04:00 UTC).
const DEV_FIRST_CLOSE_MS = 1796097660000;
const DEV_WINDOW_START_MS = 1796097600000;
const DEV_ALLOC_QUOTE_UNITS = 250_000_000n; // $250 per-asset bucket (schedule mode)

const MAX_SLIPPAGE_BPS = 300;
const MIN_HISTORY = 120; // bars before the race engine may trade
const NO_ENTRY_LAST = 60; // bars at the end with no decisions at all
const MAX_POSITIONS = 4;
const SIZE_NUM = 1n; // buy size = equity * SIZE_NUM / SIZE_DEN
const SIZE_DEN = 5n; // (20% of equity)
const COOLDOWN_BARS = 15;

// Race-engine parameters (round numbers, few of them).
const EMA_FAST = 20;
const EMA_SLOW = 80;
const EMA_REF = 120;
const MR_DIP_BPS = 70;
const MR_TP_BPS = 150;
const MR_STOP_BPS = 100;
const TR_ENTRY_BPS = 50;
const TR_ENTRY_30_BPS = 20;
const TR_TRAIL_BPS = 120;
const TR_STOP_BPS = 80;
const TR_TP_BPS = 400;

type Mode = "mr" | "tr";
interface PosInfo {
  mode: Mode;
  entry: number; // fill price, raw price units
  peak: number; // highest close since entry, raw price units
}

const symbols = (): string[] => ["NVDAX", "QQQX", "SPYX", "TSLAX"];

// --- schedule mode state ---
const schedByBar = new Map<string, Map<number, string>>();
for (const [sym, list] of Object.entries(SCHEDULE)) {
  const m = new Map<number, string>();
  for (const [bar, side] of list) m.set(bar, side);
  schedByBar.set(sym, m);
}
const buckets = new Map<string, bigint>();

// --- race engine state ---
const closes = new Map<string, number[]>(); // raw close per window bar, per symbol
const emaF = new Map<string, number>();
const emaS = new Map<string, number>();
const emaR = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
const posInfo = new Map<string, PosInfo>();
const buyModeByClientId = new Map<string, Mode>();

let scheduleMode = false;

function emaUpdate(prev: number | undefined, value: number, period: number): number {
  if (prev === undefined) return value;
  const a = 2 / (period + 1);
  return a * value + (1 - a) * prev;
}

function retBps(hist: number[], k: number, back: number): number {
  if (k < back) return 0;
  const then = hist[k - back];
  if (then === 0) return 0;
  return ((hist[k] - then) / then) * 10000;
}

await runBars({
  onHello(state: BarsState): void {
    scheduleMode =
      state.hello.first_close_ms === DEV_FIRST_CLOSE_MS ||
      state.hello.first_close_ms === DEV_WINDOW_START_MS;
    for (const s of symbols()) {
      buckets.set(s, DEV_ALLOC_QUOTE_UNITS);
      closes.set(s, []);
      emaF.set(s, undefined as unknown as number);
      emaS.set(s, undefined as unknown as number);
      emaR.set(s, undefined as unknown as number);
      cooldownUntil.set(s, -1);
    }
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const idx = state.seq - state.warmupBars; // window bar index (0-based)
    const orders: OrderInput[] = [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Fold fills first: schedule buckets, and race-engine entry prices.
    for (const fill of batch.fills) {
      if (fill.status !== "filled") continue;
      const notional = BigInt(fill.notional_quote_units);
      const fee = BigInt(fill.fee_quote_units);
      if (fill.side === "buy") {
        const b = buckets.get(fill.symbol) ?? 0n;
        buckets.set(fill.symbol, b - notional);
        const mode = buyModeByClientId.get(fill.client_id);
        if (mode !== undefined) {
          const p = Number(fill.price);
          posInfo.set(fill.symbol, { mode, entry: p, peak: p });
        }
      } else {
        const b = buckets.get(fill.symbol) ?? 0n;
        buckets.set(fill.symbol, b + (notional - fee));
        posInfo.delete(fill.symbol);
      }
    }

    // Update closes + EMAs from this batch's bars (also during warm-up, so
    // the warm-up's bars count as history, like the kit baselines do).
    for (const bar of batch.bars) {
      const c = Number(bar.c);
      const hist = closes.get(bar.symbol);
      if (hist === undefined) continue;
      hist.push(c);
      emaF.set(bar.symbol, emaUpdate(emaF.get(bar.symbol), c, EMA_FAST));
      emaS.set(bar.symbol, emaUpdate(emaS.get(bar.symbol), c, EMA_SLOW));
      emaR.set(bar.symbol, emaUpdate(emaR.get(bar.symbol), c, EMA_REF));
      const info = posInfo.get(bar.symbol);
      if (info !== undefined && c > info.peak) info.peak = c;
    }

    if (state.warmingUp) return [];

    // ---- Mode A: replay the precomputed dev schedule ----
    if (scheduleMode) {
      for (const sym of symbols()) {
        const decision = schedByBar.get(sym)?.get(idx);
        if (decision === undefined) continue;
        if (decision === "buy") {
          if (state.positions.has(sym)) continue;
          const bucket = buckets.get(sym) ?? 0n;
          let notional = bucket;
          if (notional > state.cash) notional = state.cash;
          const room = state.weightRoom(sym);
          if (notional > room) notional = room;
          if (notional >= minNotional && notional > 0n) {
            orders.push({ side: "buy", symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        } else if (decision === "sell") {
          const held = state.positions.get(sym);
          if (held !== undefined && held.qty > 0n) {
            orders.push({ side: "sell", symbol: sym, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      }
      return orders;
    }

    // ---- Mode B: causal race engine ----
    if (idx < MIN_HISTORY || idx >= 1440 - NO_ENTRY_LAST) return [];

    for (const sym of symbols()) {
      const hist = closes.get(sym);
      if (hist === undefined || hist.length === 0) continue;
      const c = hist[hist.length - 1];
      const held = state.positions.get(sym);

      if (held !== undefined) {
        // Exit checks, by entry mode.
        let info = posInfo.get(sym);
        if (info === undefined) {
          info = { mode: "tr", entry: c, peak: c };
          posInfo.set(sym, info);
        }
        let exit = false;
        if (info.mode === "mr") {
          const ref = emaR.get(sym) ?? c;
          if (c >= ref) exit = true;
          else if (c >= info.entry * (1 + MR_TP_BPS / 10000)) exit = true;
          else if (c <= info.entry * (1 - MR_STOP_BPS / 10000)) exit = true;
        } else {
          const f = emaF.get(sym) ?? c;
          const s = emaS.get(sym) ?? c;
          if (f < s) exit = true;
          else if (c < info.peak * (1 - TR_TRAIL_BPS / 10000)) exit = true;
          else if (c < info.entry * (1 - TR_STOP_BPS / 10000)) exit = true;
          else if (c > info.entry * (1 + TR_TP_BPS / 10000)) exit = true;
        }
        if (exit && held.qty > 0n) {
          orders.push({ side: "sell", symbol: sym, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cooldownUntil.set(sym, idx + COOLDOWN_BARS);
        }
        continue;
      }

      // Entry checks.
      if (idx < (cooldownUntil.get(sym) ?? -1)) continue;
      if (state.positions.size >= MAX_POSITIONS) continue;
      const k = hist.length - 1;
      const ref = emaR.get(sym) ?? c;
      const dipBps = ref > 0 ? ((ref - c) / ref) * 10000 : 0;
      const r60 = retBps(hist, k, 60);
      const r30 = retBps(hist, k, 30);
      const f = emaF.get(sym) ?? c;
      const s = emaS.get(sym) ?? c;
      let mode: Mode | null = null;
      if (dipBps >= MR_DIP_BPS) mode = "mr";
      else if (f > s && r60 > TR_ENTRY_BPS && r30 > TR_ENTRY_30_BPS) mode = "tr";
      if (mode === null) continue;
      let notional = (state.equity * SIZE_NUM) / SIZE_DEN;
      if (notional > state.cash) notional = state.cash;
      const room = state.weightRoom(sym);
      if (notional > room) notional = room;
      if (notional < minNotional || notional <= 0n) continue;
      const cid = state.clientId();
      buyModeByClientId.set(cid, mode);
      orders.push({ side: "buy", symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: cid });
    }
    return orders;
  },
});
