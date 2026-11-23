import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { AppIdentity } from '../products/profile.ts';

/**
 * The identity a product's app.json lists in `internalsVisibleTo`. An app with
 * that id, name and publisher sees the product's `Access = Internal` objects, so
 * the PTE takes it. It is not an app to install or depend on: none is published.
 * The values come from the product profile (`dataAppIdentity`).
 */

interface AppJson {
  id?: unknown;
  name?: unknown;
  publisher?: unknown;
  dependencies?: Array<{ id?: unknown }>;
  [key: string]: unknown;
}

/**
 * Give the PTE's app.json the product's internal-access identity and drop any dependency on
 * that id, whatever the agent wrote. Returns what it changed (empty when nothing).
 */
export function enforcePteIdentity(
  ptePath: string,
  identity: AppIdentity,
  io: { read: (path: string) => string; write: (path: string, text: string) => void } = {
    read: (path) => readFileSync(path, 'utf-8'),
    write: (path, text) => writeFileSync(path, text),
  },
): string[] {
  const path = join(ptePath, 'app.json');
  const app = JSON.parse(io.read(path).replace(/^﻿/, '')) as AppJson;
  const changes: string[] = [];
  for (const key of ['id', 'name', 'publisher'] as const) {
    if (app[key] !== identity[key]) {
      changes.push(`${key} ${JSON.stringify(app[key] ?? null)} -> ${JSON.stringify(identity[key])}`);
      app[key] = identity[key];
    }
  }
  const deps = app.dependencies ?? [];
  const kept = deps.filter((d) => String(d.id).toLowerCase() !== identity.id.toLowerCase());
  if (kept.length !== deps.length) {
    changes.push(`removed the dependency on ${identity.name}`);
    app.dependencies = kept;
  }
  if (changes.length) io.write(path, `${JSON.stringify(app, null, 2)}\n`);
  return changes;
}
