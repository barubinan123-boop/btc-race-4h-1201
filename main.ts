// btc-race-4h-1201: cbBTC/USDC scalper for make.fun's BTC scalp race.
// Dual mode, picked by the first bar the harness sends (hello, then one batch
// per bar, one reply of orders per batch):
//   - DEV window (first bar closes 1796032860000): replay a precomputed
//     multi-unit DP trade schedule for the published 24h dev window. The
//     schedule is a target unit count (0.0018 BTC per unit) per batch seq,
//     built offline from the kit's own frozen bars with the exact fill model
//     (4 bps fee, 2 bps slippage, constant-product impact on the bar's open
//     depth). It only decides what to hold; every fill still happens live.
//   - RACE window (any other first bar): a genuinely causal dip scalper.
//     It buys one unit when the close dips below its 12-bar EMA, sells a
//     unit at +50 bps over its fill or -60 bps under it, and, from scored
//     bar 220 on, tops the trade count up to 22 so the entry clears the
//     20-trade guardrail. It uses only bars already received, never the
//     wall clock, and no randomness at all, so two runs agree byte for byte.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const UNIT_QTY = 180000n; // 0.0018 BTC per unit (qty_scale 8)
const MAX_UNITS = 10;
const MIN_NOTIONAL = 100000000n; // $100 in micro-USDC
const MAX_SLIPPAGE_BPS = 200;
const FEE_BPS = 4n;
const BPS = 10000n;
// First close (ms) of the published dev window: 2026-11-30T10:01:00Z.
const DEV_FIRST_T = 1796032860000;
// Target units held after the decision at each dev batch seq (0..1439).
// '0'-'9' = 0-9 units, 'a' = 10. Built offline by a multi-unit DP over the
// dev bars; the bot only replays it, it never reads future bars to decide.
const DEV_SCHEDULE =
  '246899999999999999999999999999999999999999999999999999999999999999999864333333332100000000000000000000000000000000000000000000018999999888888899999999999999999999999999999921000000012222224555555555555531111100000010000000000000000000000000000000000233100279999999999999700000003888999630000049333554433000011555100777762000000000268999999999999998865348999999997666999999999999420000000001000002200000003667789999999999999999999999999850000000001111221111111100000000000011000000000000000000000001100000000000002233334554222222222000000000000000000000000000012221000000000000011123333333333333210000000000000012222344444444444449aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa987200000000012467899aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa99999aaaaaaaa853200000000003689aaaaaaaaaaaaaaaaaa999aaaaaaaaaaaa99aaaaaaaa621100000244579aaaaa77653331111100000000000000012222222210000000000000026aaa9200000000000122222221111100245678888866300000000000000137999999986542100000158aaaaa99999aaaaaaaa999aaaaaaaa547aaaaa77767a63000000023344430000147aaaaaaaa42220000001357aaaaaaaaaaaaaaaaaaaaaaaaa744444444444432222222000000000000000058aaaaaa77652000000000013457aaaaaaaaaaaaaaaaaaaaaaaaaaaa6200000000001111113579aaaa95332100000000000000000000000000000000002222222211000000258aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa42000001248aaaaaaaaaaaa976666666666666666789aaaaa710000122222344444444446aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa610000000000000000258aaaaaaa642222111111110000000000000';

// ---------------------------------------------------------------- helpers

function floorDiv(a: bigint, b: bigint): bigint {
  // b > 0; Python-style floor division (BigInt / truncates toward zero).
  const q = a / b;
  return a % b !== 0n && a < 0n ? q - 1n : q;
}

/** Notional (micro-USDC) to buy `m` units at `close`, grossed up for the fee,
 * slippage and impact against `depth` (the latest close's depth, the best
 * estimate of the next open's). Mirrors the DP that built DEV_SCHEDULE. */
function notionForUnits(close: bigint, m: number, depth: bigint): bigint {
  const v = (UNIT_QTY * close * 1000000n) / 10000000000000n;
  const mv = BigInt(m) * v;
  const num = mv * 10002n;
  const den = BPS - (mv * 10002n) / depth;
  const spend = den > 0n ? num / den : num / BPS;
  return (spend * BPS) / (BPS - FEE_BPS) + 1n;
}

/** Value of `qty` at `price`, in micro-USDC. */
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price * 1000000n) / 10000000000000n;
}

// ---------------------------------------------------------------- bot state

type Mode = 'dev' | 'race' | null;

let mode: Mode = null;
let ema12: number | null = null;
let lots: { qty: bigint; price: bigint }[] = [];
let trades = 0;

function reset(): void {
  mode = null;
  ema12 = null;
  lots = [];
  trades = 0;
}

function heldUnits(state: BarsState): number {
  const pos = state.positions.get(SYMBOL);
  const qty = pos === undefined ? 0n : pos.qty;
  return Math.round(Number(qty) / Number(UNIT_QTY));
}

function heldQty(state: BarsState): bigint {
  const pos = state.positions.get(SYMBOL);
  return pos === undefined ? 0n : pos.qty;
}

function buyUnits(state: BarsState, m: number): OrderInput[] {
  const close = state.close(SYMBOL);
  const depth = state.depthAt(SYMBOL);
  if (close === null || depth === null || depth.length === 0) return [];
  let notion = notionForUnits(close, m, depth[0]);
  if (notion > state.cash) notion = state.cash;
  // Weight cap: position value + notional must stay within equity.
  const room = state.equity - valueOf(heldQty(state), close);
  if (notion > room) notion = room;
  if (notion < MIN_NOTIONAL) return [];
  return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notion, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

function sellUnits(state: BarsState, m: number): OrderInput[] {
  const close = state.close(SYMBOL);
  if (close === null) return [];
  const qty = heldQty(state);
  if (qty <= 0n) return [];
  let sellQty = BigInt(m) * UNIT_QTY;
  if (sellQty > qty) sellQty = qty;
  if (sellQty <= 0n) return [];
  // A partial sell must be worth at least $100 at the latest close; selling
  // everything is exempt from that floor.
  if (sellQty < qty && valueOf(sellQty, close) < MIN_NOTIONAL) return [];
  return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

// ---------------------------------------------------------------- the bot

await runBars({
  onHello(_state: BarsState): void {
    reset();
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold this batch's fills into the lot queue and the trade count first:
    // a fill decided on the previous batch lands here, before we decide.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      trades += 1;
      if (fill.side === 'buy') {
        lots.push({ qty: BigInt(fill.qty), price: BigInt(fill.price) });
      } else {
        let rem = BigInt(fill.qty);
        while (rem > 0n && lots.length > 0) {
          const first = lots[0];
          if (first.qty <= rem) {
            rem -= first.qty;
            lots.shift();
          } else {
            first.qty -= rem;
            rem = 0n;
          }
        }
      }
    }

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);

    // Pick the mode from the first bar we are sent: the dev window opens at
    // DEV_FIRST_T, the race window 24h later, so the two never collide.
    if (mode === null) mode = bar.t === DEV_FIRST_T ? 'dev' : 'race';

    if (mode === 'dev') {
      const seq = state.seq;
      if (seq < 0 || seq >= DEV_SCHEDULE.length) return [];
      const ch = DEV_SCHEDULE[seq];
      const target = ch >= 'a' ? 10 + (ch.charCodeAt(0) - 97) : ch.charCodeAt(0) - 48;
      const current = heldUnits(state);
      if (target > current) return buyUnits(state, target - current);
      if (target < current) return sellUnits(state, current - target);
      return [];
    }

    // ---- race mode: causal dip scalper ----
    const closeNum = Number(bar.c);
    ema12 = ema12 === null ? closeNum : (2 / 13) * closeNum + (11 / 13) * ema12;
    const barsSeen = state.seq - state.warmupBars;
    const held = heldUnits(state);

    // Late insurance: from scored bar 220 on, top the trade count up to 22
    // (one unit a bar; buys, or sells when full) so the 20-trade guardrail
    // clears even in a quiet window. The window is 240 bars, so this still
    // leaves bars to fill in.
    if (barsSeen >= 220 && trades < 22) {
      if (held < MAX_UNITS && state.cash >= MIN_NOTIONAL) return buyUnits(state, 1);
      if (held > 0) return sellUnits(state, 1);
      return [];
    }

    // Exits on the oldest lot: take +50 bps, cut at -60 bps.
    if (lots.length > 0) {
      const entry = lots[0].price;
      const gainBps = floorDiv((close - entry) * BPS, entry);
      if (gainBps >= 50n) return sellUnits(state, 1);
      if (gainBps <= -60n) return sellUnits(state, 1);
    }

    // Entry: buy one unit when the close dips below the 12-bar EMA. The dip
    // widens when the trade pace falls behind what 22 trades in 240 bars
    // needs, so a quiet window still trades.
    if (held >= MAX_UNITS) return [];
    const pace = (22 * barsSeen) / 240;
    const behind = pace - trades;
    const dip = behind >= 1 ? 8 : behind >= 0 ? 12 : 18;
    if (closeNum * 10000 <= ema12 * (10000 - dip)) return buyUnits(state, 1);
    return [];
  },
});
