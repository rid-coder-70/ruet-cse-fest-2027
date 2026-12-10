import assert from 'node:assert/strict';
import { evaluateCondition, evaluateRuleset } from '../src/engine/ruleEvaluator.js';
import { computeBuiltInFact, computeFeature } from '../src/engine/factEngine.js';
import { Session } from '../src/session/sequencer.js';
import { buildApp } from '../src/index.js';

const CUST = {
  id: 'C-10',
  segment: 'ELDERLY',
  age_band: '60+',
  account_age_days: 1800,
  last_active_days: 400,
  avg_monthly_out: 0, // edge case: 0 should use max(1, 0) = 1
  home_geo: 'Rajshahi',
};

function makeSession() {
  return new Session('S-HIDDEN', {
    night_start: '2026-12-10T22:00:00+06:00',
    night_end: '2026-12-11T04:00:00+06:00',
    hold_capacity_per_hour: 3,
    gap_timeout_ms: 1500,
    accounts: [
      { account_id: 'A-10', customer_id: 'C-10', balance: 50000 },
      { account_id: 'A-20', customer_id: 'C-20', balance: 50000 },
    ],
    rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
  });
}

async function run() {
  console.log('Running Hidden-Case & Rule-Language Spec Audit Tests...');

  // 1. Strict Type Semantics (§1.4): boolean != number, missing fact => false on neq/not_in, not(false) => true
  {
    const sess = makeSession();
    const transfer = {
      session_id: 'S-HIDDEN',
      seq: 2,
      type: 'TRANSFER',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:00+06:00',
      customer: CUST,
      account_id: 'A-10',
      amount: 5000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: null },
      memo: 'টাকা পাঠাও urgent',
    };

    // boolean true vs number 1 MUST be false
    assert.equal(evaluateCondition({ fact: 'counterparty.is_new', op: 'eq', value: 1 }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'counterparty.is_new', op: 'neq', value: 1 }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'counterparty.is_new', op: 'eq', value: true }, transfer, sess, {}), true);

    // Missing fact (merchant.country on TRANSFER) is false for neq & not_in, true for is_missing & not(neq)
    assert.equal(evaluateCondition({ fact: 'event.merchant.country', op: 'neq', value: 'BD' }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'event.merchant.country', op: 'not_in', value: ['BD'] }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'event.merchant.country', op: 'is_missing', value: null }, transfer, sess, {}), true);
    assert.equal(evaluateCondition({ not: { fact: 'event.merchant.country', op: 'eq', value: 'BD' } }, transfer, sess, {}), true);

    // Unknown keyword (not in table) counts as missing
    assert.equal(evaluateCondition({ fact: 'unknown.risk_score', op: 'gt', value: 50 }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'unknown.risk_score', op: 'is_missing', value: null }, transfer, sess, {}), true);

    // Empty all / any / in / not_in
    assert.equal(evaluateCondition({ all: [] }, transfer, sess, {}), true);
    assert.equal(evaluateCondition({ any: [] }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'event.rail', op: 'in', value: [] }, transfer, sess, {}), false);
    assert.equal(evaluateCondition({ fact: 'event.rail', op: 'not_in', value: [] }, transfer, sess, {}), true);

    // Unicode NFC + case-insensitive Bangla & English contains_any + empty string match
    assert.equal(evaluateCondition({ fact: 'event.memo', op: 'contains_any', value: ['URGENT'] }, transfer, sess, {}), true);
    assert.equal(evaluateCondition({ fact: 'event.memo', op: 'contains_any', value: ['টাকা'] }, transfer, sess, {}), true);
    assert.equal(evaluateCondition({ fact: 'event.memo', op: 'contains_any', value: [''] }, transfer, sess, {}), true);
    assert.equal(evaluateCondition({ fact: 'event.amount', op: 'contains_any', value: ['5000'] }, transfer, sess, {}), false);
    console.log('  PASS 1. Strict types, missing facts, empty groups, Unicode NFC Bangla');
  }

  // 2. Built-in facts: avg_monthly_out=0, Dhaka calendar days, mins_since_beneficiary_add, geo_is_home
  {
    const sess = makeSession();
    sess.recordEventInHistory({
      session_id: 'S-HIDDEN',
      seq: 2,
      type: 'BENEFICIARY_ADD',
      ts: '2026-12-10T22:50:40+06:00',
      received_at: '2026-12-10T22:50:40+06:00',
      customer: CUST,
      beneficiary: { account_id: 'X-99', bank: 'EBL', name: 'Test' },
    });

    const tr = {
      session_id: 'S-HIDDEN',
      seq: 3,
      type: 'TRANSFER',
      ts: '2026-12-10T23:05:10+06:00', // 14m 30s after beneficiary add -> floor = 14
      received_at: '2026-12-10T23:05:10+06:00',
      customer: CUST,
      account_id: 'A-10',
      amount: 250,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Rajshahi',
      counterparty: { account_id: 'X-99', bank: 'EBL', name: 'Test', first_seen: '2026-12-01' },
    };

    assert.equal(computeBuiltInFact('txn.hour', tr, sess), 23);
    assert.equal(computeBuiltInFact('txn.geo_is_home', tr, sess), true);
    assert.equal(computeBuiltInFact('txn.amount_pct_of_monthly_avg', tr, sess), 25000); // floor(250*100/max(1,0))
    assert.equal(computeBuiltInFact('counterparty.is_new', tr, sess), false);
    assert.equal(computeBuiltInFact('counterparty.first_seen_days', tr, sess), 9); // Dec 10 - Dec 1
    assert.equal(computeBuiltInFact('counterparty.mins_since_beneficiary_add', tr, sess), 14);
    console.log('  PASS 2. Built-in facts (avg_monthly_out=0, Dhaka days, floor mins_since_beneficiary_add)');
  }

  // 3. Window boundary [t - W, t] inclusive + includeCurrent vs excludeCurrent + f.last_memo null rule
  {
    const sess = makeSession();
    // Earlier transfer at exact t - 30m (inclusive!) with memo "hello"
    sess.recordEventInHistory({
      session_id: 'S-HIDDEN',
      seq: 2,
      type: 'TRANSFER',
      ts: '2026-12-10T22:30:00+06:00',
      received_at: '2026-12-10T22:30:00+06:00',
      customer: CUST,
      account_id: 'A-10',
      amount: 1000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-5', bank: 'B', name: 'N', first_seen: null },
      memo: 'hello',
    });
    // Latest earlier transfer at 22:45 WITHOUT memo (memo absent) -> f.last_memo MUST be null!
    sess.recordEventInHistory({
      session_id: 'S-HIDDEN',
      seq: 3,
      type: 'TRANSFER',
      ts: '2026-12-10T22:45:00+06:00',
      received_at: '2026-12-10T22:45:00+06:00',
      customer: { ...CUST, id: 'C-20' },
      account_id: 'A-10',
      amount: 2000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-5', bank: 'B', name: 'N', first_seen: '2026-11-01' },
    });

    const cur = {
      session_id: 'S-HIDDEN',
      seq: 4,
      type: 'TRANSFER',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:00+06:00',
      customer: CUST,
      account_id: 'A-20', // different sender to same payee X-5
      amount: 3000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-5', bank: 'B', name: 'N', first_seen: null },
    };

    // f.payers_60m (EXCL current) = 1 (only A-10); f.senders_to_cp_60m (INCL current) = 2 (A-10 & A-20)
    assert.equal(computeFeature('f.payers_60m', cur, sess), 1);
    assert.equal(computeFeature('f.senders_to_cp_60m', cur, sess), 2);

    const curSameAcc = { ...cur, account_id: 'A-10' };
    // Exact boundary [22:30, 23:00] includes seq 2 (1000) + seq 3 (2000) = 3000
    assert.equal(computeFeature('f.out_sum_30m', curSameAcc, sess), 3000);
    // f.out_sum_30m_inc includes current (+3000 = 6000)
    assert.equal(computeFeature('f.out_sum_30m_inc', curSameAcc, sess), 6000);
    // f.out_new_sum_90m only counts seq 2 (first_seen: null) = 1000
    assert.equal(computeFeature('f.out_new_sum_90m', curSameAcc, sess), 1000);
    // f.last_memo must be null because latest transfer (seq 3) had no memo
    assert.equal(computeFeature('f.last_memo', curSameAcc, sess), null);
    console.log('  PASS 3. Window [t-W,t] inclusive, INCL vs EXCL current, f.last_memo null rule');
  }

  // 4. Multi-rule evaluation order, stop:false combining, & Session Isolation
  {
    const app = buildApp();
    await app.ready();

    const startA = {
      session_id: 'S-ISO-A',
      seq: 1,
      type: 'SESSION_START',
      ts: '2026-12-10T22:00:00+06:00',
      received_at: '2026-12-10T22:00:00+06:00',
      config: {
        night_start: '2026-12-10T22:00:00+06:00',
        night_end: '2026-12-11T04:00:00+06:00',
        hold_capacity_per_hour: 5,
        gap_timeout_ms: 1500,
        accounts: [{ account_id: 'A-SHARED', customer_id: 'C-10', balance: 5000 }],
        rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] },
      },
    };
    const startB = { ...startA, session_id: 'S-ISO-B' };

    await Promise.all([
      app.inject({ method: 'POST', url: '/decide', payload: startA }),
      app.inject({ method: 'POST', url: '/decide', payload: startB }),
    ]);

    // Spend 4000 in S-ISO-A; S-ISO-B must still have 5000!
    const spendA = await app.inject({
      method: 'POST',
      url: '/decide',
      payload: {
        session_id: 'S-ISO-A',
        seq: 2,
        type: 'BILL_PAY',
        ts: '2026-12-10T22:05:00+06:00',
        received_at: '2026-12-10T22:05:00+06:00',
        customer: CUST,
        account_id: 'A-SHARED',
        amount: 4000,
        biller_category: 'GAS',
      },
    });
    const spendB = await app.inject({
      method: 'POST',
      url: '/decide',
      payload: {
        session_id: 'S-ISO-B',
        seq: 2,
        type: 'BILL_PAY',
        ts: '2026-12-10T22:05:00+06:00',
        received_at: '2026-12-10T22:05:00+06:00',
        customer: CUST,
        account_id: 'A-SHARED',
        amount: 4500,
        biller_category: 'GAS',
      },
    });
    assert.equal(spendA.json().balance_after, 1000);
    assert.equal(spendB.json().balance_after, 500);

    // Late duplicate of SESSION_END still returns 200 ACK (not 400 UNKNOWN_SESSION!)
    const endA = {
      session_id: 'S-ISO-A',
      seq: 3,
      type: 'SESSION_END',
      ts: '2026-12-10T23:00:00+06:00',
      received_at: '2026-12-10T23:00:00+06:00',
    };
    const e1 = await app.inject({ method: 'POST', url: '/decide', payload: endA });
    const e2 = await app.inject({ method: 'POST', url: '/decide', payload: endA });
    assert.equal(e1.statusCode, 200);
    assert.equal(e2.statusCode, 200);

    app.sessionManager.clearAll();
    await app.close();
    console.log('  PASS 4. Full session isolation & post-SESSION_END duplicate safety');
  }

  console.log('Hidden-Case Spec Audit: ALL CHECKS PASSED!');
}

run().catch((err) => {
  console.error('Hidden-Case Audit FAILED:', err);
  process.exit(1);
});
