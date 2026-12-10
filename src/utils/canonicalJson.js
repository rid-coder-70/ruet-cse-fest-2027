import crypto from 'node:crypto';

export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalStringify).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const k of keys) {
    if (value[k] === undefined) continue;
    parts.push(JSON.stringify(k) + ':' + canonicalStringify(value[k]));
  }
  return '{' + parts.join(',') + '}';
}

export function hashPayload(value) {
  return crypto.createHash('sha256').update(canonicalStringify(value)).digest('hex');
}

