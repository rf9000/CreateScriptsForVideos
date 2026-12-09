import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { strFromU8, unzipSync } from 'fflate';
import { localDate, localNumber } from './formats.ts';
import type { Recording, RecordingStep, StagingHints } from './recording.ts';
import { SOURCE_LANGUAGE } from './translations.ts';

/**
 * Page names, field names, action names and repeaters exactly as Business
 * Central knows them, read from the compiled symbol packages (.app) the deploy
 * stage downloads (Microsoft base app included) and merged with page
 * extensions. Recordings must use these names, so a recording can be checked
 * before anything is recorded.
 */

export type PageSymbols = {
  id: number;
  name: string;
  /** The page's own caption (its title on screen), when it sets one. */
  caption?: string;
  /**
   * The page is in Business Central's search (it sets UsageCategory). Only such a page can be
   * opened by name with a `navigate` step; any other is reached from a page that links to it.
   */
  searchable?: boolean;
  /** Id of the table the page shows; a field without its own caption takes the table field's. */
  sourceTable?: number;
  /** Field control name -> caption (when the page sets one) and its FastTab. */
  fields: Map<string, FieldSymbol>;
  /** `owner`: the page extension that adds the action. */
  actions: Map<string, { caption?: string; owner?: string }>;
  repeaters: Set<string>;
  /** Part control name -> the id of the page it shows (e.g. a wizard's list part). */
  parts: Map<string, number>;
};

/** A field control: caption, FastTab, the repeater it is a column of, data type (Enum/Option/...), and its Editable expression if any. */
export type FieldSymbol = {
  caption?: string; group?: string; repeater?: string; type?: string; enumName?: string; editable?: string;
  /** The FastTab's AL name, and the page extension that adds the FastTab; `group` is its caption. */
  groupName?: string; groupOwner?: string;
  /** The table field the control shows, from a plain `Rec."Field"` source expression. */
  source?: string;
  /** The page extension that adds the control. */
  owner?: string;
  /** An option field's value names, in dropdown order. */
  optionMembers?: string[];
  /** The control's own OptionCaption (comma list), when it sets one; else the table field's applies. */
  optionCaption?: string;
};

/** A table field; `owner` is the table extension that adds it. */
export type TableFieldSymbol = {
  name: string; caption?: string; owner?: string;
  /** An option field's value names and their captions (comma list), in dropdown order. */
  optionMembers?: string[]; optionCaption?: string;
};

/** A table with its fields by lower-case name, table extensions merged in. */
export type TableSymbols = { id: number; name: string; fields: Map<string, TableFieldSymbol> };

/** An enum value; `owner` is the enum extension that adds it. */
export type EnumValueSymbol = { name: string; caption?: string; owner?: string; ordinal?: number };

export type SymbolIndex = {
  pages: Map<string, PageSymbols>;
  /** Enum name (lower case) -> its values, for suggesting captions. */
  enums: Map<string, EnumValueSymbol[]>;
  /** Enum name (lower case) -> the name as declared. */
  enumNames: Map<string, string>;
  tables: Map<number, TableSymbols>;
};

/** Actions BC generates itself; they are not declared in AL, so symbols don't list them. */
export const BUILT_IN_ACTIONS = new Set(['Control_New', 'Control_Edit', 'Control_Delete', 'Control_View', 'Control_Refresh']);

const KIND_GROUP = 1;
const KIND_REPEATER = 3;
const KIND_PART = 6;
const KIND_FIELD = 8;

type Json = Record<string, any>;

const propertyOf = (node: Json, name: string): string | undefined =>
  (node['Properties'] as Json[] | undefined)?.find((p) => p['Name'] === name)?.['Value'];

const captionOf = (node: Json): string | undefined => propertyOf(node, 'Caption');

/** Option value names and captions of a field or control, when it is an option. */
/** The number an enum value is stored as. The symbols leave out an ordinal of 0. */
function ordinalOf(value: Json): { ordinal: number } {
  const n = value['Ordinal'];
  return { ordinal: typeof n === 'number' && Number.isInteger(n) ? n : 0 };
}

function optionsOf(node: Json): { optionMembers?: string[]; optionCaption?: string } {
  const members = node['TypeDefinition']?.['OptionMembers'];
  const caption = propertyOf(node, 'OptionCaption');
  return {
    ...(Array.isArray(members) ? { optionMembers: members.map(String) } : {}),
    ...(typeof caption === 'string' ? { optionCaption: caption } : {}),
  };
}

/** A comma list of option captions as the values it names, by position. */
export const splitOptions = (list: string): string[] => list.split(',').map((v) => v.trim());

/** `Rec."Split By"` or `Rec.Code` -> the field name; anything else is not a plain table field. */
export function sourceField(expr: string | undefined): string | undefined {
  const m = /^\s*(?:Rec\.)?(?:"([^"]+)"|([A-Za-z_]\w*))\s*$/.exec(expr ?? '');
  return m ? (m[1] ?? m[2]) : undefined;
}

/** TargetObject looks like "#<app hash>#Bank Account Card". */
const targetName = (ext: Json) => String(ext['TargetObject'] ?? '').split('#').pop()!.toLowerCase();

/** SymbolReference.json from a .app (NAVX header, then a zip). */
export function readSymbolReference(app: Uint8Array): unknown {
  let start = -1;
  for (let i = 0; i < app.length - 3; i++) {
    if (app[i] === 0x50 && app[i + 1] === 0x4b && app[i + 2] === 0x03 && app[i + 3] === 0x04) {
      start = i;
      break;
    }
  }
  if (start < 0) throw new Error('not a .app package (no zip content)');
  const files = unzipSync(app.subarray(start), { filter: (f) => f.name === 'SymbolReference.json' });
  const bytes = files['SymbolReference.json'];
  if (!bytes) throw new Error('package has no SymbolReference.json');
  let text = strFromU8(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return JSON.parse(text);
}

function collect(ns: Json, key: string, out: Json[]): void {
  for (const item of (ns[key] as Json[] | undefined) ?? []) out.push(item);
  for (const child of (ns['Namespaces'] as Json[] | undefined) ?? []) collect(child, key, out);
}

type GroupRef = { name: string; owner?: string };

function addControls(page: PageSymbols, controls: Json[] | undefined, group?: string, repeater?: string, owner?: string, groupRef?: GroupRef): void {
  for (const c of controls ?? []) {
    if (c['Kind'] === KIND_FIELD) {
      const editable = propertyOf(c, 'Editable');
      const source = sourceField(propertyOf(c, 'SourceExpression'));
      page.fields.set(c['Name'], {
        caption: captionOf(c), group,
        ...(groupRef ? { groupName: groupRef.name, ...(groupRef.owner ? { groupOwner: groupRef.owner } : {}) } : {}),
        ...(repeater ? { repeater } : {}),
        type: c['TypeDefinition']?.['Name'], enumName: c['TypeDefinition']?.['Subtype']?.['Name'],
        ...(typeof editable === 'string' ? { editable } : {}),
        ...(source ? { source } : {}),
        ...(owner ? { owner } : {}),
        ...optionsOf(c),
      });
    }
    if (c['Kind'] === KIND_REPEATER) page.repeaters.add(c['Name']);
    if (c['Kind'] === KIND_PART && typeof c['RelatedPagePartId']?.['Id'] === 'number') page.parts.set(c['Name'], c['RelatedPagePartId']['Id']);
    // The first group below the page root is the FastTab.
    const childGroup = group ?? (c['Kind'] === KIND_GROUP ? (captionOf(c) ?? c['Name']) : undefined);
    const childRef = groupRef ?? (group === undefined && c['Kind'] === KIND_GROUP ? { name: c['Name'], ...(owner ? { owner } : {}) } : undefined);
    addControls(page, c['Controls'], childGroup, c['Kind'] === KIND_REPEATER ? c['Name'] : repeater, owner, childRef);
  }
}

function addActions(page: PageSymbols, actions: Json[] | undefined, owner?: string): void {
  for (const a of actions ?? []) {
    if (a['Name']) page.actions.set(a['Name'], { caption: captionOf(a), ...(owner ? { owner } : {}) });
    addActions(page, a['Actions'], owner);
  }
}

function addTableFields(table: TableSymbols, fields: Json[] | undefined, owner?: string): void {
  for (const f of fields ?? []) {
    if (f['Name']) table.fields.set(String(f['Name']).toLowerCase(), { name: f['Name'], caption: captionOf(f), ...(owner ? { owner } : {}), ...optionsOf(f) });
  }
}

/** Index pages from SymbolReference objects; page extensions are merged into their target pages. */
export function buildIndex(refs: unknown[]): SymbolIndex {
  const pages = new Map<string, PageSymbols>();
  const enums: SymbolIndex['enums'] = new Map();
  const enumNames: SymbolIndex['enumNames'] = new Map();
  const tables: SymbolIndex['tables'] = new Map();
  const extensions: Json[] = [];
  const enumExtensions: Json[] = [];
  const tableExtensions: Json[] = [];
  for (const ref of refs as Json[]) {
    const enumTypes: Json[] = [];
    collect(ref, 'EnumTypes', enumTypes);
    for (const e of enumTypes) {
      enums.set(String(e['Name']).toLowerCase(), ((e['Values'] as Json[] | undefined) ?? []).map((v) => ({ name: v['Name'], caption: captionOf(v), ...ordinalOf(v) })));
      enumNames.set(String(e['Name']).toLowerCase(), e['Name']);
    }
    collect(ref, 'EnumExtensionTypes', enumExtensions);
    const foundTables: Json[] = [];
    collect(ref, 'Tables', foundTables);
    for (const t of foundTables) {
      const table: TableSymbols = { id: t['Id'], name: t['Name'], fields: new Map() };
      addTableFields(table, t['Fields']);
      tables.set(table.id, table);
    }
    collect(ref, 'TableExtensions', tableExtensions);
    const found: Json[] = [];
    collect(ref, 'Pages', found);
    for (const p of found) {
      const sourceTable = Number(propertyOf(p, 'SourceTable'));
      const usage = propertyOf(p, 'UsageCategory');
      const page: PageSymbols = {
        id: p['Id'], name: p['Name'], caption: captionOf(p),
        ...(Number.isInteger(sourceTable) && sourceTable > 0 ? { sourceTable } : {}),
        ...(usage !== undefined && usage !== '' && usage.toLowerCase() !== 'none' ? { searchable: true } : {}),
        fields: new Map(), actions: new Map(), repeaters: new Set(), parts: new Map(),
      };
      addControls(page, p['Controls']);
      addActions(page, p['Actions']);
      pages.set(String(p['Name']).toLowerCase(), page);
    }
    collect(ref, 'PageExtensions', extensions);
  }
  for (const ext of enumExtensions) {
    const values = enums.get(targetName(ext));
    for (const v of (ext['Values'] as Json[] | undefined) ?? []) values?.push({ name: v['Name'], caption: captionOf(v), owner: ext['Name'], ...ordinalOf(v) });
  }
  const tablesByName = new Map([...tables.values()].map((t) => [t.name.toLowerCase(), t]));
  for (const ext of tableExtensions) {
    const table = tablesByName.get(targetName(ext));
    if (table) addTableFields(table, ext['Fields'], ext['Name']);
  }
  for (const ext of extensions) {
    const page = pages.get(targetName(ext));
    if (!page) continue;
    for (const change of (ext['ControlChanges'] as Json[] | undefined) ?? []) {
      const anchor = String(change['Anchor'] ?? '');
      const beside = page.fields.get(anchor);
      const group = beside?.group ?? anchor;
      // Next to a field: that field's FastTab. Else the anchor is a FastTab of the page itself.
      const groupRef: GroupRef | undefined = beside
        ? (beside.groupName ? { name: beside.groupName, ...(beside.groupOwner ? { owner: beside.groupOwner } : {}) } : undefined)
        : (anchor ? { name: anchor } : undefined);
      // Controls added to a repeater, or next to one of its columns, are columns of it too.
      const repeater = page.repeaters.has(anchor) ? anchor : page.fields.get(anchor)?.repeater;
      addControls(page, change['Controls'], group || undefined, repeater, ext['Name'], groupRef);
    }
    for (const change of (ext['ActionChanges'] as Json[] | undefined) ?? []) addActions(page, change['Actions'], ext['Name']);
  }
  return { pages, enums, enumNames, tables };
}

/** Index every .app in the given folders (missing folders are skipped). */
export function loadSymbolIndex(dirs: string[]): SymbolIndex {
  const refs: unknown[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.app'))) {
      try {
        refs.push(readSymbolReference(new Uint8Array(readFileSync(join(dir, file)))));
      } catch {
        // runtime packages without symbols: skip
      }
    }
  }
  return buildIndex(refs);
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

/** Closest real name: same caption, same name ignoring spaces/case, or a small typo. */
function suggest(wanted: string, candidates: Array<{ name: string; caption?: string }>): string | undefined {
  const w = squash(wanted);
  const byCaption = candidates.find((c) => c.caption && squash(c.caption) === w);
  if (byCaption) return byCaption.name;
  const bySquash = candidates.find((c) => squash(c.name) === w);
  if (bySquash) return bySquash.name;
  let best: { name: string; d: number } | undefined;
  for (const c of candidates) {
    const d = distance(w, squash(c.name));
    if (d <= 3 && (!best || d < best.d)) best = { name: c.name, d };
  }
  return best?.name;
}

const hint = (s?: string) => (s ? ` (did you mean "${s}"?)` : '');

/** `Rec."Split By" = Rec."Split By"::"Fixed Amount"` -> { field: 'Split By', value: 'Fixed Amount' }. */
export function editableWhen(expr: string): { field: string; value: string } | undefined {
  const m = /^\s*Rec\.(?:"([^"]+)"|(\w+))\s*=\s*Rec\.(?:"[^"]+"|\w+)::(?:"([^"]+)"|(\w+))\s*$/.exec(expr);
  return m ? { field: (m[1] ?? m[2])!, value: (m[3] ?? m[4])! } : undefined;
}

/**
 * A value written in a form the engine or the recorder does not read: a number or date written
 * another way than recordings write them (`1.234,56`, `31-12-2026`; a recording is played in
 * several languages, and the recorder converts only the one known form), or a Boolean as text.
 */
export function valueShapeProblem(type: string | undefined, value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') return undefined;
  if ((type === 'Decimal' || type === 'Integer' || type === 'BigInteger') && /^-?[\d.,\s]*\d[\d.,\s]*$/.test(text) && localNumber(text, SOURCE_LANGUAGE) === undefined) {
    return `is a number field; write the value with a decimal point and no other signs (1234.56), not "${text}"`;
  }
  // The engine compares a Boolean field with a real true or false; the text "true" never equals it,
  // and its message shows the two alike (`Expected "true", but got "true"`).
  if (type === 'Boolean') {
    return `is a Boolean field; write true or false without quotes, not "${text}"`;
  }
  if (type === 'Date' && /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(text) && localDate(text, SOURCE_LANGUAGE) === undefined) {
    return `is a date field; write the date as month/day/year (12/31/2026) or year-month-day (2026-12-31), not "${text}"`;
  }
  return undefined;
}

const isNumberValue = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v.trim()));

const pageById = (index: SymbolIndex, id: number) => [...index.pages.values()].find((p) => p.id === id);

/** A page whose part shows `page`, among the pages the recording uses. */
function hostOf(page: PageSymbols, used: Set<string>, index: SymbolIndex): { host: PageSymbols; part: string } | undefined {
  for (const name of used) {
    const host = index.pages.get(name);
    for (const [part, id] of host?.parts ?? []) if (id === page.id) return { host: host!, part };
  }
  return undefined;
}

/** Names in a recording that BC won't find. Empty = all names exist. */
export function lintRecordingNames(rec: Recording, index: SymbolIndex): string[] {
  const problems: string[] = [];
  const allPages = [...index.pages.values()].map((p) => ({ name: p.name }));
  const used = new Set<string>();
  for (const step of rec.steps) {
    const name = (step.source?.page ?? step.target?.find((t) => t['page'])?.['page']) as string | undefined;
    if (name) used.add(name.toLowerCase());
  }
  // Values the recording has typed so far, per page (the part's page for lines), for Editable rules.
  const typed = new Map<string, Map<string, string>>();
  rec.steps.forEach((step, i) => {
    if (step.type === 'page-shown') {
      const name = step.source?.page;
      // Dialogs (confirmations, system pages) are not all in the symbols.
      if (name && step['modal'] !== true && !index.pages.has(name.toLowerCase())) {
        problems.push(`step ${i}: page "${name}" not found in the symbols${hint(suggest(name, allPages))}`);
      }
      const shown = name ? index.pages.get(name.toLowerCase()) : undefined;
      const inside = shown ? hostOf(shown, used, index) : undefined;
      if (inside) {
        problems.push(
          `step ${i}: "${shown!.name}" is not a page that opens; it is part "${inside.part}" of "${inside.host.name}". ` +
            `Drop this page-shown and target it as [{page: "${inside.host.name}"}, {part: "${inside.part}"}, ...]`,
        );
      }
      return;
    }
    const pageName = step.target?.find((t) => t['page'])?.['page'] as string | undefined;
    if (!pageName) return;
    let page = index.pages.get(pageName.toLowerCase());
    if (!page) {
      problems.push(`step ${i}: page "${pageName}" not found in the symbols${hint(suggest(pageName, allPages))}`);
      return;
    }
    // `navigate` to a page by name goes through Business Central's search, which lists only the
    // pages that set UsageCategory. For any other page the engine stays where it is and reports
    // nothing; the next step then fails on the wrong page.
    if (step.type === 'navigate' && step.target!.length === 1 && !page.searchable) {
      problems.push(
        `step ${i}: navigate cannot open "${page.name}": it is not in Business Central's search (no UsageCategory). ` +
          `When it is still open under the current page, go back to it by closing the pages above it (close-page, then page-closed). ` +
          `Otherwise open it the way a user does, from a page that links to it`,
      );
    }
    for (const t of step.target ?? []) {
      const part = t['part'] as string | undefined;
      if (part) {
        const id = page.parts.get(part);
        if (id === undefined) {
          problems.push(`step ${i}: part "${part}" is not on page "${page.name}"${hint(suggest(part, [...page.parts.keys()].map((name) => ({ name }))))}`);
          return;
        }
        const inner = pageById(index, id);
        if (!inner) return; // the part's page isn't in the symbols; nothing more to check
        page = inner;
        continue;
      }
      // BC's recorder names the part's page right after the part.
      const inner = t['page'] as string | undefined;
      if (inner && t !== step.target![0]) {
        if (inner.toLowerCase() !== page.name.toLowerCase()) {
          problems.push(`step ${i}: page "${inner}" after the part is not the part's page "${page.name}"`);
          return;
        }
        continue;
      }
      const field = t['field'] as string | undefined;
      const action = t['action'] as string | undefined;
      const repeater = t['repeater'] as string | undefined;
      if (field && t['scope'] !== 'filter' && !page.fields.has(field)) {
        const cands = [...page.fields].map(([name, f]) => ({ name, caption: f.caption }));
        problems.push(`step ${i}: field "${field}" is not on page "${page.name}"${hint(suggest(field, cands))}`);
      }
      const symbol = field && t['scope'] !== 'filter' ? page.fields.get(field) : undefined;
      // A column is reached through its repeater. Without it BC's engine looks for a field on the
      // page itself and fails with "Field '<name>' was not found" (item 83383, the last step).
      if (symbol?.repeater && !step.target!.some((x) => x['repeater'])) {
        problems.push(
          `step ${i}: field "${field}" is a column of repeater "${symbol.repeater}" on page "${page.name}"; ` +
            `target it as [{page: ...}, {repeater: "${symbol.repeater}"}, {field: "${field}"}]. It reads the current row`,
        );
      }
      if (symbol && (step.type === 'input' || step.type === 'validate')) {
        // BC's engine reads a number in an option/enum field as a position in the dropdown, not the
        // ordinal, so a number lands on the wrong value. The caption always works.
        if ((symbol.type === 'Enum' || symbol.type === 'Option') && isNumberValue(step.value)) {
          const values = symbol.enumName ? index.enums.get(symbol.enumName.toLowerCase()) : undefined;
          const list = values?.map((v) => v.caption ?? v.name).filter(Boolean).join(', ');
          problems.push(`step ${i}: "${field}" is an ${symbol.type.toLowerCase()} field; give the caption shown in its dropdown, not ${step.value}${list ? ` (values: ${list})` : ''}`);
        }
        // The recorder puts numbers and dates in the form of the video's region; it reads them
        // only in the form recordings are written in.
        const shape = valueShapeProblem(symbol.type, step.value);
        if (shape) problems.push(`step ${i}: "${field}" ${shape}`);
        const rule = step.type === 'input' && symbol.editable ? editableWhen(symbol.editable) : undefined;
        const set = typed.get(page.name.toLowerCase())?.get(rule?.field ?? '');
        if (rule && set !== undefined && set.toLowerCase() !== rule.value.toLowerCase()) {
          problems.push(`step ${i}: "${field}" is editable only when "${rule.field}" is "${rule.value}", but an earlier step set "${rule.field}" to "${set}"`);
        }
        if (step.type === 'input') {
          if (!typed.has(page.name.toLowerCase())) typed.set(page.name.toLowerCase(), new Map());
          typed.get(page.name.toLowerCase())!.set(field!, String(step.value));
        }
      }
      // Another row: what was typed on the previous one no longer applies.
      if (step.type === 'set-current-row') typed.delete(page.name.toLowerCase());
      if (action && !page.actions.has(action) && !BUILT_IN_ACTIONS.has(action)) {
        const cands = [...page.actions].map(([name, a]) => ({ name, caption: a.caption }));
        problems.push(`step ${i}: action "${action}" is not on page "${page.name}"${hint(suggest(action, cands))}`);
      }
      if (repeater && !page.repeaters.has(repeater)) {
        problems.push(`step ${i}: repeater "${repeater}" is not on page "${page.name}"${hint(suggest(repeater, [...page.repeaters].map((name) => ({ name }))))}`);
      }
    }
  });
  return problems;
}

/**
 * The page a step's target ends on (the part's page for a step inside a part) and the field it
 * names, when the symbols know both. A field in the filter pane is left out unless `filters` is
 * set: it has no control on screen to stage, but its value is typed like any other.
 */
export function fieldOfStep(step: RecordingStep, index: SymbolIndex, filters = false): { page: PageSymbols; field: string } | undefined {
  const target = step.target?.find((t) => t['field']);
  const field = target?.['field'] as string | undefined;
  if (!field || (!filters && target?.['scope'] === 'filter')) return undefined;
  const page = pageOfStep(step, index);
  return page?.fields.has(field) ? { page, field } : undefined;
}

/** The page a step's target ends on: its first page, or the page of the last part it goes through. */
export function pageOfStep(step: RecordingStep, index: SymbolIndex): PageSymbols | undefined {
  const pageName = step.target?.find((t) => t['page'])?.['page'] as string | undefined;
  if (!pageName) return undefined;
  let page = index.pages.get(pageName.toLowerCase());
  for (const t of step.target ?? []) {
    const part = t['part'] as string | undefined;
    const id = part ? page?.parts.get(part) : undefined;
    if (id !== undefined) page = pageById(index, id);
  }
  return page;
}

/** FastTab of every field the recording touches, for the staging layer. */
export function fieldGroupsFor(rec: Recording, index: SymbolIndex): StagingHints {
  const fieldGroups: Record<string, string> = {};
  for (const step of rec.steps) {
    const pageName = step.target?.find((t) => t['page'])?.['page'] as string | undefined;
    const field = step.target?.find((t) => t['field'])?.['field'] as string | undefined;
    if (!pageName || !field) continue;
    // A field inside a part belongs to the part's page.
    let page = index.pages.get(pageName.toLowerCase());
    for (const t of step.target ?? []) {
      const part = t['part'] as string | undefined;
      const id = part ? page?.parts.get(part) : undefined;
      if (id !== undefined) page = pageById(index, id);
    }
    const group = page?.fields.get(field)?.group;
    if (group) fieldGroups[field] = group;
  }
  return { fieldGroups };
}

/** Pages listed for one search; more than this and the words were too wide to help. */
const MAX_FOUND_PAGES = 25;

/**
 * Pages whose name or caption contains every word of the query, without case. For a page whose
 * name is not known: a Microsoft page the product opens (a consent page, a standard dialog) is in
 * the symbols, but its source is not in the product checkout.
 */
export function findPages(index: SymbolIndex, query: string): PageSymbols[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return [...index.pages.values()]
    .filter((p) => words.every((w) => `${p.name} ${p.caption ?? ''}`.toLowerCase().includes(w)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_FOUND_PAGES);
}

/**
 * What a page shows in another language, for `describePage`: each gives the text on screen, or
 * undefined when it is the same as the source caption or not known. Built in captions.ts.
 */
export type LocalCaptions = {
  language: string;
  page: (page: PageSymbols) => string | undefined;
  field: (page: PageSymbols, field: string) => string | undefined;
  action: (page: PageSymbols, action: string) => string | undefined;
  /** The dropdown values of an enum or option field, in dropdown order. */
  values: (page: PageSymbols, field: string) => string[] | undefined;
};

/**
 * A page's real names with captions, for the agent writing the recording. With `local`, each
 * caption is followed by what the page shows in that language (`=> "..."`), for the agent that
 * puts the narration in that language.
 */
export function describePage(index: SymbolIndex, name: string, local?: LocalCaptions): string {
  const page = index.pages.get(name.toLowerCase());
  if (!page) {
    const s = suggest(name, [...index.pages.values()].map((p) => ({ name: p.name })));
    const found = findPages(index, name);
    const rows = found.map((p) => `  ${p.name} (page ${p.id})${p.caption ? `  "${p.caption}"` : ''}`);
    const list = found.length ? `\npages whose name or caption contains "${name}":\n${rows.join('\n')}` : '';
    return `page "${name}" not found in the symbols${hint(s)}${list}`;
  }
  const q = (c?: string) => (c ? `  "${c}"` : '');
  const l = (c?: string) => (c ? `  => "${c}"` : '');
  const lines = [`${page.name} (page ${page.id})${q(page.caption)}${l(local?.page(page))}${page.searchable ? '' : '  [not in search: cannot be opened with navigate]'}`];
  if (local) lines.push(`(=> "..." is what the page shows in ${local.language}; a caption without it is shown as written)`);
  for (const [p, id] of page.parts) lines.push(`part ${p}  -> ${pageById(index, id)?.name ?? `page ${id}`} (target it as {part: ${p}}, not as a page)`);
  for (const r of page.repeaters) lines.push(`repeater ${r}`);
  for (const [n, f] of page.fields) {
    const values = f.enumName ? index.enums.get(f.enumName.toLowerCase())?.map((v) => v.caption ?? v.name).join(' | ') : undefined;
    const localValues = local?.values(page, n);
    lines.push(
      `field ${n}${q(f.caption)}${l(local?.field(page, n))}${f.group ? `  [FastTab: ${f.group}]` : ''}` +
        `${localValues ? `  [values in ${local!.language}: ${localValues.join(' | ')}]` : ''}` +
        `${values ? `  [values, give the caption: ${values}]` : f.type === 'Option' ? '  [option: give the caption]' : ''}` +
        `${f.editable ? `  [editable when: ${f.editable}]` : ''}` +
        `${f.repeater ? `  [column of repeater ${f.repeater}]` : ''}`,
    );
  }
  for (const [n, a] of page.actions) lines.push(`action ${n}${q(a.caption)}${l(local?.action(page, n))}`);
  lines.push(`built-in actions: ${[...BUILT_IN_ACTIONS].join(', ')}`);
  return lines.join('\n');
}
