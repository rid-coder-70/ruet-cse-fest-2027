import { hashPayload } from '../utils/canonicalJson.js';
import { parseTimestampMs } from '../utils/time.js';

const SESSION_TTL_MS = 10 * 60 * 1000; // 10 minutes inactivity eviction

export class Session {
  constructor(sessionId, config) {
    this.id = sessionId;
    this.config = config;
    this.lastActivityAt = Date.now();

    // Sequencer & Idempotency
    this.nextExpectedSeq = 1;
    this.isProcessing = false;
    this.processed = new Map(); // seq -> { payloadHash, status, body }
    this.pending = new Map();   // seq -> { event, payloadHash, waiters: [{ resolve }] }
    this.gapTimer = null;

    // Bank Ledger
    this.accounts = new Map();
    for (const acc of config.accounts) {
      this.accounts.set(acc.account_id, {
        accountId: acc.account_id,
        customerId: acc.customer_id,
        balance: acc.balance,
        frozen: false,
      });
    }
    this.openHolds = new Map();       // seq -> { accountId, amount, isInternal, counterpartyAccountId }
    this.holdCountByHour = new Map(); // "YYYY-MM-DDTHH" -> integer
    this.confirmedFraudPayees = new Set();

    // Live Ruleset
    this.liveRuleset = {
      version: config.rules?.version ?? 'empty',
      default: config.rules?.default ?? { decision: 'APPROVE', reason: 'NONE' },
      compiledRules: [],
      requiredFacts: [],
    };

    // History & Secondary Indexes (for O(k) backward window scans)
    this.history = [];
    this.eventsBySeq = new Map();
    this.byAccount = new Map();
    this.byCustomer = new Map();
    this.byCard = new Map();
    this.byDevice = new Map();
    this.byCounterparty = new Map();
  }

  recordEventInHistory(event) {
    const entry = {
      event,
      tsMs: parseTimestampMs(event.ts),
    };
    this.history.push(entry);
    this.eventsBySeq.set(event.seq, entry);

    const pushIdx = (map, key) => {
      if (key === undefined || key === null) return;
      let list = map.get(key);
      if (!list) {
        list = [];
        map.set(key, list);
      }
      list.push(entry);
    };

    pushIdx(this.byAccount, event.account_id);
    pushIdx(this.byCustomer, event.customer?.id);
    pushIdx(this.byCard, event.card_id);
    pushIdx(this.byDevice, event.device_id);
    pushIdx(this.byCounterparty, event.counterparty?.account_id);
  }
}

export class SessionManager {
  constructor() {
    this.sessions = new Map();
    // Periodic TTL eviction to keep RAM flat over 48h window
    this.cleanupInterval = setInterval(() => {
      const now = Date.now();
      for (const [id, sess] of this.sessions.entries()) {
        if (now - sess.lastActivityAt > SESSION_TTL_MS && !sess.isProcessing && sess.pending.size === 0) {
          if (sess.gapTimer) clearTimeout(sess.gapTimer);
          this.sessions.delete(id);
        }
      }
    }, 60 * 1000);
    if (this.cleanupInterval.unref) this.cleanupInterval.unref();
  }

  get(sessionId) {
    return this.sessions.get(sessionId);
  }

  getOrCreateForStart(event) {
    let sess = this.sessions.get(event.session_id);
    if (!sess) {
      sess = new Session(event.session_id, event.config);
      this.sessions.set(event.session_id, sess);
    }
    return sess;
  }

  clearAll() {
    for (const sess of this.sessions.values()) {
      if (sess.gapTimer) clearTimeout(sess.gapTimer);
    }
    this.sessions.clear();
  }
}

export function enqueueEvent(session, event, processEventFn) {
  session.lastActivityAt = Date.now();
  const seq = event.seq;
  const payloadHash = hashPayload(event);

  // 1. Already processed -> Idempotency or PAYLOAD_MISMATCH
  const prev = session.processed.get(seq);
  if (prev) {
    if (prev.payloadHash === payloadHash) {
      return Promise.resolve({ status: prev.status, body: prev.body });
    }
    return Promise.resolve({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  }

  // 2. Stale / already skipped seq
  if (seq < session.nextExpectedSeq) {
    return Promise.resolve({ status: 409, body: { error: 'STALE_SEQ' } });
  }

  // 3. Duplicate while still buffered in pending
  const existingPending = session.pending.get(seq);
  if (existingPending) {
    if (existingPending.payloadHash !== payloadHash) {
      return Promise.resolve({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
    }
    return new Promise((resolve) => {
      existingPending.waiters.push(resolve);
    });
  }

  // 4. Park in pending and trigger drain
  return new Promise((resolve) => {
    session.pending.set(seq, {
      event,
      payloadHash,
      waiters: [resolve],
    });
    drainSession(session, processEventFn);
  });
}

function clearGapTimer(session) {
  if (session.gapTimer) {
    clearTimeout(session.gapTimer);
    session.gapTimer = null;
  }
}

async function drainSession(session, processEventFn) {
  if (session.isProcessing) return;
  session.isProcessing = true;

  try {
    while (session.pending.has(session.nextExpectedSeq)) {
      clearGapTimer(session);
      const seq = session.nextExpectedSeq;
      const slot = session.pending.get(seq);
      session.pending.delete(seq);

      let result;
      try {
        result = await processEventFn(session, slot.event);
      } catch (err) {
        result = { status: 500, body: { error: 'INTERNAL_ERROR' } };
      }

      session.processed.set(seq, {
        payloadHash: slot.payloadHash,
        status: result.status,
        body: result.body,
      });
      session.nextExpectedSeq = seq + 1;
      session.lastActivityAt = Date.now();

      for (const resolve of slot.waiters) {
        resolve(result);
      }
    }

    // If future seqs are waiting for a missing gap, start gap_timeout_ms timer
    if (session.pending.size > 0 && !session.gapTimer) {
      const timeoutMs = session.config.gap_timeout_ms ?? 1500;
      session.gapTimer = setTimeout(() => {
        session.gapTimer = null;
        if (session.pending.size === 0) return;
        let minPending = Infinity;
        for (const k of session.pending.keys()) {
          if (k < minPending) minPending = k;
        }
        if (minPending > session.nextExpectedSeq) {
          session.nextExpectedSeq = minPending;
        }
        drainSession(session, processEventFn);
      }, timeoutMs);
    }
  } finally {
    session.isProcessing = false;
    // In case nextExpectedSeq arrived right as we exited
    if (session.pending.has(session.nextExpectedSeq)) {
      drainSession(session, processEventFn);
    }
  }
}

