import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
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
  // The fixture delays restoration by 75 ms. Give every key enough time on busy CI runners.
  const scenario = { ...journey, timeoutMs: 50, steps: journey.steps.map(step => ({ ...step, timeoutMs: 1000 })) };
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

// Parse the CLI's XML with Chromium, including XML escaping and document structure.
async function parseJUnit(stdout) {
  const browser = await chromium.launch({ executablePath: process.env.FOCUS_TRACE_TEST_BROWSER_PATH });
  try {
    const page = await browser.newPage();
    return await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const suite = doc.documentElement;
      if (suite.localName !== 'testsuite' || doc.querySelector('parsererror')) {
        throw new Error('Invalid JUnit XML: ' + xml);
      }
      const cases = Array.from(suite.children, item => ({
        name: item.getAttribute('name'),
        status: item.firstElementChild?.localName ?? 'passed',
        message: item.firstElementChild?.getAttribute('message'),
        details: item.textContent,
      }));
      return {
        name: suite.getAttribute('name'),
        counts: ['tests', 'failures', 'errors', 'skipped'].map(key => suite.getAttribute(key)),
        cases,
      };
    }, stdout);
  } finally {
    await browser.close();
  }
}

test('JUnit includes one passing test per checkpoint and safely encodes names', async () => {
  const name = 'Menu & <dialog> "focus" \u0001 🚀';
  const result = await runJourney('', ['--junit'], { ...journey, name });
  assertExit(result, 0);
  const suite = await parseJUnit(result.stdout);
  assert.equal(suite.name, 'Menu & <dialog> "focus" \uFFFD 🚀');
  assert.deepEqual(suite.counts, ['7', '0', '0', '0']);
  assert.deepEqual(suite.cases.map(item => item.status), Array(7).fill('passed'));
  assert.equal(new Set(suite.cases.map(item => item.name)).size, 7);
});

test('JUnit reports the first failed key and marks unexecuted steps skipped', async () => {
  const result = await runJourney('variant=lost-focus', ['--junit', '--timeout', '250']);
  assertExit(result, 1);
  const suite = await parseJUnit(result.stdout);
  assert.deepEqual(suite.counts, ['7', '1', '0', '1']);
  assert.deepEqual(suite.cases.map(item => item.status), [...Array(5).fill('passed'), 'failure', 'skipped']);
  assert.match(suite.cases[5].name, /Step 6 .*Escape/);
  assert.match(suite.cases[5].message, /expected #menu-trigger, actual body/);
  assert.match(suite.cases[5].details, /Selector matches: 1/);
  assert.match(suite.cases[6].name, /Step 7 .*Tab/);
});

test('JUnit retains keyboard errors and selectors containing XML metacharacters', async () => {
  const result = await runJourney('', ['--junit'], {
    steps: [{ key: 'Bad&Key', expect: 'body > [id="a&b"]' }],
  });
  assertExit(result, 1);
  const suite = await parseJUnit(result.stdout);
  assert.deepEqual(suite.counts, ['1', '1', '0', '0']);
  assert.match(suite.cases[0].message, /Bad&Key.*body > \[id="a&b"\]/);
  assert.match(suite.cases[0].details, /Unknown key/);
});

test('JUnit distinguishes navigation errors from failed focus checks', async () => {
  const result = await invoke(['--scenario', 'examples/dialog.json', '--url', fixture.url + '/missing', '--junit']);
  assertExit(result, 2);
  const suite = await parseJUnit(result.stdout);
  assert.deepEqual(suite.counts, ['1', '0', '1', '0']);
  assert.equal(suite.cases[0].status, 'error');
  assert.match(suite.cases[0].message, /HTTP 404/);
});

test('conflicting output flags produce one JUnit setup error', async () => {
  const result = await invoke(['--json', '--junit', '--scenario', 'examples/dialog.json']);
  assertExit(result, 2);
  const suite = await parseJUnit(result.stdout);
  assert.equal(suite.cases[0].status, 'error');
  assert.match(suite.cases[0].message, /either --json or --junit/);
});
