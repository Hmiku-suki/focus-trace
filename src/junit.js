// XML 1.0 rejects control characters and unpaired UTF-16 surrogates.
function escapeXml(text) {
  return text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
    .replaceAll('\n', '&#10;').replaceAll('\r', '&#13;').replaceAll('\t', '&#9;');
}

function suite(name, cases, { failures = 0, errors = 0, skipped = 0 } = {}) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${escapeXml(name)}" tests="${cases.length}" failures="${failures}" errors="${errors}" skipped="${skipped}">`,
    ...cases,
    '</testsuite>',
  ].join('\n');
}

export function junitError(message) {
  // Keep browser launch logs and call stacks out of the test case.
  const detail = escapeXml(message.split('\n')[0]);
  return suite('focus-trace', [
    `  <testcase classname="focus-trace" name="Setup"><error message="${detail}">${detail}</error></testcase>`,
  ], { errors: 1 });
}

export function junitReport(report, steps) {
  const cases = steps.map(({ key }, index) => {
    const name = escapeXml(`Step ${index + 1} · ${key}`);
    const start = `  <testcase classname="${escapeXml(report.name)}" name="${name}"`;
    const result = report.steps[index];
    if (!result) return `${start}><skipped/></testcase>`;
    if (result.status === 'passed') return `${start}/>`;

    const message = escapeXml(`Step ${result.number} (${key}) expected ${result.expected}, actual ${result.actual}`);
    const details = [message, `Selector matches: ${result.matches ?? 'unavailable'} (expected 1)`];
    if (result.error) details.push(escapeXml(result.error));
    return `${start}><failure message="${message}">${details.join('\n')}</failure></testcase>`;
  });
  return suite(report.name, cases, {
    failures: report.status === 'failed' ? 1 : 0,
    skipped: steps.length - report.steps.length,
  });
}
