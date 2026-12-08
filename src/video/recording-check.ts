import { existsSync, writeFileSync } from 'fs';
import { join } from 'path';
import { stringify } from 'yaml';
import { FILES_DIR, lintRecording, loadVideoInputs, prepareRecording, uploadedFiles } from './recording.ts';
import { fieldGroupsFor, lintRecordingNames } from './symbols.ts';
import type { SymbolIndex } from './symbols.ts';

/** Where a PTE's symbols live: its own folder (its pages) and .alpackages (everything it builds against). */
export function symbolDirsFor(ptePath: string): string[] {
  return [join(ptePath, '.alpackages'), ptePath];
}

/** One problem per file an upload step names that is not in the item's files folder. */
export function missingFiles(itemDir: string, files: string[]): string[] {
  return [...new Set(files)]
    .filter((file) => !existsSync(join(itemDir, FILES_DIR, file)))
    .map((file) => `upload: "${file}" is not in the item's ${FILES_DIR} folder; a recording can give only a file attached to the work item`);
}

/**
 * Full pre-recording check: step structure plus every page/field/action/repeater
 * name against the symbols. When clean, writes recording.staging.yml (FastTab
 * hints) from the symbols, so nobody has to author it. Returns the problems.
 */
export function checkRecording(itemDir: string, index: SymbolIndex): string[] {
  let recording;
  try {
    recording = loadVideoInputs(itemDir).recording;
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
  const problems = [...lintRecording(recording), ...lintRecordingNames(recording, index)];
  // The prepare steps run off camera, but against the same pages: their names are checked too.
  const prepare = prepareRecording(recording);
  if (prepare) problems.push(...lintRecordingNames(prepare, index).map((p) => `prepare ${p}`));
  problems.push(...missingFiles(itemDir, uploadedFiles(recording)));
  if (problems.length === 0) {
    writeFileSync(join(itemDir, 'recording.staging.yml'), stringify(fieldGroupsFor(recording, index)));
  }
  return problems;
}
