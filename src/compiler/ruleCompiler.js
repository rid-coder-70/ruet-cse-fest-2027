import { buildCompilerSystemPrompt } from './prompt.js';
import { validateCompiledRule } from './astValidator.js';
import { collectFactsFromCondition } from '../engine/ruleEvaluator.js';

// Global L1 Cache: English rule text -> compiled AST ({ when, then, stop })
const globalRuleTextCache = new Map();

function extractJsonObject(rawText) {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

async function callGemini(systemPrompt, userPayload, timeoutMs) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const configured = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim().replace(/^models\//, '');
  const candidateModels = [...new Set([configured, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-latest'])];

  let lastErr = new Error('No Gemini models available');
  const deadline = Date.now() + timeoutMs;

  for (const model of candidateModels) {
    const remaining = deadline - Date.now();
    if (remaining <= 200) break;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPayload }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
            thinkingConfig: { thinkingLevel: 'minimal' },
          },
        }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        lastErr = new Error(`Gemini HTTP ${res.status} (${model}): ${errBody.slice(0, 160)}`);
        if (res.status === 404 || res.status === 429 || res.status === 503) {
          continue; // Try next fallback model
        }
        throw lastErr;
      }
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) throw new Error('Empty Gemini response');
      return extractJsonObject(text);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function callOpenAICompatible(systemPrompt, userPayload, timeoutMs) {
  const apiKey = process.env.OPENAI_API_KEY;
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const url = `${baseUrl}/chat/completions`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPayload },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI-compatible HTTP ${res.status}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty LLM response');
    return extractJsonObject(text);
  } finally {
    clearTimeout(timer);
  }
}

async function compileSingleRuleWithLLM(rule, systemPrompt, provider, hasGemini, hasOpenAI, deadline) {
  const userPayload = JSON.stringify({
    rules: [{ id: rule.id, text: rule.text }],
  });

  const invoke = async (payload) => {
    const remaining = deadline - Date.now();
    if (remaining <= 200) throw new Error('Compiler deadline exceeded');
    if (provider === 'gemini' && hasGemini) {
      return callGemini(systemPrompt, payload, remaining);
    }
    if (hasOpenAI) {
      return callOpenAICompatible(systemPrompt, payload, remaining);
    }
    if (hasGemini) {
      return callGemini(systemPrompt, payload, remaining);
    }
    return null;
  };

  let parsed = await invoke(userPayload);
  let compiled = parsed?.rules?.[0];
  let err = validateCompiledRule(compiled);

  if (err || compiled?.id !== rule.id) {
    const errMsg = err || `Expected id ${rule.id}, got ${compiled?.id}`;
    const retryPayload = `${userPayload}\n\nPrevious output had error: ${errMsg}. Fix and return valid JSON.`;
    parsed = await invoke(retryPayload);
    compiled = parsed?.rules?.[0];
    err = validateCompiledRule(compiled);
    if (err || compiled?.id !== rule.id) {
      throw new Error(`AST validation failed for ${rule.id}: ${err || 'id mismatch'}`);
    }
  }
  return compiled;
}

async function compileWithLLM(uncachedRules) {
  const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY);
  const hasOpenAI = Boolean(process.env.OPENAI_API_KEY);

  if (provider === 'none' || (!hasGemini && !hasOpenAI)) {
    return null;
  }

  const timeoutMs = Number(process.env.COMPILER_TIMEOUT_MS || 7000);
  const deadline = Date.now() + timeoutMs;
  const systemPrompt = buildCompilerSystemPrompt();

  // Compile all uncached rules in parallel for minimal latency (< 2.5s even for multi-rule updates)
  const settled = await Promise.allSettled(
    uncachedRules.map((rule) =>
      compileSingleRuleWithLLM(rule, systemPrompt, provider, hasGemini, hasOpenAI, deadline)
    )
  );

  const byId = new Map();
  for (let i = 0; i < uncachedRules.length; i++) {
    const res = settled[i];
    if (res.status === 'fulfilled' && res.value) {
      byId.set(uncachedRules[i].id, res.value);
    } else if (res.status === 'rejected') {
      console.warn(`[RuleCompiler] LLM failed for ${uncachedRules[i].id}:`, res.reason?.message || res.reason);
    }
  }
  return byId;
}

/**
 * Deterministic fallback parser for standard Night Watch rule texts
 * (handles Night 0 and common §1.7 patterns when no LLM API key is configured).
 */
function parseOutcomeDeterministic(text) {
  const lower = text.toLowerCase();
  let decision = null;
  if (/\bdecline\s+it\b/.test(lower)) decision = 'DECLINE';
  else if (/\bhold\s+it\b/.test(lower)) decision = 'HOLD';
  else if (/\bapprove\s+it\b/.test(lower)) decision = 'APPROVE';

  let reason = 'NONE';
  if (lower.includes('account takeover')) reason = 'ACCOUNT_TAKEOVER';
  else if (lower.includes('mule activity')) reason = 'MULE_ACTIVITY';
  else if (lower.includes('social engineering scam')) reason = 'SOCIAL_ENGINEERING_SCAM';
  else if (lower.includes('card testing')) reason = 'CARD_TESTING';
  else if (lower.includes('dormant reactivation')) reason = 'DORMANT_REACTIVATION';
  else if (lower.includes('no fraud reason')) reason = 'NONE';

  const freeze = decision === 'DECLINE' && lower.includes('freeze the account');

  let stop = null;
  if (lower.includes("don't check any further rules") || lower.includes('do not check any further rules')) {
    stop = true;
  } else if (lower.includes('keep checking the rest')) {
    stop = false;
  }

  if (!decision || stop === null) return null;
  return { then: { decision, reason, freeze }, stop };
}

function parseSingleLeafDeterministic(clause) {
  const c = clause.trim();
  const lower = c.toLowerCase();

  // SIM swap minutes
  let m = lower.match(/sim (?:was swapped|swap was)\s+(-?\d+)\s+minutes?(?:\s+ago)?\s+(or less|or more)/);
  if (m) {
    return { fact: 'f.mins_since_sim_swap', op: m[2] === 'or less' ? 'lte' : 'gte', value: Number(m[1]) };
  }

  // Transfer to new payee
  if (lower.includes('transfer to a payee') && lower.includes('never paid')) {
    return { fact: 'counterparty.is_new', op: 'eq', value: true };
  }

  // Failed logins in N minutes
  m = lower.match(/failed to log in\s+(-?\d+)\s+or more times in the\s+(\d+)\s+minutes before this event/);
  if (m) {
    return { fact: `f.failed_logins_${m[2]}m`, op: 'gte', value: Number(m[1]) };
  }

  // Outgoing payments count in N minutes
  m = lower.match(/(?:sent|made)\s+(?:at least\s+)?(-?\d+)(?:\s+or more)?\s+outgoing payments?[\s\S]*?in the\s+(\d+)\s+minutes before this one/);
  if (m) {
    const n = m[2];
    const fact = n === '60' ? 'f.out_cnt_60m' : `f.out_count_${n}m`;
    return { fact, op: 'gte', value: Number(m[1]) };
  }

  // Amount threshold
  m = lower.match(/amount is\s+(?:at least\s+)?(-?\d+)\s*(?:taka)?(?:\s+(or more|or less))?/);
  if (m) {
    const op = m[2] === 'or less' ? 'lte' : 'gte';
    return { fact: 'event.amount', op, value: Number(m[1]) };
  }
  m = lower.match(/amount is\s+more than\s+(-?\d+)/);
  if (m) return { fact: 'event.amount', op: 'gt', value: Number(m[1]) };
  m = lower.match(/amount is\s+less than\s+(-?\d+)/);
  if (m) return { fact: 'event.amount', op: 'lt', value: Number(m[1]) };

  return null;
}

function compileRuleDeterministic(rule) {
  const outcome = parseOutcomeDeterministic(rule.text);
  if (!outcome) return null;

  const text = rule.text;
  const leaves = [];

  // Check for "either X or Y" nested group
  let remaining = text;
  let anyNode = null;
  const eitherMatch = remaining.match(/either\s+(.+?)\s+or\s+(.+?)(?:,\s*then|\.\s*Once|$)/i);
  if (eitherMatch) {
    const left = parseSingleLeafDeterministic(eitherMatch[1]);
    const right = parseSingleLeafDeterministic(eitherMatch[2]);
    if (left && right) {
      anyNode = { any: [left, right] };
      remaining = remaining.replace(eitherMatch[0], '');
    }
  }

  // Extract remaining leaves by splitting on ", and " / " and " / ", "
  const parts = remaining.split(/,\s*and\s+|\s+and\s+|,\s*|:\s*/i);
  for (const part of parts) {
    const leaf = parseSingleLeafDeterministic(part);
    if (leaf) leaves.push(leaf);
  }
  if (anyNode) leaves.push(anyNode);

  if (leaves.length === 0) return null;
  const when = leaves.length === 1 ? leaves[0] : { all: leaves };

  const compiled = {
    id: rule.id,
    when,
    then: outcome.then,
    stop: outcome.stop,
  };
  return validateCompiledRule(compiled) ? null : compiled;
}

export async function compileRuleset(rawRuleset) {
  const enabledRules = (rawRuleset.rules || [])
    .filter((r) => r.enabled === true)
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  const compiledById = new Map();
  const uncached = [];

  for (const rule of enabledRules) {
    const cached = globalRuleTextCache.get(rule.text);
    if (cached) {
      compiledById.set(rule.id, {
        id: rule.id,
        when: cached.when,
        then: { ...cached.then },
        stop: cached.stop,
      });
    } else {
      uncached.push(rule);
    }
  }

  if (uncached.length > 0) {
    let llmResult = null;
    try {
      llmResult = await compileWithLLM(uncached);
    } catch (err) {
      console.warn('[RuleCompiler] LLM compile failed, trying deterministic fallback:', err.message);
      llmResult = null;
    }

    for (const rule of uncached) {
      let compiled = llmResult?.get(rule.id) || null;
      if (!compiled) {
        compiled = compileRuleDeterministic(rule);
      }
      if (!compiled) {
        return { ok: false, error: 'COMPILATION_FAILED' };
      }
      // Ensure freeze defaults to false
      if (compiled.then.freeze === undefined) {
        compiled.then.freeze = false;
      }
      globalRuleTextCache.set(rule.text, {
        when: compiled.when,
        then: { ...compiled.then },
        stop: compiled.stop,
      });
      compiledById.set(rule.id, compiled);
    }
  }

  const compiledRules = enabledRules.map((r) => compiledById.get(r.id));
  const requiredFactsSet = new Set();
  for (const cr of compiledRules) {
    collectFactsFromCondition(cr.when, requiredFactsSet);
  }

  return {
    ok: true,
    ruleset: {
      version: rawRuleset.version,
      default: rawRuleset.default,
      compiledRules,
      requiredFacts: [...requiredFactsSet],
    },
  };
}

