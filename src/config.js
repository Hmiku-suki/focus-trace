const configKeys = new Set(['name', 'url', 'timeoutMs', 'navigationTimeoutMs', 'steps']);
const stepKeys = new Set(['key', 'expect', 'timeoutMs']);

function object(value, label, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`Unknown ${label} field: ${key}`);
  }
}

function nonempty(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a nonempty string`);
  }
}

export function timeout(value, label = 'timeoutMs') {
  if (!Number.isInteger(value) || value < 1 || value > 60000) {
    throw new Error(`${label} must be an integer from 1 to 60000`);
  }
  return value;
}

export function validateScenario(input, overrides = {}) {
  object(input, 'scenario', configKeys);
  if (input.name !== undefined) nonempty(input.name, 'name');
  if (input.url !== undefined) nonempty(input.url, 'url');
  if (input.timeoutMs !== undefined) timeout(input.timeoutMs);
  if (input.navigationTimeoutMs !== undefined) timeout(input.navigationTimeoutMs, 'navigationTimeoutMs');
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    throw new Error('steps must be a nonempty array');
  }
  const steps = input.steps.map((step, index) => {
    const label = `step ${index + 1}`;
    object(step, label, stepKeys);
    nonempty(step.key, `${label}.key`);
    nonempty(step.expect, `${label}.expect`);
    if (step.timeoutMs !== undefined) timeout(step.timeoutMs, `${label}.timeoutMs`);
    return { ...step };
  });
  const url = overrides.url ?? input.url;
  nonempty(url, 'url (or --url)');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('url must be an absolute http:, https:, or file: URL'); }
  if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) {
    throw new Error('url must use http:, https:, or file:');
  }
  if (parsed.username || parsed.password) throw new Error('URL credentials are unsupported');
  return {
    name: input.name ?? 'Focus journey',
    url: parsed.href,
    timeoutMs: timeout(overrides.timeoutMs ?? input.timeoutMs ?? 1000),
    navigationTimeoutMs: input.navigationTimeoutMs ?? 15000,
    steps,
  };
}
