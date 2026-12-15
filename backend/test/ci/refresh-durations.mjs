// Refreshes test/ci/integration-durations.json from a Jest JSON report (`jest --json --outputFile=<file>`), so the CI shards
// stay balanced as suites change. A suite's new measurement is averaged with its old time (the same suite varies by a factor of
// two between runs, so one run must not decide), a suite with no old time takes the measurement, and suites not in the report
// keep theirs (a shard's report holds only its own suites, so run it for each shard or for the whole set). Seconds, one decimal.
//   TZ=UTC npm run test:int -- --json --outputFile=/tmp/int.json && node test/ci/refresh-durations.mjs /tmp/int.json
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backend = resolve(here, '../..');
const file = resolve(here, 'integration-durations.json');
const reports = process.argv.slice(2);
if (reports.length === 0) {
  console.error(
    'Usage: node test/ci/refresh-durations.mjs <jest-report.json> [...]',
  );
  process.exit(1);
}
const doc = JSON.parse(readFileSync(file, 'utf8'));
let updated = 0;
for (const report of reports) {
  for (const suite of JSON.parse(readFileSync(report, 'utf8')).testResults) {
    const key = relative(backend, suite.name).split('\\').join('/');
    if (!key.startsWith('test/integration/')) continue;
    const seconds = Math.max(0.1, (suite.endTime - suite.startTime) / 1000);
    const before = doc.files[key];
    doc.files[key] =
      Math.round(
        (before === undefined ? seconds : (before + seconds) / 2) * 10,
      ) / 10;
    updated += 1;
  }
}
doc.files = Object.fromEntries(
  Object.entries(doc.files).sort(([a], [b]) => (a < b ? -1 : 1)),
);
writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`${updated} suite times updated in ${relative(backend, file)}`);
