import { describe, test, expect } from 'bun:test';
import { join } from 'path';
import { enforcePteIdentity } from '../../src/services/pte-identity.ts';
import { loadProfiles } from '../../src/products/profile.ts';

const INTERNAL_ACCESS_IDENTITY = loadProfiles('products', '.').find((p) => p.key === 'banking')!.dataAppIdentity!;

const APP = join('/pte', 'app.json');

function fakeIo(app: object, bom = false) {
  const files = new Map<string, string>([[APP, `${bom ? '﻿' : ''}${JSON.stringify(app)}`]]);
  return {
    files,
    io: { read: (p: string) => files.get(p)!, write: (p: string, t: string) => void files.set(p, t) },
  };
}

const banking = { id: '83461f48-dd16-49ea-b00c-e656830c640f', name: 'Continia Banking', publisher: 'Continia Software', version: '29.0.0.0' };

describe('enforcePteIdentity', () => {
  test('takes the Internal Access identity and drops the dependency on it, keeping the rest', () => {
    const { files, io } = fakeIo({
      id: '11111111-2222-3333-4444-555555555555', name: 'Continia Demo Data - Merge Rules', publisher: 'Continia Software',
      version: '1.0.0.0', idRanges: [{ from: 50000, to: 50099 }],
      dependencies: [banking, { id: '6E549E35-D1B2-4878-A37A-A736C22F35BF', name: 'Continia Banking Internal Access' }],
    }, true);
    const changes = enforcePteIdentity('/pte', INTERNAL_ACCESS_IDENTITY, io);
    expect(changes).toHaveLength(4);
    const app = JSON.parse(files.get(APP)!);
    expect({ id: app.id, name: app.name, publisher: app.publisher }).toEqual({ ...INTERNAL_ACCESS_IDENTITY });
    expect(app.dependencies).toEqual([banking]);
    expect(app.idRanges).toEqual([{ from: 50000, to: 50099 }]);
  });

  test('the Banking identity is the one continia-banking grants internal access to', () => {
    expect(INTERNAL_ACCESS_IDENTITY).toEqual({
      id: '6e549e35-d1b2-4878-a37a-a736c22f35bf',
      name: 'Continia Banking Internal Access',
      publisher: 'Continia Software Partner',
    });
  });

  test('a different identity is enforced the same way', () => {
    const other = { id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'X Internal Access', publisher: 'P' };
    const { files, io } = fakeIo({
      id: '11111111-2222-3333-4444-555555555555', name: 'Demo', publisher: 'Q',
      dependencies: [banking, { id: 'AAAAAAAA-0000-0000-0000-000000000001', name: 'X Internal Access' }],
    });
    const changes = enforcePteIdentity('/pte', other, io);
    const app = JSON.parse(files.get(APP)!);
    expect({ id: app.id, name: app.name, publisher: app.publisher }).toEqual(other);
    expect(app.dependencies).toEqual([banking]);
    expect(changes).toContain('removed the dependency on X Internal Access');
  });

  test('leaves a correct app.json untouched', () => {
    const original = { ...INTERNAL_ACCESS_IDENTITY, version: '1.0.0.0', dependencies: [banking] };
    const { files, io } = fakeIo(original);
    expect(enforcePteIdentity('/pte', INTERNAL_ACCESS_IDENTITY, io)).toEqual([]);
    expect(files.get(APP)).toBe(JSON.stringify(original));
  });

  test('throws on an app.json that is not JSON', () => {
    const io = { read: () => '{ nope', write: () => {} };
    expect(() => enforcePteIdentity('/pte', INTERNAL_ACCESS_IDENTITY, io)).toThrow();
  });
});
