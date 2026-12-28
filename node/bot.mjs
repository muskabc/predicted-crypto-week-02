// Harborlight Crypto Momentum — live spot bot for predicted.gg paper markets.
//
// Strategy in one paragraph: the race scores an MPPM with gamma 10, which
// punishes variance hard, so this bot keeps gross exposure small and only
// holds coins whose hourly trend is pointing up. For BTC, ETH and SOL spot
// it compares a fast and a slow EMA of hourly closes, scales the position
// by realised volatility, and rebalances through a drift band so ordinary
// price movement produces a steady trickle of tagged fills. A small
// participation floor keeps the bot in the market early in the week, a
// drawdown guard halves risk and then flattens, and everything is sold
// back to cash shortly before the deadline. Spot only: no leverage, no
// funding, no liquidation path.
//
// Environment: CT_API_KEY (required), RACE_COMMIT8 (required, first 8 hex
// of the submitted commit, used in every client_order_id tag),
// PREDICTED_API_URL (default https://predicted.gg), POLL_INTERVAL_SEC
// (default 120), BOT_STATE (state file path, default under /tmp).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const ORIGIN = (process.env.PREDICTED_API_URL ?? 'https://predicted.gg').replace(/\/$/, '');
const KEY = process.env.CT_API_KEY ?? '';
const COMMIT8 = (process.env.RACE_COMMIT8 ?? '').trim();
const POLL_MS = Math.max(30, Number(process.env.POLL_INTERVAL_SEC ?? 120)) * 1000;
const STATE_PATH = process.env.BOT_STATE ?? '/tmp/harborlight-bot-state.json';

const COINS = [
  { base: 'BTC', step: 0.00001, digits: 5 },
  { base: 'ETH', step: 0.0001, digits: 4 },
  { base: 'SOL', step: 0.01, digits: 2 },
];
const RACE_END = Date.parse('2027-01-04T21:54:00Z');
const STOP_BUYING = Date.parse('2027-01-04T10:00:00Z');
const FLATTEN_FROM = Date.parse('2027-01-04T19:54:00Z');
const BAND = 0.009;          // rebalance when drift exceeds 0.9% of equity
const MIN_TRADE_USD = 220;   // ignore dust rebalances
const COOLDOWN_MS = 18 * 60 * 1000;

function stamp() {
  return new Date().toISOString();
}
function log(line) {
  console.log(`${stamp()} ${line}`);
}

const state = loadState();
function loadState() {
  const fresh = { seq: 0, accepted: 0, fills: 0, peakEquity: 0, pausedUntil: 0, lastTradeAt: {} };
  if (!existsSync(STATE_PATH)) return fresh;
  try {
    return { ...fresh, ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) };
  } catch {
    return fresh;
  }
}
function saveState() {
  try {
    writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
  } catch (err) {
    log(`state save failed: ${err.message}`);
  }
}

async function venue(path, options = {}) {
  const res = await fetch(`${ORIGIN}${path}`, {
    ...options,
    signal: AbortSignal.timeout(30000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      ...(options.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(body).slice(0, 220)}`);
  return body;
}

async function publicJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: { accept: 'application/json', 'user-agent': 'harborlight-momentum/1.0' },
  });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

// Hourly closes, oldest first, plus the latest tick.
async function marketPicture(base) {
  const [ticker, candles] = await Promise.all([
    publicJson(`https://api.exchange.coinbase.com/products/${base}-USD/ticker`),
    publicJson(`https://api.exchange.coinbase.com/products/${base}-USD/candles?granularity=3600`),
  ]);
  const closes = candles
    .slice()
    .sort((a, b) => a[0] - b[0])
    .map((row) => Number(row[4]))
    .filter((v) => Number.isFinite(v) && v > 0);
  return { price: Number(ticker.price), closes };
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let acc = values[0];
  for (let i = 1; i < values.length; i += 1) acc = values[i] * k + acc * (1 - k);
  return acc;
}

function hourlyVol(closes) {
  const tail = closes.slice(-49);
  const rets = [];
  for (let i = 1; i < tail.length; i += 1) rets.push(Math.log(tail[i] / tail[i - 1]));
  if (rets.length < 8) return 0.01;
  const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
  const variance = rets.reduce((s, v) => s + (v - mean) ** 2, 0) / rets.length;
  return Math.max(0.0015, Math.sqrt(variance));
}

// Target weight for one coin, as a fraction of equity. Zero when the trend
// is down; otherwise a volatility-scaled slice with a hard cap.
function targetWeight(picture, now) {
  const { price, closes } = picture;
  if (closes.length < 40 || !(price > 0)) return 0.02;
  const fast = ema(closes, 12);
  const slow = ema(closes, 36);
  const dayAgo = closes[Math.max(0, closes.length - 25)];
  const dayMove = price / dayAgo - 1;
  const trendUp = fast > slow && price > slow;
  if (!trendUp && dayMove < 0.004) {
    // Spot cannot short, so a downtrend means near-flat — but a small
    // early-week stake still applies, otherwise a falling tape all week
    // would leave the entry with no fills at all. It fades out two days
    // before the deadline like the main floor below.
    return now < RACE_END - 48 * 3600 * 1000 ? 0.012 : 0;
  }
  const vol = hourlyVol(closes);
  let weight = 0.055 * Math.min(1.5, Math.max(0.45, 0.006 / vol));
  if (dayMove > 0.02) weight *= 1.2;
  if (dayMove < -0.015) weight *= 0.55;
  // Early-week participation floor so the fill count starts building even
  // in a flat tape; it fades out two days before the deadline.
  if (now < RACE_END - 48 * 3600 * 1000) weight = Math.max(weight, 0.02);
  return Math.min(0.09, weight);
}

function floorQty(coin, qty) {
  const floored = Math.floor(qty / coin.step) * coin.step;
  return floored > 0 ? floored.toFixed(coin.digits) : null;
}

async function placeTagged(order) {
  state.seq += 1;
  const tag = `mf1.${COMMIT8}.${state.seq}`;
  const reply = await venue('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({ ...order, client_order_id: tag }),
  });
  state.accepted += 1;
  const placed = reply.order ?? reply;
  const filled = Number(placed.filled_qty ?? 0);
  if (filled > 0 || String(placed.status ?? '').toLowerCase().includes('fill')) {
    state.fills += 1;
  }
  log(`order ${order.side} ${order.symbol} ${order.notional ? `$${order.notional}` : order.qty} tag=${tag} status=${placed.status ?? 'accepted'} filled=${placed.filled_qty ?? '?'}`);
  return placed;
}

// Move one coin toward its target dollar value. Buys go by notional so the
// venue sizes them; sells go by quantity floored to the coin's step.
async function steer(coin, targetUsd, heldQty, price, equity, now, flattening) {
  const symbol = `${coin.base}-USD`;
  const heldUsd = heldQty * price;
  const gap = targetUsd - heldUsd;
  if (Math.abs(gap) < Math.max(MIN_TRADE_USD, BAND * equity) && !flattening) return;
  const last = state.lastTradeAt[coin.base] ?? 0;
  if (now - last < COOLDOWN_MS && !flattening) return;
  if (gap > 0) {
    if (now >= STOP_BUYING) return;
    const notional = Math.min(gap, 0.2 * equity);
    if (notional < MIN_TRADE_USD) return;
    await placeTagged({
      symbol, asset_class: 'crypto', side: 'buy', type: 'market',
      notional: notional.toFixed(2), time_in_force: 'gtc',
    });
  } else {
    const sellUsd = flattening ? heldUsd : Math.min(-gap, heldUsd);
    const qtyText = floorQty(coin, sellUsd / price);
    if (!qtyText) return;
    await placeTagged({
      symbol, asset_class: 'crypto', side: 'sell', type: 'market',
      qty: qtyText, time_in_force: 'gtc',
    });
  }
  state.lastTradeAt[coin.base] = now;
}

async function cycle() {
  const now = Date.now();
  const account = await venue('/v1/account');
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error(`account equity unreadable: ${account.equity}`);
  state.peakEquity = Math.max(state.peakEquity, equity);
  const drawdown = state.peakEquity > 0 ? 1 - equity / state.peakEquity : 0;
  if (drawdown > 0.06 && now >= state.pausedUntil) {
    state.pausedUntil = now + 12 * 3600 * 1000;
    log(`drawdown ${(drawdown * 100).toFixed(2)}% past guard; flat and paused 12h`);
  }
  const riskScale = now < state.pausedUntil ? 0 : drawdown > 0.035 ? 0.5 : 1;
  const flattening = now >= FLATTEN_FROM || riskScale === 0;

  const positionsReply = await venue('/v1/positions');
  const held = new Map();
  for (const item of positionsReply.items ?? positionsReply.positions ?? []) {
    held.set(String(item.symbol), Number(item.qty ?? 0));
  }

  const notes = [];
  let grossUsd = 0;
  for (const coin of COINS) {
    const picture = await marketPicture(coin.base);
    const heldQty = held.get(`${coin.base}-USD`) ?? 0;
    grossUsd += heldQty * picture.price;
    const weight = flattening ? 0 : targetWeight(picture, now) * riskScale;
    notes.push(`${coin.base} px=${picture.price.toFixed(2)} held=${heldQty} target=${(weight * 100).toFixed(1)}%`);
    try {
      await steer(coin, weight * equity, heldQty, picture.price, equity, now, flattening);
    } catch (err) {
      log(`steer ${coin.base} failed: ${err.message}`);
    }
  }
  saveState();
  log(`cycle equity=${equity.toFixed(2)} gross=${((grossUsd / equity) * 100).toFixed(1)}% dd=${(drawdown * 100).toFixed(2)}% accepted=${state.accepted} fills=${state.fills} seq=${state.seq} | ${notes.join(' | ')}`);
}

async function main() {
  if (!KEY) throw new Error('CT_API_KEY is not set');
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 lowercase hex chars');
  log(`harborlight starting poll=${POLL_MS / 1000}s commit8=${COMMIT8} state=${STATE_PATH}`);
  for (;;) {
    try {
      await cycle();
    } catch (err) {
      log(`cycle failed: ${err.message}`);
    }
    if (Date.now() > RACE_END + 3600 * 1000) {
      log('race window over; exiting');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

main().catch((err) => {
  log(`fatal: ${err.message}`);
  process.exit(1);
});
