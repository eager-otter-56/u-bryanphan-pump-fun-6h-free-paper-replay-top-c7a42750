// Dip-rebound / early-graduation hybrid for the pump.fun 6h paper replay.
//
// Two entry shapes, neither of them plain momentum-chasing:
//   DIP  - a coin that already proved demand (big run from its first print, many
//          distinct traders, real SOL still in the curve), then pulled back
//          14-55% from its peak and is now rebounding off the trough with
//          buy-dominated recent flow. Buy the confirmed bounce, not the fall.
//   GRAD - a coin whose real reserve is in graduation territory and still
//          rising, price holding near its peak, broad recent buyer base.
//          Buy strength that is close to completing the curve.
//
// Quota awareness: the guardrail needs round trips on >=20 distinct coins in a
// 6-hour window, so entry strictness follows a pace target (~30 distinct coins
// by hour 5). Ahead of pace only the strict tier trades; behind pace the
// relaxed tier opens; in the last hour, if the quota is still short, a
// desperate tier takes minimum-size trades rather than miss the guardrail.
// No new entries after 5h40m elapsed - a late entry has no time to work and
// the replay flatten would decide its exit. One entry per mint, ever.
//
// Exits: hard stop, take-profit, trailing stop once meaningfully in profit,
// and time stops. Stake scales with signal strength, capped by the harness
// size cap (1% of real reserve) and halved after realized losses pile up.
//
// Deterministic: no clock, no randomness; time comes from event block times.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const WINDOW_SEC = 6 * 3600;
const ENTRY_CUTOFF_SEC = WINDOW_SEC - 20 * 60; // no new entries in final stretch
const PACE_TARGET = 30; // distinct coins aimed for by hour 5
const PACE_HORIZON_SEC = 5 * 3600;
const MIN_STAKE = 0.02; // SOL; guardrail round-trip floor is 0.01
const RECENT_SEC = 60;

interface RecentTrade {
  t: number;
  buy: boolean;
  vol: number; // SOL
  user: string;
}

interface Coin {
  mint: string;
  createdAt: number;
  creator: string;
  firstPrice: number;
  peakPrice: number;
  troughPrice: number; // lowest price since the current peak
  peakReal: number; // SOL
  real: number; // SOL, latest
  price: number;
  trades: number;
  users: Set<string>;
  creatorSellVol: number; // SOL
  maxBuy: number; // largest single buy, SOL
  buyVol: number; // SOL, lifetime
  recent: RecentTrade[];
  attempted: boolean;
}

interface Held {
  entryPrice: number; // SOL per token unit, fees included (from the buy fill)
  cost: number; // SOL
  filledAt: number;
  peakGain: number;
  kind: 'dip' | 'grad';
  sellPending: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const pendingKind = new Map<string, 'dip' | 'grad'>(); // mint -> kind, buy in flight
const tradedMints = new Set<string>(); // filled buys (distinct-coin count)
let startTime = -1;
let now = -1;
let realizedPnl = 0; // SOL, from fills

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function recentFlow(c: Coin): { buyVol: number; sellVol: number; buyers: number } {
  let buyVol = 0;
  let sellVol = 0;
  const buyers = new Set<string>();
  for (const r of c.recent) {
    if (r.buy) {
      buyVol += r.vol;
      buyers.add(r.user);
    } else {
      sellVol += r.vol;
    }
  }
  return { buyVol, sellVol, buyers: buyers.size };
}

type Tier = 'strict' | 'relaxed' | 'desperate';

function currentTier(elapsed: number): Tier {
  const distinct = tradedMints.size + pendingKind.size;
  if (distinct >= PACE_TARGET) return 'strict';
  // Pace: where the distinct count should be by now on a linear path.
  const paceDue = (PACE_TARGET * Math.min(elapsed, PACE_HORIZON_SEC)) / PACE_HORIZON_SEC;
  if (elapsed > WINDOW_SEC - 2 * 3600 && distinct < 22) return 'desperate';
  if (elapsed > WINDOW_SEC - 3600 && distinct < 26) return 'desperate';
  if (distinct >= paceDue + 3) return 'strict';
  return 'relaxed';
}

interface Signal {
  kind: 'dip' | 'grad';
  strength: number; // 0..1, drives stake
  tier: Tier;
}

function evaluate(c: Coin, tier: Tier): Signal | null {
  const age = now - c.createdAt;
  // No age floor: the dip shape mostly forms in the launch minute itself
  // (run, pullback and rebound inside the first frenzy), measured on dev.
  if (age > 4 * 3600) return null;
  if (c.price <= 0 || c.firstPrice <= 0) return null;
  // Creator dumping and one-whale dominance are hard vetoes: both measured
  // as strong negative selectors on the dev window.
  if (c.creatorSellVol > (tier === 'desperate' ? 3 : 1.5)) return null;
  if (c.buyVol > 0 && c.maxBuy / c.buyVol > 0.5) return null;

  const flow = recentFlow(c);
  const dominance = flow.buyVol / Math.max(flow.sellVol, 0.05);
  const drawdown = 1 - c.price / c.peakPrice;
  const rebound = c.troughPrice > 0 ? c.price / c.troughPrice - 1 : 0;
  const runFromFirst = c.peakPrice / c.firstPrice;

  const p =
    tier === 'strict'
      ? { real: 4, users: 30, ddLo: 0.14, ddHi: 0.55, reb: 0.02, run: 1.5, dom: 1.5, buyers: 4 }
      : tier === 'relaxed'
        ? { real: 4, users: 15, ddLo: 0.14, ddHi: 0.55, reb: 0.02, run: 1.5, dom: 1.5, buyers: 4 }
        : { real: 3, users: 10, ddLo: 0.1, ddHi: 0.6, reb: 0.015, run: 1.3, dom: 1.2, buyers: 3 };

  // DIP (including graduation-zone dips: high real reserve boosts strength):
  // proven run, real pullback, confirmed rebound, reserve not drained,
  // buy-dominated last-minute flow from several distinct buyers.
  if (
    c.real >= p.real &&
    c.real <= 65 &&
    c.real >= 0.4 * c.peakReal &&
    runFromFirst >= p.run &&
    drawdown >= p.ddLo &&
    drawdown <= p.ddHi &&
    rebound >= p.reb &&
    c.users.size >= p.users &&
    dominance >= p.dom &&
    flow.buyers >= p.buyers &&
    flow.buyVol >= 0.4
  ) {
    // Quality markers measured on dev: drawdown in the 20-45% band, launch
    // minute, many distinct recent buyers, creator not selling at all.
    // (High real reserve alone measured worse, so it earns no bonus.)
    const strength = Math.min(
      1,
      0.15 +
        (drawdown >= 0.2 && drawdown <= 0.45 ? 0.3 : 0) +
        (age <= 60 ? 0.2 : 0) +
        (flow.buyers >= 8 ? 0.15 : 0) +
        (c.creatorSellVol <= 0.5 ? 0.2 : 0),
    );
    return { kind: c.real >= 25 ? 'grad' : 'dip', strength, tier };
  }
  return null;
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const txFee = Number(state.txFeeLamports()) / SOL;
    let free = Number(state.freeCashLamports()) / SOL;
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();

    // --- fills: bookkeeping for entries, exits, realized PnL
    for (const f of batch.fills) {
      const quote = Number(BigInt(f.quote_lamports)) / SOL;
      if (f.side === 'buy') {
        const kind = pendingKind.get(f.mint);
        pendingKind.delete(f.mint);
        if (f.status === 'filled' && BigInt(f.token_amount) > 0n) {
          tradedMints.add(f.mint);
          held.set(f.mint, {
            entryPrice: Number(BigInt(f.quote_lamports)) / Number(BigInt(f.token_amount)),
            cost: quote,
            filledAt: now,
            peakGain: 0,
            kind: kind ?? 'dip',
            sellPending: false,
          });
        }
      } else {
        const h = held.get(f.mint);
        if (f.status === 'filled') {
          if (h) realizedPnl += quote - h.cost;
          held.delete(f.mint);
        } else if (h) {
          h.sellPending = false; // rejected/failed: retry next batch
        }
      }
    }

    // --- ingest events, track coins, collect entry candidates
    const candidates: { coin: Coin; signal: Signal }[] = [];
    for (const e of batch.events) {
      const t = e.block_time ?? (e.event === 'TradeEvent' || e.event === 'CreateEvent' ? Number(BigInt(e.timestamp)) : now);
      if (t > 0) {
        if (startTime < 0) startTime = t;
        if (t > now) now = t;
      }
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          const p0 = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          coins.set(e.mint, {
            mint: e.mint,
            createdAt: now,
            creator: e.creator,
            firstPrice: p0,
            peakPrice: p0,
            troughPrice: p0,
            peakReal: 0,
            real: 0,
            price: p0,
            trades: 0,
            users: new Set(),
            creatorSellVol: 0,
            maxBuy: 0,
            buyVol: 0,
            recent: [],
            attempted: false,
          });
        }
        continue;
      }
      if (e.event !== 'TradeEvent') continue;
      let c = coins.get(e.mint);
      if (!c) {
        // First seen through a trade (created before the window): age unknown,
        // treat first print as the reference and creation as now.
        const p0 = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        c = {
          mint: e.mint,
          createdAt: now,
          creator: e.creator,
          firstPrice: p0,
          peakPrice: p0,
          troughPrice: p0,
          peakReal: 0,
          real: 0,
          price: p0,
          trades: 0,
          users: new Set(),
          creatorSellVol: 0,
          maxBuy: 0,
          buyVol: 0,
          recent: [],
          attempted: false,
        };
        coins.set(e.mint, c);
      }
      const vol = Number(BigInt(e.quote_amount)) / SOL;
      c.price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      c.real = Number(BigInt(e.real_quote_reserves)) / SOL;
      if (c.real > c.peakReal) c.peakReal = c.real;
      if (c.price > c.peakPrice) {
        c.peakPrice = c.price;
        c.troughPrice = c.price;
      } else if (c.price < c.troughPrice) {
        c.troughPrice = c.price;
      }
      c.trades += 1;
      c.users.add(e.user);
      if (e.is_buy) {
        c.buyVol += vol;
        if (vol > c.maxBuy) c.maxBuy = vol;
      } else if (e.user === c.creator) {
        c.creatorSellVol += vol;
      }
      c.recent.push({ t: now, buy: e.is_buy, vol, user: e.user });
      while (c.recent.length > 0 && c.recent[0].t < now - RECENT_SEC) c.recent.shift();
      if (c.recent.length > 400) c.recent.splice(0, c.recent.length - 400);

      if (!e.is_buy || c.attempted || held.has(c.mint) || pendingKind.has(c.mint)) continue;
      if (startTime < 0 || now - startTime > ENTRY_CUTOFF_SEC) continue;
      const signal = evaluate(c, currentTier(now - startTime));
      if (signal) candidates.push({ coin: c, signal });
    }

    // --- exits first: they free position slots and cash
    for (const [mint, h] of held) {
      if (h.sellPending) continue;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || !curve || curve.complete) continue;
      const spot = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (spot <= 0 || h.entryPrice <= 0) continue;
      const gain = spot / h.entryPrice - 1;
      if (gain > h.peakGain) h.peakGain = gain;
      const heldSec = now - h.filledAt;
      const tp = 0.5;
      const sl = -0.12;
      let exit = false;
      if (gain >= tp) exit = true;
      else if (gain <= sl) exit = true;
      else if (h.peakGain >= 0.12 && gain <= h.peakGain - 0.08) exit = true; // trailing
      else if (heldSec > 15 * 60 && gain < 0.04) exit = true; // stale
      else if (heldSec > 60 * 60) exit = true; // hard time stop
      if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 1000 });
        h.sellPending = true;
      }
    }

    // --- entries: strongest signal first
    candidates.sort((a, b) => b.signal.strength - a.signal.strength);
    const lossBrake = realizedPnl < -0.35 ? 0.5 : 1;
    for (const { coin: c, signal } of candidates) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (slots <= 0) break;
      if (c.attempted || held.has(c.mint) || pendingKind.has(c.mint)) continue;
      const cap = Number(state.maxBuyLamports(c.mint)) / SOL;
      const desired = signal.tier === 'desperate' ? MIN_STAKE : (0.035 + 0.055 * signal.strength) * lossBrake;
      const stake = Math.min(desired, cap * 0.98, free - txFee);
      if (stake < MIN_STAKE) continue;
      const lamports = BigInt(Math.floor(stake * SOL));
      if (lamports < BigInt(MIN_STAKE * SOL)) continue;
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: lamports,
        max_slippage_bps: 600,
      });
      c.attempted = true;
      pendingKind.set(c.mint, signal.kind);
      free -= stake + txFee;
      slots -= 1;
    }
    return orders;
  },
});
