import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { z } from 'zod';

/**
 * A product profile holds what differs between Continia products: where the
 * repo is, which work items belong to it, how its apps are laid out, and how a
 * demo-data PTE gets internal access and activates it. One JSON file per
 * product under `products/`.
 */

const guid = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, 'must be a lowercase GUID');
const text = z.string().trim().min(1);

const identitySchema = z.strictObject({ id: guid, name: text, publisher: text });

const activationSchema = z.strictObject({
  /** AL variable declaration without the trailing semicolon. */
  variable: text,
  /** AL boolean expression: true when the product is already active in the company. */
  isActive: text,
  /** AL expression that yields the product code. */
  productCode: text,
});

const demoSeamSchema = z.strictObject({
  /** Repo-relative folder (in this repo) of the seam AL files copied into the checkout. */
  files: text,
  /** Checkout-relative path of the AL file that receives the seam lines. */
  target: text,
  /** Text that marks a target already carrying the seam. */
  marker: text,
  /** AL variable declaration added to the target, without the trailing semicolon. */
  variable: text,
  /** The HttpRequestMessage parameter as it is declared in the target's procedures. */
  requestParameter: text,
  /** The sending procedures of the target that get the seam call. */
  procedures: z.array(z.strictObject({ name: text, method: text })).min(1),
});

const profileSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9-]+$/, 'must be lowercase letters, digits or dashes'),
  name: text,
  shortName: text,
  productCode: text,
  areaPaths: z.array(text).min(1),
  repoDir: text,
  mainAppDir: text,
  mainAppId: guid,
  localizationAppPattern: z.string().regex(/\{cc\}/i, 'must contain {cc} or {CC}'),
  fallbackLocalization: text.optional(),
  /**
   * Video language -> the localization its video is recorded on (`"da-DK": "dk"`). A language
   * that is not listed is recorded on the localization the configuration names.
   */
  languages: z.record(text, text).optional(),
  dataAppIdentity: identitySchema.optional(),
  demoAppSubPaths: z.array(text).default([]),
  requires: z.array(z.array(text).min(1)).default([]),
  activation: activationSchema.optional(),
  /** Azure DevOps repository whose pull requests can supply the demo's code. */
  adoRepository: text.optional(),
  /** Sub-paths of test apps in the repo; never published. */
  testAppSubPaths: z.array(text).default([]),
  /** Repo-relative folder of files overlaid on a PR worktree before building. */
  worktreeOverlay: text.optional(),
  /** Repo-relative path of the ruleset used when compiling. */
  rulesetSubPath: text.optional(),
  /** App sub-path -> repo-relative ruleset replacing rulesetSubPath for that app. */
  rulesetOverrides: z.record(text, text).default({}),
  /** How to add the demo seam to a throwaway checkout so the demo can answer HTTP calls. */
  demoSeam: demoSeamSchema.optional(),
});

export type DemoSeamProfile = z.infer<typeof demoSeamSchema>;
export type AppIdentity = z.infer<typeof identitySchema>;
export type ActivationFragments = z.infer<typeof activationSchema>;
export type ProductProfile = z.infer<typeof profileSchema> & {
  /** Absolute path of the clone; set by the loader, not in the JSON. */
  repoPath: string;
};

/** The localization a video in `language` is recorded on: the product's own for that language, else `fallback`. */
export function localizationFor(product: Pick<ProductProfile, 'languages'>, language: string, fallback: string): string {
  const wanted = language.toLowerCase();
  const hit = Object.entries(product.languages ?? {}).find(([tag]) => tag.toLowerCase() === wanted);
  return hit ? hit[1] : fallback;
}

export interface ProfileIo {
  list: (dir: string) => string[];
  read: (path: string) => string;
}

const fsIo: ProfileIo = {
  list: (dir) => readdirSync(dir),
  read: (path) => readFileSync(path, 'utf-8'),
};

/**
 * Load every `*.json` profile in `productsDir`, sorted by key. A profile's repo
 * is `reposDir/<repoDir>` unless `repoOverrides` names a path for its key.
 * Throws, naming the file, on anything that is not a valid profile.
 */
export function loadProfiles(
  productsDir: string,
  reposDir: string,
  repoOverrides: Record<string, string> = {},
  io: ProfileIo = fsIo,
): ProductProfile[] {
  const profiles: ProductProfile[] = [];
  const fileOfKey = new Map<string, string>();
  const ownerOfArea = new Map<string, string>();

  for (const file of io.list(productsDir).filter((f) => f.toLowerCase().endsWith('.json')).sort()) {
    let raw: unknown;
    try {
      raw = JSON.parse(io.read(join(productsDir, file)).replace(/^﻿/, ''));
    } catch (err) {
      throw new Error(`product profile ${file}: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
    }
    const result = profileSchema.safeParse(raw);
    if (!result.success) {
      const issues = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
      throw new Error(`product profile ${file} is invalid:\n${issues}`);
    }
    const profile = result.data;

    const earlier = fileOfKey.get(profile.key);
    if (earlier) throw new Error(`duplicate product key "${profile.key}" in ${earlier} and ${file}`);
    fileOfKey.set(profile.key, file);

    for (const areaPath of profile.areaPaths) {
      const normalized = areaPath.toLowerCase();
      const owner = ownerOfArea.get(normalized);
      if (owner) throw new Error(`area path "${areaPath}" is claimed by both "${owner}" and "${profile.key}"`);
      ownerOfArea.set(normalized, profile.key);
    }

    const override = repoOverrides[profile.key];
    profiles.push({ ...profile, repoPath: override ? resolve(override) : resolve(reposDir, profile.repoDir) });
  }

  return profiles.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The profile with this key. Throws for a key no profile has. */
export function productByKey(config: { products: ProductProfile[] }, key: string): ProductProfile {
  const product = config.products.find((p) => p.key === key);
  if (!product) {
    const known = config.products.map((p) => p.key).join(', ') || 'none';
    throw new Error(`unknown product "${key}" (configured: ${known})`);
  }
  return product;
}

/** Which products have their repo clone on this machine, and which do not. */
export function presentProducts(
  products: ProductProfile[],
  exists: (path: string) => boolean = existsSync,
): { present: ProductProfile[]; missing: ProductProfile[] } {
  const present = products.filter((p) => exists(p.repoPath));
  return { present, missing: products.filter((p) => !present.includes(p)) };
}

/**
 * Start-up check: warn for each product whose repo is not on this machine (its
 * items will fail with a comment), and throw when no product can be served.
 */
export function checkProducts(
  products: ProductProfile[],
  exists: (path: string) => boolean = existsSync,
  warn: (message: string) => void = (message) => console.warn(message),
): void {
  if (products.length === 0) throw new Error('no product profiles found; add one under PRODUCTS_DIR');
  const { present, missing } = presentProducts(products, exists);
  if (present.length === 0) {
    const tried = missing.map((p) => `${p.key} at ${p.repoPath}`).join(', ');
    throw new Error(`no product repo found (looked for ${tried}); set PRODUCT_REPOS_DIR to the folder with the clones`);
  }
  for (const product of missing) {
    warn(`product ${product.key}: repo not found at ${product.repoPath}; its items will fail`);
  }
}
