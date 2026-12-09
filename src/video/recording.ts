import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { parse } from 'yaml';
import { SOURCE_LANGUAGE } from './translations.ts';

/** One step of a BC Page Scripting recording (only the fields we read are typed). */
export type RecordingStep = {
  type: string;
  target?: Array<Record<string, unknown>>;
  source?: { page?: string };
  runtimeId?: string;
  value?: unknown;
  description?: string;
  [k: string]: unknown;
};

export type Recording = {
  name?: string;
  description: string;
  start?: Record<string, unknown>;
  /**
   * Steps played once off camera, from the start page, before the video begins. For one-time slow
   * work that would freeze the picture (item 88846: the first Next of the Bank Account Setup
   * imported setup data for 39 s). They have their own runtimeIds; `steps` can't refer to them.
   */
  prepare?: RecordingStep[];
  steps: RecordingStep[];
};

/** The prepare steps as a recording of their own, or undefined when there are none. */
export function prepareRecording(rec: Recording): Recording | undefined {
  if (!Array.isArray(rec.prepare) || rec.prepare.length === 0) return undefined;
  return {
    name: rec.name,
    description: `${rec.description} — prepare`,
    ...(rec.start ? { start: rec.start } : {}),
    steps: rec.prepare,
  };
}

/** Which FastTab holds each field, by control name (from the AL page source). */
export type StagingHints = { fieldGroups?: Record<string, string> };

/** Narration text per top-level recording step index. */
export type Narration = Record<number, string>;

// From BC's recorder; set-current-row picks a list row, page-closed follows a lookup's OK.
const KNOWN_TYPES = new Set([
  'navigate', 'page-shown', 'page-closed', 'close-page', 'set-current-row', 'filter', 'input', 'focus', 'invoke', 'validate', 'wait', 'scope', 'include',
]);

type TargetRecord = { relative?: unknown; where?: { value?: unknown; sourceValue?: unknown } };
const targetRecordOf = (step: RecordingStep): TargetRecord | undefined =>
  typeof step['targetRecord'] === 'object' && step['targetRecord'] !== null ? (step['targetRecord'] as TargetRecord) : undefined;

/** One value as text: a non-empty string (trimmed) or a number (10000 -> "10000"), else undefined. */
function valueText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return undefined;
}

/**
 * `targetRecord.where.value` as the texts the row must show: one value, or a list of values for a
 * row that no single value tells apart (a list whose key has several fields). Each is a non-empty
 * string or a number, later compared as text. Undefined when there is none or one of them is not a value.
 */
export function whereValuesOf(step: RecordingStep, as: 'value' | 'sourceValue' = 'value'): string[] | undefined {
  const value = targetRecordOf(step)?.where?.[as];
  if (value === undefined) return undefined;
  const list = Array.isArray(value) ? value : [value];
  const texts = list.map(valueText);
  if (texts.length === 0 || texts.some((t) => t === undefined)) return undefined;
  return texts as string[];
}

/**
 * A step that answers a dialog AL code opens without a page: a Confirm, a StrMenu or a Message.
 * The recording names it by words the dialog shows and by the caption of the button to press; the
 * recorder finds the ids BC's engine needs when the dialog is open (see dialog.ts).
 */
export type DialogStep = {
  /** Words the dialog shows: part of its question, or its title (`Confirm`). */
  text: string;
  /** Caption of the button to press: Yes, No, OK, Cancel. */
  button: string;
  /** For a StrMenu: the caption of the option to choose before the button. */
  choose?: string;
  /** The dialog opens only on some data; no dialog means the step is skipped. */
  optional: boolean;
};

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined;
const namesDialog = (step: RecordingStep): boolean => (step.target ?? []).some((t) => 'dialog' in t || 'button' in t);

/** The dialog a step answers; undefined for every other step, and for a dialog step lint rejects. */
export function dialogStepOf(step: RecordingStep): DialogStep | undefined {
  if (!namesDialog(step) || dialogStepProblem(step)) return undefined;
  const choose = text(step['choose']);
  return {
    text: text(step.target![0]!['dialog'])!,
    button: text(step.target![1]!['button'])!,
    ...(choose !== undefined ? { choose } : {}),
    optional: step['optional'] === true,
  };
}

function dialogStepProblem(step: RecordingStep): string | undefined {
  const shape = 'a dialog step is `type: invoke` with target [{dialog: <words it shows>}, {button: <caption>}]';
  const target = step.target ?? [];
  if (step.type !== 'invoke' || target.length !== 2) return shape;
  if (text(target[0]!['dialog']) === undefined || text(target[1]!['button']) === undefined) return shape;
  if (target.some((t) => t['runtimeRef'] !== undefined || t['page'] !== undefined)) return `${shape}; it takes no page and no runtimeRef`;
  if (step['choose'] !== undefined && text(step['choose']) === undefined) return 'choose must be the caption of the option to pick';
  if (step['optional'] !== undefined && typeof step['optional'] !== 'boolean') return 'optional must be true or false';
  return undefined;
}

/** The folder, in the item folder, of the files a recording may give to Business Central. */
export const FILES_DIR = 'files';

const namesUpload = (step: RecordingStep): boolean => (step.target ?? []).some((t) => 'upload' in t);

/**
 * A step that gives a file when Business Central asks for one from the computer. It follows the
 * step that asks (an action, an assist button); the recorder gives the file to the web client's
 * upload dialog (see upload.ts). The file is named without a folder: it lies in the item's
 * `files` folder.
 */
export function uploadStepOf(step: RecordingStep): { file: string } | undefined {
  if (!namesUpload(step) || uploadStepProblem(step)) return undefined;
  return { file: text(step.target![0]!['upload'])! };
}

function uploadStepProblem(step: RecordingStep): string | undefined {
  const shape = 'an upload step is `type: invoke` with target [{upload: <file name>}]';
  const target = step.target ?? [];
  if (step.type !== 'invoke' || target.length !== 1) return shape;
  const file = text(target[0]!['upload']);
  if (file === undefined) return shape;
  if (/[\\/]/.test(file) || file === '.' || file === '..') return `${shape}; "${file}" must be a file name without a folder (the file lies in the item's ${FILES_DIR} folder)`;
  if (Object.keys(target[0]!).length !== 1) return `${shape}; it takes no page and no runtimeRef`;
  return undefined;
}

/** The files the recording's upload steps give, in step order. */
export function uploadedFiles(rec: Recording): string[] {
  return rec.steps.map((s) => uploadStepOf(s)?.file).filter((f): f is string => f !== undefined);
}

/** A set-current-row step names its row by count (`relative`) or by a value it shows (`where`). */
function rowStepProblem(step: RecordingStep): string | undefined {
  const record = targetRecordOf(step);
  if (record?.relative !== undefined && record.where !== undefined) return 'set-current-row has both relative and where; use one';
  if (typeof record?.relative !== 'number' && whereValuesOf(step) === undefined) {
    return 'set-current-row needs targetRecord.relative or targetRecord.where.value';
  }
  return undefined;
}

/** Per-step problems of one step list; `label` names the list in each message. */
function lintSteps(steps: RecordingStep[], label: string): string[] {
  const problems: string[] = [];
  const runtimeIds = new Set<string>();
  // BC's recorder refers to the page that was open when recording started (the start page) by a
  // runtimeRef that no page-shown defines; the first step uses it.
  const startRef = steps[0]?.type !== 'page-shown' ? steps[0]?.target?.[0]?.['runtimeRef'] : undefined;
  if (typeof startRef === 'string') runtimeIds.add(startRef);
  // Modal pages (wizards, lookups) open at each step, by runtimeId, with the page's name.
  const openModals = new Map<string, string>();
  steps.forEach((step, i) => {
    if (!KNOWN_TYPES.has(step.type)) problems.push(`${label} ${i}: unknown step type "${step.type}"`);
    if (step.type === 'page-shown' && typeof step.runtimeId === 'string') runtimeIds.add(step.runtimeId);
    if (step.type === 'page-shown' && step['modal'] === true && typeof step.runtimeId === 'string') {
      openModals.set(step.runtimeId, String(step.source?.page ?? 'a dialog'));
    }
    if (step.type === 'page-closed' && typeof step.runtimeId === 'string') openModals.delete(step.runtimeId);
    if (step.type === 'navigate') {
      // BC's engine refuses to navigate away from a modal page.
      if (openModals.size > 0) {
        problems.push(`${label} ${i}: navigate while "${[...openModals.values()].at(-1)}" is open; a modal page must be closed first (its closing step, then its page-closed)`);
      }
      if (typeof step.target?.[0]?.['page'] !== 'string') problems.push(`${label} ${i}: navigate needs target [{page: <page name>}]`);
    }
    if (namesDialog(step)) {
      const problem = dialogStepProblem(step);
      if (problem) problems.push(`${label} ${i}: ${problem}`);
    }
    if (namesUpload(step)) {
      const problem = uploadStepProblem(step);
      if (problem) problems.push(`${label} ${i}: ${problem}`);
      // The step before it must be the one that asks for the file: nothing else can come between.
      else if (i === 0 || steps[i - 1]!.type !== 'invoke' || namesDialog(steps[i - 1]!) || namesUpload(steps[i - 1]!)) {
        problems.push(`${label} ${i}: an upload step comes right after the invoke step that asks for the file (the action or the assist button)`);
      }
      // The steps before the video run without the recorder's own steps.
      if (label !== 'step') problems.push(`${label} ${i}: a file cannot be given in the prepare steps`);
    }
    for (const t of step.target ?? []) {
      const ref = t['runtimeRef'];
      if (typeof ref === 'string' && !runtimeIds.has(ref)) {
        problems.push(`${label} ${i}: runtimeRef "${ref}" has no earlier page-shown runtimeId`);
      }
    }
    if ((step.type === 'input' || step.type === 'validate') && step.value === undefined) {
      problems.push(`${label} ${i}: ${step.type} step has no value`);
    }
    const rowProblem = step.type === 'set-current-row' ? rowStepProblem(step) : undefined;
    if (rowProblem) problems.push(`${label} ${i}: ${rowProblem}`);
  });
  return problems;
}

/** Problems that would make BC's engine skip or misreport steps. Empty = fine. */
export function lintRecording(rec: Recording): string[] {
  const problems = lintSteps(rec.steps, 'step');
  if (rec.prepare !== undefined) {
    // Each list is played in its own session, so a runtimeRef counts only within its own list.
    if (!Array.isArray(rec.prepare)) problems.push('prepare must be a list of steps');
    else problems.push(...lintSteps(rec.prepare, 'prepare step'));
  }
  // A flow that ends on a link out of BC (a bank's login opened by a drill-down) has no outcome
  // left to validate inside BC.
  const last = rec.steps.at(-1);
  const endsOnLinkOut = last?.type === 'invoke' && last['invokeType'] === 'DrillDown';
  if (!endsOnLinkOut && !rec.steps.some((s) => s.type === 'validate')) {
    problems.push('no validate step: the recording must prove the demo outcome');
  }
  return problems;
}

const filtersList = (step: RecordingStep | undefined): boolean =>
  step !== undefined && (step.type === 'filter' || (step.target ?? []).some((t) => t['scope'] === 'filter'));

/**
 * Filtering a list down to a record is part of opening it. Narration keyed to the step after the
 * filter steps moves to the first of them, so the voice starts with the picture instead of after
 * seconds of silent filtering.
 */
export function narrateFromFilter(narration: Narration, steps: RecordingStep[]): Narration {
  const out: Narration = {};
  for (const [key, text] of Object.entries(narration)) {
    const index = Number(key);
    let first = index;
    while (first > 0 && filtersList(steps[first - 1])) first--;
    // Filter steps that have their own narration already carry the voice.
    const narrated = Array.from({ length: index - first }, (_, i) => first + i).some((i) => narration[i] !== undefined);
    out[narrated ? index : first] = text;
  }
  return out;
}

/** Read recording.yml (required), recording.staging.yml and narration.yml (optional) from an item folder. */
/** `&lt;caption&gt;` -> `<caption>` (and &amp; &quot; &#39;). */
export function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** The narration file of a language: `narration.yml` as written, `narration.<tag>.yml` for another language. */
export function narrationFile(language?: string): string {
  return language && language.toLowerCase() !== SOURCE_LANGUAGE.toLowerCase() ? `narration.${language}.yml` : 'narration.yml';
}

/** The narration texts of one file by step index; empty when the file is not there. */
export function readNarration(path: string): Narration {
  const narration: Narration = {};
  if (!existsSync(path)) return narration;
  const raw = (parse(readFileSync(path, 'utf-8')) as { steps?: Record<string, unknown> } | null)?.steps ?? {};
  for (const [key, text] of Object.entries(raw)) {
    const index = Number(key);
    if (Number.isInteger(index) && typeof text === 'string' && text.trim()) narration[index] = text.trim();
  }
  return narration;
}

/**
 * Problems of a narration in another language against the one it was made from: it must speak at
 * exactly the same steps, or the voice and the picture no longer belong together. Empty = fine.
 */
export function checkLocalizedNarration(dir: string, language: string): string[] {
  const file = narrationFile(language);
  const source = readNarration(join(dir, 'narration.yml'));
  if (Object.keys(source).length === 0) return [];
  if (!existsSync(join(dir, file))) return [`${file} was not written`];
  let local: Narration;
  try {
    local = readNarration(join(dir, file));
  } catch (err) {
    return [`${file} cannot be read: ${err instanceof Error ? err.message : String(err)}`];
  }
  const problems: string[] = [];
  const missing = Object.keys(source).filter((k) => local[Number(k)] === undefined);
  const extra = Object.keys(local).filter((k) => source[Number(k)] === undefined);
  if (missing.length) problems.push(`${file} has no text for step(s) ${missing.join(', ')}`);
  if (extra.length) problems.push(`${file} has text for step(s) ${extra.join(', ')} that narration.yml does not narrate`);
  return problems;
}

/**
 * `language`: the language of the video. Another language than recordings are written in reads its
 * own narration file, and a narrated recording without that file is an error: an English voice on
 * a Danish screen is not a video to deliver.
 */
export function loadVideoInputs(dir: string, language?: string): { recording: Recording; hints: StagingHints; narration: Narration } {
  const recordingPath = join(dir, 'recording.yml');
  if (!existsSync(recordingPath)) throw new Error(`recording.yml not found in ${dir}`);
  const recording = parse(readFileSync(recordingPath, 'utf-8')) as Recording;
  // Some editors HTML-escape the <caption> markup; the cursor and staging read it from here.
  for (const step of [...(recording.steps ?? []), ...(Array.isArray(recording.prepare) ? recording.prepare : [])]) {
    if (typeof step.description === 'string') step.description = decodeEntities(step.description);
  }

  const hintsPath = join(dir, 'recording.staging.yml');
  const hints = existsSync(hintsPath) ? ((parse(readFileSync(hintsPath, 'utf-8')) as StagingHints) ?? {}) : {};

  const file = narrationFile(language);
  if (file !== 'narration.yml' && !existsSync(join(dir, file)) && Object.keys(readNarration(join(dir, 'narration.yml'))).length > 0) {
    throw new Error(`${file} not found in ${dir}: the narration has not been put in ${language}`);
  }
  const narration = readNarration(join(dir, file));
  return { recording, hints, narration: narrateFromFilter(narration, recording.steps ?? []) };
}
