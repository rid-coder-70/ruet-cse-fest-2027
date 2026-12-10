const VALID_OPS = new Set([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains_any',
  'is_missing',
]);

const VALID_DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const VALID_REASONS = new Set([
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
]);

function validateCondition(cond, depth = 0) {
  if (depth > 8) return 'Condition nesting too deep';
  if (!cond || typeof cond !== 'object' || Array.isArray(cond)) {
    return 'Condition must be a plain object';
  }
  if (Object.prototype.hasOwnProperty.call(cond, 'all')) {
    if (!Array.isArray(cond.all)) return '"all" must be an array';
    for (const c of cond.all) {
      const err = validateCondition(c, depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(cond, 'any')) {
    if (!Array.isArray(cond.any)) return '"any" must be an array';
    for (const c of cond.any) {
      const err = validateCondition(c, depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(cond, 'not')) {
    return validateCondition(cond.not, depth + 1);
  }
  if (typeof cond.fact !== 'string' || cond.fact.length === 0) {
    return 'Leaf condition must have string "fact"';
  }
  if (typeof cond.op !== 'string' || !VALID_OPS.has(cond.op)) {
    return `Invalid operator: ${cond.op}`;
  }
  if ((cond.op === 'in' || cond.op === 'not_in' || cond.op === 'contains_any') && !Array.isArray(cond.value)) {
    return `Operator ${cond.op} requires array value`;
  }
  return null;
}

export function validateCompiledRule(rule) {
  if (!rule || typeof rule !== 'object') return 'Compiled rule must be an object';
  if (typeof rule.id !== 'string' || !rule.id) return 'Missing rule.id';
  const condErr = validateCondition(rule.when, 0);
  if (condErr) return condErr;
  if (!rule.then || typeof rule.then !== 'object') return 'Missing rule.then';
  if (!VALID_DECISIONS.has(rule.then.decision)) return `Invalid decision: ${rule.then.decision}`;
  if (!VALID_REASONS.has(rule.then.reason)) return `Invalid reason: ${rule.then.reason}`;
  if (rule.then.freeze !== undefined && typeof rule.then.freeze !== 'boolean') {
    return 'rule.then.freeze must be boolean';
  }
  if (typeof rule.stop !== 'boolean') return 'rule.stop must be boolean';
  return null;
}

