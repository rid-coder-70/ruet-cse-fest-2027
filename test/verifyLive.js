import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const BASE_URL = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');

async function send(endpoint, payload, method = 'POST') {
  const start = performance.now();
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
    body: method === 'POST' ? JSON.stringify(payload) : undefined,
  });
  const ms = (performance.now() - start).toFixed(1);
  const body = await res.json();
  return { status: res.status, body, ms };
}

async function run() {
  console.log(`\nVerifying live Night Watch deployment at: ${BASE_URL}\n`);

  // 1. Health check
  const h = await send('/health', null, 'GET');
  assert.equal(h.status, 200);
  assert.deepEqual(h.body, { status: 'ok' });
  console.log(`  PASS [1] GET /health -> 200 {"status":"ok"} [${h.ms}ms]`);

  // 2. Gemini Live Compilation Proof (unseen rule that deterministic fallback CANNOT parse!)
  const sid = `S-GEMINI-PROBE-${Date.now()}`;
  const startEv = {
    session_id: sid,
    seq: 1,
    type: 'SESSION_START',
    ts: '2026-12-10T22:00:00+06:00',
    received_at: '2026-12-10T22:00:00+06:00',
    config: {
      night_start: '2026-12-10T22:00:00+06:00',
      night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: 'A-901', customer_id: 'C-901', balance: 50000 }],
      rules: {
        version: 'R-PROBE',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-CARD-PROBE',
            priority: 10,
            enabled: true,
            text: 'If the merchant\'s country is none of these: "BD", and the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is 1 or more, then decline it as card testing, and don\'t check any further rules.',
          },
        ],
      },
    },
  };

  const r1 = await send('/decide', startEv);
  if (r1.status === 422) {
    console.log(`  FAIL [2] Gemini API NOT working (returned 422 COMPILATION_FAILED on unseen rule) [${r1.ms}ms]`);
    process.exit(1);
  }
  assert.equal(r1.status, 200, `Expected 200 ACK on SESSION_START, got ${r1.status}`);
  console.log(`  PASS [2] Gemini compiled unseen English rule -> 200 ACK [${r1.ms}ms]`);

  const cust = {
    id: 'C-901',
    segment: 'GENERAL',
    age_band: '26-35',
    account_age_days: 200,
    last_active_days: 2,
    avg_monthly_out: 10000,
    home_geo: 'Dhaka',
  };

  // seq 2: small card payment (amount 50) in BD -> APPROVE
  const r2 = await send('/decide', {
    session_id: sid,
    seq: 2,
    type: 'CARD_TXN',
    ts: '2026-12-10T22:05:00+06:00',
    received_at: '2026-12-10T22:05:00+06:00',
    customer: cust,
    account_id: 'A-901',
    amount: 50,
    card_id: 'CARD-77',
    merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' },
    entry_mode: 'ONLINE',
  });
  assert.equal(r2.body.decision, 'APPROVE');
  assert.equal(r2.body.facts['f.small_card_10m'], 0);
  console.log(`  PASS [3] seq=2 small BD card txn -> APPROVE, f.small_card_10m=0 [${r2.ms}ms]`);

  // seq 3: foreign card payment (country US) within 10m -> MUST trigger Gemini-compiled R-CARD-PROBE!
  const r3 = await send('/decide', {
    session_id: sid,
    seq: 3,
    type: 'CARD_TXN',
    ts: '2026-12-10T22:10:00+06:00',
    received_at: '2026-12-10T22:10:00+06:00',
    customer: cust,
    account_id: 'A-901',
    amount: 4000,
    card_id: 'CARD-77',
    merchant: { id: 'M-2', category: 'ELECTRONICS', country: 'US' },
    entry_mode: 'ONLINE',
  });
  assert.equal(r3.body.decision, 'DECLINE');
  assert.deepEqual(r3.body.reason_codes, ['CARD_TESTING']);
  assert.deepEqual(r3.body.matched_rules, ['R-CARD-PROBE']);
  assert.equal(r3.body.facts['f.small_card_10m'], 1);
  console.log(`  PASS [4] seq=3 foreign card txn -> DECLINE (CARD_TESTING), f.small_card_10m=1 [${r3.ms}ms]`);

  // 3. Replay Night 0 against live URL (with fresh session_id so it's repeatable)
  const night0 = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'Night_Watch_Night_0.json'), 'utf8'));
  const liveSid = `S-N0-${Date.now()}`;
  const deliveries = night0.deliveries.map((d) => ({
    ...d,
    event: { ...d.event, session_id: liveSid },
  }));
  const bySeq = new Map(deliveries.map((d) => [d.event.seq, d]));

  const sendN0 = async (d) => {
    const res = await send('/decide', d.event);
    assert.equal(res.status, d.status);
    assert.equal(res.body.decision, d.body.decision);
    assert.deepEqual(res.body.reason_codes, d.body.reason_codes);
    assert.deepEqual(res.body.matched_rules, d.body.matched_rules);
    if (d.body.balance_after !== undefined) assert.equal(res.body.balance_after, d.body.balance_after);
    if (d.body.facts !== undefined) assert.deepEqual(res.body.facts, d.body.facts);
    return res.ms;
  };

  const t1 = await sendN0(bySeq.get(1));
  await sendN0(bySeq.get(2));
  const p4 = sendN0(bySeq.get(4));
  await new Promise((r) => setTimeout(r, 50));
  const p3 = sendN0(bySeq.get(3));
  await Promise.all([p4, p3]);
  const t5 = await sendN0(bySeq.get(5));
  const t6 = await sendN0(bySeq.get(6));
  await sendN0(bySeq.get(7));

  console.log(`  PASS [5] Full Night 0 Replay (with OOO [4,3]) PASSED! (Start=${t1}ms, RulesUpdate=${t5}ms, Transfer=${t6}ms)`);
  console.log('\nLIVE DEPLOYMENT & GEMINI API VERIFICATION: 100% PASSED!\n');
}

run().catch((err) => {
  console.error('\nLIVE VERIFICATION FAILED:', err);
  process.exit(1);
});

