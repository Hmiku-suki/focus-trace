import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../fixtures/server.js';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'bin/focus-trace.js');
let fixture, directory, journey;
let fileNumber = 0;

before(async () => {
  fixture = await startFixtureServer();
  directory = await mkdtemp(join(tmpdir(), 'focus-trace-test-'));
  journey = JSON.parse(await readFile(join(root, 'examples/dialog.json'), 'utf8'));
});
after(async () => {
  await new Promise(resolve => fixture.server.close(resolve));
  await rm(directory, { recursive: true, force: true });
});

async function invoke(args) {
  try {
    const browserArgs = process.env.FOCUS_TRACE_TEST_BROWSER_PATH
      ? ['--browser-path', process.env.FOCUS_TRACE_TEST_BROWSER_PATH] : [];
    const result = await exec(process.execPath, [cli, ...browserArgs, ...args], { cwd: root, timeout: 20000 });
    return { code: 0, ...result };
  } catch (error) {
    if (typeof error.code !== 'number') throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}
async function scenarioFile(value) {
  const file = join(directory, `${++fileNumber}.json`);
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}
async function runJourney(variant, extra = [], scenario = journey) {
  const file = await scenarioFile(scenario);
  return invoke(['--scenario', file, '--url', `${fixture.url}/?${variant}`, ...extra]);
}
function assertExit(result, code) {
  assert.equal(result.code, code, `${result.stdout}\n${result.stderr}`);
}

test('real CLI passes all seven keyboard steps, including focus restoration and continued Tab', async () => {
  // Use the checked-in example via the same entry point as the quickstart.
  const result = await invoke(['--scenario', 'examples/dialog.json', '--url', fixture.url]);
  assertExit(result, 0);
  assert.match(result.stdout, /PASS step 6 key "Escape" expected "#menu-trigger" actual button#menu-trigger/);
  assert.match(result.stdout, /PASS step 7 key "Tab" expected "#after" actual button#after/);
  assert.match(result.stdout, /PASS 7\/7 steps/);
  assert.doesNotMatch(result.stderr, /^ERROR /m);
});

for (const [variant, actual] of [['lost-focus', 'body'], ['wrong-target', 'button#after']]) {
  test(`real CLI catches ${variant}, prints expected/actual, and stops with exit 1`, async () => {
    const result = await runJourney(`variant=${variant}`, ['--timeout', '150']);
    assertExit(result, 1);
    assert.ok(result.stdout.includes(`FAIL step 6 key "Escape" expected "#menu-trigger" actual ${actual}`));
    assert.match(result.stdout, /FAIL at step 6; 5\/7 steps passed/);
    assert.doesNotMatch(result.stdout, /step 7/);
  });
}

test('focus checks wait for asynchronous restoration', async () => {
  const result = await runJourney('delay=true', ['--timeout', '500', '--json']);
  assertExit(result, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'passed');
  assert.equal(report.completedSteps, 7);
  assert.equal(report.steps[5].actual, 'button#menu-trigger');
});

test('per-step timeout can override the journey default', async () => {
  const scenario = { ...journey, timeoutMs: 50, steps: journey.steps.map(step => ({ ...step })) };
  scenario.steps[5].timeoutMs = 500;
  const result = await runJourney('delay=true', ['--json'], scenario);
  assertExit(result, 0);
  assert.equal(JSON.parse(result.stdout).completedSteps, 7);
});

test('JSON failure report retains the failing key, selector, actual focus and match count', async () => {
  const result = await runJourney('variant=wrong-target', ['--json', '--timeout', '100']);
  assertExit(result, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.steps.at(-1), {
    number: 6, key: 'Escape', expected: '#menu-trigger',
    actual: 'button#after', matches: 1, status: 'failed',
  });
});

for (const [selector, matches] of [['button', 4], ['#missing', 0]]) {
  test(`CSS target ${selector} fails unless exactly one element matches`, async () => {
    const result = await runJourney('', ['--json', '--timeout', '100'], {
      steps: [{ key: 'Tab', expect: selector }],
    });
    assertExit(result, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.steps[0].matches, matches);
    assert.equal(report.steps[0].actual, 'button#menu-trigger');
  });
}

test('an unsupported keyboard key is a failed step with actual focus', async () => {
  const result = await runJourney('', ['--json'], { steps: [{ key: 'NotAKey', expect: '#menu-trigger' }] });
  assertExit(result, 1);
  const step = JSON.parse(result.stdout).steps[0];
  assert.equal(step.key, 'NotAKey');
  assert.equal(step.actual, 'body');
  assert.match(step.error, /Unknown key/);
});

test('invalid CSS is a setup error identifying the step', async () => {
  const result = await runJourney('', ['--json'], { steps: [{ key: 'Tab', expect: '[' }] });
  assertExit(result, 2);
  assert.match(JSON.parse(result.stdout).error, /Invalid CSS selector at step 1/);
});

test('an HTTP error is a setup failure', async () => {
  const file = await scenarioFile(journey);
  const result = await invoke(['--scenario', file, '--url', `${fixture.url}/missing`, '--json']);
  assertExit(result, 2);
  assert.equal(JSON.parse(result.stdout).error, 'Navigation returned HTTP 404');
});

for (const [label, value, expected] of [
  ['empty steps', { url: 'http://localhost', steps: [] }, /nonempty array/],
  ['mistyped field', { url: 'http://localhost', steps: [{ key: 'Tab', exepct: '#trigger' }] }, /Unknown step 1 field: exepct/],
  ['zero timeout', { url: 'http://localhost', timeoutMs: 0, steps: [{ key: 'Tab', expect: 'button' }] }, /integer from 1 to 60000/],
  ['missing URL', { steps: [{ key: 'Tab', expect: 'button' }] }, /url/],
  ['unsupported URL', { url: 'javascript:alert(1)', steps: [{ key: 'Tab', expect: 'button' }] }, /http:/],
  ['malformed JSON', '{', /JSON/],
]) {
  test(`configuration error: ${label}`, async () => {
    const file = await scenarioFile(value);
    const result = await invoke(['--scenario', file, '--json']);
    assertExit(result, 2);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'error');
    assert.match(report.error, expected);
  });
}

test('help, version, missing arguments and invalid timeout work through the CLI', async () => {
  const help = await invoke(['--help']);
  assertExit(help, 0);
  assert.match(help.stdout, /Usage: focus-trace/);
  const version = await invoke(['--version']);
  assertExit(version, 0);
  assert.equal(version.stdout.trim(), '0.1.0');
  const missing = await invoke([]);
  assertExit(missing, 2);
  assert.match(missing.stderr, /--scenario <file> is required/);
  const unknown = await invoke(['--timeot', '1']);
  assertExit(unknown, 2);
  const file = await scenarioFile(journey);
  const badTimeout = await invoke(['--scenario', file, '--timeout', 'NaN', '--json']);
  assertExit(badTimeout, 2);
  assert.match(JSON.parse(badTimeout.stdout).error, /--timeout/);
});
