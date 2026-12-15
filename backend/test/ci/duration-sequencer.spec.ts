import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const DurationSequencer = require('./duration-sequencer') as {
  new (...args: unknown[]): {
    shard(
      tests: unknown[],
      options: { shardIndex: number; shardCount: number },
    ): Array<{ path: string }>;
  };
  partition(
    keys: string[],
    shardCount: number,
    durations: Record<string, number>,
    unknown?: number,
  ): Array<{ load: number; keys: string[] }>;
  loadDurations(): Record<string, number>;
  UNKNOWN_SECONDS: number;
};

const backend = resolve(__dirname, '../..');
const suites = (
  readdirSync(resolve(backend, 'test/integration'), {
    recursive: true,
  }) as string[]
)
  .filter((name) => name.endsWith('.int-spec.ts'))
  .map((name) => `test/integration/${name.split('\\').join('/')}`)
  .sort();

describe('CI shards for the integration suites', () => {
  const durations = DurationSequencer.loadDurations();

  it('[BE-SHARD-001] every integration suite runs in exactly one of the three shards', () => {
    expect(suites.length).toBeGreaterThan(50);
    const bins = DurationSequencer.partition(suites, 3, durations);
    const all = bins.flatMap((bin) => bin.keys).sort();
    expect(all).toEqual(suites);
    expect(new Set(all).size).toBe(all.length);
  });

  it('[BE-SHARD-002] the shards take about the same time, and the heaviest suite does not share a shard with the next heaviest when it can be avoided', () => {
    const bins = DurationSequencer.partition(suites, 3, durations);
    const mean = bins.reduce((sum, bin) => sum + bin.load, 0) / bins.length;
    expect(Math.max(...bins.map((bin) => bin.load)) / mean).toBeLessThan(1.1);
    const weight = (key: string) =>
      durations[key] ?? DurationSequencer.UNKNOWN_SECONDS;
    const [first, second] = [...suites].sort((a, b) => weight(b) - weight(a));
    const shardOf = (key: string) =>
      bins.findIndex((bin) => bin.keys.includes(key));
    expect(shardOf(first)).not.toBe(shardOf(second));
  });

  it('[BE-SHARD-003] the split depends on the names and times only, not on the order the suites arrive in', () => {
    const forward = DurationSequencer.partition(suites, 3, durations);
    const backward = DurationSequencer.partition(
      [...suites].reverse(),
      3,
      durations,
    );
    expect(backward.map((bin) => [...bin.keys].sort())).toEqual(
      forward.map((bin) => [...bin.keys].sort()),
    );
  });

  it('[BE-SHARD-004] a suite with no recorded time counts as the default, still runs once, and long suites are spread out', () => {
    const synthetic = {
      'a.int-spec.ts': 100,
      'b.int-spec.ts': 100,
      'c.int-spec.ts': 100,
    };
    const keys = [
      ...Object.keys(synthetic),
      'new-suite.int-spec.ts',
      'x.int-spec.ts',
    ];
    const bins = DurationSequencer.partition(keys, 3, synthetic);
    // The three long suites are alone at the top of their shards; the two unknown ones follow
    expect(bins.map((bin) => bin.keys[0]).sort()).toEqual([
      'a.int-spec.ts',
      'b.int-spec.ts',
      'c.int-spec.ts',
    ]);
    expect(bins.flatMap((bin) => bin.keys).sort()).toEqual([...keys].sort());
    const unknown = bins.find((bin) =>
      bin.keys.includes('new-suite.int-spec.ts'),
    );
    expect(unknown?.load).toBe(100 + DurationSequencer.UNKNOWN_SECONDS);
  });

  it('[BE-SHARD-005] the Jest sequencer gives each shard its own suites and together they are all of them', () => {
    const tests = suites.map((key) => ({
      path: resolve(backend, key),
      context: { config: { rootDir: backend } },
    }));
    const sequencer = new DurationSequencer({});
    const picked = [1, 2, 3].map((shardIndex) =>
      sequencer.shard(tests, { shardIndex, shardCount: 3 }).map((t) => t.path),
    );
    expect(picked.flat().sort()).toEqual(tests.map((t) => t.path).sort());
    for (const list of picked) expect(list.length).toBeGreaterThan(20);
    expect(sequencer.shard([], { shardIndex: 1, shardCount: 3 })).toEqual([]);
  });
});
