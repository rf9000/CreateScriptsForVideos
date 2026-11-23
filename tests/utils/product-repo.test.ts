import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { countryAppDir, discoverApps, requiredBcVersion } from '../../src/utils/product-repo.ts';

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
  const dirs = (...names: string[]) => names.map((dir) => ({ dir, name: dir }));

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
