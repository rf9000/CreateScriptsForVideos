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
          apps.push({
            dir: relative(root, absDir).split(sep).join('/'),
            name: raw['name'],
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
