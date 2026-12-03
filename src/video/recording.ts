import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { parse } from 'yaml';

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

type TargetRecord = { relative?: unknown; where?: { value?: unknown } };
const targetRecordOf = (step: RecordingStep): TargetRecord | undefined =>
  typeof step['targetRecord'] === 'object' && step['targetRecord'] !== null ? (step['targetRecord'] as TargetRecord) : undefined;

/**
 * `targetRecord.where.value` as text: a non-empty string (trimmed) or a number, else undefined.
 * A number is turned into text as written (10000 -> "10000") and later compared as text.
 */
export function whereValueOf(step: RecordingStep): string | undefined {
  const value = targetRecordOf(step)?.where?.value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return undefined;
}

/** A set-current-row step names its row by count (`relative`) or by a value it shows (`where`). */
function rowStepProblem(step: RecordingStep): string | undefined {
  const record = targetRecordOf(step);
  if (record?.relative !== undefined && record.where !== undefined) return 'set-current-row has both relative and where; use one';
  if (typeof record?.relative !== 'number' && whereValueOf(step) === undefined) {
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
  steps.forEach((step, i) => {
    if (!KNOWN_TYPES.has(step.type)) problems.push(`${label} ${i}: unknown step type "${step.type}"`);
    if (step.type === 'page-shown' && typeof step.runtimeId === 'string') runtimeIds.add(step.runtimeId);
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

export function loadVideoInputs(dir: string): { recording: Recording; hints: StagingHints; narration: Narration } {
  const recordingPath = join(dir, 'recording.yml');
  if (!existsSync(recordingPath)) throw new Error(`recording.yml not found in ${dir}`);
  const recording = parse(readFileSync(recordingPath, 'utf-8')) as Recording;
  // Some editors HTML-escape the <caption> markup; the cursor and staging read it from here.
  for (const step of [...(recording.steps ?? []), ...(Array.isArray(recording.prepare) ? recording.prepare : [])]) {
    if (typeof step.description === 'string') step.description = decodeEntities(step.description);
  }

  const hintsPath = join(dir, 'recording.staging.yml');
  const hints = existsSync(hintsPath) ? ((parse(readFileSync(hintsPath, 'utf-8')) as StagingHints) ?? {}) : {};

  const narration: Narration = {};
  const narrationPath = join(dir, 'narration.yml');
  if (existsSync(narrationPath)) {
    const raw = (parse(readFileSync(narrationPath, 'utf-8')) as { steps?: Record<string, unknown> })?.steps ?? {};
    for (const [key, text] of Object.entries(raw)) {
      const index = Number(key);
      if (Number.isInteger(index) && typeof text === 'string' && text.trim()) narration[index] = text.trim();
    }
  }
  return { recording, hints, narration: narrateFromFilter(narration, recording.steps ?? []) };
}
