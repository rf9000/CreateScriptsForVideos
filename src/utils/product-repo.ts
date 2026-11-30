import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve, sep } from 'path';
import { maxBcVersion } from './bc-version.ts';
import type { ProductProfile } from '../products/profile.ts';

/**
 * Read-only facts about a product repo clone: which BC version its apps
 * target, and which country app matches a localization. Adapted from
 * DevOpsCoder's al-app-graph.
 */

export interface ProductApp {
  /** Repo-relative directory, forward slashes. */
  dir: string;
  name: string;
  /** Name of each entry in app.json `dependencies` (in-repo and external), in listed order. */
  dependencies: string[];
  /** Dependency name to id, for entries that carry both. */
  dependencyIds: Record<string, string>;
  /** The app's id, as the DemoPortal catalogue knows it. */
  id?: string;
  application?: string;
  platform?: string;
}

/** Dot folders hold caches and vendored sources (.alpackages, .dependencies), never an app of the product. */
const skipDir = (name: string) => name.startsWith('.') || name === 'node_modules';
const MAX_APP_DEPTH = 3;

export function discoverApps(repoPath: string): ProductApp[] {
  const root = resolve(repoPath);
  const apps: ProductApp[] = [];

  const walk = (absDir: string, depth: number): void => {
    if (depth > MAX_APP_DEPTH) return;
    const manifest = join(absDir, 'app.json');
    if (existsSync(manifest)) {
      try {
        const raw = JSON.parse(readFileSync(manifest, 'utf-8')) as Record<string, unknown>;
        if (typeof raw['name'] === 'string') {
          const declared = Array.isArray(raw['dependencies'])
            ? (raw['dependencies'] as Array<{ name?: unknown; id?: unknown } | null>)
            : [];
          const dependencies: string[] = [];
          const dependencyIds: Record<string, string> = {};
          for (const d of declared) {
            if (typeof d?.name !== 'string') continue;
            dependencies.push(d.name);
            if (typeof d.id === 'string') dependencyIds[d.name] = d.id;
          }
          apps.push({
            dir: relative(root, absDir).split(sep).join('/'),
            name: raw['name'],
            dependencies,
            dependencyIds,
            id: typeof raw['id'] === 'string' ? raw['id'] : undefined,
            application: typeof raw['application'] === 'string' ? raw['application'] : undefined,
            platform: typeof raw['platform'] === 'string' ? raw['platform'] : undefined,
          });
          return; // an app contains no nested apps
        }
      } catch {
        // malformed app.json: keep scanning siblings
      }
    }
    let entries: string[];
    try {
      entries = readdirSync(absDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skipDir(entry)) continue;
      const abs = join(absDir, entry);
      try {
        if (statSync(abs).isDirectory()) walk(abs, depth + 1);
      } catch {
        // vanished mid-scan
      }
    }
  };

  walk(root, 0);
  return apps.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

/** Highest `application` / `platform` version any app declares; the env must satisfy it. */
export function requiredBcVersion(apps: ProductApp[]): string | undefined {
  const declared: string[] = [];
  for (const app of apps) {
    if (app.application) declared.push(app.application);
    if (app.platform) declared.push(app.platform);
  }
  return maxBcVersion(declared);
}

/**
 * The country app for a localization: the top-level folder the profile's
 * pattern names for that country (`banking-{cc}` gives `banking-dk`), else the
 * one for the profile's fallback country. `base` and an empty localization go
 * straight to the fallback. Undefined when neither exists.
 */
export function countryAppDir(
  apps: ProductApp[],
  profile: Pick<ProductProfile, 'localizationAppPattern' | 'fallbackLocalization'>,
  localization: string,
): string | undefined {
  const byCc = (code: string | undefined) => {
    if (!code) return undefined;
    const wanted = profile.localizationAppPattern.replace(/\{cc\}/gi, code).toLowerCase();
    return apps.find((a) => a.dir.toLowerCase() === wanted);
  };
  const cc = localization.trim().toLowerCase();
  const own = cc === '' || cc === 'base' ? undefined : byCc(cc);
  return (own ?? byCc(profile.fallbackLocalization?.toLowerCase()))?.dir;
}

/** The app that owns a repo-relative file path, by longest directory match. */
export function ownerAppOf(relPath: string, apps: ProductApp[]): ProductApp | undefined {
  const p = relPath.replaceAll('\\', '/').toLowerCase();
  let best: ProductApp | undefined;
  for (const app of apps) {
    if (!p.startsWith(`${app.dir.toLowerCase()}/`)) continue;
    if (!best || app.dir.length > best.dir.length) best = app;
  }
  return best;
}

/**
 * Vendored third-party source (`external/`). Its app.json names collide with
 * the real externals by design, so a dependency edge is never followed into it.
 */
const isVendored = (app: ProductApp) => app.dir.toLowerCase().startsWith('external/');

/** Names of the apps the repo builds itself: every app outside `external/`. */
export function repoBuiltAppNames(apps: ProductApp[]): Set<string> {
  return new Set(apps.filter((a) => !isVendored(a)).map((a) => a.name));
}

/**
 * Expand seed app directories to everything that must be deployed with them,
 * dependency-first (depth-first post-order). Only in-repo dependencies are
 * followed, never into `external/`; a vendored app named as a seed is still
 * built. A dependency cycle is broken rather than recursed into.
 */
export function resolveDeployOrder(apps: ProductApp[], seedDirs: string[]): string[] {
  // On a name collision the real in-repo app wins over the vendored copy.
  const byName = new Map<string, ProductApp>();
  for (const app of apps) {
    const existing = byName.get(app.name);
    if (!existing || (isVendored(existing) && !isVendored(app))) byName.set(app.name, app);
  }
  const byDir = new Map(apps.map((a) => [a.dir, a]));
  const ordered: string[] = [];
  const done = new Set<string>();
  const inProgress = new Set<string>();

  const visit = (app: ProductApp): void => {
    if (done.has(app.dir) || inProgress.has(app.dir)) return;
    inProgress.add(app.dir);
    for (const depName of app.dependencies) {
      const dep = byName.get(depName);
      if (dep && !isVendored(dep)) visit(dep);
    }
    inProgress.delete(app.dir);
    done.add(app.dir);
    ordered.push(app.dir);
  };

  for (const dir of seedDirs) {
    const app = byDir.get(dir.replaceAll('\\', '/'));
    if (app) visit(app);
  }
  return ordered;
}

/**
 * The app dirs a pull-request demo must compile and publish, dependency-first:
 * the country app plus the owner of every changed file, with their in-repo
 * dependencies. Test apps are never published.
 */
export function branchDeploySet(
  apps: ProductApp[],
  product: Pick<ProductProfile, 'localizationAppPattern' | 'fallbackLocalization' | 'testAppSubPaths'>,
  localization: string,
  changedFiles: string[],
): string[] {
  const tests = product.testAppSubPaths.map((s) => s.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase());
  const isTest = (dir: string) => {
    const d = dir.toLowerCase();
    return tests.some((t) => d === t || d.startsWith(`${t}/`));
  };
  const seeds: string[] = [];
  const country = countryAppDir(apps, product, localization);
  if (country) seeds.push(country);
  for (const file of changedFiles) {
    const owner = ownerAppOf(file, apps);
    if (owner) seeds.push(owner.dir);
  }
  return resolveDeployOrder(apps, seeds.filter((d) => !isTest(d))).filter((d) => !isTest(d));
}
