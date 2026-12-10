import 'dotenv/config';
import { compileRuleset } from '../src/compiler/ruleCompiler.js';

console.log('LLM_PROVIDER:', process.env.LLM_PROVIDER || '(default: gemini)');
console.log('GEMINI_MODEL:', process.env.GEMINI_MODEL || '(default: gemini-2.5-flash)');
console.log('GEMINI_API_KEY set:', Boolean(process.env.GEMINI_API_KEY));
console.log('OPENAI_API_KEY set:', Boolean(process.env.OPENAI_API_KEY));

const start = performance.now();
const res = await compileRuleset({
  version: 'R-PROBE',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [
    {
      id: 'R-CARD-PROBE',
      priority: 10,
      enabled: true,
      text: 'If the merchant\'s country is none of these: "BD", and the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is 1 or more, then decline it as card testing, and don\'t check any further rules.',
    },
  ],
});
const ms = (performance.now() - start).toFixed(1);
console.log(`Elapsed: ${ms}ms`);
console.log(JSON.stringify(res, null, 2));

