import { isValidTimestamp, isValidDateStr } from '../utils/time.js';

export const VALID_EVENT_TYPES = new Set([
  'ANALYST_VERDICT',
  'BENEFICIARY_ADD',
  'BILL_PAY',
  'CARD_TXN',
  'DEVICE_CHANGE',
  'LOGIN',
  'MFS_CASHOUT',
  'PASSWORD_RESET',
  'REMITTANCE_IN',
  'RULES_UPDATE',
  'SALARY_CREDIT',
  'SESSION_END',
  'SESSION_START',
  'SIM_SWAP',
  'TRANSFER',
]);

export const MONEY_IN_TYPES = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
export const MONEY_OUT_TYPES = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);
export const MONEY_TYPES = new Set([...MONEY_IN_TYPES, ...MONEY_OUT_TYPES]);

const VALID_RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const VALID_ENTRY_MODES = new Set(['ONLINE', 'POS']);
const VALID_VERDICTS = new Set(['FRAUD', 'LEGIT']);
const VALID_SEGMENTS = new Set(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
const VALID_AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isInt(v) {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPositiveInt(v) {
  return isInt(v) && v > 0;
}

function isNonNegativeInt(v) {
  return isInt(v) && v >= 0;
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.length > 0;
}

function err(status, code) {
  return { ok: false, status, error: code };
}

function requireField(obj, key) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined || obj[key] === null) {
    return err(400, 'MISSING_FIELD');
  }
  return null;
}

function validateCustomer(customer) {
  if (!isPlainObject(customer)) return err(400, 'INVALID_FIELD');
  const reqFields = ['id', 'segment', 'age_band', 'account_age_days', 'last_active_days', 'avg_monthly_out', 'home_geo'];
  for (const f of reqFields) {
    const m = requireField(customer, f);
    if (m) return m;
  }
  if (!isNonEmptyString(customer.id)) return err(400, 'INVALID_FIELD');
  if (!VALID_SEGMENTS.has(customer.segment)) return err(400, 'INVALID_FIELD');
  if (!VALID_AGE_BANDS.has(customer.age_band)) return err(400, 'INVALID_FIELD');
  if (!isNonNegativeInt(customer.account_age_days)) return err(400, 'INVALID_FIELD');
  if (!isNonNegativeInt(customer.last_active_days)) return err(400, 'INVALID_FIELD');
  if (!isNonNegativeInt(customer.avg_monthly_out)) return err(400, 'INVALID_FIELD');
  if (!isNonEmptyString(customer.home_geo)) return err(400, 'INVALID_FIELD');
  return null;
}

function validateOptionalMemo(event) {
  if (Object.prototype.hasOwnProperty.call(event, 'memo') && event.memo !== undefined && event.memo !== null) {
    if (typeof event.memo !== 'string') return err(400, 'INVALID_FIELD');
  }
  return null;
}

export function validateEvent(event, sessionManager) {
  if (!isPlainObject(event)) {
    return err(400, 'MALFORMED_JSON');
  }

  // Envelope required fields
  for (const f of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
    const m = requireField(event, f);
    if (m) return m;
  }

  if (typeof event.type !== 'string' || !VALID_EVENT_TYPES.has(event.type)) {
    return err(400, 'UNKNOWN_TYPE');
  }

  if (!isNonEmptyString(event.session_id)) return err(400, 'INVALID_FIELD');
  if (!isPositiveInt(event.seq)) return err(400, 'INVALID_FIELD');
  if (!isValidTimestamp(event.ts)) return err(400, 'INVALID_FIELD');
  if (!isValidTimestamp(event.received_at)) return err(400, 'INVALID_FIELD');

  // Session existence check (non-SESSION_START requires an active session)
  let session = sessionManager.get(event.session_id);
  if (event.type !== 'SESSION_START' && !session) {
    return err(400, 'UNKNOWN_SESSION');
  }

  // Event-type specific validation
  switch (event.type) {
    case 'SESSION_START': {
      if (event.seq !== 1) return err(400, 'INVALID_FIELD');
      const m = requireField(event, 'config');
      if (m) return m;
      const cfg = event.config;
      if (!isPlainObject(cfg)) return err(400, 'INVALID_FIELD');
      for (const f of ['night_start', 'night_end', 'hold_capacity_per_hour', 'gap_timeout_ms', 'accounts', 'rules']) {
        const cm = requireField(cfg, f);
        if (cm) return cm;
      }
      if (!isValidTimestamp(cfg.night_start) || !isValidTimestamp(cfg.night_end)) {
        return err(400, 'INVALID_FIELD');
      }
      if (!isNonNegativeInt(cfg.hold_capacity_per_hour)) return err(400, 'INVALID_FIELD');
      if (!isPositiveInt(cfg.gap_timeout_ms)) return err(400, 'INVALID_FIELD');
      if (!Array.isArray(cfg.accounts)) return err(400, 'INVALID_FIELD');
      for (const acc of cfg.accounts) {
        if (!isPlainObject(acc)) return err(400, 'INVALID_FIELD');
        for (const af of ['account_id', 'customer_id', 'balance']) {
          const am = requireField(acc, af);
          if (am) return am;
        }
        if (!isNonEmptyString(acc.account_id) || !isNonEmptyString(acc.customer_id) || !isNonNegativeInt(acc.balance)) {
          return err(400, 'INVALID_FIELD');
        }
      }
      if (!isPlainObject(cfg.rules)) return err(400, 'INVALID_FIELD');
      break;
    }

    case 'SESSION_END':
      break;

    case 'RULES_UPDATE': {
      const m = requireField(event, 'rules');
      if (m) return m;
      if (!isPlainObject(event.rules)) return err(400, 'INVALID_FIELD');
      break;
    }

    case 'ANALYST_VERDICT': {
      for (const f of ['ref_seq', 'verdict']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      if (!isPositiveInt(event.ref_seq)) return err(400, 'INVALID_FIELD');
      if (!VALID_VERDICTS.has(event.verdict)) return err(400, 'INVALID_FIELD');
      break;
    }

    case 'SIM_SWAP': {
      const m = requireField(event, 'customer');
      if (m) return m;
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      break;
    }

    case 'LOGIN': {
      for (const f of ['customer', 'device_id', 'geo', 'success']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.device_id) || !isNonEmptyString(event.geo) || typeof event.success !== 'boolean') {
        return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'DEVICE_CHANGE': {
      for (const f of ['customer', 'old_device_id', 'new_device_id']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.old_device_id) || !isNonEmptyString(event.new_device_id)) {
        return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'PASSWORD_RESET': {
      for (const f of ['customer', 'device_id', 'method']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.device_id) || !isNonEmptyString(event.method)) {
        return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'BENEFICIARY_ADD': {
      for (const f of ['customer', 'beneficiary']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isPlainObject(event.beneficiary)) return err(400, 'INVALID_FIELD');
      for (const bf of ['account_id', 'bank', 'name']) {
        const bm = requireField(event.beneficiary, bf);
        if (bm) return bm;
        if (!isNonEmptyString(event.beneficiary[bf])) return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'SALARY_CREDIT': {
      for (const f of ['customer', 'account_id', 'amount', 'source']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.account_id) || !isPositiveInt(event.amount) || !isNonEmptyString(event.source)) {
        return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'REMITTANCE_IN': {
      for (const f of ['customer', 'account_id', 'amount', 'source_country']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.account_id) || !isPositiveInt(event.amount) || !isNonEmptyString(event.source_country)) {
        return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'BILL_PAY': {
      for (const f of ['customer', 'account_id', 'amount', 'biller_category']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.account_id) || !isPositiveInt(event.amount) || !isNonEmptyString(event.biller_category)) {
        return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'MFS_CASHOUT': {
      for (const f of ['customer', 'account_id', 'amount', 'agent_id', 'geo']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (
        !isNonEmptyString(event.account_id) ||
        !isPositiveInt(event.amount) ||
        !isNonEmptyString(event.agent_id) ||
        !isNonEmptyString(event.geo)
      ) {
        return err(400, 'INVALID_FIELD');
      }
      const me = validateOptionalMemo(event);
      if (me) return me;
      break;
    }

    case 'CARD_TXN': {
      for (const f of ['customer', 'account_id', 'amount', 'card_id', 'merchant', 'entry_mode']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (!isNonEmptyString(event.account_id) || !isPositiveInt(event.amount) || !isNonEmptyString(event.card_id)) {
        return err(400, 'INVALID_FIELD');
      }
      if (!VALID_ENTRY_MODES.has(event.entry_mode)) return err(400, 'INVALID_FIELD');
      if (!isPlainObject(event.merchant)) return err(400, 'INVALID_FIELD');
      for (const mf of ['id', 'category', 'country']) {
        const mm = requireField(event.merchant, mf);
        if (mm) return mm;
        if (!isNonEmptyString(event.merchant[mf])) return err(400, 'INVALID_FIELD');
      }
      break;
    }

    case 'TRANSFER': {
      for (const f of ['customer', 'account_id', 'amount', 'rail', 'device_id', 'geo', 'counterparty']) {
        const m = requireField(event, f);
        if (m) return m;
      }
      const ce = validateCustomer(event.customer);
      if (ce) return ce;
      if (
        !isNonEmptyString(event.account_id) ||
        !isPositiveInt(event.amount) ||
        !VALID_RAILS.has(event.rail) ||
        !isNonEmptyString(event.device_id) ||
        !isNonEmptyString(event.geo)
      ) {
        return err(400, 'INVALID_FIELD');
      }
      if (!isPlainObject(event.counterparty)) return err(400, 'INVALID_FIELD');
      for (const cf of ['account_id', 'bank', 'name']) {
        const cm = requireField(event.counterparty, cf);
        if (cm) return cm;
        if (!isNonEmptyString(event.counterparty[cf])) return err(400, 'INVALID_FIELD');
      }
      // counterparty.first_seen: key itself is required, value is YYYY-MM-DD or null
      if (!Object.prototype.hasOwnProperty.call(event.counterparty, 'first_seen') || event.counterparty.first_seen === undefined) {
        return err(400, 'MISSING_FIELD');
      }
      if (event.counterparty.first_seen !== null && !isValidDateStr(event.counterparty.first_seen)) {
        return err(400, 'INVALID_FIELD');
      }
      const me = validateOptionalMemo(event);
      if (me) return me;
      break;
    }
  }

  // Account existence check for money events
  if (MONEY_TYPES.has(event.type) && session) {
    if (!session.accounts.has(event.account_id)) {
      return err(400, 'UNKNOWN_ACCOUNT');
    }
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') {
      if (!session.accounts.has(event.counterparty.account_id)) {
        return err(400, 'UNKNOWN_ACCOUNT');
      }
    }
  }

  return { ok: true };
}

