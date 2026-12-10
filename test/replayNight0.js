import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { buildApp } from '../src/index.js';

const night0Path = path.resolve(process.cwd(), 'Night_Watch_Night_0.json');
const night0 = JSON.parse(fs.readFileSync(night0Path, 'utf8'));

function assertMatchesExpected(seq, actualStatus, actualBody, expectedStatus, expectedBody) {
  assert.equal(actualStatus, expectedStatus, `seq ${seq}: HTTP status mismatch`);
  assert.equal(actualBody.decision, expectedBody.decision, `seq ${seq}: decision mismatch`);
  assert.deepEqual(actualBody.reason_codes, expectedBody.reason_codes, `seq ${seq}: reason_codes mismatch`);
  assert.deepEqual(actualBody.matched_rules, expectedBody.matched_rules, `seq ${seq}: matched_rules mismatch`);
  assert.deepEqual(actualBody.actions, expectedBody.actions, `seq ${seq}: actions mismatch`);
  if (expectedBody.balance_after !== undefined) {
    assert.equal(actualBody.balance_after, expectedBody.balance_after, `seq ${seq}: balance_after mismatch`);
  }
  if (expectedBody.facts !== undefined) {
    assert.deepEqual(actualBody.facts, expectedBody.facts, `seq ${seq}: facts mismatch`);
  }
  if (expectedBody.explanation !== undefined) {
    assert.equal(typeof actualBody.explanation, 'string', `seq ${seq}: explanation must be string`);
    assert.ok(actualBody.explanation.length > 0, `seq ${seq}: explanation must be non-empty`);
  }
}

async function run() {
  const app = buildApp();
  await app.ready();

  // Check /health
  const healthRes = await app.inject({ method: 'GET', url: '/health' });
  assert.equal(healthRes.statusCode, 200);
  assert.deepEqual(healthRes.json(), { status: 'ok' });

  const deliveries = night0.deliveries;
  const bySeq = new Map(deliveries.map((d) => [d.event.seq, d]));

  const sendEvent = async (d) => {
    const start = performance.now();
    const res = await app.inject({
      method: 'POST',
      url: '/decide',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(d.event),
    });
    const elapsed = (performance.now() - start).toFixed(2);
    const body = res.json();
    assertMatchesExpected(d.event.seq, res.statusCode, body, d.status, d.body);
    console.log(`  PASS seq=${d.event.seq} (${d.event.type}) -> ${res.statusCode} ${body.decision} [${elapsed}ms]`);
  };

  console.log('Replaying Night_Watch_Night_0.json (including OOO wave [4, 3])...');

  // seq 1 & 2 sequential
  await sendEvent(bySeq.get(1));
  await sendEvent(bySeq.get(2));

  // OOO wave: send seq 4 first, then seq 3 after 50ms
  const p4 = sendEvent(bySeq.get(4));
  await new Promise((r) => setTimeout(r, 50));
  const p3 = sendEvent(bySeq.get(3));
  await Promise.all([p4, p3]);

  // seq 5, 6, 7 sequential
  await sendEvent(bySeq.get(5));
  await sendEvent(bySeq.get(6));
  await sendEvent(bySeq.get(7));

  app.sessionManager.clearAll();
  await app.close();
  console.log('Night 0 replay: ALL CHECKS PASSED!');
}

run().catch((err) => {
  console.error('Night 0 replay FAILED:', err);
  process.exit(1);
});

