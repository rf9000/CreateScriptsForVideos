import { describe, test, expect } from 'bun:test';
import { join, resolve } from 'path';
import { existsSync, readdirSync } from 'fs';
import { checkProducts, loadProfiles, presentProducts, productByKey } from '../../src/products/profile.ts';

const VALID = {
  key: 'dc',
  name: 'Continia Document Capture',
  shortName: 'Document Capture',
  productCode: 'CDC',
  areaPaths: ['Continia Software\\Document Capture'],
  repoDir: 'Document Capture - Extensions',
  mainAppDir: 'Cloud',
  mainAppId: '6da8dd2f-e698-461f-9147-8e404244dd85',
  localizationAppPattern: '{CC}',
};

/** A products folder held in memory: file name -> content (objects are serialized). */
function fakeDir(files: Record<string, unknown>) {
  return {
    list: () => Object.keys(files),
    read: (path: string) => {
      const name = Object.keys(files).find((f) => path === join('/products', f));
      if (!name) throw new Error(`ENOENT ${path}`);
      const value = files[name];
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
  };
}

describe('loadProfiles', () => {
  test('loads the real Banking profile', () => {
    const profiles = loadProfiles('products', '/repos');
    expect(profiles).toHaveLength(1);
    const banking = profiles[0]!;
    expect(banking.key).toBe('banking');
    expect(banking.repoPath).toBe(resolve('/repos', 'continia-banking'));
    expect(banking.requires).toEqual([]);
    expect(banking.dataAppIdentity?.id).toBe('6e549e35-d1b2-4878-a37a-a736c22f35bf');
  });

  test('the Banking profile carries the PR branch fields', () => {
    const banking = loadProfiles('products', '/repos')[0]!;
    expect(banking.adoRepository).toBe('Continia Banking');
    expect(banking.testAppSubPaths).toEqual([
      'base-application-test', 'import-test', 'export-test', 'csv-import-test',
      'psp-test', 'fullflow-test', 'performance-test',
    ]);
    expect(banking.worktreeOverlay).toBe('config/worktree-overlay/banking');
    expect(banking.rulesetSubPath).toBe('Banking Rulesets/.cli-ruleset.json');
    expect(banking.rulesetOverrides).toEqual({ 'banking-demo': 'Banking Rulesets/Compiler.ruleset.json' });
  });

  test('loads the PR branch fields when given', () => {
    const extra = {
      adoRepository: 'Repo', testAppSubPaths: ['t1'], worktreeOverlay: 'ov',
      rulesetSubPath: 'r.json', rulesetOverrides: { a: 'b.json' },
    };
    const [p] = loadProfiles('/products', '/repos', {}, fakeDir({ 'dc.json': { ...VALID, ...extra } }));
    expect(p).toMatchObject(extra);
  });

  test('defaults the PR branch fields', () => {
    const [p] = loadProfiles('/products', '/repos', {}, fakeDir({ 'dc.json': VALID }));
    expect(p!.testAppSubPaths).toEqual([]);
    expect(p!.rulesetOverrides).toEqual({});
    expect(p!.adoRepository).toBeUndefined();
    expect(p!.worktreeOverlay).toBeUndefined();
    expect(p!.rulesetSubPath).toBeUndefined();
  });

  test('still rejects an unknown field', () => {
    expect(() => loadProfiles('/products', '/repos', {}, fakeDir({ 'dc.json': { ...VALID, bogus: 1 } }))).toThrow('dc.json');
  });

  test('applies a repo override', () => {
    const profiles = loadProfiles('products', '/repos', { banking: '/elsewhere/cb' });
    expect(profiles[0]!.repoPath).toBe(resolve('/elsewhere/cb'));
  });

  test('defaults demoAppSubPaths and requires to empty, and sorts by key', () => {
    const profiles = loadProfiles('/products', '/repos', {}, fakeDir({
      'b.json': { ...VALID, key: 'em', areaPaths: ['X\\EM'] },
      'a.json': VALID,
    }));
    expect(profiles.map((p) => p.key)).toEqual(['dc', 'em']);
    expect(profiles[0]!.demoAppSubPaths).toEqual([]);
    expect(profiles[0]!.requires).toEqual([]);
    expect(profiles[0]!.repoPath).toBe(resolve('/repos', 'Document Capture - Extensions'));
  });

  test('strips a UTF-8 BOM', () => {
    const profiles = loadProfiles('/products', '/repos', {}, fakeDir({ 'a.json': `﻿${JSON.stringify(VALID)}` }));
    expect(profiles[0]!.key).toBe('dc');
  });

  test('rejects malformed JSON, naming the file', () => {
    expect(() => loadProfiles('/products', '/repos', {}, fakeDir({ 'bad.json': '{ nope' }))).toThrow(/bad\.json/);
  });

  test('rejects a profile missing productCode, naming the file and field', () => {
    const { productCode: _omit, ...rest } = VALID;
    expect(() => loadProfiles('/products', '/repos', {}, fakeDir({ 'x.json': rest }))).toThrow(/x\.json[\s\S]*productCode/);
  });

  test('rejects an unknown field', () => {
    expect(() => loadProfiles('/products', '/repos', {}, fakeDir({ 'x.json': { ...VALID, repoPath: '/x' } }))).toThrow(/x\.json/);
  });

  test('rejects a duplicate key', () => {
    expect(() =>
      loadProfiles('/products', '/repos', {}, fakeDir({
        'a.json': VALID,
        'b.json': { ...VALID, areaPaths: ['Other'] },
      })),
    ).toThrow(/duplicate product key "dc"/);
  });

  test('rejects the same area path in two profiles, compared case-insensitively', () => {
    expect(() =>
      loadProfiles('/products', '/repos', {}, fakeDir({
        'a.json': VALID,
        'b.json': { ...VALID, key: 'em', areaPaths: ['continia software\\DOCUMENT CAPTURE'] },
      })),
    ).toThrow(/area path .* is claimed by both/);
  });

  test('rejects a localizationAppPattern without {cc}', () => {
    expect(() =>
      loadProfiles('/products', '/repos', {}, fakeDir({ 'a.json': { ...VALID, localizationAppPattern: 'DE' } })),
    ).toThrow(/a\.json[\s\S]*localizationAppPattern/);
  });

  const SEAM = {
    files: 'config/demo-seam/banking',
    target: 'base-application/Communication/Decoupled HTTP/HttpClient.Codeunit.al',
    marker: 'DemoHttpSeam',
    variable: 'DemoHttpSeam: Codeunit "CTS-CB Demo Http Seam"',
    requestParameter: 'HttpRequestMessageType: HttpRequestMessage',
    procedures: [
      { name: 'Get', method: 'GET' }, { name: 'Post', method: 'POST' }, { name: 'Head', method: 'HEAD' },
      { name: 'PostUtility', method: 'POST' }, { name: 'GetUtility', method: 'GET' },
    ],
  };

  test('a profile may carry a demoSeam block', () => {
    const [p] = loadProfiles('/products', '/repos', {}, fakeDir({ 'dc.json': { ...VALID, demoSeam: SEAM } }));
    expect(p!.demoSeam?.procedures.map((x) => x.name)).toEqual(['Get', 'Post', 'Head', 'PostUtility', 'GetUtility']);
  });

  test('a demoSeam block without procedures is rejected', () => {
    expect(() =>
      loadProfiles('/products', '/repos', {}, fakeDir({ 'dc.json': { ...VALID, demoSeam: { ...SEAM, procedures: [] } } })),
    ).toThrow(/demoSeam\.procedures/);
  });

  test('the banking profile on disk has the five sending procedures', () => {
    const banking = loadProfiles('products', '/repos').find((p) => p.key === 'banking')!;
    expect(banking.demoSeam?.target).toBe('base-application/Communication/Decoupled HTTP/HttpClient.Codeunit.al');
    expect(banking.demoSeam?.procedures).toEqual([
      { name: 'Get', method: 'GET' }, { name: 'Post', method: 'POST' }, { name: 'Head', method: 'HEAD' },
      { name: 'PostUtility', method: 'POST' }, { name: 'GetUtility', method: 'GET' },
    ]);
  });

  test('ignores files that are not .json', () => {
    const profiles = loadProfiles('/products', '/repos', {}, fakeDir({ 'a.json': VALID, 'README.md': '# not a profile' }));
    expect(profiles).toHaveLength(1);
  });
});

describe('productByKey', () => {
  const products = loadProfiles('products', '/repos');
  test('finds a product by its key', () => {
    expect(productByKey({ products }, 'banking').name).toBe('Continia Banking');
  });
  test('throws for an unknown key', () => {
    expect(() => productByKey({ products }, 'nope')).toThrow('unknown product "nope"');
  });
});

describe('presentProducts', () => {
  test('splits by repo existence', () => {
    const [banking] = loadProfiles('products', '/repos');
    const dc = { ...banking!, key: 'dc', repoPath: resolve('/repos/dc') };
    const split = presentProducts([banking!, dc], (path) => path === dc.repoPath);
    expect(split.present.map((p) => p.key)).toEqual(['dc']);
    expect(split.missing.map((p) => p.key)).toEqual(['banking']);
  });
});

describe('checkProducts', () => {
  const [banking] = loadProfiles('products', '/repos');
  const dc = { ...banking!, key: 'dc', repoPath: resolve('/repos/dc') };

  test('warns once per product whose repo is missing', () => {
    const warnings: string[] = [];
    checkProducts([banking!, dc], (path) => path === banking!.repoPath, (m) => warnings.push(m));
    expect(warnings).toEqual([`product dc: repo not found at ${dc.repoPath}; its items will fail`]);
  });

  test('says nothing when every repo is present', () => {
    const warnings: string[] = [];
    checkProducts([banking!, dc], () => true, (m) => warnings.push(m));
    expect(warnings).toEqual([]);
  });

  test('throws when no product repo is present', () => {
    expect(() => checkProducts([banking!, dc], () => false, () => {})).toThrow(/no product repo found/);
  });

  test('throws when there are no products at all', () => {
    expect(() => checkProducts([], () => true, () => {})).toThrow(/no product profiles/);
  });
});

describe('worktree overlays', () => {
  test('every profile points at an overlay folder that exists in the repo', () => {
    for (const profile of loadProfiles('products', '/repos')) {
      if (!profile.worktreeOverlay) continue;
      expect(existsSync(resolve(profile.worktreeOverlay))).toBe(true);
    }
  });

  test('no file sits directly in an overlay folder, so documentation never reaches a checkout', () => {
    for (const profile of loadProfiles('products', '/repos')) {
      if (!profile.worktreeOverlay) continue;
      const root = resolve(profile.worktreeOverlay);
      const loose = readdirSync(root, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      expect(loose).toEqual([]);
    }
  });
});
