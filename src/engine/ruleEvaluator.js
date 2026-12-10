import { isKnownFactOrFeature } from '../compiler/keywords.js';
import { resolveFactValue } from './factEngine.js';

const DECISION_SEVERITY = {
  APPROVE: 1,
  HOLD: 2,
  DECLINE: 3,
};

export function collectFactsFromCondition(cond, outSet) {
  if (!cond || typeof cond !== 'object') return;
  if (typeof cond.fact === 'string') {
    if (!cond.fact.startsWith('event.') && isKnownFactOrFeature(cond.fact)) {
      outSet.add(cond.fact);
    }
    return;
  }
  if (Array.isArray(cond.all)) {
    for (const c of cond.all) collectFactsFromCondition(c, outSet);
  } else if (Array.isArray(cond.any)) {
    for (const c of cond.any) collectFactsFromCondition(c, outSet);
  } else if (cond.not) {
    collectFactsFromCondition(cond.not, outSet);
  }
}

function strictEquals(a, b) {
  return typeof a === typeof b && a === b;
}

export function evaluateCondition(cond, event, session, factsCache) {
  if (!cond || typeof cond !== 'object') return false;

  if (Array.isArray(cond.all)) {
    for (const child of cond.all) {
      if (!evaluateCondition(child, event, session, factsCache)) return false;
    }
    return true; // Empty all is true (§1.3)
  }

  if (Array.isArray(cond.any)) {
    for (const child of cond.any) {
      if (evaluateCondition(child, event, session, factsCache)) return true;
    }
    return false; // Empty any is false (§1.3)
  }

  if (cond.not !== undefined) {
    return !evaluateCondition(cond.not, event, session, factsCache);
  }

  // Leaf node: { fact, op, value }
  const { fact, op, value } = cond;
  const factVal = resolveFactValue(fact, event, session, factsCache);
  const isMissing = factVal === null || factVal === undefined;

  if (op === 'is_missing') {
    return isMissing;
  }

  // Rule Language §1.4: For every operator except is_missing, missing/null fact is ALWAYS false
  if (isMissing) {
    return false;
  }

  switch (op) {
    case 'eq':
      return strictEquals(factVal, value);

    case 'neq':
      // Types must match; type mismatch is false (not true!)
      if (typeof factVal !== typeof value) return false;
      return factVal !== value;

    case 'gt':
      if (typeof factVal !== 'number' || typeof value !== 'number') return false;
      return factVal > value;

    case 'gte':
      if (typeof factVal !== 'number' || typeof value !== 'number') return false;
      return factVal >= value;

    case 'lt':
      if (typeof factVal !== 'number' || typeof value !== 'number') return false;
      return factVal < value;

    case 'lte':
      if (typeof factVal !== 'number' || typeof value !== 'number') return false;
      return factVal <= value;

    case 'in': {
      if (!Array.isArray(value)) return false;
      for (const el of value) {
        if (strictEquals(factVal, el)) return true;
      }
      return false;
    }

    case 'not_in': {
      if (!Array.isArray(value)) return false;
      for (const el of value) {
        if (strictEquals(factVal, el)) return false;
      }
      return true;
    }

    case 'contains_any': {
      if (typeof factVal !== 'string' || !Array.isArray(value)) return false;
      const haystack = factVal.normalize('NFC').toLowerCase();
      for (const needle of value) {
        if (typeof needle !== 'string') continue;
        const normNeedle = needle.normalize('NFC').toLowerCase();
        if (haystack.includes(normNeedle)) return true;
      }
      return false;
    }

    default:
      return false;
  }
}

export function evaluateRuleset(ruleset, event, session) {
  // Compute every fact/feature read by any enabled rule in the live ruleset (§8.2)
  const facts = {};
  for (const factName of ruleset.requiredFacts) {
    facts[factName] = resolveFactValue(factName, event, session, facts);
  }

  const matchedRules = [];
  const matchedOutcomes = [];

  for (const rule of ruleset.compiledRules) {
    const matched = evaluateCondition(rule.when, event, session, facts);
    if (matched) {
      matchedRules.push(rule.id);
      matchedOutcomes.push(rule.then);
      if (rule.stop === true) {
        break;
      }
    }
  }

  if (matchedOutcomes.length === 0) {
    return {
      decision: ruleset.default.decision,
      reason_codes: [ruleset.default.reason],
      matched_rules: [],
      freeze: false,
      facts,
    };
  }

  // Combine matched outcomes: strictest decision wins (DECLINE > HOLD > APPROVE)
  let bestDecision = 'APPROVE';
  let freeze = false;
  const reasonSet = [];

  for (const outcome of matchedOutcomes) {
    if (DECISION_SEVERITY[outcome.decision] > DECISION_SEVERITY[bestDecision]) {
      bestDecision = outcome.decision;
    }
    if (outcome.reason && outcome.reason !== 'NONE' && !reasonSet.includes(outcome.reason)) {
      reasonSet.push(outcome.reason);
    }
  }

  // Freeze applies if final decision is DECLINE and ANY matched DECLINE rule has freeze: true (§10.2 step 6)
  if (bestDecision === 'DECLINE') {
    for (const outcome of matchedOutcomes) {
      if (outcome.decision === 'DECLINE' && outcome.freeze === true) {
        freeze = true;
        break;
      }
    }
  }

  return {
    decision: bestDecision,
    reason_codes: reasonSet.length > 0 ? reasonSet : ['NONE'],
    matched_rules: matchedRules,
    freeze,
    facts,
  };
}

