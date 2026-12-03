import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { applyDemoSeam, DemoSeamError, patchSource, seamObjects, type DemoSeamIo } from '../../src/services/demo-seam.ts';
import type { DemoSeamProfile, ProductProfile } from '../../src/products/profile.ts';

const fixture = readFileSync(join(import.meta.dir, '..', 'fixtures', 'demo-seam', 'HttpClient.Codeunit.al'), 'utf-8').replace(/\r\n/g, '\n');
const seam: DemoSeamProfile = {
  files: 'config/demo-seam/banking',
  target: 'base-application/Communication/Decoupled HTTP/HttpClient.Codeunit.al',
  marker: 'DemoHttpSeam',
  variable: 'DemoHttpSeam: Codeunit "CTS-CB Demo Http Seam"',
  requestParameter: 'HttpRequestMessageType: HttpRequestMessage',
  procedures: [
    { name: 'Get', method: 'GET' },
    { name: 'Post', method: 'POST' },
    { name: 'Head', method: 'HEAD' },
    { name: 'PostUtility', method: 'POST' },
    { name: 'GetUtility', method: 'GET' },
  ],
};

describe('patchSource', () => {
  test('inserts the seam as the first statement of each of the five procedures', () => {
    const out = patchSource(fixture, seam);
    for (const [name, method] of [['Get', 'GET'], ['Post', 'POST'], ['Head', 'HEAD'], ['PostUtility', 'POST'], ['GetUtility', 'GET']]) {
      expect(out).toMatch(new RegExp(
        `procedure ${name}\\(HttpRequestMessageType: HttpRequestMessage;[\\s\\S]*?\\n    begin\\n` +
        `        if DemoHttpSeam\\.TryAnswer\\('${method}', HttpRequestMessageType, IHttpFactory\\) then\\n            exit\\(true\\);\\n`));
    }
  });

  test('adds exactly 13 lines and removes none', () => {
    const before = fixture.split('\n');
    const after = patchSource(fixture, seam).split('\n');
    expect(after.length - before.length).toBe(13);
    for (const line of before) expect(after).toContain(line);
  });

  test('adds the global variable before the closing brace', () => {
    expect(patchSource(fixture, seam)).toMatch(/\n    var\n        DemoHttpSeam: Codeunit "CTS-CB Demo Http Seam";\n\}\s*$/);
  });

  test('leaves a procedure alone whose name only starts like a seam procedure', () => {
    const out = patchSource(fixture, seam);
    const start = out.indexOf('procedure PostInternal(Other: Text)');
    expect(start).toBeGreaterThan(-1);
    const decoy = out.slice(start, out.indexOf('    end;', start));
    expect(decoy).not.toContain('DemoHttpSeam');
  });

  test('keeps CRLF line endings', () => {
    const out = patchSource(fixture.replace(/\n/g, '\r\n'), seam);
    expect(out.split('\r\n').length - 1).toBe(out.split('\n').length - 1);
  });

  test('fails when one procedure is missing', () => {
    expect(() => patchSource(fixture.replace('procedure Head(', 'procedure Hed('), seam)).toThrow('procedure Head not found');
    expect(() => patchSource(fixture.replace('procedure Head(', 'procedure Hed('), seam)).toThrow(DemoSeamError);
  });

  test('fails when the file already has the seam', () => {
    expect(() => patchSource(patchSource(fixture, seam), seam)).toThrow('already contains DemoHttpSeam');
  });
});

const product = (demoSeam?: DemoSeamProfile) => ({ key: demoSeam ? 'banking' : 'x', demoSeam }) as unknown as ProductProfile;

function memoryIo(tree: Record<string, string>) {
  const files = new Map(Object.entries(tree));
  const io: DemoSeamIo = {
    exists: (p) => files.has(p),
    readText: (p) => files.get(p) ?? (p.includes('demo-seam') ? readFileSync(join(import.meta.dir, '..', '..', 'config', 'demo-seam', 'banking', p.split(/[\\/]/).pop()!), 'utf-8') : ''),
    writeText: (p, t) => void files.set(p, t),
    listFiles: (dir) => ['DemoHttpSeam.Codeunit.al', 'DemoHttpResponse.Codeunit.al'].filter(() => dir.endsWith('banking')),
    copyFile: (from, to) => void files.set(to, `copy of ${from}`),
    listAlFiles: (root) => [...files.keys()].filter((p) => p.startsWith(root) && p.endsWith('.al')),
  };
  return { files, io };
}

describe('applyDemoSeam', () => {
  const wt = join('C:', 'wt');
  const targetPath = join(wt, seam.target);

  test('writes the patched file, copies the seam files next to it, returns the repo-relative path', () => {
    const { files, io } = memoryIo({ [targetPath]: fixture });
    const result = applyDemoSeam(product(seam), wt, io);
    expect(result).toBe('base-application/Communication/Decoupled HTTP/HttpClient.Codeunit.al');
    expect(files.get(targetPath)).toContain('DemoHttpSeam.TryAnswer');
    const dir = join(wt, 'base-application', 'Communication', 'Decoupled HTTP');
    expect(files.has(join(dir, 'DemoHttpSeam.Codeunit.al'))).toBe(true);
    expect(files.has(join(dir, 'DemoHttpResponse.Codeunit.al'))).toBe(true);
  });

  test('fails when the target file is missing', () => {
    const { io } = memoryIo({});
    expect(() => applyDemoSeam(product(seam), wt, io)).toThrow('target file not found');
    expect(() => applyDemoSeam(product(seam), wt, io)).toThrow(DemoSeamError);
  });

  test('fails when the product has no demoSeam block', () => {
    const { io } = memoryIo({});
    expect(() => applyDemoSeam(product(), wt, io)).toThrow('product "x" has no demo seam');
    expect(() => applyDemoSeam(product(), wt, io)).toThrow(DemoSeamError);
  });

  test('fails when a seam object id is already used in the checkout', () => {
    const { files, io } = memoryIo({
      [targetPath]: fixture,
      [join(wt, 'other', 'Other.Codeunit.al')]: 'codeunit 72918824 "Something Else"\n{\n}\n',
    });
    const before = files.get(targetPath);
    expect(() => applyDemoSeam(product(seam), wt, io)).toThrow('object id 72918824 is already used');
    expect(files.get(targetPath)).toBe(before);
  });
});

describe('seamObjects', () => {
  test('names the codeunits the seam files add', () => {
    const { io } = memoryIo({});
    expect(seamObjects(product(seam), io)).toEqual([
      'codeunit 72918823 "CTS-CB Demo Http Response"',
      'codeunit 72918824 "CTS-CB Demo Http Seam"',
    ]);
  });

  test('fails when the product has no demoSeam block', () => {
    expect(() => seamObjects(product(), memoryIo({}).io)).toThrow('product "x" has no demo seam');
  });
});
