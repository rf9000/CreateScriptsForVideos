import { readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { ProductProfile } from '../products/profile.ts';

/**
 * A Continia product is activated per company. The Continia Core Internal Activation
 * App installs nothing active by itself; the products' own tests activate through its
 * "CSC Library - Activation Mgt.", which reads Continia's test PartnerZone login
 * from that app's Key Vault. The PTE does the same, first thing on install, so the
 * demo company is active before the demo data is seeded and before the video
 * opens a page of the product. Written by the pipeline, never by the agent.
 */

export const ACTIVATION_APP_DEPENDENCY = {
  id: 'c3755ece-dab0-4d16-987d-040661f18522',
  name: 'Continia Core Internal Activation App',
  publisher: 'Continia Software',
  version: '1.0.0.0',
} as const;

/** The app the activation app is built against; the two go on an environment in the same version. */
const CORE_APP_NAME = 'Continia Core';

const versionParts = (version: string) => version.split('.').map((part) => Number(part) || 0);

function newerVersion(a: string, b: string): boolean {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/**
 * Before the PTE is deployed: puts the activation app on the environment in the version of
 * Continia Core (a build from a newer main brings a newer Core than the activation app that was
 * installed first), and writes the installed version into the PTE's dependency. The continia CLI
 * takes symbols only from a package with the same major version as the dependency asks for, so the
 * placeholder version would fail the compile. Returns the version, or undefined when the
 * environment lists no activation app.
 */
export async function alignActivationApp(
  cli: {
    listApps(envId: string): Promise<Array<{ name?: string; version?: string }>>;
    installAppById(envId: string, appId: string, version?: string): Promise<{ installed: boolean; reasonCode?: string }>;
  },
  envId: string,
  ptePath: string,
  io: PteIo = fsIo,
): Promise<string | undefined> {
  const apps = await cli.listApps(envId);
  const newest = (name: string) =>
    apps
      .filter((app) => app.name === name && app.version)
      .map((app) => app.version!)
      .reduce<string | undefined>((best, v) => (best === undefined || newerVersion(v, best) ? v : best), undefined);
  let version = newest(ACTIVATION_APP_DEPENDENCY.name);
  if (!version) return undefined;
  const core = newest(CORE_APP_NAME);
  if (core && versionParts(core)[0] !== versionParts(version)[0]) {
    const install = await cli.installAppById(envId, ACTIVATION_APP_DEPENDENCY.id, core);
    if (!install.installed) {
      throw new Error(`activation app ${core} install failed (${install.reasonCode ?? 'no reason code'})`);
    }
    version = core;
  }
  const appPath = join(ptePath, 'app.json');
  const app = JSON.parse(io.read(appPath).replace(/^﻿/, '')) as { dependencies?: Array<{ id?: unknown; version?: unknown }> };
  const dependency = (app.dependencies ?? []).find((d) => String(d.id).toLowerCase() === ACTIVATION_APP_DEPENDENCY.id);
  if (dependency && dependency.version !== version) {
    dependency.version = version;
    io.write(appPath, `${JSON.stringify(app, null, 2)}\n`);
  }
  return version;
}

export const ACTIVATION_FILE ='ActivateContinia.Codeunit.al';
const ACTIVATION_CODEUNIT = 'Demo Activate Continia';
export const ACTIVATION_CALL = `Codeunit.Run(Codeunit::"${ACTIVATION_CODEUNIT}");`;

/** The profile fields the activation codeunit is built from. */
export type ActivationProfile = Pick<ProductProfile, 'name' | 'shortName' | 'productCode' | 'activation'>;

/**
 * The activation codeunit for a product. With the profile's `activation`
 * fragments it activates only when the product is not active yet, asking the
 * product for its code. Without them it activates by the literal product code.
 */
export function renderActivationSource(profile: ActivationProfile): string {
  const { activation } = profile;
  const variables = [
    ...(activation ? [`        ${activation.variable};`] : []),
    '        ActivationMgt: Codeunit "CSC Library - Activation Mgt.";',
  ];
  const body = activation
    ? [
        `        if not ${activation.isActive} then`,
        `            ActivationMgt.ActivateCompany(${activation.productCode}, true);`,
      ]
    : [`        ActivationMgt.ActivateCompany('${profile.productCode.replace(/'/g, "''")}', true);`];
  return [
    `// Written by the pipeline: activates ${profile.name} in this company the way ${profile.shortName}'s own`,
    "// tests do, through the Continia Core Internal Activation App. Don't edit; it is rewritten.",
    `codeunit 50099 "${ACTIVATION_CODEUNIT}"`,
    '{',
    '    trigger OnRun()',
    '    var',
    ...variables,
    '    begin',
    ...body,
    '    end;',
    '}',
    '',
  ].join('\n');
}

export interface PteIo {
  list: (dir: string) => string[];
  read: (path: string) => string;
  write: (path: string, text: string) => void;
}

const fsIo: PteIo = {
  list: (dir) => readdirSync(dir),
  read: (path) => readFileSync(path, 'utf-8'),
  write: (path, text) => writeFileSync(path, text),
};

const INSTALL_TRIGGER = /trigger\s+OnInstallAppPerCompany\s*\(\s*\)[\s\S]*?\n([ \t]*)begin[ \t]*\r?\n/i;

/** Put the activation call first in the install codeunit's OnInstallAppPerCompany. */
export function withActivationCall(source: string): string | undefined {
  if (source.includes(ACTIVATION_CALL)) return source;
  const match = INSTALL_TRIGGER.exec(source);
  if (!match) return undefined;
  const at = match.index + match[0].length;
  return `${source.slice(0, at)}${match[1]}    ${ACTIVATION_CALL}\n${source.slice(at)}`;
}

/**
 * Make the PTE activate the product on install: write the activation codeunit, depend on
 * the activation app, and run it first in the install trigger. Returns what changed.
 * Throws when the PTE has no install codeunit with OnInstallAppPerCompany.
 */
export function enforcePteActivation(ptePath: string, profile: ActivationProfile, io: PteIo = fsIo): string[] {
  const changes: string[] = [];
  const source = renderActivationSource(profile);

  const filePath = join(ptePath, ACTIVATION_FILE);
  let current: string | undefined;
  try {
    current = io.read(filePath);
  } catch {
    current = undefined;
  }
  if (current !== source) {
    io.write(filePath, source);
    changes.push(`wrote ${ACTIVATION_FILE}`);
  }

  const appPath = join(ptePath, 'app.json');
  const app = JSON.parse(io.read(appPath).replace(/^﻿/, '')) as { dependencies?: Array<{ id?: unknown }> };
  const deps = app.dependencies ?? [];
  if (!deps.some((d) => String(d.id).toLowerCase() === ACTIVATION_APP_DEPENDENCY.id)) {
    app.dependencies = [...deps, { ...ACTIVATION_APP_DEPENDENCY }];
    io.write(appPath, `${JSON.stringify(app, null, 2)}\n`);
    changes.push('added the Continia Core Internal Activation App dependency');
  }

  const install = io.list(ptePath)
    .filter((f) => f.toLowerCase().endsWith('.al') && f !== ACTIVATION_FILE)
    .map((f) => ({ path: join(ptePath, f), source: io.read(join(ptePath, f)) }))
    .find((f) => /Subtype\s*=\s*Install/i.test(f.source) && INSTALL_TRIGGER.test(f.source));
  if (!install) throw new Error('no install codeunit with OnInstallAppPerCompany in the PTE');
  const updated = withActivationCall(install.source)!;
  if (updated !== install.source) {
    io.write(install.path, updated);
    changes.push(`the install trigger now activates ${profile.shortName} first`);
  }
  return changes;
}
