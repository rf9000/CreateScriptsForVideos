import { fieldValueCaption, fieldValueNumber, groupCaption } from './captions.ts';
import { localDate, localNumber } from './formats.ts';
import { whereValuesOf } from './recording.ts';
import type { Recording, RecordingStep, StagingHints } from './recording.ts';
import { fieldOfStep, loadSymbolIndex, pageOfStep } from './symbols.ts';
import type { PageSymbols, SymbolIndex } from './symbols.ts';
import { loadTranslations, SOURCE_LANGUAGE } from './translations.ts';
import type { Translations } from './translations.ts';

/**
 * A recording is written once, against the source language. Its page, field and action names are
 * AL names and play in every language; the values it gives to enum and option fields are captions,
 * and Business Central takes only the caption of the language it runs in (another language's is
 * rejected as "not a valid value", and the engine reports no error). This turns those values into
 * the captions of the language the recording is played in.
 *
 * The same holds for numbers and dates: Business Central reads them by the region of the user, so
 * the values a recording gives to number and date fields are put in the region's form.
 *
 * A row picked by a value is found by what its cells show, so a caption that names a row is put
 * in the language too.
 */

/** One value that was changed, for the log. */
export type LocalizedValue = { list: 'steps' | 'prepare'; step: number; field: string; from: string; to: string };

/** Field types whose value is a number the user types in the region's form. */
const NUMBER_TYPES = new Set(['Decimal', 'Integer', 'BigInteger']);

/**
 * A value that names a row is what one of the row's cells shows, and the step does not say which
 * column. When the value is a caption of an enum or option field of the page, and every such
 * field gives it the same caption in the language, that caption is what the row shows. Returns
 * the fields that agree and the caption, or undefined (a key, a text, or fields that disagree).
 */
function rowValueCaption(index: SymbolIndex, page: PageSymbols, value: string, translations: Translations): { fields: string[]; text: string } | undefined {
  const fields: string[] = [];
  const texts = new Set<string>();
  for (const field of page.fields.keys()) {
    const caption = fieldValueCaption(index, page, field, value, translations);
    if (!caption?.translated) continue;
    fields.push(field);
    texts.add(caption.text);
  }
  if (texts.size !== 1) return undefined;
  return { fields, text: [...texts][0]! };
}

/**
 * A row pick by value with its captions in the language. The values as written are kept in
 * `where.sourceValue`: the recorder looks for them when no row shows the language's.
 */
function localizeRowPick(step: RecordingStep, i: number, list: LocalizedValue['list'], index: SymbolIndex, translations: Translations, changes: LocalizedValue[]): RecordingStep {
  const record = step['targetRecord'] as { relative?: unknown; where?: Record<string, unknown> } | undefined;
  const values = record?.relative === undefined ? whereValuesOf(step) : undefined;
  const page = values ? pageOfStep(step, index) : undefined;
  if (!record?.where || !values || !page) return step;
  const local = values.map((value) => {
    const caption = rowValueCaption(index, page, value, translations);
    if (!caption || caption.text === value) return value;
    changes.push({ list, step: i, field: caption.fields.join(', '), from: value, to: caption.text });
    return caption.text;
  });
  if (local.every((v, at) => v === values[at])) return step;
  const wasList = Array.isArray(record.where['value']);
  return { ...step, targetRecord: { ...record, where: { ...record.where, value: wasList ? local : local[0], sourceValue: record.where['value'] } } };
}

function localizeSteps(steps: RecordingStep[], list: LocalizedValue['list'], index: SymbolIndex, translations: Translations, changes: LocalizedValue[]): RecordingStep[] {
  return steps.map((step, i) => {
    if (step.type === 'set-current-row') return localizeRowPick(step, i, list, index, translations, changes);
    if (step.type !== 'input' && step.type !== 'validate') return step;
    // A value typed into the filter pane too: a filter on an option column takes only the caption
    // of the client's language, and finds no row with another.
    const at = fieldOfStep(step, index, true);
    if (!at) return step;
    const type = at.page.fields.get(at.field)?.type ?? '';
    let to: string | undefined;
    if (NUMBER_TYPES.has(type)) to = localNumber(step.value, translations.language);
    else if (type === 'Date') to = localDate(step.value, translations.language);
    else if (typeof step.value === 'string') {
      const caption = fieldValueCaption(index, at.page, at.field, step.value, translations);
      if (caption?.translated) to = caption.text;
    }
    if (to === undefined || to === step.value) return step;
    changes.push({ list, step: i, field: at.field, from: String(step.value), to });
    return { ...step, value: to };
  });
}

/**
 * The FastTab of every field the recording touches, by the caption the FastTab shows in the
 * language: staging finds a FastTab on screen by its caption.
 */
export function localizeHints(rec: Recording, index: SymbolIndex, translations: Translations): StagingHints {
  const fieldGroups: Record<string, string> = {};
  for (const step of [...rec.steps, ...(Array.isArray(rec.prepare) ? rec.prepare : [])]) {
    const at = fieldOfStep(step, index);
    const caption = at ? groupCaption(index, at.page, at.field, translations) : undefined;
    if (at && caption) fieldGroups[at.field] = caption.text;
  }
  return { fieldGroups };
}

/** The recording with every enum, option, number and date value as the given language writes it; the input is not changed. */
export function localizeRecording(rec: Recording, index: SymbolIndex, translations: Translations): { recording: Recording; changes: LocalizedValue[] } {
  const changes: LocalizedValue[] = [];
  const recording: Recording = { ...rec, steps: localizeSteps(rec.steps, 'steps', index, translations, changes) };
  if (Array.isArray(rec.prepare)) recording.prepare = localizeSteps(rec.prepare, 'prepare', index, translations, changes);
  return { recording, changes };
}

/**
 * For every step that checks an enum or option field: the number the field stores for the value
 * the step expects. Business Central's engine reads some of these fields (a column that cannot be
 * edited) as that number instead of the caption, in every language, and then reports a right value
 * as wrong; the recorder checks such a step again with the number (a real number: the engine
 * never finds a text equal to it).
 */
export function storedNumbers(rec: Recording, index: SymbolIndex): Map<number, number> {
  const numbers = new Map<number, number>();
  rec.steps.forEach((step, i) => {
    if (step.type !== 'validate' || typeof step.value !== 'string') return;
    const at = fieldOfStep(step, index);
    const n = at ? fieldValueNumber(index, at.page, at.field, step.value) : undefined;
    if (n !== undefined) numbers.set(i, n);
  });
  return numbers;
}

/** The same, with the symbols read from the packages in `dirs`. Empty when they cannot be read. */
export function storedNumbersFromPackages(rec: Recording, dirs: string[]): Map<number, number> {
  try {
    return storedNumbers(rec, loadSymbolIndex(dirs));
  } catch {
    return new Map();
  }
}

/**
 * The recording for one language, with symbols and translations read from the packages in `dirs`.
 * The packages must come from the environment the recording is played on: a localized
 * environment's Microsoft packages carry its language, the W1 packages do not.
 */
export function localizeFromPackages(rec: Recording, dirs: string[], language: string): { recording: Recording; changes: LocalizedValue[]; hints?: StagingHints } {
  if (language.toLowerCase() === SOURCE_LANGUAGE.toLowerCase()) return { recording: rec, changes: [] };
  const index = loadSymbolIndex(dirs);
  const translations = loadTranslations(dirs, language);
  // Without them every value would be played as written and fail somewhere in the recording.
  if (translations.units.size === 0) {
    throw new Error(`no ${language} captions in the symbol packages (${dirs.join(', ')}): the packages of the environment the video is recorded on must be there`);
  }
  return { ...localizeRecording(rec, index, translations), hints: localizeHints(rec, index, translations) };
}
