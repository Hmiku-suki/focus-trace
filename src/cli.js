import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { validateScenario, timeout } from './config.js';
import { junitError, junitReport } from './junit.js';
import { runScenario } from './runner.js';

const help = `focus-trace — check explicit keyboard focus journeys in Chromium

Usage: focus-trace --scenario <journey.json> [options]

  --scenario <file>   JSON journey with ordered {key, expect} steps
  --url <url>         Override the journey URL (http:, https:, file:)
  --timeout <ms>      Default focus timeout, 1–60000 (default: 1000)
  --browser-path <p> Use an existing Chromium executable instead of the bundled one
  --headed           Show Chromium (requires a display)
  --json             Emit one JSON report instead of human-readable output
  --junit            Emit a JUnit XML report to stdout (exclusive with --json)
  --help             Show this help
  --version          Show the version

Exit codes: 0 passed; 1 journey failed; 2 configuration or setup error.
`;

function render(report) {
  const lines = [report.name];
  for (const step of report.steps) {
    const label = `step ${step.number} key ${JSON.stringify(step.key)}`;
    const details = `expected ${JSON.stringify(step.expected)} actual ${step.actual}`;
    lines.push(`${step.status === 'passed' ? 'PASS' : 'FAIL'} ${label} ${details}`);
    if (step.status === 'failed') {
      lines.push(`  selector matches: ${step.matches ?? 'unavailable'} (expected exactly 1)`);
      if (step.error) lines.push(`  error: ${step.error}`);
    }
  }
  lines.push(report.status === 'passed'
    ? `PASS ${report.completedSteps}/${report.totalSteps} steps`
    : `FAIL at step ${report.steps.at(-1).number}; ${report.completedSteps}/${report.totalSteps} steps passed`);
  return lines.join('\n');
}

export async function main(argv) {
  let json = argv.includes('--json');
  let junit = argv.includes('--junit');
  try {
    const { values } = parseArgs({ args: argv, options: {
      'browser-path': { type: 'string' }, scenario: { type: 'string' }, url: { type: 'string' }, timeout: { type: 'string' },
      headed: { type: 'boolean' }, json: { type: 'boolean' }, junit: { type: 'boolean' },
      help: { type: 'boolean' }, version: { type: 'boolean' },
    } });
    json = Boolean(values.json);
    junit = Boolean(values.junit);
    if (values.help) { console.log(help); return 0; }
    if (values.version) {
      const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
      console.log(pkg.version);
      return 0;
    }
    if (json && junit) throw new Error('Choose either --json or --junit');
    if (!values.scenario) throw new Error('--scenario <file> is required (see --help)');
    let timeoutMs;
    if (values.timeout !== undefined) {
      if (!/^[1-9]\d*$/.test(values.timeout)) throw new Error('--timeout must be an integer from 1 to 60000');
      timeoutMs = timeout(Number(values.timeout), '--timeout');
    }
    const input = JSON.parse(await readFile(values.scenario, 'utf8'));
    const scenario = validateScenario(input, { url: values.url, timeoutMs });
    const report = await runScenario(scenario, { headed: values.headed, browserPath: values['browser-path'] });
    if (junit) console.log(junitReport(report, scenario.steps));
    else console.log(json ? JSON.stringify(report, null, 2) : render(report));
    return report.status === 'passed' ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (junit) console.log(junitError(message));
    else if (json) console.log(JSON.stringify({ status: 'error', error: message }, null, 2));
    else console.error(`ERROR ${message}`);
    return 2;
  }
}
