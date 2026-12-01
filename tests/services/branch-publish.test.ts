import { describe, expect, test } from 'bun:test';
import { join } from 'path';
import { compileErrors, publishBranchApps } from '../../src/services/branch-publish.ts';
import type { ContiniaCli, DeployAppOptions, DeployAppResult } from '../../src/services/continia-cli.ts';
import type { ProductProfile } from '../../src/products/profile.ts';
import type { ProductApp } from '../../src/utils/product-repo.ts';

const mk = (dir: string, dependencies: string[] = [], dependencyIds: Record<string, string> = {}): ProductApp => ({
  dir,
  name: dir,
  dependencies,
  dependencyIds,
});

const graph = [
  mk('banking-demo', ['banking-w1']),
  mk('banking-w1', ['import', 'export']),
  mk('base-application'),
  mk('base-application-test', ['base-application']),
  mk('export', ['base-application']),
  mk('import', ['base-application']),
];
const core = ['base-application', 'import', 'export', 'banking-w1'];
const REPO = join('C:', 'repo');

type Rows = DeployAppResult[] | DeployAppResult[][];

function setup(rows: Record<string, Rows> = {}, productOver: Partial<ProductProfile> = {}, preview: Record<string, string[]> = {}) {
  const calls: string[] = [];
  const opts: Record<string, DeployAppOptions[]> = {};
  const cli = {
    previewDependencies: async (_e: string, dir: string) => preview[dir] ?? [],
    installAppById: async (_e: string, id: string) => {
      calls.push(`app:${id}`);
      return { installed: true, alreadyPresent: false };
    },
    installDependencies: async (_e: string, dir: string) => void calls.push(`deps:${dir}`),
    downloadSymbols: async (_e: string, dir: string) => void calls.push(`sym:${dir}`),
    deployApp: async (_e: string, abs: string, o: DeployAppOptions) => {
      const dir = abs.slice(REPO.length + 1).replaceAll('\\', '/');
      calls.push(`deploy:${dir}`);
      (opts[dir] ??= []).push(o);
      const r = rows[dir];
      if (r && Array.isArray(r[0])) {
        const n = calls.filter((c) => c === `deploy:${dir}`).length;
        return (r as DeployAppResult[][])[Math.min(n, r.length) - 1]!;
      }
      return (r as DeployAppResult[] | undefined) ?? [{ app: dir, compiled: true, published: true }];
    },
  } as unknown as ContiniaCli;
  const product = {
    localizationAppPattern: 'banking-{cc}',
    fallbackLocalization: 'w1',
    testAppSubPaths: ['base-application-test'],
    rulesetSubPath: 'rules/.cli-ruleset.json',
    rulesetOverrides: { 'banking-demo': 'rules/Compiler.ruleset.json' },
    ...productOver,
  } as unknown as ProductProfile;
  const logs: string[] = [];
  const slept: number[] = [];
  const deps = { cli, log: (m: string) => void logs.push(m), sleep: async (ms: number) => void slept.push(ms) };
  const run = (changed: string[] = [], over: Record<string, unknown> = {}, apps = graph, now?: () => number) =>
    publishBranchApps(now ? { ...deps, now } : deps, {
      envId: 'e',
      repoPath: REPO,
      product,
      apps,
      localization: 'base',
      changedFiles: changed,
      timeoutMs: 600_000,
      ...over,
    });
  return { calls, opts, logs, slept, run, deps };
}

describe('publishBranchApps', () => {
  test('per app in order: dependencies, symbols, deploy', async () => {
    const s = setup();
    expect(await s.run()).toEqual({ ok: true, apps: core });
    expect(s.calls).toEqual(core.flatMap((d) => [`deps:${d}`, `sym:${d}`, `deploy:${d}`]));
  });

  test('ruleset override for banking-demo, rulesetSubPath for the rest, cwd is the repo', async () => {
    const s = setup();
    await s.run(['banking-demo/x.al']);
    expect(s.opts['banking-demo']![0]!.ruleset).toBe(join(REPO, 'rules/Compiler.ruleset.json'));
    expect(s.opts['import']![0]!.ruleset).toBe(join(REPO, 'rules/.cli-ruleset.json'));
    expect(s.opts['import']![0]!.cwd).toBe(REPO);
  });

  test('no ruleset when neither override nor rulesetSubPath applies', async () => {
    const s = setup({}, { rulesetSubPath: undefined });
    await s.run();
    expect(s.opts['import']![0]!.ruleset).toBeUndefined();
  });

  test('passes unpublishDependents on', async () => {
    const s = setup();
    await s.run([], { unpublishDependents: true });
    expect(s.opts['import']![0]!.unpublishDependents).toBe(true);
  });

  test('repo-built dependency is skipped, the rest installed by id', async () => {
    const apps = graph.map((a) => (a.dir === 'export' ? mk('export', ['base-application', 'Core', 'NoId'], { Core: 'CORE-GUID' }) : a));
    const s = setup({}, {}, { export: ['base-application', 'Core', 'NoId'] });
    await s.run([], {}, apps);
    expect(s.calls).toContain('app:CORE-GUID');
    expect(s.calls).not.toContain('deps:export');
    expect(s.calls).toContain('deps:import');
    expect(s.logs.some((l) => l.includes('NoId') && l.includes('export'))).toBe(true);
  });

  test('a compile failure on import stops before export', async () => {
    const out = [
      'Microsoft (R) AL Compiler',
      'A.al(1,2): warning AL0432: old',
      'X.al(61,9): error AA0210: first',
      'Y.al(70,21): error AA0210: second',
      'Z.al(3,4): error AL0118: third',
    ].join('\n');
    const s = setup({ import: [{ app: 'import', compiled: false, published: false, code: 'compile-failed', error: out }] });
    expect(await s.run()).toEqual({
      ok: false,
      app: 'import',
      reason: 'compile-failed: 3 error(s): X.al(61,9): error AA0210: first; Y.al(70,21): error AA0210: second (+1 more)',
    });
    expect(s.calls).not.toContain('deploy:export');
  });

  test('another failure reports code and error', async () => {
    const s = setup({ 'base-application': [{ app: 'b', compiled: true, published: false, code: 'publish-failed', error: 'nope' }] });
    expect(await s.run()).toEqual({ ok: false, reason: 'publish-failed: nope', app: 'base-application' });
  });

  test('sibling race is retried after 30 s and 60 s, then accepted', async () => {
    const sib: DeployAppResult = { app: 'base-application', compiled: false, published: false, code: 'unpublished-sibling', error: 'base-application is not published' };
    const ok: DeployAppResult = { app: 'import', compiled: true, published: true };
    const s = setup({
      'base-application': [{ app: 'base-application', compiled: true, published: true }],
      import: [[{ ...sib, app: 'import' }], [{ ...sib, app: 'import' }], [ok]],
    });
    expect(await s.run()).toEqual({ ok: true, apps: core });
    expect(s.slept).toEqual([30_000, 60_000]);
    expect(s.calls.filter((c) => c === 'deploy:import')).toHaveLength(3);
  });

  test('a sibling-race redeploy gets the time that is left then, not the time left at the first try', async () => {
    const sib: DeployAppResult = { app: 'import', compiled: false, published: false, code: 'unpublished-sibling', error: 'base-application is not published' };
    const s = setup({
      'base-application': [{ app: 'base-application', compiled: true, published: true }],
      import: [[sib], [sib], [{ app: 'import', compiled: true, published: true }]],
    });
    const now = () => s.slept.reduce((a, b) => a + b, 0);
    expect(await s.run([], { timeoutMs: 600_000 }, graph, now)).toEqual({ ok: true, apps: core });
    expect(s.opts['import']!.map((o) => o.timeoutMs)).toEqual([600_000, 570_000, 510_000]);
  });

  test('a sibling-race redeploy does not start once the budget is spent', async () => {
    const sib: DeployAppResult = { app: 'import', compiled: false, published: false, code: 'unpublished-sibling', error: 'base-application is not published' };
    const s = setup({
      'base-application': [{ app: 'base-application', compiled: true, published: true }],
      import: [[sib], [sib], [sib]],
    });
    const now = () => s.slept.reduce((a, b) => a + b, 0);
    expect(await s.run([], { timeoutMs: 80_000 }, graph, now)).toEqual({ ok: false, reason: 'timed out after 1 min', app: 'import' });
    expect(s.calls.filter((c) => c === 'deploy:import')).toHaveLength(2);
  });

  test('an elapsed budget ends the run before the first app', async () => {
    const s = setup();
    let n = 0;
    const r = await s.run([], { timeoutMs: 120_000 }, graph, () => (n++ === 0 ? 0 : 3 * 60_000));
    expect(r).toEqual({ ok: false, reason: 'timed out after 2 min', app: 'base-application' });
    expect(s.calls).toEqual([]);
  });

  test('deploy gets the time that is left', async () => {
    const s = setup();
    let n = 0;
    await s.run([], { timeoutMs: 600_000 }, graph, () => (n++ === 0 ? 0 : 10_000));
    expect(s.opts['base-application']![0]!.timeoutMs).toBe(590_000);
  });

  test('an empty deploy set fails', async () => {
    const s = setup();
    expect(await s.run([], {}, [])).toEqual({ ok: false, reason: 'no deployable apps' });
  });

  test('a thrown CLI error becomes a failure', async () => {
    const s = setup();
    s.deps.cli.downloadSymbols = async () => {
      throw new Error('cli exploded');
    };
    expect(await s.run()).toEqual({ ok: false, reason: 'cli exploded' });
  });
});

describe('compileErrors', () => {
  test('output without an error line comes back unchanged', () => {
    expect(compileErrors('boom')).toBe('boom');
  });
});
