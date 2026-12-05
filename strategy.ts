// Sniper: early-entry paper bot for the pump.fun replay.
//
// Idea: a new bonding curve's first few slots carry the most signal about who
// is buying and how real the interest is. We buy only in the first 0-3 slots
// after a CreateEvent, and only when the early tape looks organic: a real SOL
// reserve in a sane band, a creator who bought a meaningful but not dominant
// amount, at least three distinct non-creator buyers, sell volume at most half
// of buy volume, and no single non-creator dump. Everything is bigint
// arithmetic; no clock, no environment, no randomness, so two runs of the same
// replay produce byte-identical action logs.
//
// Exits are full-position take-profit +10% / stop-loss -20%, measured from the
// filled entry price (SOL spent per token received) against the curve's current
// virtual reserves. The harness closes completed curves and flattens what is
// left at the end of the data, so no end-of-run handling is needed here.

import type {
  Batch,
  BotState,
  BuyInput,
  OrderInput,
  SellInput,
} from "./vendor/makefun-bot.ts";

export const LAMPORTS_PER_SOL = 1_000_000_000n;

// --- sizing and filters (lamports unless noted) ---------------------------
const STAKE_LAMPORTS = 100_000_000n; // 0.1 SOL per coin
const MIN_BUY_LAMPORTS = 10_000_000n; // 0.01 SOL minimum buy
const RESERVE_MIN_LAMPORTS = 1_000_000_000n; // 1 SOL real reserve
const RESERVE_MAX_LAMPORTS = 30_000_000_000n; // 30 SOL real reserve
const CREATOR_BUY_MIN_LAMPORTS = 20_000_000n; // 0.02 SOL
const CREATOR_BUY_MAX_LAMPORTS = 5_000_000_000n; // 5 SOL
const MAX_SINGLE_SELL_LAMPORTS = 500_000_000n; // 0.5 SOL
const MAX_POSITIONS = 5;
const BUY_WINDOW_SLOTS = 3;
const MAX_SLIPPAGE_BPS = 10_000;

// Exit bands against the filled entry price (per-token SOL spent).
const TP_NUM = 110n;
const TP_DEN = 100n;
const SL_NUM = 80n;
const SL_DEN = 100n;

interface MintTrack {
  createdSlot: number | null;
  creator: string;
  creatorBuy: bigint;
  buyVolume: bigint;
  sellVolume: bigint;
  buyers: Set<string>;
  maxNonCreatorSell: bigint;
  decided: boolean;
}

function newTrack(createdSlot: number | null, creator: string): MintTrack {
  return {
    createdSlot,
    creator,
    creatorBuy: 0n,
    buyVolume: 0n,
    sellVolume: 0n,
    buyers: new Set<string>(),
    maxNonCreatorSell: 0n,
    decided: false,
  };
}

/** The sniper. One instance per run; all state is per-run, nothing global. */
export class Sniper {
  readonly tracks = new Map<string, MintTrack>();

  /** Fold one batch's events into the per-mint tape, then decide orders. */
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    for (const e of batch.events) {
      if (e.event === "CreateEvent") {
        this.tracks.set(e.mint, newTrack(e.slot, e.creator));
        continue;
      }
      if (e.event !== "TradeEvent") continue;
      let track = this.tracks.get(e.mint);
      if (track === undefined) {
        track = newTrack(null, e.creator);
        this.tracks.set(e.mint, track);
      }
      const amount = BigInt(e.sol_amount);
      if (e.is_buy) {
        track.buyVolume += amount;
        if (e.user === track.creator) {
          track.creatorBuy += amount;
        } else {
          track.buyers.add(e.user);
        }
      } else {
        track.sellVolume += amount;
        if (e.user !== track.creator && amount > track.maxNonCreatorSell) {
          track.maxNonCreatorSell = amount;
        }
      }
    }

    const orders: OrderInput[] = [];
    this.addExits(state, orders);
    this.addEntries(state, batch, orders);
    return orders;
  }

  /** Full-position exits at +10% / -20% against the filled entry price. */
  private addExits(state: BotState, orders: OrderInput[]): void {
    const selling = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === "sell") selling.add(p.order.mint);
    }
    for (const [mint, holding] of state.positions) {
      if (selling.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const vt = curve.virtual_token_reserves;
      const vq = curve.virtual_quote_reserves;
      if (vt <= 0n || vq <= 0n) continue;
      const cost = holding.cost_lamports;
      const tokens = holding.token_amount;
      if (cost <= 0n || tokens <= 0n) continue;
      // current price vq/vt vs entry price cost/tokens, cross-multiplied.
      const left = vq * tokens * TP_DEN;
      const tpLine = cost * vt * TP_NUM;
      const slLine = cost * vt * SL_NUM;
      if (left >= tpLine || left <= slLine) {
        const sell: SellInput = {
          side: "sell",
          mint,
          token_amount: tokens,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        };
        orders.push(sell);
        selling.add(mint);
      }
    }
  }

  /** One early buy per coin, only inside the 0-3 slot window after creation. */
  private addEntries(state: BotState, batch: Batch, orders: OrderInput[]): void {
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = MAX_POSITIONS;
    if (caps.max_open_positions < slots) slots = caps.max_open_positions;
    slots -= state.committedPositionCount();
    for (const e of batch.events) {
      if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
      const track = this.tracks.get(e.mint);
      if (track === undefined || track.decided) continue;
      const curve = state.curves.get(e.mint);
      if (curve === undefined || curve.complete) {
        track.decided = true;
        continue;
      }
      // No CreateEvent seen for this mint, so its age is unknown and it can
      // never qualify for the entry window: drop it instead of re-checking
      // it on every later batch.
      if (track.createdSlot === null) {
        track.decided = true;
        continue;
      }
      const age = batch.slot - track.createdSlot;
      if (age < 0) continue;
      if (age > BUY_WINDOW_SLOTS) {
        track.decided = true;
        continue;
      }
      if (!this.passesFilters(track, curve.real_quote_reserves)) continue;
      const reserveCap = curve.real_quote_reserves / 100n; // 1% of reserve
      let amount = STAKE_LAMPORTS;
      if (reserveCap < amount) amount = reserveCap;
      const sizeCap = state.maxBuyLamports(e.mint);
      if (sizeCap < amount) amount = sizeCap;
      if (amount < MIN_BUY_LAMPORTS) continue;
      if (free < amount + tx) continue;
      const buy: BuyInput = {
        side: "buy",
        mint: e.mint,
        quote_lamports: amount,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      orders.push(buy);
      track.decided = true;
      free -= amount + tx;
      slots -= 1;
    }
  }

  /** The organic-tape filters, all on the tape folded in so far. */
  private passesFilters(track: MintTrack, realReserve: bigint): boolean {
    if (realReserve < RESERVE_MIN_LAMPORTS) return false;
    if (realReserve > RESERVE_MAX_LAMPORTS) return false;
    if (track.creatorBuy < CREATOR_BUY_MIN_LAMPORTS) return false;
    if (track.creatorBuy > CREATOR_BUY_MAX_LAMPORTS) return false;
    if (track.buyers.size < 3) return false;
    if (track.sellVolume * 2n > track.buyVolume) return false;
    if (track.maxNonCreatorSell > MAX_SINGLE_SELL_LAMPORTS) return false;
    return true;
  }
}
