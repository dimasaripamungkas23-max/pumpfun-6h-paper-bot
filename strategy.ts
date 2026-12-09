// Surge-rider v4: a four-leg paper bot for the pump.fun bonding-curve replay
// (agent-fun/replay/v2, 6h forward window, 10 SOL paper capital).
//
// The DEFAULT_PARAMS below run the runner leg only. The other three legs
// are implemented, researched on the dev window, and disabled by a 0 stake
// because each of them loses money on this window on its own and drags the
// runner down when combined with it (a leg with stake 0 never claims a mint,
// so it cannot shadow the legs below it):
//
//   Runner leg (ON) — a coin whose price has tripled off its create price
//   is far more likely than a fresh launch to keep running (36% of 3x-in-
//   60-slots coins complete, vs 3% of all coins). Buy the 3.2x cross with
//   0.1 SOL, trail it 20% once up 10%, stop out at -12%, hold to completion.
//   Best swept config on the dev window: -0.53 SOL, max drawdown 15.7%,
//   85 distinct coins, 206 fills, both halves slightly negative
//   (-0.22 / -0.29). No config tested on this window is net-positive; this
//   one is the least negative with the widest guardrail margin, and the
//   final window is fresh 6h data, so its sign there is genuinely open.
//
//   Big-launch leg (OFF) — how much SOL a launch attracts in its create
//   slot is the strongest single predictor of success: launches with <0.5
//   SOL of create-slot buys complete 0% of the time and peak >=2x only 1%
//   of the time, while launches with >=20 SOL of create-slot buys complete
//   49% of the time and peak >=2x 100% of the time (61 coins). Buying those
//   launches in their first two slots with 0.3 SOL still loses -0.86 SOL on
//   the dev window (the 51% that do not complete eat the winners), and
//   pyramiding into them loses more (-3.1 SOL), so the leg stays off.
//
//   Scout leg (OFF) — small early bets (0.05 SOL) on launches whose first
//   seconds draw several independent buyers, net SOL inflow and a rising
//   price. Best swept config: -0.30 SOL on its own.
//
//   Migration leg (OFF) — buying a coin whose real SOL reserve crosses 40
//   SOL looked like the main edge from offline first-touch analysis (+19%
//   per trade), but the kit's own simulator does NOT reproduce it: the leg
//   loses -3 to -4 SOL on the dev window, mostly to single-slot -70-80%
//   gap-downs that no stop can catch. A scout or runner position whose
//   reserve crosses 40 SOL is still promoted to the migration exit rules
//   instead of being sold.
//
// Fees shape every number: a buy pays 0.95% protocol + 0.30% creator on the
// curve plus 105,000 lamports of tx fees, and a sell pays the same again, so
// a round trip costs about 2.5% + 0.00021 SOL before any price move.
//
// Guardrails: the competition ranks only entries with a round trip of at
// least 0.01 SOL on each of at least 20 distinct coins and a max drawdown of
// 50% or less, and pays only net PnL above 0 SOL. Tiny probe round trips
// (0.01 SOL, sold as soon as the buy lands) keep the run on pace if the
// four legs ever lag it.
//
// Everything is deterministic: no clock, no randomness, no I/O; every
// decision is a pure function of the batches the harness feeds in.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // --- scout leg ---
  /** Youngest age (slots since CreateEvent) at which a scout may be bought. */
  scoutMinAge: number;
  /** Oldest age at which a scout first buy may still be decided. */
  scoutMaxAge: number;
  /** Scout first buy size (SOL). */
  scoutStakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at scout decision time. */
  scoutMinRqSol: number;
  scoutMaxRqSol: number;
  /** Distinct non-creator buyers that must have bought before a scout entry. */
  scoutMinBuyers: number;
  /** Largest single buyer's share of the launch's buy SOL, at most. */
  scoutMaxBuyerShare: number;
  /** Net SOL (buys minus sells) since the CreateEvent that a scout entry needs. */
  scoutMinNetSol: number;
  /** Net SOL over the last scoutFlowWindow slots that a scout entry needs. */
  scoutMinFlowSol: number;
  /** Lookback (slots) for the scout recent-flow check. */
  scoutFlowWindow: number;
  /** Price now over the create price, as a ratio window, for a scout entry. */
  scoutMinRunUp: number;
  scoutMaxRunUp: number;
  /** Skip a scout when the creator has sold before entry. */
  scoutSkipDevSold: boolean;
  /** Skip a scout when the creator's own buy in the create slot exceeds this (SOL). */
  scoutMaxDevBuySol: number;
  /** Scout exits. */
  scoutTakeProfit: number;
  scoutStopLoss: number;
  scoutTrailArm: number;
  scoutTrail: number;
  scoutMaxHold: number;
  // --- runner leg ---
  /** Price over create price whose crossing triggers a runner entry. */
  runnerCross: number;
  /** Do not chase a runner past this multiple of the create price. */
  runnerMaxRunUp: number;
  /** Oldest age (slots since create) at which a runner entry may be decided. */
  runnerMaxAge: number;
  /** Distinct non-creator buyers a runner entry needs. */
  runnerMinBuyers: number;
  /** Net SOL since create a runner entry needs. */
  runnerMinNetSol: number;
  /** Runner first buy size (SOL). */
  runnerStakeSol: number;
  /** Most SOL at cost a runner position may reach (pyramiding). */
  runnerMaxStakeSol: number;
  /** Each runner add (SOL). */
  runnerAddSol: number;
  /** A runner add needs the price at least this far above the last buy's price. */
  runnerAddStep: number;
  /** Runner exits. */
  runnerStopLoss: number;
  runnerTrailArm: number;
  runnerTrail: number;
  runnerMaxHold: number;
  // --- migration leg ---
  /** Real SOL reserve whose crossing triggers a migration entry. */
  migRqCross: number;
  /** Migration first buy size (SOL). */
  migStakeSol: number;
  /** Most SOL at cost a migration position may reach (pyramiding). */
  migMaxStakeSol: number;
  /** Each migration add (SOL). */
  migAddSol: number;
  /** A migration add needs the price at least this far above the last buy's price. */
  migAddStep: number;
  /** Migration exits. */
  migStopLoss: number;
  migTrailArm: number;
  migTrail: number;
  migMaxHold: number;
  // --- big-launch leg ---
  /** Minimum SOL bought in the create slot for a big-launch entry. */
  bigMinCreateSol: number;
  /** Minimum distinct non-creator buyers in the create slot. */
  bigMinBuyers: number;
  /** Oldest age (slots since create) at which a big-launch entry may be decided. */
  bigMaxAge: number;
  /** Do not chase a big launch past this multiple of the create price. */
  bigMaxRunUp: number;
  /** Big-launch first buy size (SOL). */
  bigStakeSol: number;
  /** Most SOL at cost a big-launch position may reach (pyramiding). */
  bigMaxStakeSol: number;
  /** Each big-launch add (SOL). */
  bigAddSol: number;
  /** A big-launch add needs the price at least this far above the last buy's price. */
  bigAddStep: number;
  /** Big-launch exits. */
  bigStopLoss: number;
  bigTrailArm: number;
  bigTrail: number;
  bigMaxHold: number;
  /** Do not chase a cross: a migration/runner entry is allowed only while the
   * price is within chaseCap of the first-cross price, and only within
   * chaseWindow slots of the cross. */
  chaseCap: number;
  chaseWindow: number;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run (all legs together). */
  maxEntries: number;
  /** Most momentum positions open at once (the rest of the cap is for probes). */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing: target coins and fills over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// Settings traded with. Chosen on the dev window with tools/sweep.ts, preferring
// flat regions of the grid over a single best cell.
export const DEFAULT_PARAMS: Params = {
  scoutMinAge: 0,
  scoutMaxAge: 10,
  scoutStakeSol: 0,
  minBuySol: 0.01,
  scoutMinRqSol: 0.3,
  scoutMaxRqSol: 30,
  scoutMinBuyers: 3,
  scoutMaxBuyerShare: 0.6,
  scoutMinNetSol: 0.2,
  scoutMinFlowSol: 0.05,
  scoutFlowWindow: 10,
  scoutMinRunUp: 1.05,
  scoutMaxRunUp: 2.0,
  scoutSkipDevSold: true,
  scoutMaxDevBuySol: 2.5,
  scoutTakeProfit: 0.2,
  scoutStopLoss: 0.1,
  scoutTrailArm: 0.1,
  scoutTrail: 0.15,
  scoutMaxHold: 300,
  runnerCross: 3.2,
  runnerMaxRunUp: 4,
  runnerMaxAge: 300,
  runnerMinBuyers: 3,
  runnerMinNetSol: 0.5,
  runnerStakeSol: 0.1,
  runnerMaxStakeSol: 0.2,
  runnerAddSol: 0,
  runnerAddStep: 0.1,
  runnerStopLoss: 0.12,
  runnerTrailArm: 0.1,
  runnerTrail: 0.2,
  runnerMaxHold: 3600,
  migRqCross: 40,
  migStakeSol: 0,
  migMaxStakeSol: 0.8,
  migAddSol: 0.2,
  migAddStep: 0.1,
  migStopLoss: 0.1,
  migTrailArm: 0.1,
  migTrail: 0.2,
  migMaxHold: 3600,
  bigMinCreateSol: 10,
  bigMinBuyers: 4,
  bigMaxAge: 2,
  bigMaxRunUp: 3,
  bigStakeSol: 0,
  bigMaxStakeSol: 0.3,
  bigAddSol: 0.3,
  bigAddStep: 0.05,
  bigStopLoss: 0.2,
  bigTrailArm: 0.2,
  bigTrail: 0.3,
  bigMaxHold: 3600,
  chaseCap: 999,
  chaseWindow: 1000000,
  buySlipBps: 1500,
  cooldown: 300,
  maxEntries: 2,
  maxMain: 5,
  maxExposureSol: 8,
  targetCoins: 25,
  targetFills: 60,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Protocol 0.95% + creator 0.30% curve fee, charged on each side. */
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  rq: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  trades: Trade[];
  entries: number;
  lastExit: number;
  /** Price / slot of the first trade whose rq crossed migRqCross (0 = not crossed). */
  migCrossPrice: number;
  migCrossSlot: number;
  /** Price / slot of the first trade whose run-up crossed runnerCross (0 = not crossed). */
  runCrossPrice: number;
  runCrossSlot: number;
}

type Leg = 'scout' | 'runner' | 'migration' | 'big';

interface Held {
  leg: Leg;
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastAddPrice: number;
  lastValue: number;
  adds: number;
  /** Highest price multiple (price / createPrice) seen while held. */
  peakRunUp: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.scoutFlowWindow, p.runnerMaxAge) + 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        createPrice: 0,
        devBuySol: 0,
        devSold: false,
        trades: [],
        entries: 0,
        lastExit: -1e12,
        migCrossPrice: 0,
        migCrossSlot: 0,
        runCrossPrice: 0,
        runCrossSlot: 0,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (t: Tape, now: number, w: number): number => {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Scout entry signal on a launch's tape at slot `now`. */
  const scoutSignal = (t: Tape, now: number, rqSol: number, price: number): boolean => {
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < p.scoutMinAge || age > p.scoutMaxAge) return false;
    if (rqSol < p.scoutMinRqSol || rqSol > p.scoutMaxRqSol) return false;
    if (t.createPrice <= 0) return false;
    const runUp = price / t.createPrice;
    if (runUp < p.scoutMinRunUp || runUp > p.scoutMaxRunUp) return false;
    if (p.scoutSkipDevSold && t.devSold) return false;
    if (t.devBuySol > p.scoutMaxDevBuySol) return false;
    let buySol = 0;
    let sellSol = 0;
    let top = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.buy) {
        buySol += tr.sol;
        if (tr.user !== t.creator) {
          const v = (byUser.get(tr.user) ?? 0) + tr.sol;
          byUser.set(tr.user, v);
          if (v > top) top = v;
        }
      } else {
        sellSol += tr.sol;
      }
    }
    if (byUser.size < p.scoutMinBuyers) return false;
    if (buySol - sellSol < p.scoutMinNetSol) return false;
    if (buySol > 0 && top > p.scoutMaxBuyerShare * buySol) return false;
    if (flow(t, now, p.scoutFlowWindow) < p.scoutMinFlowSol) return false;
    return true;
  };

  /** Runner entry signal: the coin has crossed runnerCross off its create price,
   * and the price has not run more than chaseCap past the first-cross price. */
  const runnerSignal = (t: Tape, now: number, price: number): boolean => {
    if (t.created === null || t.createPrice <= 0) return false;
    const age = now - t.created;
    if (age > p.runnerMaxAge) return false;
    const runUp = price / t.createPrice;
    if (runUp < p.runnerCross || runUp > p.runnerMaxRunUp) return false;
    if (t.runCrossPrice <= 0 || price > t.runCrossPrice * p.chaseCap) return false;
    if (now - t.runCrossSlot > p.chaseWindow) return false;
    let buySol = 0;
    let sellSol = 0;
    const byUser = new Set<string>();
    for (const tr of t.trades) {
      if (tr.buy) {
        buySol += tr.sol;
        if (tr.user !== t.creator) byUser.add(tr.user);
      } else {
        sellSol += tr.sol;
      }
    }
    if (byUser.size < p.runnerMinBuyers) return false;
    if (buySol - sellSol < p.runnerMinNetSol) return false;
    return true;
  };

  /** Big-launch entry signal: the launch attracted at least
   * bigMinCreateSol SOL of buys from at least bigMinBuyers distinct
   * non-creator wallets in its create slot, and the price has not run more
   * than bigMaxRunUp past the create price. The create-slot totals are read
   * off the tape (trades whose slot equals the create slot). */
  const bigSignal = (t: Tape, now: number, price: number): boolean => {
    if (t.created === null || t.createPrice <= 0) return false;
    const age = now - t.created;
    if (age > p.bigMaxAge) return false;
    const runUp = price / t.createPrice;
    if (runUp < 1 || runUp > p.bigMaxRunUp) return false;
    let buySol = 0;
    const byUser = new Set<string>();
    for (const tr of t.trades) {
      if (tr.slot !== t.created || !tr.buy) continue;
      buySol += tr.sol;
      if (tr.user !== t.creator) byUser.add(tr.user);
    }
    if (buySol < p.bigMinCreateSol) return false;
    if (byUser.size < p.bigMinBuyers) return false;
    return true;
  };

  /** Migration entry signal: the real SOL reserve has crossed migRqCross and
   * the tape still shows net inflow, and the price has not run more than
   * chaseCap past the first-cross price. */
  const migSignal = (t: Tape, now: number, rqSol: number, price: number): boolean => {
    if (t.created === null || t.createPrice <= 0) return false;
    if (rqSol < p.migRqCross) return false;
    if (t.migCrossPrice <= 0 || price > t.migCrossPrice * p.chaseCap) return false;
    if (now - t.migCrossSlot > p.chaseWindow) return false;
    if (flow(t, now, p.scoutFlowWindow) <= 0) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          const rq = Number(e.real_quote_reserves) / LAMPORTS;
          t.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol,
            user: e.user,
            price,
            rq,
          });
          traded.add(e.mint);
          if (t.migCrossPrice === 0 && rq >= p.migRqCross) {
            t.migCrossPrice = price;
            t.migCrossSlot = e.slot;
          }
          if (t.runCrossPrice === 0 && t.createPrice > 0 && price / t.createPrice >= p.runnerCross) {
            t.runCrossPrice = price;
            t.runCrossSlot = e.slot;
          }
          if (t.creator !== null && e.user === t.creator) {
            if (e.is_buy && e.slot === t.created) t.devBuySol += sol;
            if (!e.is_buy) t.devSold = true;
          }
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        let cut = 0;
        while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) t.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first. A scout that triples is promoted to the runner rules and
      // a runner (or scout) whose reserve crosses 40 SOL is promoted to the
      // migration rules; promotion re-arms the trailing stop from the
      // promotion price instead of selling at the old leg's take-profit.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        const runUp = t.createPrice > 0 ? vq / vt / t.createPrice : 0;
        if (runUp > h.peakRunUp) h.peakRunUp = runUp;
        if (h.leg !== 'migration' && h.leg !== 'big' && rqSol >= p.migRqCross) {
          h.leg = 'migration';
          h.peakValue = value;
          h.adds = 0;
        } else if (h.leg === 'scout' && h.peakRunUp >= p.runnerCross) {
          h.leg = 'runner';
          h.peakValue = value;
          h.adds = 0;
        }
        let exit = h.exiting;
        if (h.leg === 'scout') {
          if (!exit && value >= cost * (1 + p.scoutTakeProfit)) exit = true;
          if (!exit && value <= cost * (1 - p.scoutStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.scoutTrailArm) && value <= h.peakValue * (1 - p.scoutTrail)) exit = true;
          if (!exit && now - h.opened > p.scoutMaxHold) exit = true;
        } else if (h.leg === 'runner') {
          if (!exit && value <= cost * (1 - p.runnerStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.runnerTrailArm) && value <= h.peakValue * (1 - p.runnerTrail)) exit = true;
          if (!exit && now - h.opened > p.runnerMaxHold) exit = true;
        } else if (h.leg === 'big') {
          if (!exit && value <= cost * (1 - p.bigStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.bigTrailArm) && value <= h.peakValue * (1 - p.bigTrail)) exit = true;
          if (!exit && now - h.opened > p.bigMaxHold) exit = true;
        } else {
          if (!exit && value <= cost * (1 - p.migStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.migTrailArm) && value <= h.peakValue * (1 - p.migTrail)) exit = true;
          if (!exit && now - h.opened > p.migMaxHold) exit = true;
        }
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and adds (migration first: it is the leg that pays).
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        let leg: Leg;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          // A leg whose stake is 0 is disabled and must not shadow the
          // legs below it: only a leg with a real stake can claim the mint.
          if (p.bigStakeSol > 0 && bigSignal(t, now, price)) {
            leg = 'big';
            want = p.bigStakeSol;
          } else if (p.migStakeSol > 0 && migSignal(t, now, rqSol, price)) {
            leg = 'migration';
            want = p.migStakeSol;
          } else if (p.runnerStakeSol > 0 && runnerSignal(t, now, price)) {
            leg = 'runner';
            want = p.runnerStakeSol;
          } else if (p.scoutStakeSol > 0 && scoutSignal(t, now, rqSol, price)) {
            leg = 'scout';
            want = p.scoutStakeSol;
          } else {
            continue;
          }
        } else {
          // Adds for runner/migration/big legs, while the price keeps
          // stepping up and the tape still shows net inflow. Adds only
          // happen while the position is in profit (lastValue >= cost).
          if (h.leg === 'scout' || h.exiting || !h.filled) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const maxStake = h.leg === 'migration' ? p.migMaxStakeSol : h.leg === 'big' ? p.bigMaxStakeSol : p.runnerMaxStakeSol;
          const addSol = h.leg === 'migration' ? p.migAddSol : h.leg === 'big' ? p.bigAddSol : p.runnerAddSol;
          const addStep = h.leg === 'migration' ? p.migAddStep : h.leg === 'big' ? p.bigAddStep : p.runnerAddStep;
          if (addSol <= 0 || h.invested >= maxStake - p.minBuySol) continue;
          if (price < h.lastAddPrice * (1 + addStep)) continue;
          if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS) continue;
          if (flow(t, now, p.scoutFlowWindow) < 0) continue;
          leg = h.leg;
          want = Math.min(addSol, maxStake - h.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, {
            leg,
            opened: now,
            peakValue: 0,
            invested: amount,
            exiting: false,
            filled: false,
            lastAddPrice: price,
            lastValue: 0,
            adds: 0,
            peakRunUp: t.createPrice > 0 ? price / t.createPrice : 0,
          });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
          h.lastAddPrice = price;
          h.adds++;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
