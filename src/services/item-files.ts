import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { AppConfig, WorkItemRelation } from '../types/index.ts';

/**
 * The files attached to a work item, for a demo whose flow takes a file (a bank statement to
 * import). They are downloaded into the item's `files` folder, where the generate stage reads
 * them and the recorder's upload step gives them to Business Central.
 */

export type AttachedFile = { name: string; url: string; size?: number };

/** A file larger than this is not a demo input (a screen recording, an archive). */
export const MAX_INPUT_FILE_BYTES = 10 * 1024 * 1024;
/** More files than this are not all listed; the newest are kept. */
export const MAX_INPUT_FILES = 20;

/** What the pipeline attaches itself: never an input of the next run. */
const OWN_OUTPUT = [/^recording-script-\d+\.md$/i, /^demo-video-.*\.mp4$/i];

/** A name that is safe as a file name in the item folder. */
const SAFE_NAME = /^[^\\/:*?"<>|\u0000-\u001f]{1,200}$/;

/** The attachments among a work item's relations, in the order Azure DevOps lists them (oldest first). */
export function attachedFiles(relations: WorkItemRelation[] | undefined): AttachedFile[] {
  const files: AttachedFile[] = [];
  for (const relation of relations ?? []) {
    if (relation.rel !== 'AttachedFile') continue;
    const name = relation.attributes?.['name'];
    const size = relation.attributes?.['resourceSize'];
    if (typeof name !== 'string' || name.trim() === '') continue;
    files.push({ name: name.trim(), url: relation.url, ...(typeof size === 'number' ? { size } : {}) });
  }
  return files;
}

/**
 * The attachments that can be inputs of the demo, and a note for each one left out. Of two
 * attachments with one name the later one is taken: it is the corrected file.
 */
export function inputFiles(files: AttachedFile[]): { take: AttachedFile[]; notes: string[] } {
  const notes: string[] = [];
  const byName = new Map<string, AttachedFile>();
  for (const file of files) {
    if (OWN_OUTPUT.some((p) => p.test(file.name))) continue;
    if (!SAFE_NAME.test(file.name) || file.name === '.' || file.name === '..') {
      notes.push(`attachment "${file.name}" was not used: its name cannot be a file name`);
      continue;
    }
    if (file.size !== undefined && file.size > MAX_INPUT_FILE_BYTES) {
      notes.push(`attachment "${file.name}" was not used: it is larger than ${MAX_INPUT_FILE_BYTES / 1024 / 1024} MB`);
      continue;
    }
    byName.delete(file.name.toLowerCase());
    byName.set(file.name.toLowerCase(), file);
  }
  const all = [...byName.values()];
  if (all.length > MAX_INPUT_FILES) notes.push(`only the newest ${MAX_INPUT_FILES} of ${all.length} attachments were used`);
  return { take: all.slice(-MAX_INPUT_FILES), notes };
}

export type ItemFiles = { dir: string; names: string[]; notes: string[] };

/**
 * Downloads the item's input files into `dir`, which is emptied first: the folder holds what the
 * item has now, not what an earlier run saw. A file that cannot be downloaded is left out with a note.
 */
export async function fetchItemFiles(
  config: AppConfig,
  relations: WorkItemRelation[] | undefined,
  dir: string,
  download: (config: AppConfig, url: string) => Promise<Uint8Array>,
): Promise<ItemFiles> {
  const { take, notes } = inputFiles(attachedFiles(relations));
  rmSync(dir, { recursive: true, force: true });
  const names: string[] = [];
  for (const file of take) {
    try {
      const content = await download(config, file.url);
      if (content.byteLength > MAX_INPUT_FILE_BYTES) {
        notes.push(`attachment "${file.name}" was not used: it is larger than ${MAX_INPUT_FILE_BYTES / 1024 / 1024} MB`);
        continue;
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file.name), content);
      names.push(file.name);
    } catch (err) {
      notes.push(`attachment "${file.name}" could not be downloaded: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    }
  }
  return { dir, names, notes };
}
