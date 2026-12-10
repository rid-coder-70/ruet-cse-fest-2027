import { MONEY_IN_TYPES, MONEY_TYPES } from '../validation/validator.js';
import { compileRuleset } from '../compiler/ruleCompiler.js';
import { evaluateRuleset } from './ruleEvaluator.js';
import { getDhakaHourBucket } from '../utils/time.js';

const ACK_BODY = {
  decision: 'ACK',
  reason_codes: ['NONE'],
  matched_rules: [],
  actions: [],
};

function buildExplanation(decision, matchedRules, reasonCodes, facts) {
  const rulePart = matchedRules.length > 0 ? `by ${matchedRules.join(', ')}` : 'by default/pipeline';
  const reasonPart = `(${reasonCodes.join(', ')})`;
  const factEntries = facts
    ? Object.entries(facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    : [];
  if (factEntries.length > 0) {
    return `${decision} ${rulePart} ${reasonPart}; facts: ${factEntries.join(', ')}.`;
  }
  return `${decision} ${rulePart} ${reasonPart}.`;
}

export async function processEvent(session, event) {
  // 1. SESSION_START
  if (event.type === 'SESSION_START') {
    const compiled = await compileRuleset(event.config.rules);
    if (!compiled.ok) {
      // Rule Language §1.8: night exists with config & accounts, no rules (uses default)
      session.liveRuleset = {
        version: event.config.rules.version,
        default: event.config.rules.default,
        compiledRules: [],
        requiredFacts: [],
      };
      session.recordEventInHistory(event);
      return { status: 422, body: { error: 'COMPILATION_FAILED' } };
    }
    session.liveRuleset = compiled.ruleset;
    session.recordEventInHistory(event);
    return { status: 200, body: { ...ACK_BODY } };
  }

  // 2. RULES_UPDATE
  if (event.type === 'RULES_UPDATE') {
    const compiled = await compileRuleset(event.rules);
    if (!compiled.ok) {
      // Rule Language §1.8: previous ruleset stays in force
      session.recordEventInHistory(event);
      return { status: 422, body: { error: 'COMPILATION_FAILED' } };
    }
    session.liveRuleset = compiled.ruleset;
    session.recordEventInHistory(event);
    return { status: 200, body: { ...ACK_BODY } };
  }

  // 3. ANALYST_VERDICT
  if (event.type === 'ANALYST_VERDICT') {
    const refSeq = event.ref_seq;
    const verdict = event.verdict;

    // Resolve open HOLD if applicable (§10.4)
    const hold = session.openHolds.get(refSeq);
    if (hold) {
      session.openHolds.delete(refSeq);
      if (verdict === 'FRAUD') {
        const sender = session.accounts.get(hold.accountId);
        if (sender) sender.balance += hold.amount;
      } else if (verdict === 'LEGIT') {
        // Reservation becomes final debit; if INTERNAL transfer, credit receiver
        if (hold.isInternal && hold.counterpartyAccountId) {
          const receiver = session.accounts.get(hold.counterpartyAccountId);
          if (receiver) receiver.balance += hold.amount;
        }
      }
    }

    // Confirmed fraud payee applies to ANY earlier processed TRANSFER regardless of decision (§10.4)
    if (verdict === 'FRAUD') {
      const refEntry = session.eventsBySeq.get(refSeq);
      if (refEntry && refEntry.event.type === 'TRANSFER' && refEntry.event.counterparty?.account_id) {
        session.confirmedFraudPayees.add(refEntry.event.counterparty.account_id);
      }
    }

    session.recordEventInHistory(event);
    return { status: 200, body: { ...ACK_BODY } };
  }

  // 4. Other Non-Money Events
  if (!MONEY_TYPES.has(event.type)) {
    session.recordEventInHistory(event);
    return { status: 200, body: { ...ACK_BODY } };
  }

  // 5. Money Events -> 7-Step Decision Pipeline (§10.2)
  const account = session.accounts.get(event.account_id);

  // Step 1: Money coming in (SALARY_CREDIT, REMITTANCE_IN)
  if (MONEY_IN_TYPES.has(event.type)) {
    account.balance += event.amount;
    session.recordEventInHistory(event);
    return {
      status: 200,
      body: {
        decision: 'APPROVE',
        reason_codes: ['NONE'],
        matched_rules: [],
        actions: [],
        balance_after: account.balance,
        explanation: `APPROVE incoming ${event.type} of ${event.amount} Taka.`,
      },
    };
  }

  // Step 2: Frozen account
  if (account.frozen) {
    session.recordEventInHistory(event);
    return {
      status: 200,
      body: {
        decision: 'DECLINE',
        reason_codes: ['ACCOUNT_FROZEN'],
        matched_rules: [],
        actions: [],
        balance_after: account.balance,
        explanation: `DECLINE because account ${event.account_id} is frozen.`,
      },
    };
  }

  // Step 3: Insufficient funds
  if (account.balance < event.amount) {
    session.recordEventInHistory(event);
    return {
      status: 200,
      body: {
        decision: 'DECLINE',
        reason_codes: ['INSUFFICIENT_FUNDS'],
        matched_rules: [],
        actions: [],
        balance_after: account.balance,
        explanation: `DECLINE due to insufficient funds (available ${account.balance} < ${event.amount}).`,
      },
    };
  }

  // Step 4: Rule engine
  const evalResult = evaluateRuleset(session.liveRuleset, event, session);
  let decision = evalResult.decision;
  let reasonCodes = evalResult.reason_codes;
  const matchedRules = evalResult.matched_rules;

  // Step 5: Hold capacity (Dhaka hour bucket)
  const hourBucket = getDhakaHourBucket(event.ts);
  const usedCapacity = session.holdCountByHour.get(hourBucket) || 0;
  if (decision === 'HOLD' && usedCapacity >= session.config.hold_capacity_per_hour) {
    decision = 'APPROVE';
    reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
  }

  // Step 6: Freeze
  let actions = [];
  if (decision === 'DECLINE' && evalResult.freeze === true) {
    account.frozen = true;
    actions = [{ type: 'FREEZE', account_id: event.account_id }];
  }

  // Step 7: Apply money effect and store
  if (decision === 'APPROVE') {
    account.balance -= event.amount;
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      const receiver = session.accounts.get(event.counterparty.account_id);
      if (receiver) receiver.balance += event.amount;
    }
  } else if (decision === 'HOLD') {
    account.balance -= event.amount;
    session.holdCountByHour.set(hourBucket, usedCapacity + 1);
    session.openHolds.set(event.seq, {
      accountId: event.account_id,
      amount: event.amount,
      isInternal: event.type === 'TRANSFER' && event.rail === 'INTERNAL',
      counterpartyAccountId: event.counterparty?.account_id ?? null,
    });
  }

  session.recordEventInHistory(event);

  return {
    status: 200,
    body: {
      decision,
      reason_codes: reasonCodes,
      matched_rules: matchedRules,
      actions,
      balance_after: account.balance,
      facts: evalResult.facts,
      explanation: buildExplanation(decision, matchedRules, reasonCodes, evalResult.facts),
    },
  };
}

