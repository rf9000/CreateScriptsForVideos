import { describe, test, expect } from 'bun:test';
import { join } from 'path';
import {
  ACTIVATION_APP_DEPENDENCY, ACTIVATION_CALL, ACTIVATION_FILE,
  alignActivationApp, enforcePteActivation, renderActivationSource, withActivationCall,
} from '../../src/services/pte-activation.ts';
import { loadProfiles } from '../../src/products/profile.ts';

const BANKING = loadProfiles('products', '.').find((p) => p.key === 'banking')!;

/** The file the pipeline wrote before product profiles existed. Banking must keep getting exactly this. */
const EXPECTED_BANKING = `// Written by the pipeline: activates Continia Banking in this company the way Banking's own
// tests do, through the Continia Core Internal Activation App. Don't edit; it is rewritten.
codeunit 50099 "Demo Activate Continia"
{
    trigger OnRun()
    var
        CoreMgt: Codeunit "CTS-CB Core Mgt.";
        ActivationMgt: Codeunit "CSC Library - Activation Mgt.";
    begin
        if not CoreMgt.IsAppActive(false, false) then
            ActivationMgt.ActivateCompany(CoreMgt.ProductCode(), true);
    end;
}
`;

const INSTALL = `codeunit 50000 "Install Demo Data"
{
    Subtype = Install;

    trigger OnInstallAppPerCompany()
    var
        BankAccount: Record "Bank Account";
    begin
        CreateDemoData();
        VerifyDemoData();
    end;
}
`;

function fakePte(files: Record<string, string>) {
  const store = new Map(Object.entries(files).map(([k, v]) => [join('/pte', k), v]));
  return {
    store,
    io: {
      list: () => [...store.keys()].map((p) => p.slice(join('/pte', '').length + 1)),
      read: (p: string) => {
        const v = store.get(p);
        if (v === undefined) throw new Error('ENOENT');
        return v;
      },
      write: (p: string, t: string) => void store.set(p, t),
    },
  };
}

const banking = { id: '83461f48-dd16-49ea-b00c-e656830c640f', name: 'Continia Banking', publisher: 'Continia Software', version: '29.0.0.0' };

describe('renderActivationSource', () => {
  test("Banking renders today's file exactly", () => {
    expect(renderActivationSource(BANKING)).toBe(EXPECTED_BANKING);
  });

  test('a product without fragments activates by literal code, unguarded', () => {
    const source = renderActivationSource({
      name: 'Continia Document Capture', shortName: 'Document Capture', productCode: 'CDC',
    });
    expect(source).toContain("        ActivationMgt.ActivateCompany('CDC', true);\n");
    expect(source).not.toContain('if not');
    expect(source).toContain('    var\n        ActivationMgt: Codeunit "CSC Library - Activation Mgt.";\n    begin\n');
    expect(source).toContain("activates Continia Document Capture in this company the way Document Capture's own");
    expect(source).toContain('codeunit 50099 "Demo Activate Continia"');
  });
});

describe('withActivationCall', () => {
  test('puts the call first in OnInstallAppPerCompany, after its var section', () => {
    const out = withActivationCall(INSTALL)!;
    expect(out).toContain(`    begin\n        ${ACTIVATION_CALL}\n        CreateDemoData();`);
  });
  test('is idempotent', () => {
    const once = withActivationCall(INSTALL)!;
    expect(withActivationCall(once)).toBe(once);
  });
  test('no install trigger: undefined', () => {
    expect(withActivationCall('codeunit 50001 X { }')).toBeUndefined();
  });
});

describe('enforcePteActivation', () => {
  test('writes the codeunit, adds the dependency and the call, keeping the rest', () => {
    const { store, io } = fakePte({ 'app.json': JSON.stringify({ dependencies: [banking] }), 'InstallDemoData.Codeunit.al': INSTALL });
    const changes = enforcePteActivation('/pte', BANKING, io);
    expect(changes).toHaveLength(3);
    expect(changes[2]).toBe('the install trigger now activates Banking first');
    expect(store.get(join('/pte', ACTIVATION_FILE))).toBe(EXPECTED_BANKING);
    expect(JSON.parse(store.get(join('/pte', 'app.json'))!).dependencies).toEqual([banking, { ...ACTIVATION_APP_DEPENDENCY }]);
    expect(store.get(join('/pte', 'InstallDemoData.Codeunit.al'))).toContain(ACTIVATION_CALL);
  });

  test('a second run changes nothing', () => {
    const { io } = fakePte({ 'app.json': JSON.stringify({ dependencies: [banking] }), 'InstallDemoData.Codeunit.al': INSTALL });
    enforcePteActivation('/pte', BANKING, io);
    expect(enforcePteActivation('/pte', BANKING, io)).toEqual([]);
  });

  test('an agent-edited activation file is rewritten', () => {
    const { store, io } = fakePte({
      'app.json': JSON.stringify({ dependencies: [banking, { ...ACTIVATION_APP_DEPENDENCY }] }),
      'InstallDemoData.Codeunit.al': withActivationCall(INSTALL)!,
      [ACTIVATION_FILE]: 'codeunit 50099 "Demo Activate Continia" { }',
    });
    expect(enforcePteActivation('/pte', BANKING, io)).toEqual([`wrote ${ACTIVATION_FILE}`]);
    expect(store.get(join('/pte', ACTIVATION_FILE))).toBe(EXPECTED_BANKING);
  });

  test('no install codeunit: throws', () => {
    const { io } = fakePte({ 'app.json': '{}', 'Other.Codeunit.al': 'codeunit 50001 X { }' });
    expect(() => enforcePteActivation('/pte', BANKING, io)).toThrow('no install codeunit');
  });
});

describe('alignActivationApp', () => {
  const ACTIVATION = ACTIVATION_APP_DEPENDENCY.name;
  const app = (name: string, version: string) => ({ name, publisher: 'Continia Software', version });
  function setup(apps: Array<{ name: string; publisher: string; version: string }>, installed = true) {
    const installs: Array<[string, string, string | undefined]> = [];
    const cli = {
      listApps: async () => apps,
      installAppById: async (envId: string, appId: string, version?: string) => {
        installs.push([envId, appId, version]);
        return { installed, alreadyPresent: false, ...(installed ? {} : { reasonCode: 'not-found' }) };
      },
    };
    const pte = fakePte({ 'app.json': JSON.stringify({ dependencies: [banking, { ...ACTIVATION_APP_DEPENDENCY }] }) });
    const version = () =>
      JSON.parse(pte.store.get(join('/pte', 'app.json'))!).dependencies.find((d: { id: string }) => d.id === ACTIVATION_APP_DEPENDENCY.id).version;
    return { cli, installs, io: pte.io, version };
  }

  test('the PTE depends on the version that is installed: the CLI takes symbols only from the same major', async () => {
    const s = setup([app('Continia Core', '29.3.0.0'), app(ACTIVATION, '29.0.0.0')]);
    expect(await alignActivationApp(s.cli, 'env-1', '/pte', s.io)).toBe('29.0.0.0');
    expect(s.version()).toBe('29.0.0.0');
    expect(s.installs).toEqual([]);
  });

  test('a newer Continia Core gets the activation app of its version', async () => {
    const s = setup([app('Continia Core', '29.3.0.0'), app('Continia Core', '30.0.0.0'), app(ACTIVATION, '29.0.0.0')]);
    expect(await alignActivationApp(s.cli, 'env-1', '/pte', s.io)).toBe('30.0.0.0');
    expect(s.installs).toEqual([['env-1', ACTIVATION_APP_DEPENDENCY.id, '30.0.0.0']]);
    expect(s.version()).toBe('30.0.0.0');
  });

  test('versions compare by number, not by text', async () => {
    const s = setup([app('Continia Core', '9.0.0.0'), app('Continia Core', '10.0.0.0'), app(ACTIVATION, '10.1.0.0')]);
    expect(await alignActivationApp(s.cli, 'env-1', '/pte', s.io)).toBe('10.1.0.0');
    expect(s.installs).toEqual([]);
  });

  test('a failed install of the matching activation app throws', async () => {
    const s = setup([app('Continia Core', '30.0.0.0'), app(ACTIVATION, '29.0.0.0')], false);
    await expect(alignActivationApp(s.cli, 'env-1', '/pte', s.io)).rejects.toThrow(
      'activation app 30.0.0.0 install failed (not-found)',
    );
  });

  test('no activation app in the list leaves the PTE alone', async () => {
    const s = setup([app('Other', '1.0.0.0')]);
    expect(await alignActivationApp(s.cli, 'env-1', '/pte', s.io)).toBeUndefined();
    expect(s.version()).toBe('1.0.0.0');
  });
});
