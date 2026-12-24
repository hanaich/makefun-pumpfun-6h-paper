// Selective curve-momentum paper bot for the pump.fun replay (agent-fun/replay/v2).
//
// Economics that shape the design: every round trip pays ~1.25% curve fees each
// way plus a fixed tx fee, a single reply may buy at most 1% of a curve's real
// SOL reserve, at most 5 positions may be open, and the guardrail wants a
// >= 0.01 SOL round trip on at least 20 distinct coins with drawdown <= 50%.
// Churning small fresh launches therefore bleeds fees; the edge, if any, is in
// a small number of liquid curves that are already attracting broad, sustained
// buy flow and still have bonding-curve upside left (real reserve well below
// the ~85 SOL completion point, where price is a multiple of the entry).
//
// Entry (shipped): a bundled launch — many distinct non-creator buyers push
// real reserve past a threshold within the first slots, creator buy small and
// creator not selling — sized in two tiers by signal strength, first buy
// partial, adds pyramiding only into continued strength. A mature-momentum
// sleeve is implemented but shipped off: on the dev window it churned fees.
// Exit: partial take-profit (launches can dump in one batch, before a
// trailing stop fills), stop loss vs cost, trailing stop, flow-fade exit and
// time stops so a dead position never occupies one of the five slots for long.
// A pacing probe (tiny buy on a liquid curve, sold as soon as it lands) keeps
// the distinct-coin round-trip count on schedule for a 6-hour final window if
// selective entries are running behind; probes are sized to cost ~0.001 SOL.
//
// Pure function of the batch stream: no clock, no randomness, no I/O. Elapsed
// time comes from event block_time, ordering from insertion-ordered maps.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  windowSlots: number; // tape window for flow features
  minAgeSlots: number; // youngest curve age for a selective entry
  maxAgeSlots: number; // oldest curve age for a first selective entry
  minRealSol: number; // real SOL reserve window at entry
  maxRealSol: number;
  minNetFlowSol: number; // net inflow over the window
  minBuyers: number; // distinct buyers over the window
  minBuyShare: number; // buys / trades over the window
  minPriceUp: number; // price change over the window (fraction)
  maxPriceUp: number;
  nearHigh: number; // price >= nearHigh * window high
  maxSellShare: number; // sell SOL / (buy+sell SOL) over the window
  stakeSol: number; // per-coin stake cap (all adds)
  firstBuySol: number; // first tranche cap
  addBuySol: number; // each add tranche cap
  minBuySol: number; // smallest selective buy worth the tx fee
  stopLoss: number; // exit when value <= cost * (1 - stopLoss)
  trailArm: number; // trailing stop arms at value >= cost * (1 + trailArm)
  trailDrop: number; // exit when value <= peak * (1 - trailDrop) once armed
  takeProfit: number; // hard exit at value >= cost * (1 + takeProfit); 0 = off
  staleSlots: number; // exit if held this long without reaching staleUp
  staleUp: number;
  maxHoldSlots: number; // absolute time stop
  fadeNetSol: number; // exit when window net flow <= -fadeNetSol and off peak
  cooldownSlots: number; // re-entry cooldown after an exit on the same coin
  maxEntriesPerCoin: number;
  buySlipBps: number;
  sellSlipBps: number;
  probeSol: number; // guardrail pacing probe size
  probeMinRealSol: number;
  pacePerHour: number; // distinct round trips paced per elapsed hour
  paceTarget: number; // stop probing once this many distinct coins are done
  maxSelectivePerBatch: number;
  launchEnabled: number; // 1 = bundled-launch sleeve on
  momEnabled: number; // 1 = mature momentum sleeve on
  launchMaxAge: number; // decide within this many slots of CreateEvent
  launchMinRealSol: number;
  launchMaxRealSol: number;
  launchMinBuyers: number; // distinct non-creator buyers in the launch tape
  launchMaxDevBuySol: number; // creator's own buy cap (bundled dev = dump risk)
  launchStakeSol: number;
  launchFirstBuySol: number;
  launchStrongRealSol: number; // tier thresholds for the full launch stake
  launchStrongBuyers: number;
  launchMediumStakeSol: number;
  launchMediumFirstBuySol: number;
  partialTp: number; // sell partialFrac once value >= cost*(1+partialTp); 0=off
  partialFrac: number;
}

export const DEFAULT_PARAMS: Params = {
  windowSlots: 150,
  minAgeSlots: 100,
  maxAgeSlots: 1500,
  minRealSol: 3,
  maxRealSol: 20,
  minNetFlowSol: 1.0,
  minBuyers: 5,
  minBuyShare: 0.6,
  minPriceUp: 0.05,
  maxPriceUp: 0.9,
  nearHigh: 0.92,
  maxSellShare: 0.35,
  stakeSol: 0.25,
  firstBuySol: 0.15,
  addBuySol: 0.25,
  minBuySol: 0.03,
  stopLoss: 0.09,
  trailArm: 0.25,
  trailDrop: 0.25,
  takeProfit: 0,
  staleSlots: 700,
  staleUp: 0.08,
  maxHoldSlots: 2200,
  fadeNetSol: 1.0,
  cooldownSlots: 900,
  maxEntriesPerCoin: 1,
  buySlipBps: 900,
  sellSlipBps: 2000,
  probeSol: 0.02,
  probeMinRealSol: 12,
  pacePerHour: 5,
  paceTarget: 25,
  maxSelectivePerBatch: 2,
  launchEnabled: 1,
  momEnabled: 0,
  launchMaxAge: 3,
  launchMinRealSol: 15,
  launchMaxRealSol: 60,
  launchMinBuyers: 14,
  launchMaxDevBuySol: 1.5,
  launchStakeSol: 1.0,
  launchFirstBuySol: 0.4,
  launchStrongRealSol: 25,
  launchStrongBuyers: 18,
  launchMediumStakeSol: 0.22,
  launchMediumFirstBuySol: 0.15,
  partialTp: 0.35,
  partialFrac: 0.4,
};

interface Tick {
  slot: number;
  price: number; // virtual quote / virtual tokens (SOL per token, scaled)
  realSol: number;
  isBuy: boolean;
  sol: number;
  user: Pubkey;
}

interface Book {
  createdSlot: number | null;
  creator: Pubkey | null;
  ticks: Tick[];
  creatorSoldSlot: number; // last slot the creator sold, -1 if never
  entries: number;
  lastExitSlot: number;
  probe: boolean; // a pacing probe is open / in flight on this coin
  exitWanted: boolean; // sell decided, retry until the position is gone
  entrySlot: number; // slot the current position's first buy was decided
  peakRatio: number; // best value/cost seen for the current position
  committedSol: number; // SOL committed to the current position (decided buys)
  lastBuySlot: number;
  lastBuyPrice: number;
  stakeCapSol: number; // stake cap for the current position's sleeve
  devBuySol: number; // creator buys in the launch tape
  devSellSol: number;
  launchBuyers: Set<Pubkey>; // distinct non-creator buyers in the launch tape
  launchSellSol: number; // non-creator sells in the launch tape
  launchDecided: boolean;
  partialDone: boolean;
}

const SOL = 1e9;

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, Book>();
  const doneCoins = new Set<Pubkey>(); // coins with a completed >=0.01 SOL round trip (approx)
  const boughtCoins = new Map<Pubkey, number>(); // coin -> SOL bought (filled, approx by decided)
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const bookOf = (mint: Pubkey): Book => {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        createdSlot: null, creator: null, ticks: [], creatorSoldSlot: -1,
        entries: 0, lastExitSlot: -1e12, probe: false, exitWanted: false,
        entrySlot: -1, peakRatio: 0, committedSol: 0, lastBuySlot: -1e12, lastBuyPrice: 0,
        stakeCapSol: 0, devBuySol: 0, devSellSol: 0, launchBuyers: new Set(),
        launchSellSol: 0, launchDecided: false, partialDone: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  interface Flow {
    net: number; buySol: number; sellSol: number; buys: number; trades: number;
    buyers: number; priceUp: number; nearHigh: number; lastPrice: number; realSol: number;
  }

  const flowOf = (b: Book, slot: number): Flow | null => {
    const from = slot - p.windowSlots;
    let net = 0, buySol = 0, sellSol = 0, buys = 0, trades = 0;
    let firstPrice = 0, high = 0, lastPrice = 0, realSol = 0;
    const buyers = new Set<Pubkey>();
    for (const t of b.ticks) {
      if (t.slot < from) continue;
      trades += 1;
      if (firstPrice === 0) firstPrice = t.price;
      if (t.price > high) high = t.price;
      lastPrice = t.price;
      realSol = t.realSol;
      if (t.isBuy) { buys += 1; buySol += t.sol; net += t.sol; buyers.add(t.user); }
      else { sellSol += t.sol; net -= t.sol; }
    }
    if (trades === 0 || firstPrice === 0) return null;
    return {
      net, buySol, sellSol, buys, trades, buyers: buyers.size,
      priceUp: lastPrice / firstPrice - 1,
      nearHigh: high > 0 ? lastPrice / high : 0,
      lastPrice, realSol,
    };
  };

  const qualifies = (b: Book, slot: number, f: Flow): boolean => {
    if (b.createdSlot === null) return false;
    const age = slot - b.createdSlot;
    if (age < p.minAgeSlots || age > p.maxAgeSlots) return false;
    if (f.realSol < p.minRealSol || f.realSol > p.maxRealSol) return false;
    if (f.net < p.minNetFlowSol) return false;
    if (f.buyers < p.minBuyers) return false;
    if (f.trades < 8 || f.buys / f.trades < p.minBuyShare) return false;
    if (f.priceUp < p.minPriceUp || f.priceUp > p.maxPriceUp) return false;
    if (f.nearHigh < p.nearHigh) return false;
    const gross = f.buySol + f.sellSol;
    if (gross > 0 && f.sellSol / gross > p.maxSellShare) return false;
    if (b.creatorSoldSlot >= 0 && slot - b.creatorSoldSlot < p.windowSlots * 2) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const touched: Pubkey[] = [];
      const touchedSet = new Set<Pubkey>();

      for (const e of batch.events) {
        if (e.block_time !== null && e.block_time !== undefined) {
          if (firstTime === null) firstTime = e.block_time;
          lastTime = e.block_time;
        }
        const b = bookOf(e.mint);
        if (!touchedSet.has(e.mint)) { touchedSet.add(e.mint); touched.push(e.mint); }
        if (e.event === 'CreateEvent') {
          b.createdSlot = e.slot;
          b.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const vt = Number(BigInt(e.virtual_token_reserves));
          const vq = Number(BigInt(e.virtual_quote_reserves));
          if (vt > 0 && vq > 0) {
            b.ticks.push({
              slot: e.slot,
              price: vq / vt,
              realSol: Number(BigInt(e.real_quote_reserves)) / SOL,
              isBuy: e.is_buy,
              sol: Number(BigInt(e.quote_amount)) / SOL,
              user: e.user,
            });
            // Keep a little more than the window so priceUp has a base.
            const keepFrom = slot - p.windowSlots * 3;
            while (b.ticks.length > 0 && b.ticks[0]!.slot < keepFrom) b.ticks.shift();
            if (b.ticks.length > 600) b.ticks.splice(0, b.ticks.length - 600);
          }
          if (!e.is_buy && b.creator !== null && e.user === b.creator) b.creatorSoldSlot = e.slot;
          if (b.createdSlot !== null && e.slot - b.createdSlot <= 25) {
            const solAmt = Number(BigInt(e.quote_amount)) / SOL;
            if (b.creator !== null && e.user === b.creator) {
              if (e.is_buy) b.devBuySol += solAmt; else b.devSellSol += solAmt;
            } else if (e.is_buy) b.launchBuyers.add(e.user);
            else b.launchSellSol += solAmt;
          }
        }
      }

      // Fills: track completed round trips for pacing, clear probe/exit state.
      for (const f of batch.fills) {
        const b = books.get(f.mint);
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          boughtCoins.set(f.mint, (boughtCoins.get(f.mint) ?? 0) + Number(BigInt(f.quote_lamports)) / SOL);
        } else {
          if ((boughtCoins.get(f.mint) ?? 0) >= 0.01) doneCoins.add(f.mint);
          if (b !== undefined && !state.positions.has(f.mint)) {
            b.probe = false;
            b.exitWanted = false;
            b.committedSol = 0;
            b.peakRatio = 0;
            b.lastExitSlot = slot;
          }
        }
      }
      // Positions closed by the harness (complete/flatten) also finish a trip.
      for (const f of batch.fills) {
        const b = books.get(f.mint);
        if (b !== undefined && (b.probe || b.exitWanted) && !state.positions.has(f.mint)) {
          const pendingSell = [...state.pending.values()].some((o) => o.order.mint === f.mint);
          if (!pendingSell && f.status === 'filled') {
            if ((boughtCoins.get(f.mint) ?? 0) >= 0.01) doneCoins.add(f.mint);
            b.probe = false; b.exitWanted = false; b.committedSol = 0; b.peakRatio = 0;
          }
        }
      }

      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const txSol = Number(state.txFeeLamports()) / SOL;
      let freeSol = Number(state.freeCashLamports()) / SOL;
      const pendingMints = new Set<Pubkey>();
      for (const o of state.pending.values()) pendingMints.add(o.order.mint);
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();

      const priceOf = (mint: Pubkey): number => {
        const c = state.curves.get(mint);
        if (c === undefined || c.virtual_token_reserves === 0n) return 0;
        return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
      };

      // ---- Exits first: they free slots and lock in / cut losses. ----
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingMints.has(mint)) continue;
        const b = bookOf(mint);
        const price = priceOf(mint);
        const cost = Number(pos.cost_lamports) / SOL;
        const value = price > 0 ? (Number(pos.token_amount) * price) / SOL : 0;
        const ratio = cost > 0 ? value / cost : 0;
        if (ratio > b.peakRatio) b.peakRatio = ratio;
        let exit = b.exitWanted || b.probe;
        if (!exit && cost > 0) {
          const held = b.entrySlot >= 0 ? slot - b.entrySlot : 0;
          if (ratio <= 1 - p.stopLoss) exit = true;
          else if (p.takeProfit > 0 && ratio >= 1 + p.takeProfit) exit = true;
          else if (b.peakRatio >= 1 + p.trailArm && ratio <= b.peakRatio * (1 - p.trailDrop)) exit = true;
          else if (held >= p.maxHoldSlots) exit = true;
          else if (held >= p.staleSlots && ratio < 1 + p.staleUp) exit = true;
          else if (b.creatorSoldSlot >= 0 && slot - b.creatorSoldSlot <= p.windowSlots && ratio < 1.05) exit = true;
          else {
            const f = flowOf(b, slot);
            if (f !== null && f.net <= -p.fadeNetSol && b.peakRatio > 0 && ratio <= b.peakRatio * 0.88) exit = true;
          }
        }
        if (exit && pos.token_amount > 0n) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
          b.exitWanted = true;
          freeSol -= txSol;
        } else if (
          !b.probe && p.partialTp > 0 && !b.partialDone && cost > 0 &&
          ratio >= 1 + p.partialTp && pos.token_amount > 2n
        ) {
          // Lock in part of a fast pump: bundled launches can dump in one
          // batch, and a trailing stop alone fills after the gap.
          const sellTokens = (pos.token_amount * BigInt(Math.round(p.partialFrac * 1000))) / 1000n;
          if (sellTokens > 0n) {
            orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: p.sellSlipBps });
            b.partialDone = true;
            freeSol -= txSol;
          }
        }
      }

      // ---- Adds: pyramid into strength on held selective positions. ----
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingMints.has(mint)) continue;
        const b = bookOf(mint);
        if (b.probe || b.exitWanted) continue;
        const stakeCap = b.stakeCapSol > 0 ? b.stakeCapSol : p.stakeSol;
        if (b.committedSol >= stakeCap) continue;
        if (slot - b.lastBuySlot < 25) continue;
        const f = flowOf(b, slot);
        if (f === null || f.net <= 0 || f.nearHigh < 0.94) continue;
        const price = priceOf(mint);
        if (price <= 0 || (b.lastBuyPrice > 0 && price < b.lastBuyPrice * 0.97)) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const want = Math.min(p.addBuySol, stakeCap - b.committedSol, capSol, freeSol - txSol);
        if (want < p.minBuySol) continue;
        orders.push({
          side: 'buy', mint,
          quote_lamports: BigInt(Math.floor(want * SOL)),
          max_slippage_bps: p.buySlipBps,
        });
        b.committedSol += want;
        b.lastBuySlot = slot;
        b.lastBuyPrice = price;
        freeSol -= want + txSol;
        void pos;
      }

      // ---- Bundled-launch sleeve: many distinct buyers push real reserve
      // past launchMinRealSol within the first slots, creator not dominant
      // and not selling. Coordinated launches like this kept pumping in the
      // dev window; decide once, early, and pyramid into strength. ----
      if (p.launchEnabled > 0 && slotsFree > 0 && orders.length < maxOrders) {
        for (const mint of touched) {
          if (slotsFree <= 0 || orders.length >= maxOrders) break;
          if (state.positions.has(mint) || pendingMints.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete || curve.created_slot === null) continue;
          const b = bookOf(mint);
          if (b.launchDecided || b.entries >= 1) continue;
          const age = slot - curve.created_slot;
          if (age > p.launchMaxAge) { b.launchDecided = true; continue; }
          const realSol = Number(curve.real_quote_reserves) / SOL;
          if (realSol < p.launchMinRealSol) continue; // may still get there this age window
          if (realSol > p.launchMaxRealSol || b.devSellSol > 0) { b.launchDecided = true; continue; }
          if (b.launchBuyers.size < p.launchMinBuyers) continue; // buyers may still arrive
          if (b.devBuySol > p.launchMaxDevBuySol) continue;
          if (b.launchSellSol > 0.25 * realSol) continue;
          b.launchDecided = true;
          const strong = realSol >= p.launchStrongRealSol && b.launchBuyers.size >= p.launchStrongBuyers && age === 0;
          const capSol = Number(state.maxBuyLamports(mint)) / SOL;
          const want = Math.min(strong ? p.launchFirstBuySol : p.launchMediumFirstBuySol, capSol, freeSol - txSol);
          if (want < p.minBuySol) continue;
          orders.push({
            side: 'buy', mint,
            quote_lamports: BigInt(Math.floor(want * SOL)),
            max_slippage_bps: p.buySlipBps,
          });
          b.entries += 1;
          b.entrySlot = slot;
          b.committedSol = want;
          b.stakeCapSol = strong ? p.launchStakeSol : p.launchMediumStakeSol;
          b.partialDone = false;
          b.peakRatio = 0;
          b.exitWanted = false;
          b.probe = false;
          b.lastBuySlot = slot;
          b.lastBuyPrice = priceOf(mint);
          freeSol -= want + txSol;
          slotsFree -= 1;
        }
      }

      // ---- Selective entries on touched curves, best flow first. ----
      if (p.momEnabled > 0 && slotsFree > 0 && orders.length < maxOrders) {
        const cands: { mint: Pubkey; score: number; f: Flow }[] = [];
        for (const mint of touched) {
          if (state.positions.has(mint) || pendingMints.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const b = bookOf(mint);
          if (b.entries >= p.maxEntriesPerCoin) continue;
          if (slot - b.lastExitSlot < p.cooldownSlots) continue;
          const f = flowOf(b, slot);
          if (f === null || !qualifies(b, slot, f)) continue;
          const score = f.net * Math.sqrt(f.buyers) * (0.5 + f.priceUp);
          cands.push({ mint, score, f });
        }
        cands.sort((a, z) => z.score - a.score);
        let placed = 0;
        for (const c of cands) {
          if (placed >= p.maxSelectivePerBatch || slotsFree <= 0 || orders.length >= maxOrders) break;
          const capSol = Number(state.maxBuyLamports(c.mint)) / SOL;
          const want = Math.min(p.firstBuySol, capSol, freeSol - txSol);
          if (want < p.minBuySol) continue;
          const b = bookOf(c.mint);
          orders.push({
            side: 'buy', mint: c.mint,
            quote_lamports: BigInt(Math.floor(want * SOL)),
            max_slippage_bps: p.buySlipBps,
          });
          b.entries += 1;
          b.entrySlot = slot;
          b.committedSol = want;
          b.stakeCapSol = p.stakeSol;
          b.peakRatio = 0;
          b.exitWanted = false;
          b.probe = false;
          b.lastBuySlot = slot;
          b.lastBuyPrice = priceOf(c.mint);
          freeSol -= want + txSol;
          slotsFree -= 1;
          placed += 1;
        }
      }

      // ---- Guardrail pacing probe: only when behind schedule. ----
      const elapsedHours = firstTime !== null && lastTime !== null ? (lastTime - firstTime) / 3600 : 0;
      const paceNeed = Math.min(p.paceTarget, Math.floor(elapsedHours * p.pacePerHour));
      const inFlight = [...books.values()].filter((b) => b.probe).length;
      if (
        doneCoins.size + inFlight < paceNeed &&
        doneCoins.size < p.paceTarget &&
        slotsFree > 0 && orders.length < maxOrders
      ) {
        let best: { mint: Pubkey; realSol: number } | null = null;
        for (const mint of touched) {
          if (state.positions.has(mint) || pendingMints.has(mint) || doneCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const b = bookOf(mint);
          if (b.probe) continue;
          const f = flowOf(b, slot);
          if (f === null || f.realSol < p.probeMinRealSol || f.trades < 5) continue;
          if (best === null || f.realSol > best.realSol) best = { mint, realSol: f.realSol };
        }
        if (best !== null) {
          const capSol = Number(state.maxBuyLamports(best.mint)) / SOL;
          const want = Math.min(p.probeSol, capSol, freeSol - txSol);
          if (want >= 0.011) {
            const b = bookOf(best.mint);
            orders.push({
              side: 'buy', mint: best.mint,
              quote_lamports: BigInt(Math.floor(want * SOL)),
              max_slippage_bps: p.buySlipBps,
            });
            b.probe = true;
            b.entrySlot = slot;
            b.committedSol = want;
            freeSol -= want + txSol;
            slotsFree -= 1;
          }
        }
      }

      return orders.slice(0, maxOrders);
    },
  };
}
