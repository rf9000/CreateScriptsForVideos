import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  branchDeploySet,
  countryAppDir,
  discoverApps,
  ownerAppOf,
  repoBuiltAppNames,
  requiredBcVersion,
  resolveDeployOrder,
  type ProductApp,
} from '../../src/utils/product-repo.ts';

let repo: string;

function app(dir: string, manifest: Record<string, unknown>) {
  mkdirSync(join(repo, dir), { recursive: true });
  writeFileSync(join(repo, dir, 'app.json'), JSON.stringify(manifest));
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'banking-'));
  app('base-application', { name: 'Continia Banking', application: '28.0.0.0', platform: '28.0.0.0' });
  app('banking-dk', { name: 'Banking DK', application: '29.0.0.0' });
  app('banking-w1', { name: 'Banking W1', application: '28.0.0.0' });
  app('base-application/nested', { name: 'Nested', application: '99.0.0.0' });
  app('.alpackages/x', { name: 'Cached', application: '99.0.0.0' });
  mkdirSync(join(repo, 'broken'));
  writeFileSync(join(repo, 'broken', 'app.json'), '{not json');
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('discoverApps', () => {
  test('finds apps, skips nested apps, caches and malformed manifests', () => {
    expect(discoverApps(repo).map((a) => a.dir)).toEqual(['banking-dk', 'banking-w1', 'base-application']);
  });

  test('reads dependency names and ids in listed order', () => {
    const deps = mkdtempSync(join(tmpdir(), 'deps-'));
    try {
      mkdirSync(join(deps, 'a'));
      writeFileSync(
        join(deps, 'a', 'app.json'),
        JSON.stringify({ name: 'A', dependencies: [{ name: 'Z', id: 'z-id' }, { name: 'B' }, {}] }),
      );
      const [a] = discoverApps(deps);
      expect(a?.dependencies).toEqual(['Z', 'B']);
      expect(a?.dependencyIds).toEqual({ Z: 'z-id' });
    } finally {
      rmSync(deps, { recursive: true, force: true });
    }
  });

  test('returns nothing for a missing repo', () => {
    expect(discoverApps(join(repo, 'nope'))).toEqual([]);
  });
});

describe('requiredBcVersion', () => {
  test('is the highest declared application or platform version', () => {
    expect(requiredBcVersion(discoverApps(repo))).toBe('29.0.0.0');
  });
});

describe('countryAppDir', () => {
  const apps = () => discoverApps(repo);
  const banking = { localizationAppPattern: 'banking-{cc}', fallbackLocalization: 'w1' };
  const bare = { localizationAppPattern: '{CC}' };
  const dirs = (...names: string[]) =>
    names.map((dir) => ({ dir, name: dir, dependencies: [], dependencyIds: {} }));

  test('matches the localization, maps base and empty to the fallback, falls back for an unknown country', () => {
    expect(countryAppDir(apps(), banking, 'dk')).toBe('banking-dk');
    expect(countryAppDir(apps(), banking, 'DK')).toBe('banking-dk');
    expect(countryAppDir(apps(), banking, 'base')).toBe('banking-w1');
    expect(countryAppDir(apps(), banking, '')).toBe('banking-w1');
    expect(countryAppDir(apps(), banking, 'se')).toBe('banking-w1');
  });

  test('is undefined when there is no country app', () => {
    expect(countryAppDir([], banking, 'dk')).toBeUndefined();
  });

  test('an uppercase pattern matches uppercase folders', () => {
    expect(countryAppDir(dirs('DE', 'Cloud'), bare, 'de')).toBe('DE');
  });

  test('no fallback and no country app gives undefined', () => {
    expect(countryAppDir(dirs('DE', 'Cloud'), bare, 'base')).toBeUndefined();
    expect(countryAppDir(dirs('DE', 'Cloud'), bare, 'se')).toBeUndefined();
  });

  test('matches only a top-level folder', () => {
    expect(countryAppDir(dirs('Cloud/DE'), bare, 'de')).toBeUndefined();
  });
});

describe('app graph', () => {
  const mk = (dir: string, dependencies: string[] = [], name = dir): ProductApp => ({
    dir,
    name,
    dependencies,
    dependencyIds: {},
  });
  const graph = [
    mk('banking-demo', ['banking-w1']),
    mk('banking-w1', ['import', 'export']),
    mk('base-application'),
    mk('base-application-test', ['base-application']),
    mk('export', ['base-application']),
    mk('import', ['base-application']),
  ];
  const product = {
    localizationAppPattern: 'banking-{cc}',
    fallbackLocalization: 'w1',
    testAppSubPaths: ['base-application-test'],
  };
  const core = ['base-application', 'import', 'export', 'banking-w1'];

  test('ownerAppOf picks the longest directory match', () => {
    expect(ownerAppOf('base-application-test/a.al', graph)?.dir).toBe('base-application-test');
    expect(ownerAppOf('base-application/src/a.al', graph)?.dir).toBe('base-application');
    expect(ownerAppOf('README.md', graph)).toBeUndefined();
  });

  test('repoBuiltAppNames leaves out vendored apps', () => {
    const apps = [mk('base-application'), mk('external/Continia Finance', [], 'Continia Finance')];
    expect([...repoBuiltAppNames(apps)]).toEqual(['base-application']);
  });

  test('resolveDeployOrder never follows a dependency into external/', () => {
    const apps = [mk('app', ['Vendored']), mk('external/Vendored', [], 'Vendored')];
    expect(resolveDeployOrder(apps, ['app'])).toEqual(['app']);
    expect(resolveDeployOrder(apps, ['external/Vendored'])).toEqual(['external/Vendored']);
  });

  test('resolveDeployOrder survives a dependency cycle', () => {
    expect(resolveDeployOrder([mk('a', ['b']), mk('b', ['a'])], ['a'])).toEqual(['b', 'a']);
  });

  test('no changed files gives the country app with its dependencies, dependency first', () => {
    expect(branchDeploySet(graph, product, 'base', [])).toEqual(core);
  });

  test('a changed app is deployed after the country app', () => {
    expect(branchDeploySet(graph, product, 'base', ['banking-demo/src/X.al'])).toEqual([...core, 'banking-demo']);
  });

  test('a change only in a test app adds no test app', () => {
    expect(branchDeploySet(graph, product, 'base', ['base-application-test/a.al'])).toEqual(core);
  });

  test('a changed file outside every app adds nothing', () => {
    expect(branchDeploySet(graph, product, 'base', ['README.md'])).toEqual(core);
  });

  test('without a country app only the owners of changed files and their dependencies are deployed', () => {
    const noCountry = graph.filter((a) => a.dir !== 'banking-w1');
    expect(branchDeploySet(noCountry, product, 'base', ['export/x.al'])).toEqual(['base-application', 'export']);
  });

  test('a test app that a deployed app depends on is still removed', () => {
    const apps = [mk('lib-test'), mk('main', ['lib-test'])];
    const p = { ...product, testAppSubPaths: ['lib-test'] };
    expect(branchDeploySet(apps, p, 'base', ['main/a.al'])).toEqual(['main']);
  });
});

describe('discoverApps in a repo with dot folders', () => {
  test('skips every folder whose name starts with a dot', () => {
    const dotted = mkdtempSync(join(tmpdir(), 'dotted-'));
    try {
      for (const dir of ['Cloud', 'Cloud/.dependencies/DC', '.hidden']) {
        mkdirSync(join(dotted, dir), { recursive: true });
        writeFileSync(join(dotted, dir, 'app.json'), JSON.stringify({ name: dir }));
      }
      expect(discoverApps(dotted).map((a) => a.dir)).toEqual(['Cloud']);
    } finally {
      rmSync(dotted, { recursive: true, force: true });
    }
  });
});
