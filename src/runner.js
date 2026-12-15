import { chromium, errors } from 'playwright';

// Runs in the page. Keep descriptions compact and omit form values and text.
function focusState(selector) {
  const active = document.activeElement;
  const matches = document.querySelectorAll(selector);
  const actual = active
    ? `${active.localName}${active.id ? `#${active.id}` : ''}`
    : '(none)';
  return { actual, matches: matches.length, focused: matches.length === 1 && matches[0] === active };
}

export async function runScenario(scenario, { headed = false, browserPath } = {}) {
  const browser = await chromium.launch({ headless: !headed, executablePath: browserPath });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const response = await page.goto(scenario.url, {
      waitUntil: 'load', timeout: scenario.navigationTimeoutMs,
    });
    if (response && !response.ok()) throw new Error(`Navigation returned HTTP ${response.status()}`);

    // Validate syntax up front, including selectors for controls created later.
    const invalid = await page.evaluate(steps => {
      for (let index = 0; index < steps.length; index++) {
        try { document.querySelectorAll(steps[index].expect); }
        catch { return index + 1; }
      }
      return null;
    }, scenario.steps);
    if (invalid !== null) throw new Error(`Invalid CSS selector at step ${invalid}`);

    const report = {
      status: 'passed', name: scenario.name, totalSteps: scenario.steps.length,
      completedSteps: 0, steps: [],
    };
    for (const [index, step] of scenario.steps.entries()) {
      const result = { number: index + 1, key: step.key, expected: step.expect };
      let actionError;
      let reached = false;
      try {
        // Do not focus a locator here: it would hide broken focus transitions.
        await page.keyboard.press(step.key);
        const handle = await page.waitForFunction(selector => {
          const matches = document.querySelectorAll(selector);
          return matches.length === 1 && matches[0] === document.activeElement;
        }, step.expect, { timeout: step.timeoutMs ?? scenario.timeoutMs, polling: 25 });
        await handle.dispose();
        reached = true;
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) actionError = error.message;
      }
      let state;
      try { state = await page.evaluate(focusState, step.expect); }
      catch (error) {
        state = { actual: '(unavailable)', matches: null, focused: false };
        actionError ??= error.message;
      }
      Object.assign(result, {
        actual: state.actual, matches: state.matches,
        status: reached && !actionError && state.focused ? 'passed' : 'failed',
      });
      if (actionError) result.error = actionError;
      report.steps.push(result);
      if (result.status === 'failed') {
        report.status = 'failed';
        return report;
      }
      report.completedSteps++;
    }
    return report;
  } finally {
    await browser.close();
  }
}
