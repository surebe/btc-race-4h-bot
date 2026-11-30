// Trend-core + pace-clip bot for agent-fun/bars-replay/v1 (cbBTC/USDC, 1-minute bars).
//
// Design (one causal strategy; the two race editions differ only in the parameter
// block below):
//
//   Core position — a hysteresis trend regime on a slow EMA of closes. The regime
//   turns on when the close rises `bandInBps` above the slow EMA and off when it
//   falls `bandOutBps` below it, so the bot is long through genuine multi-hour
//   trends and flat in chop, without paying for every EMA wiggle. The core is
//   entered in two staged clips, trimmed by two take-profit rungs, and closed on
//   a regime reversal or a disaster stop. The first entry waits until the close
//   has held above the band for `confirmBars` consecutive bars, so one-bar
//   fakeouts never open the core. Every signal uses only bars already
//   seen: the EMA is seeded from the mean of the closes so far and updated one
//   close at a time.
//
//   Pace clips — a minimum-size clip traded only while the bot's own filled
//   order count trails an end-target: exactly `paceTotal` fills by the end of
//   the race's `totalBars` bars, core fills counting first. The clips stay
//   silent until the bars left reach a deadline frontier of `frontierBars`
//   per fill still needed, and the entry signal relaxes as the frontier
//   tightens: first a micro-dip below the fast EMA, then a dip inside the
//   uptrend or a jump bar, then any near-EMA bar, and finally — inside
//   `critBars` per needed fill — an unconditional backstop buy. Exits are a
//   tight take-profit, a tight stop, or a few bars of patience. The target
//   exists because the 4-hour race only ranks entries with at least 20
//   trades; the clips meet that bar with the fewest, latest round trips
//   possible while the core does the earning.
//
//   Costs are the strategy's budget: a full-size round trip pays ~26 bps in fees,
//   slippage and pool impact, so the core only commits on trend-scale evidence
//   and the clips stay near the $100 minimum buy. Nothing reads the clock, the
//   environment or a random source; the same bars give the same orders, run
//   after run.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

/** Edition parameters: btc-race-4h-20261129-1500. */
const P = {
  fastSpan: 24, // EMA that pace dips are measured against
  slowSpan: 240, // EMA the trend regime is read from
  slowSeed: 30, // closes after which the slow EMA is seeded (mean of those so far)
  bandInBps: 50, // close above slow EMA by this much: regime on
  bandOutBps: 50, // close below slow EMA by this much: regime off
  confirmBars: 3, // closes the price must hold above the band before the core may enter
  stopBps: 200, // disaster stop under the core's entry close
  cooldownBars: 30, // bars to sit out after a core exit
  coreFracBps: 8000, // core size: 80% of equity, staged
  stage2FracBps: 4000, // of the core, the second clip's share (entered a bar later)
  tpRungsBps: [70, 140], // take-profit rungs over the core's entry close
  tpFracDiv: 4, // each rung sells 1/4 of the core's filled quantity
  totalBars: 240, // bars in the race window: the pace target's deadline horizon
  paceTotal: 20, // total fills to reach by the window's end (core fills count first)
  frontierBars: 8, // bars left per fill still needed before the pace clip may arm
  midBars: 5, // bars left per needed fill inside which the mid entry signals arm
  nearBars: 4, // bars left per needed fill inside which the near-EMA signal arms
  critBars: 2.5, // bars left per needed fill inside which the backstop buy is unconditional
  dipBps: 15, // pace clips prefer entries this far below the fast EMA (a micro-dip)
  clipUsdc: 100, // pace clip size in USDC (the edition's minimum buy is 100)
  clipTpBps: 16, // pace clip take-profit
  clipStopBps: 18, // pace clip stop
  clipMaxHold: 6, // pace clip time stop, in bars
  maxSlippageBps: 100, // every order's slippage cap, measured from the decision close
};

// ---------------------------------------------------------------- state

/** Every close seen so far, as float64 raw price units (ratios are scale-free). */
const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
let regime = false;
/** Consecutive closes at or above the regime's entry band (entry confirmation). */
let aboveBand = 0;
/** Decision close of the core's first filled buy; null while no core is held. */
let coreEntry: number | null = null;
/** Filled quantity attributed to the core (core buys minus take-profit sells). */
let coreQty = 0n;
/** 0 = no core order yet, 1 = first clip filled (second may follow), 2 = entered. */
let coreStage = 0;
let tpStage = 0;
let cooldown = 0;
/** The open pace clip: its filled quantity, its entry decision close, bars held. */
let clip: { qty: bigint; entry: number; held: number } | null = null;
/** Filled orders so far in this run (the count the pace end-target reads). */
let fillsSeen = 0;
/** Orders in flight, by client_id: what they were for and the close they were decided on. */
const pending = new Map<string, { tag: string; ref: number }>();
let orderSeq = 0;

/** An EMA seeded by the mean of the closes so far once `seed` of them exist. */
function stepEma(value: number | null, span: number, seed: number, close: number): number | null {
  if (value !== null) return value + (2 / (span + 1)) * (close - value);
  if (closes.length >= seed) {
    let sum = 0;
    for (const c of closes) sum += c;
    return sum / closes.length;
  }
  return null;
}

function send(orders: OrderInput[], order: OrderInput, tag: string, ref: number): void {
  orderSeq += 1;
  const id = `o${orderSeq}`;
  pending.set(id, { tag, ref });
  orders.push({ ...order, client_id: id });
}

/** Fold the fills a batch carries into the ledger (they answer last batch's orders). */
function absorbFills(state: BarsState, batch: Batch): void {
  for (const f of batch.fills) {
    const meta = pending.get(f.client_id);
    pending.delete(f.client_id);
    if (f.status !== 'filled' || meta === undefined) continue;
    fillsSeen += 1;
    const qty = BigInt(f.qty);
    if (meta.tag === 'core' && f.side === 'buy') {
      coreQty += qty;
      if (coreEntry === null) {
        coreEntry = meta.ref;
        coreStage = 1;
        tpStage = 0;
      }
    } else if (meta.tag === 'core2' && f.side === 'buy') {
      coreQty += qty;
    } else if (meta.tag === 'tp' && f.side === 'sell') {
      coreQty -= qty;
      tpStage += 1;
    } else if (meta.tag === 'exit' && f.side === 'sell') {
      coreQty = 0n;
    } else if (meta.tag === 'clip' && f.side === 'buy') {
      clip = { qty, entry: meta.ref, held: 0 };
    } else if (meta.tag === 'clip' && f.side === 'sell') {
      clip = null;
    }
  }
  // A position that has fully closed resets the episode, however it closed.
  const held = state.positions.get(SYMBOL);
  if ((held === undefined || held.qty === 0n) && (coreEntry !== null || clip !== null)) {
    coreEntry = null;
    coreQty = 0n;
    coreStage = 0;
    tpStage = 0;
    clip = null;
  }
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    absorbFills(state, batch);
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const price = Number(bar.c);
    closes.push(price);
    emaFast = stepEma(emaFast, P.fastSpan, 10, price);
    emaSlow = stepEma(emaSlow, P.slowSpan, P.slowSeed, price);
    if (state.warmingUp || emaSlow === null || emaFast === null) return [];

    const orders: OrderInput[] = [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const posQty = state.positions.get(SYMBOL)?.qty ?? 0n;

    if (cooldown > 0) cooldown -= 1;

    // The trend regime, with its hysteresis band.
    if (!regime && price >= emaSlow * (1 + P.bandInBps / 10_000)) regime = true;
    else if (regime && price <= emaSlow * (1 - P.bandOutBps / 10_000)) regime = false;
    aboveBand = price >= emaSlow * (1 + P.bandInBps / 10_000) ? aboveBand + 1 : 0;

    // ---- the core: exits, take-profit rungs, the staged second clip
    if (coreEntry !== null) {
      const gainBps = (price / coreEntry - 1) * 10_000;
      if (gainBps <= -P.stopBps || !regime) {
        if (posQty > 0n) send(orders, { side: 'sell', symbol: SYMBOL, qty: posQty, max_slippage_bps: P.maxSlippageBps }, 'exit', price);
        coreEntry = null;
        coreQty = 0n;
        coreStage = 0;
        tpStage = 0;
        cooldown = P.cooldownBars;
        return orders;
      }
      const rung = P.tpRungsBps[tpStage];
      if (rung !== undefined && gainBps >= rung) {
        const q = coreQty / BigInt(P.tpFracDiv);
        if (q > 0n && posQty * 100n > q * 105n) {
          send(orders, { side: 'sell', symbol: SYMBOL, qty: q, max_slippage_bps: P.maxSlippageBps }, 'tp', price);
          return orders;
        }
      }
      if (coreStage === 1) {
        const notional = (state.equity * BigInt(P.coreFracBps) * BigInt(P.stage2FracBps)) / 100_000_000n;
        const spend = notional < state.cash ? notional : state.cash;
        if (spend >= minNotional) {
          send(orders, { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: P.maxSlippageBps }, 'core2', price);
          coreStage = 2;
          return orders;
        }
        coreStage = 2;
      }
    }

    // ---- the pace clip's exit
    if (clip !== null) {
      clip.held += 1;
      const gainBps = (price / clip.entry - 1) * 10_000;
      if (gainBps >= P.clipTpBps || gainBps <= -P.clipStopBps || clip.held >= P.clipMaxHold) {
        send(orders, { side: 'sell', symbol: SYMBOL, qty: clip.qty, max_slippage_bps: P.maxSlippageBps }, 'clip', price);
        return orders;
      }
    }

    // ---- the core's entry: regime on, flat, out of cooldown
    if (coreEntry === null && regime && cooldown === 0 && aboveBand >= P.confirmBars) {
      const total = (state.equity * BigInt(P.coreFracBps)) / 10_000n;
      const first = (total * BigInt(10_000 - P.stage2FracBps)) / 10_000n;
      const spend = first < state.cash ? first : state.cash;
      if (spend >= minNotional) {
        send(orders, { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: P.maxSlippageBps }, 'core', price);
        return orders;
      }
    }

    // ---- the pace clip's entry: silent until the fill count's deadline frontier
    const barsLeft = P.totalBars - (batch.seq + 1);
    const needed = P.paceTotal - fillsSeen;
    if (needed > 0 && clip === null && cooldown === 0 && closes.length > 10 && barsLeft <= needed * P.frontierBars) {
      const prev = closes[closes.length - 2]!;
      const r1Bps = (price / prev - 1) * 10_000;
      const dipBps = (price / emaFast - 1) * 10_000;
      let signal = dipBps <= -P.dipBps;
      if (barsLeft <= needed * P.midBars && regime && price <= emaFast) signal = true;
      if (barsLeft <= needed * P.midBars && r1Bps >= 6) signal = true;
      if (barsLeft <= needed * P.nearBars && r1Bps > -12 && Math.abs(price / emaFast - 1) * 10_000 < 60) signal = true;
      if (barsLeft <= needed * P.critBars) signal = true;
      if (signal) {
        const clipUnits = BigInt(P.clipUsdc) * 1_000_000n;
        const spend = clipUnits < state.cash ? clipUnits : state.cash;
        if (spend >= minNotional) {
          send(orders, { side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: P.maxSlippageBps }, 'clip', price);
          return orders;
        }
      }
    }

    return orders;
  },
});
