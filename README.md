# focus-trace

A small Node.js CLI that sends an explicit sequence of keyboard presses to a page in real Chromium and checks the focused element after each press. It catches regressions such as a dialog returning focus to the wrong control.

Each failure names the step, key, expected CSS selector, and actual focused element. The process exits nonzero, so the same journey can run in CI. JavaScript source, one runtime dependency (Playwright), no build step.

## Quickstart

Requires Node.js 22 or newer. From a checkout of this repository:

```sh
npm ci
npx playwright install chromium
npm test
npm run demo
```

The last command serves the local fixture at `http://127.0.0.1:4173` and stays running. In another terminal, from the same checkout:

```sh
node bin/focus-trace.js --scenario examples/dialog.json
```

On Linux, install browser system dependencies if needed with `npx playwright install --with-deps chromium`. If a compatible Chromium is already installed, pass `--browser-path /path/to/chromium`. Playwright's bundled version is the default; custom versions can behave differently.

The fixture journey uses only the keyboard:

1. Tab to the Actions trigger.
2. Enter opens its menu and focuses Edit note.
3. Enter opens a native modal dialog and focuses its input.
4. Tab moves to Close; Shift+Tab returns to the input.
5. Escape closes the dialog and restores focus to Actions.
6. Tab continues to the next control.

## See the regression

The same fixture includes two deliberate bugs. Keep the demo server running:

```sh
# Correct focus restoration: exit 0
node bin/focus-trace.js --scenario examples/dialog.json

# Focus is lost to the document body: exit 1
node bin/focus-trace.js --scenario examples/dialog.json --url 'http://127.0.0.1:4173/?variant=lost-focus'

# Focus goes to Continue instead of Actions: exit 1
node bin/focus-trace.js --scenario examples/dialog.json --url 'http://127.0.0.1:4173/?variant=wrong-target'
```

Actual output from the correct journey:

```text
Menu → dialog → restored focus
PASS step 1 key "Tab" expected "#menu-trigger" actual button#menu-trigger
PASS step 2 key "Enter" expected "#open-dialog" actual button#open-dialog
PASS step 3 key "Enter" expected "#note" actual input#note
PASS step 4 key "Tab" expected "#close-dialog" actual button#close-dialog
PASS step 5 key "Shift+Tab" expected "#note" actual input#note
PASS step 6 key "Escape" expected "#menu-trigger" actual button#menu-trigger
PASS step 7 key "Tab" expected "#after" actual button#after
PASS 7/7 steps
```

The `lost-focus` variant passes steps 1–5 and ends with:

```text
FAIL step 6 key "Escape" expected "#menu-trigger" actual body
  selector matches: 1 (expected exactly 1)
FAIL at step 6; 5/7 steps passed
```

The `wrong-target` variant fails at the same step with `actual button#after`. The correct implementation in [fixtures/fixture.js](fixtures/fixture.js) explicitly restores the menu trigger after closing the dialog; the broken variants blur focus or focus the next control. The CLI checks that transition and the following Tab without moving focus itself.

## Write a journey

Create a JSON file:

```json
{
  "name": "Open and close settings",
  "url": "http://127.0.0.1:3000/",
  "timeoutMs": 1000,
  "navigationTimeoutMs": 15000,
  "steps": [
    { "key": "Tab", "expect": "#settings-trigger" },
    { "key": "Enter", "expect": "#settings-name", "timeoutMs": 2000 },
    { "key": "Escape", "expect": "#settings-trigger" }
  ]
}
```

Run it with `node bin/focus-trace.js --scenario journey.json`. Use `npm run trace -- --scenario journey.json` as an equivalent command.

- `steps` is a nonempty, ordered array. Every step requires `key` and `expect`.
- `key` uses [Playwright keyboard syntax](https://playwright.dev/docs/api/class-keyboard#keyboard-press), such as `Tab`, `Shift+Tab`, `Enter`, `Escape`, or `ArrowDown`. The CLI calls `page.keyboard.press()` once per step.
- `expect` is a CSS selector evaluated with `document.querySelectorAll()`. It must match exactly one element, which must equal `document.activeElement`. Missing and ambiguous selectors fail.
- Checks poll after the key press until focus matches or the timeout expires. They stop at the first failure. A match is a checkpoint, not a guarantee that focus remains stable afterward.
- The default focus timeout is 1000 ms. `--timeout` overrides the scenario default; a step's `timeoutMs` takes precedence. All configurable timeouts are integers from 1 to 60000 ms.
- `url` must be absolute and use `http:`, `https:`, or `file:`. It can be omitted when passing `--url`. URL credentials are unsupported.
- Each run creates a fresh browser context at 1280 × 720. Navigation waits for `load` with a 15000 ms default timeout. HTTP error responses are setup failures. The page must be ready for the first key when its load event completes.
- Unknown JSON fields and invalid selectors are configuration errors. Actual focus descriptions contain the tag and optional ID; form values and page text are omitted.

## CLI reference

```text
focus-trace --scenario <journey.json> [options]

--url <url>          Override the journey URL
--timeout <ms>       Default focus timeout, 1–60000
--browser-path <p>  Use an existing Chromium executable
--headed            Show Chromium; requires a display
--json              Emit one JSON report to stdout
--junit             Emit one JUnit XML report to stdout
--help              Show usage
--version           Show the version
```

| Exit code | Meaning |
| --- | --- |
| 0 | Every declared focus checkpoint passed |
| 1 | A focus checkpoint or keyboard action failed |
| 2 | Invalid arguments, configuration, navigation, or browser setup |

`--json` reports `status`, `totalSteps`, `completedSteps`, and a `steps` array. Every executed step includes its number, key, expected selector, actual focus, selector match count, and status. A failed keyboard action also includes `error`. A setup error reports `{ "status": "error", "error": "..." }`. Help and version remain plain text.

## Show focus failures in CI

With the demo server running, redirect `--junit` to an XML file. Run the CLI directly so npm's script banner stays out of the report.

```sh
node bin/focus-trace.js --scenario examples/dialog.json --junit > focus.xml
```

Add `--url 'http://127.0.0.1:4173/?variant=lost-focus'` before the redirect to see a regression. The process exits 1 and the report contains five passes, one failure and one skipped test. The failure message reads `Step 6 (Escape) expected #menu-trigger, actual body`. The next Tab is marked skipped because execution stopped at Escape.

Each journey produces one JUnit suite. Each step gets a numbered test case so repeated keys stay distinct. Give journeys distinct names when collecting several reports. A configuration, browser startup or navigation error produces a single `Setup` error and exits 2. Choose one output format per run. Combining `--json` and `--junit` produces a JUnit setup error. Help and version always use plain text.

For example, this GitLab CI job runs the included fixture and collects the report even when a focus check fails. Replace the server and journey with your own when testing an application.

```yaml
keyboard-focus:
  image: node:22-bookworm
  script:
    - npm ci
    - npx playwright install --with-deps chromium
    - |
      node fixtures/server.js &
      server_pid=$!
      trap 'kill "$server_pid"' EXIT
      curl --fail --retry 10 --retry-connrefused --retry-delay 1 -o /dev/null http://127.0.0.1:4173/
      node bin/focus-trace.js --scenario examples/dialog.json --junit > focus.xml
  artifacts:
    when: always
    reports:
      junit: focus.xml
```

## Tests and CI

```sh
npm ci
npx playwright install chromium
npm test
```

The Node test runner starts an isolated loopback fixture on an available port and spawns the actual CLI as a subprocess. Tests assert the seven-step success path, both broken variants and their exit codes, fail-fast behavior, asynchronous focus restoration, per-step timeouts, JSON reports, missing or ambiguous targets, invalid keys/selectors/configuration, and navigation errors. No external website is automated.

To run the suite with an existing browser, use `FOCUS_TRACE_TEST_BROWSER_PATH=/path/to/chromium npm test`. This test-only variable forwards `--browser-path` to CLI subprocesses.

[The CI workflow](.github/workflows/ci.yml) runs the same suite on Ubuntu with Node.js 22 and Playwright's Chromium. It needs no project secrets and has read-only repository permissions. The package is marked private to prevent accidental npm publication.

## Scope

A passing journey validates the declared keyboard focus checkpoints in Chromium. It does **not** certify accessibility or WCAG compliance. It does not assess screen reader output, accessible names, focus visibility/occlusion, every possible keyboard path, or behavior in Firefox and Safari.

Selectors are limited to the main document's light DOM. Iframes, shadow-root internals, popups, authentication setup, and arbitrary JavaScript actions are outside this version's scope. No browser trace, screenshot, or video files are recorded. Page behavior between checkpoints still needs appropriate testing and human review.

## License

[MIT](LICENSE).
