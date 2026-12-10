import { BUILTIN_FACTS, FEATURE_SPECS } from '../compiler/keywords.js';
import { MONEY_OUT_TYPES } from '../validation/validator.js';
import { parseTimestampMs, getDhakaHour, calendarDaysDiff } from '../utils/time.js';

export function getNestedField(obj, dottedPath) {
  const parts = dottedPath.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || Array.isArray(cur)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(cur, p)) {
      return undefined;
    }
    cur = cur[p];
  }
  return cur === null ? undefined : cur;
}

function getIndexedHistory(session, keyPath, keyVal) {
  switch (keyPath) {
    case 'account_id':
      return session.byAccount.get(keyVal) || [];
    case 'customer.id':
      return session.byCustomer.get(keyVal) || [];
    case 'card_id':
      return session.byCard.get(keyVal) || [];
    case 'device_id':
      return session.byDevice.get(keyVal) || [];
    case 'counterparty.account_id':
      return session.byCounterparty.get(keyVal) || [];
    default:
      return session.history;
  }
}

export function computeBuiltInFact(name, event, session) {
  const isMoneyOut = MONEY_OUT_TYPES.has(event.type);
  const isTransfer = event.type === 'TRANSFER';

  switch (name) {
    case 'account.balance': {
      if (!isMoneyOut) return null;
      const acc = session.accounts.get(event.account_id);
      return acc ? acc.balance : null;
    }
    case 'txn.hour': {
      if (!isMoneyOut) return null;
      return getDhakaHour(event.ts);
    }
    case 'txn.geo_is_home': {
      if (!isMoneyOut) return null;
      if (event.geo === undefined || event.geo === null) return null;
      if (!event.customer || event.customer.home_geo === undefined || event.customer.home_geo === null) {
        return null;
      }
      return event.geo === event.customer.home_geo;
    }
    case 'txn.amount_pct_of_monthly_avg': {
      if (!isMoneyOut) return null;
      const avg = event.customer?.avg_monthly_out ?? 0;
      const denom = Math.max(1, avg);
      return Math.floor((event.amount * 100) / denom);
    }
    case 'counterparty.is_new': {
      if (!isTransfer) return null;
      return event.counterparty?.first_seen === null;
    }
    case 'counterparty.first_seen_days': {
      if (!isTransfer) return null;
      const fs = event.counterparty?.first_seen;
      if (fs === null || fs === undefined) return null;
      return calendarDaysDiff(fs, event.ts);
    }
    case 'counterparty.confirmed_fraud': {
      if (!isTransfer) return null;
      return session.confirmedFraudPayees.has(event.counterparty?.account_id);
    }
    case 'counterparty.mins_since_beneficiary_add': {
      if (!isTransfer) return null;
      const custId = event.customer?.id;
      const cpAcc = event.counterparty?.account_id;
      if (!custId || !cpAcc) return null;
      const list = session.byCustomer.get(custId) || [];
      const curTsMs = parseTimestampMs(event.ts);
      for (let i = list.length - 1; i >= 0; i--) {
        const entry = list[i];
        if (
          entry.event.type === 'BENEFICIARY_ADD' &&
          entry.event.beneficiary?.account_id === cpAcc
        ) {
          return Math.floor((curTsMs - entry.tsMs) / 60000);
        }
      }
      return null;
    }
    default:
      return null;
  }
}

export function computeFeature(name, event, session) {
  const spec = FEATURE_SPECS[name];
  if (!spec) return null;

  const keyVal = getNestedField(event, spec.key);
  if (keyVal === undefined) {
    // Rule Language §1.6 item 3: If current event has no value at feature's key, feature is missing.
    return null;
  }

  const list = getIndexedHistory(session, spec.key, keyVal);
  const curTsMs = parseTimestampMs(event.ts);
  const typeSet = spec.types;

  const matchesEvent = (ev) => {
    if (!typeSet.includes(ev.type)) return false;
    if (spec.filter && !spec.filter(ev)) return false;
    return true;
  };

  if (spec.agg === 'mins_since') {
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (matchesEvent(entry.event)) {
        return Math.floor((curTsMs - entry.tsMs) / 60000);
      }
    }
    return null;
  }

  if (spec.agg === 'last_field') {
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (matchesEvent(entry.event)) {
        const val = getNestedField(entry.event, spec.field);
        return val === undefined ? null : val;
      }
    }
    return null;
  }

  // Windowed aggregations: [t - W, t] inclusive
  const minTsMs = curTsMs - spec.windowMins * 60000;

  if (spec.agg === 'count') {
    let count = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.tsMs < minTsMs) break;
      if (entry.tsMs <= curTsMs && matchesEvent(entry.event)) {
        count++;
      }
    }
    if (spec.includeCurrent && matchesEvent(event)) {
      count++;
    }
    return count;
  }

  if (spec.agg === 'sum') {
    let sum = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.tsMs < minTsMs) break;
      if (entry.tsMs <= curTsMs && matchesEvent(entry.event)) {
        const val = getNestedField(entry.event, spec.field);
        if (typeof val === 'number') sum += val;
      }
    }
    if (spec.includeCurrent && matchesEvent(event)) {
      const val = getNestedField(event, spec.field);
      if (typeof val === 'number') sum += val;
    }
    return sum;
  }

  if (spec.agg === 'max') {
    let maxVal = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.tsMs < minTsMs) break;
      if (entry.tsMs <= curTsMs && matchesEvent(entry.event)) {
        const val = getNestedField(entry.event, spec.field);
        if (typeof val === 'number' && (maxVal === null || val > maxVal)) {
          maxVal = val;
        }
      }
    }
    if (spec.includeCurrent && matchesEvent(event)) {
      const val = getNestedField(event, spec.field);
      if (typeof val === 'number' && (maxVal === null || val > maxVal)) {
        maxVal = val;
      }
    }
    return maxVal;
  }

  if (spec.agg === 'distinct') {
    const seen = new Set();
    const addDistinct = (ev) => {
      const val = getNestedField(ev, spec.field);
      if (val !== undefined) {
        // Distinguish values of different JSON types ("1" vs 1 vs true)
        seen.add(`${typeof val}:${String(val)}`);
      }
    };
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.tsMs < minTsMs) break;
      if (entry.tsMs <= curTsMs && matchesEvent(entry.event)) {
        addDistinct(entry.event);
      }
    }
    if (spec.includeCurrent && matchesEvent(event)) {
      addDistinct(event);
    }
    return seen.size;
  }

  return null;
}

export function resolveFactValue(factName, event, session, computedFactsCache) {
  if (factName.startsWith('event.')) {
    const val = getNestedField(event, factName.slice(6));
    return val === undefined ? null : val;
  }
  if (computedFactsCache && Object.prototype.hasOwnProperty.call(computedFactsCache, factName)) {
    return computedFactsCache[factName];
  }
  let val = null;
  if (BUILTIN_FACTS.has(factName)) {
    val = computeBuiltInFact(factName, event, session);
  } else if (Object.prototype.hasOwnProperty.call(FEATURE_SPECS, factName)) {
    val = computeFeature(factName, event, session);
  }
  if (computedFactsCache) {
    computedFactsCache[factName] = val;
  }
  return val;
}

