import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { DemoSeamProfile, ProductProfile } from '../products/profile.ts';

/**
 * The demo seam: 13 lines added to one AL file of a throwaway checkout (a call at the top
 * of each sending procedure, plus one global variable) and two seam codeunits copied next
 * to it. Nothing in the target is removed or changed.
 */

const REPO_ROOT = join(import.meta.dir, '..', '..');

export interface DemoSeamIo {
  exists(path: string): boolean;
  readText(path: string): string;
  writeText(path: string, text: string): void;
  /** File names in `dir`, not recursive. */
  listFiles(dir: string): string[];
  copyFile(from: string, to: string): void;
  /** Absolute paths of every .al file under `root`. */
  listAlFiles(root: string): string[];
}

export class DemoSeamError extends Error {}

function walkAl(root: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(root)) {
    if (name === '.git') continue;
    const path = join(root, name);
    if (statSync(path).isDirectory()) out.push(...walkAl(path));
    else if (name.toLowerCase().endsWith('.al')) out.push(path);
  }
  return out;
}

const fsIo: DemoSeamIo = {
  exists: (path) => existsSync(path),
  readText: (path) => readFileSync(path, 'utf-8'),
  writeText: (path, text) => writeFileSync(path, text),
  listFiles: (dir) => readdirSync(dir).filter((name) => statSync(join(dir, name)).isFile()),
  copyFile: (from, to) => copyFileSync(from, to),
  listAlFiles: walkAl,
};

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The patched text of the target file. Throws DemoSeamError. */
export function patchSource(source: string, seam: DemoSeamProfile): string {
  if (source.includes(seam.marker)) throw new DemoSeamError(`target already contains ${seam.marker}`);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let out = source;
  for (const { name, method } of seam.procedures) {
    // The header up to the first line that is only `begin`: the seam is the first statement.
    const header = new RegExp(
      `(\\n    procedure ${escapeRegex(name)}\\(${escapeRegex(seam.requestParameter)};[\\s\\S]*?\\n    begin\\r?\\n)`,
    );
    const requestName = seam.requestParameter.split(':')[0]!.trim();
    if (!header.test(out)) throw new DemoSeamError(`procedure ${name} not found`);
    out = out.replace(
      header,
      (_all, head: string) =>
        `${head}        if ${seam.marker}.TryAnswer('${method}', ${requestName}, IHttpFactory) then${eol}            exit(true);${eol}`,
    );
  }
  const end = out.lastIndexOf('}');
  if (end < 0) throw new DemoSeamError('target has no closing brace');
  return `${out.slice(0, end)}${eol}    var${eol}        ${seam.variable};${eol}${out.slice(end)}`;
}

/** Patches the checkout; returns the repo-relative path of the patched file (forward slashes). */
export function applyDemoSeam(product: ProductProfile, worktree: string, io: DemoSeamIo = fsIo): string {
  const seam = product.demoSeam;
  if (!seam) throw new DemoSeamError(`product "${product.key}" has no demo seam`);

  const targetPath = join(worktree, seam.target);
  if (!io.exists(targetPath)) throw new DemoSeamError(`target file not found: ${seam.target}`);
  const patched = patchSource(io.readText(targetPath), seam);

  const filesDir = join(REPO_ROOT, seam.files);
  const seamFiles = io.listFiles(filesDir);
  const ids = new Set<string>();
  for (const file of seamFiles) {
    const match = /^\s*codeunit\s+(\d+)\s/m.exec(io.readText(join(filesDir, file)));
    if (match) ids.add(match[1]!);
  }
  for (const alFile of io.listAlFiles(worktree)) {
    const text = io.readText(alFile);
    for (const id of ids) {
      if (new RegExp(`^\\s*codeunit\\s+${id}\\s`, 'm').test(text)) throw new DemoSeamError(`object id ${id} is already used in ${alFile}`);
    }
  }

  io.writeText(targetPath, patched);
  for (const file of seamFiles) io.copyFile(join(filesDir, file), join(dirname(targetPath), file));
  return seam.target.replace(/\\/g, '/');
}

/** The codeunits the seam adds to the product, as `codeunit <id> "<name>"`, read from its files. */
export function seamObjects(product: ProductProfile, io: DemoSeamIo = fsIo): string[] {
  const seam = product.demoSeam;
  if (!seam) throw new DemoSeamError(`product "${product.key}" has no demo seam`);
  const filesDir = join(REPO_ROOT, seam.files);
  return io
    .listFiles(filesDir)
    .sort()
    .flatMap((file) => {
      const match = /^\s*codeunit\s+(\d+)\s+("[^"]+")/m.exec(io.readText(join(filesDir, file)));
      return match ? [`codeunit ${match[1]} ${match[2]}`] : [];
    });
}
