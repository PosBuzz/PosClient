'use strict';
// Splits the integration suites into CI shards by how long each takes, not by how many there are.
//
// Jest's own `--shard=i/n` cuts the alphabetical list into equal-sized pieces, so the heavy payments, store and sales suites
// landed in shard 1, which took about twice as long as the others (672 s against 259 s and 287 s of suite time). This sequencer
// keeps the same flag (`--shard=i/n`) and the same guarantee (every suite runs in exactly one shard) and only changes which
// shard gets which suite: longest first, each into the shard with the least work so far. The times come from
// test/ci/integration-durations.json; a suite it does not list counts as UNKNOWN_SECONDS.
const { readFileSync } = require('node:fs');
const { relative, resolve, sep } = require('node:path');
const Sequencer = require('@jest/test-sequencer').default;

const DURATIONS_FILE = resolve(__dirname, 'integration-durations.json');
const UNKNOWN_SECONDS = 4;

function loadDurations(file = DURATIONS_FILE) {
  return JSON.parse(readFileSync(file, 'utf8')).files ?? {};
}

/**
 * The shards as lists of file keys. Longest suite first (ties by name), each into the lightest shard (ties: the lowest number),
 * so the result depends only on the names and the times, never on the order the suites arrive in.
 */
function partition(keys, shardCount, durations, unknown = UNKNOWN_SECONDS) {
  const weight = (key) => durations[key] ?? unknown;
  const bins = Array.from({ length: shardCount }, () => ({
    load: 0,
    keys: [],
  }));
  const ordered = [...keys].sort(
    (a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const key of ordered) {
    let lightest = bins[0];
    for (const bin of bins) if (bin.load < lightest.load) lightest = bin;
    lightest.keys.push(key);
    lightest.load += weight(key);
  }
  return bins;
}

class DurationSequencer extends Sequencer {
  shard(tests, { shardIndex, shardCount }) {
    if (tests.length === 0) return [];
    const root = tests[0].context.config.rootDir;
    const keyOf = (test) => relative(root, test.path).split(sep).join('/');
    const bins = partition(tests.map(keyOf), shardCount, loadDurations());
    const mine = new Set(bins[shardIndex - 1].keys);
    return tests.filter((test) => mine.has(keyOf(test)));
  }
}

module.exports = DurationSequencer;
module.exports.partition = partition;
module.exports.loadDurations = loadDurations;
module.exports.UNKNOWN_SECONDS = UNKNOWN_SECONDS;
