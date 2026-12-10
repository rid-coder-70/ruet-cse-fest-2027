import { BUILTIN_FACTS, EVENT_FIELDS, FEATURE_SPECS } from './keywords.js';

function formatFeatureDictionary() {
  const lines = [];
  for (const [name, spec] of Object.entries(FEATURE_SPECS)) {
    const types = spec.types.join(',');
    const filterDesc =
      name === 'f.dev_big_60m'
        ? ' amount>=10000'
        : name === 'f.small_card_10m'
          ? ' amount<=100'
          : name === 'f.out_new_sum_90m'
            ? ' counterparty.first_seen is null'
            : name === 'f.mins_since_login'
              ? ' success=true'
              : spec.filter
                ? ' success=false'
                : '';
    if (spec.agg === 'mins_since') {
      lines.push(`- ${name}: whole mins since latest earlier [${types}]${filterDesc} of same ${spec.key} (missing if none)`);
    } else if (spec.agg === 'last_field') {
      lines.push(`- ${name}: ${spec.field} of latest earlier [${types}] of same ${spec.key} (missing if none/null)`);
    } else {
      const inc = spec.includeCurrent ? 'INCL current' : 'EXCL current';
      const target = spec.field ? ` of ${spec.field}` : '';
      lines.push(`- ${name}: ${spec.agg}${target} over [${types}]${filterDesc} of same ${spec.key} in ${spec.windowMins}m (${inc})`);
    }
  }
  return lines.join('\n');
}

export function buildCompilerSystemPrompt() {
  const eventFieldsList = [...EVENT_FIELDS].join(', ');
  const featureDict = formatFeatureDictionary();

  return `You are the exact Night Watch Rule Compiler. Translate every English fraud rule into its exact JSON AST matching the Night Watch Rule Language specification.

OUTPUT FORMAT (strict JSON only):
{
  "rules": [
    {
      "id": "<exact rule id>",
      "when": <condition>,
      "then": {
        "decision": "APPROVE" | "HOLD" | "DECLINE",
        "reason": "ACCOUNT_TAKEOVER" | "MULE_ACTIVITY" | "SOCIAL_ENGINEERING_SCAM" | "CARD_TESTING" | "DORMANT_REACTIVATION" | "NONE",
        "freeze": boolean
      },
      "stop": boolean
    }
  ]
}

CONDITION FORMS:
- Leaf: { "fact": "<keyword>", "op": "eq"|"neq"|"gt"|"gte"|"lt"|"lte"|"in"|"not_in"|"contains_any"|"is_missing", "value": <val> } (for is_missing, use "value": null)
- All: { "all": [ condition, ... ] }
- Any: { "any": [ condition, ... ] }
- Not: { "not": condition }

DESK WORDING CONVENTIONS (§1.7):
- Boundaries: "X or more" / "at least X" => gte; "X or less" / "no more than X" => lte; "more than X" => gt; "less than X" => lt.
- Negation & missing: "is not equal to" / "is something other than" => neq; "it is not the case that ..." => {"not": ...}; "is missing or null" => is_missing.
- Lists: "is one of" => in (array); "is none of" => not_in (array, even for 1 item like "is none of these: \\"BD\\""); "contains any of these, ignoring case" => contains_any (array of strings).
- Empty list/group: "one of an empty list of values" => in []; "all of an empty list of conditions" => {"all": []}; "any of an empty list of conditions" => {"any": []}.
- Preserve exact case, spacing, and Bangla in quoted strings.
- Strict types: if text says "the number 1" use 1; if "the string \\"7000\\"" use "7000"; booleans are true/false.
- Unknown facts/windows NOT in the tables below: emit "unknown.<slug>" (NEVER substitute a different window or feature!).
- Freeze: true ONLY when text explicitly says "freeze the account" on a DECLINE rule; otherwise false.
- Stop: "don't check any further rules" => true; "keep checking the rest" => false.

EVENT FIELDS:
${eventFieldsList}

BUILT-IN FACTS:
- account.balance: available balance of account_id just before this event (money-out only)
- txn.hour: Dhaka clock hour 0-23 (money-out only)
- txn.geo_is_home: geo === customer.home_geo (money-out with geo)
- txn.amount_pct_of_monthly_avg: floor(amount * 100 / max(1, avg_monthly_out)) (money-out only)
- counterparty.is_new: first_seen is null (TRANSFER only)
- counterparty.first_seen_days: calendar days in Dhaka since first_seen (TRANSFER only)
- counterparty.confirmed_fraud: payee confirmed as fraudster by earlier FRAUD verdict (TRANSFER only)
- counterparty.mins_since_beneficiary_add: whole mins since customer last added this payee as beneficiary (TRANSFER only)

FEATURES (exact definitions — pay close attention to window, key, and INCL vs EXCL current):
${featureDict}

ENUM VALUES:
- event.type: LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT
- event.rail: NPSB, BEFTN, RTGS, INTERNAL
- event.customer.segment: STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL
- event.customer.age_band: 18-25, 26-35, 36-45, 46-59, 60+
- event.entry_mode: ONLINE, POS
- event.verdict: FRAUD, LEGIT

EXAMPLE 1:
Input: id="R-ATO-02", text="If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules."
Output rule:
{"id":"R-ATO-02","when":{"all":[{"fact":"f.mins_since_sim_swap","op":"lte","value":60},{"fact":"counterparty.is_new","op":"eq","value":true},{"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"f.out_count_10m","op":"gte","value":1}]}]},"then":{"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true},"stop":true}

EXAMPLE 2:
Input: id="R-ATO-03", text="If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."
Output rule:
{"id":"R-ATO-03","when":{"all":[{"fact":"f.failed_logins_45m","op":"gte","value":2},{"fact":"f.mins_since_sim_swap","op":"lte","value":60}]},"then":{"decision":"HOLD","reason":"ACCOUNT_TAKEOVER","freeze":false},"stop":false}

Respond ONLY with valid JSON.`;
}
