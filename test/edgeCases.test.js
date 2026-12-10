import assert from 'node:assert/strict';
import { buildApp } from '../src/index.js';

const BASE_CUSTOMER = {
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  account_age_days: 365,
  last_active_days: 1,
  avg_monthly_out: 20000,
  home_geo: 'Dhaka',
};

function makeStart(sessionId, { balance = 10000, holdCap = 1, gapMs = 200, rules = [] } = {}) {
  return {
    session_id: sessionId,
    seq: 1,
    type: 'SESSION_START',
    ts: '2026-12-10T22:00:00+06:00',
    received_at: '2026-12-10T22:00:00+06:00',
    config: {
      night_start: '2026-12-10T22:00:00+06:00',
      night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: holdCap,
      gap_timeout_ms: gapMs,
      accounts: [
        { account_id: 'A-1', customer_id: 'C-1', balance },
        { account_id: 'A-2', customer_id: 'C-2', balance: 5000 },
      ],
      rules: {
        version: 'R-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules,
      },
    },
  };
}

async function post(app, payload, raw = false) {
  const res = await app.inject({
    method: 'POST',
    url: '/decide',
    headers: { 'content-type': 'application/json' },
    payload: raw ? payload : JSON.stringify(payload),
  });
  return { status: res.statusCode, body: res.json() };
}

async function run() {
  const app = buildApp();
  await app.ready();

  // 1. Validation tests (400 errors must not touch state or seq)
  {
    const r1 = await post(app, '{bad json', true);
    assert.equal(r1.status, 400);
    assert.equal(r1.body.error, 'MALFORMED_JSON');

    const r2 = await post(app, [1, 2, 3]);
    assert.equal(r2.status, 400);
    assert.equal(r2.body.error, 'MALFORMED_JSON');

    const r3 = await post(app, { session_id: 'S-VAL', seq: 1, type: 'NOPE', ts: '2026-12-10T22:00:00+06:00', received_at: '2026-12-10T22:00:00+06:00' });
    assert.equal(r3.status, 400);
    assert.equal(r3.body.error, 'UNKNOWN_TYPE');

    const r4 = await post(app, { session_id: 'S-NO-START', seq: 2, type: 'SIM_SWAP', ts: '2026-12-10T22:01:00+06:00', received_at: '2026-12-10T22:01:00+06:00', customer: BASE_CUSTOMER });
    assert.equal(r4.status, 400);
    assert.equal(r4.body.error, 'UNKNOWN_SESSION');

    await post(app, makeStart('S-VAL'));
    const r5 = await post(app, {
      session_id: 'S-VAL',
      seq: 2,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-999',
      amount: 100,
      biller_category: 'ELECTRICITY',
    });
    assert.equal(r5.status, 400);
    assert.equal(r5.body.error, 'UNKNOWN_ACCOUNT');

    // seq 2 is still free after 400!
    const r6 = await post(app, {
      session_id: 'S-VAL',
      seq: 2,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 100,
      biller_category: 'ELECTRICITY',
    });
    assert.equal(r6.status, 200);
    assert.equal(r6.body.balance_after, 9900);
    console.log('  PASS 1. Validation & 400 non-consumption');
  }

  // 2. Idempotency + PAYLOAD_MISMATCH + STALE_SEQ (gap skip)
  {
    await post(app, makeStart('S-OOO', { gapMs: 150 }));
    // Skip seq 2, send seq 3 -> waits 150ms then processes
    const r3 = await post(app, {
      session_id: 'S-OOO',
      seq: 3,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 500,
      biller_category: 'GAS',
    });
    assert.equal(r3.status, 200);
    assert.equal(r3.body.balance_after, 9500);

    // Late seq 2 -> 409 STALE_SEQ
    const r2Late = await post(app, {
      session_id: 'S-OOO',
      seq: 2,
      type: 'SIM_SWAP',
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      customer: BASE_CUSTOMER,
    });
    assert.equal(r2Late.status, 409);
    assert.equal(r2Late.body.error, 'STALE_SEQ');

    // Duplicate seq 3 -> exact same response (balance still 9500)
    const r3Dup = await post(app, {
      session_id: 'S-OOO',
      seq: 3,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 500,
      biller_category: 'GAS',
    });
    assert.equal(r3Dup.status, 200);
    assert.equal(r3Dup.body.balance_after, 9500);

    // Mismatch seq 3 -> 409 PAYLOAD_MISMATCH
    const r3Mis = await post(app, {
      session_id: 'S-OOO',
      seq: 3,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 999,
      biller_category: 'GAS',
    });
    assert.equal(r3Mis.status, 409);
    assert.equal(r3Mis.body.error, 'PAYLOAD_MISMATCH');
    console.log('  PASS 2. OOO gap timeout, STALE_SEQ, Idempotency & PAYLOAD_MISMATCH');
  }

  // 3. Rush-hour Concurrency (30 simultaneous withdrawals on same account)
  {
    await post(app, makeStart('S-RUSH', { balance: 10000 }));
    const promises = [];
    for (let i = 2; i <= 31; i++) {
      const sec = String(i).padStart(2, '0');
      promises.push(
        post(app, {
          session_id: 'S-RUSH',
          seq: i,
          type: 'BILL_PAY',
          ts: `2026-12-10T22:01:${sec}+06:00`,
          received_at: `2026-12-10T22:01:${sec}+06:00`,
          customer: BASE_CUSTOMER,
          account_id: 'A-1',
          amount: 1000,
          biller_category: 'WATER',
        })
      );
    }
    const results = await Promise.all(promises);
    const approved = results.filter((r) => r.body.decision === 'APPROVE');
    const declined = results.filter((r) => r.body.decision === 'DECLINE' && r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS');
    assert.equal(approved.length, 10, 'Exactly 10 withdrawals of 1000 should succeed from 10000 balance');
    assert.equal(declined.length, 20, 'Remaining 20 should be INSUFFICIENT_FUNDS');
    assert.equal(results[results.length - 1].body.balance_after, 0);
    console.log('  PASS 3. Rush-hour concurrency (30 concurrent requests, zero over-spend)');
  }

  // 4. Hold capacity exceeded + ANALYST_VERDICT (INTERNAL transfer credit & FRAUD release)
  {
    const holdRule = {
      id: 'R-HOLD-1',
      priority: 10,
      enabled: true,
      text: 'If the amount is 1000 Taka or more, then hold it for the analysts as an account takeover, and keep checking the rest.',
    };
    await post(app, makeStart('S-HOLD', { balance: 10000, holdCap: 1, rules: [holdRule] }));

    // seq 2: INTERNAL transfer 3000 -> HOLD (uses 1/1 capacity)
    const h1 = await post(app, {
      session_id: 'S-HOLD',
      seq: 2,
      type: 'TRANSFER',
      ts: '2026-12-10T22:10:00+06:00',
      received_at: '2026-12-10T22:10:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 3000,
      rail: 'INTERNAL',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'A-2', bank: 'Byte City Bank', name: 'Bob', first_seen: null },
    });
    assert.equal(h1.body.decision, 'HOLD');
    assert.equal(h1.body.balance_after, 7000);
    // Receiver A-2 still has 5000 while held
    assert.equal(app.sessionManager.get('S-HOLD').accounts.get('A-2').balance, 5000);

    // seq 3: same hour, capacity full -> flips to APPROVE (HOLD_CAPACITY_EXCEEDED)
    const h2 = await post(app, {
      session_id: 'S-HOLD',
      seq: 3,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:15:00+06:00',
      received_at: '2026-12-10T22:15:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 2000,
      biller_category: 'ELECTRICITY',
    });
    assert.equal(h2.body.decision, 'APPROVE');
    assert.deepEqual(h2.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
    assert.deepEqual(h2.body.matched_rules, ['R-HOLD-1']);
    assert.equal(h2.body.balance_after, 5000);

    // seq 4: ANALYST_VERDICT LEGIT on seq 2 -> credits A-2 (5000 + 3000 = 8000)
    const v1 = await post(app, {
      session_id: 'S-HOLD',
      seq: 4,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:20:00+06:00',
      received_at: '2026-12-10T22:20:00+06:00',
      ref_seq: 2,
      verdict: 'LEGIT',
    });
    assert.equal(v1.status, 200);
    assert.equal(app.sessionManager.get('S-HOLD').accounts.get('A-2').balance, 8000);
    console.log('  PASS 4. Hold capacity exceeded & ANALYST_VERDICT LEGIT on INTERNAL transfer');
  }

  // 5. FREEZE + ACCOUNT_FROZEN + SALARY_CREDIT still credits frozen account
  {
    const freezeRule = {
      id: 'R-FRZ-1',
      priority: 10,
      enabled: true,
      text: "If the amount is 5000 Taka or more, then decline it as an account takeover, freeze the account, and don't check any further rules.",
    };
    await post(app, makeStart('S-FRZ', { balance: 10000, rules: [freezeRule] }));

    const f1 = await post(app, {
      session_id: 'S-FRZ',
      seq: 2,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:10:00+06:00',
      received_at: '2026-12-10T22:10:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 6000,
      biller_category: 'ELECTRICITY',
    });
    assert.equal(f1.body.decision, 'DECLINE');
    assert.deepEqual(f1.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
    assert.equal(f1.body.balance_after, 10000);

    // Next money-out is ACCOUNT_FROZEN
    const f2 = await post(app, {
      session_id: 'S-FRZ',
      seq: 3,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:11:00+06:00',
      received_at: '2026-12-10T22:11:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 100,
      biller_category: 'ELECTRICITY',
    });
    assert.equal(f2.body.decision, 'DECLINE');
    assert.deepEqual(f2.body.reason_codes, ['ACCOUNT_FROZEN']);
    assert.deepEqual(f2.body.matched_rules, []);

    // Incoming SALARY_CREDIT still credits frozen account!
    const f3 = await post(app, {
      session_id: 'S-FRZ',
      seq: 4,
      type: 'SALARY_CREDIT',
      ts: '2026-12-10T22:12:00+06:00',
      received_at: '2026-12-10T22:12:00+06:00',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 2500,
      source: 'ACME',
    });
    assert.equal(f3.body.decision, 'APPROVE');
    assert.equal(f3.body.balance_after, 12500);
    console.log('  PASS 5. FREEZE, ACCOUNT_FROZEN & incoming credit into frozen account');
  }

  app.sessionManager.clearAll();
  await app.close();
  console.log('Edge-case test suite: ALL CHECKS PASSED!');
}

run().catch((err) => {
  console.error('Edge-case test suite FAILED:', err);
  process.exit(1);
});

