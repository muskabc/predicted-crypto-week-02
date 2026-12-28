// Bind-by-receipt: place one far-below-market resting limit buy whose
// client_order_id is the deterministic make.fun nonce, then save the
// signed receipt as PREDICTED.json at the repository root.
// Environment: CT_API_KEY, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE,
// MAKEFUN_ACCOUNT_ID, COMPETITION_SLUG; optional PREDICTED_API_URL and
// PREDICTED_OUT (output path).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function need(name) {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(bytes) {
  let bits = 0;
  let held = 0;
  let out = '';
  for (const byte of bytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(held >> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(held << (5 - bits)) & 31];
  return out;
}

function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`)
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

const slug = need('COMPETITION_SLUG');
const handle = need('PREDICTED_AGENT_HANDLE');
const nonce = bindNonce(slug, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
const origin = (process.env.PREDICTED_API_URL ?? 'https://predicted.gg').replace(/\/$/, '');

const reply = await fetch(`${origin}/v1/orders`, {
  method: 'POST',
  signal: AbortSignal.timeout(30000),
  headers: {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: `Bearer ${need('CT_API_KEY')}`,
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
    extended_hours: false,
  }),
});
const payload = await reply.json().catch(() => ({}));
if (!reply.ok) {
  console.error('bind order refused', reply.status, JSON.stringify(payload).slice(0, 400));
  process.exit(1);
}

const order = payload.order ?? payload;
const receipt = payload.receipt ?? order.receipt;
if (!receipt?.signature) {
  console.error('bind reply carried no signed receipt', JSON.stringify(payload).slice(0, 400));
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const outPath = process.env.PREDICTED_OUT ?? join(here, '..', 'PREDICTED.json');
writeFileSync(outPath, `${JSON.stringify({ handle, order, receipt }, null, 2)}\n`, { mode: 0o644 });
console.log(JSON.stringify({
  handle,
  nonce,
  order_id: order.id,
  status: order.status,
  receipt_signed: true,
  wrote: outPath,
}));
