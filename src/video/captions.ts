import { splitOptions } from './symbols.ts';
import type { LocalCaptions, PageSymbols, SymbolIndex } from './symbols.ts';
import { translated, type Translations, type XliffToken } from './translations.ts';

/**
 * The caption a page, field, action or enum value shows in the language of a recording, found
 * from AL names alone. A recording names things by their AL names, which are the same in every
 * language; this gives the text on screen. `translations` undefined means the source language.
 *
 * A text the language has no translation for falls back to the source caption: that is also what
 * Business Central shows.
 */

/** A caption and whether it is in the asked language (false: the source caption, shown untranslated). */
export type Caption = { text: string; translated: boolean };

const pick = (translations: Translations | undefined, ids: XliffToken[][], source: string | undefined): Caption | undefined => {
  if (translations) {
    for (const tokens of ids) {
      const text = translated(translations, tokens);
      if (text !== undefined) return { text, translated: true };
    }
  }
  return source === undefined ? undefined : { text: source, translated: !translations };
};

const findPage = (index: SymbolIndex, page: string | PageSymbols) =>
  typeof page === 'string' ? index.pages.get(page.toLowerCase()) : page;

/** The page's title. */
export function pageCaption(index: SymbolIndex, page: string | PageSymbols, translations?: Translations): Caption | undefined {
  const p = findPage(index, page);
  return p && pick(translations, [[['Page', p.name]]], p.caption);
}

/**
 * A field control's caption: the control's own when the page (or the page extension that adds it)
 * sets one, else the caption of the table field it shows.
 */
export function fieldCaption(index: SymbolIndex, page: string | PageSymbols, field: string, translations?: Translations): Caption | undefined {
  const p = findPage(index, page);
  const control = p?.fields.get(field);
  if (!p || !control) return undefined;
  const ids: XliffToken[][] = [[control.owner ? ['PageExtension', control.owner] : ['Page', p.name], ['Control', field]]];
  const table = p.sourceTable === undefined ? undefined : index.tables.get(p.sourceTable);
  const column = control.source ? table?.fields.get(control.source.toLowerCase()) : undefined;
  if (table && column) ids.push([column.owner ? ['TableExtension', column.owner] : ['Table', table.name], ['Field', column.name]]);
  // A control with its own caption never shows the table field's, translated or not.
  return pick(translations, control.caption === undefined ? ids : ids.slice(0, 1), control.caption ?? column?.caption);
}

/** What a page shows in the language of `translations`, for `describePage`. */
export function localCaptions(index: SymbolIndex, translations: Translations): LocalCaptions {
  // `&` marks the shortcut key of a caption; it is not shown.
  const text = (c: Caption | undefined) => (c?.translated ? c.text.replace(/&(?=\S)/g, '') : undefined);
  return {
    language: translations.language,
    page: (page) => text(pageCaption(index, page, translations)),
    field: (page, field) => text(fieldCaption(index, page, field, translations)),
    action: (page, action) => text(actionCaption(index, page, action, translations)),
    values: (page, field) => {
      const control = page.fields.get(field);
      const column = control?.source && page.sourceTable !== undefined ? index.tables.get(page.sourceTable)?.fields.get(control.source.toLowerCase()) : undefined;
      const names = control?.enumName
        ? index.enums.get(control.enumName.toLowerCase())?.map((v) => v.name)
        : control?.optionMembers ?? column?.optionMembers;
      if (!names?.length) return undefined;
      const shown = names.map((name) => (name.trim() === '' ? undefined : fieldValueCaption(index, page, field, name, translations)));
      return shown.some((c) => c?.translated) ? shown.map((c, i) => c?.text ?? names[i]!) : undefined;
    },
  };
}

/**
 * The number an enum or option field stores for a value, given by its AL name or by its source
 * caption (without case): the ordinal of an enum value, the position of an option. Undefined when
 * the field is neither, or has no such value.
 */
export function fieldValueNumber(index: SymbolIndex, page: string | PageSymbols, field: string, value: string): number | undefined {
  const p = findPage(index, page);
  const control = p?.fields.get(field);
  const wanted = value.trim().toLowerCase();
  if (!p || !control || wanted === '') return undefined;
  if (control.enumName) {
    const values = index.enums.get(control.enumName.toLowerCase());
    const v = values?.find((x) => x.name.toLowerCase() === wanted) ?? values?.find((x) => x.caption?.toLowerCase() === wanted);
    return v?.ordinal;
  }
  const table = p.sourceTable === undefined ? undefined : index.tables.get(p.sourceTable);
  const column = control.source ? table?.fields.get(control.source.toLowerCase()) : undefined;
  const members = control.optionMembers ?? column?.optionMembers;
  const sourceList = control.optionCaption ?? column?.optionCaption;
  const captions = sourceList !== undefined ? splitOptions(sourceList) : undefined;
  let at = (captions ?? []).findIndex((v) => v.toLowerCase() === wanted);
  if (at < 0) at = (members ?? []).findIndex((v) => v.trim().toLowerCase() === wanted);
  return at < 0 ? undefined : at;
}

/** The caption of the FastTab a field is on; undefined for a field outside every FastTab. */
export function groupCaption(index: SymbolIndex, page: string | PageSymbols, field: string, translations?: Translations): Caption | undefined {
  const p = findPage(index, page);
  const control = p?.fields.get(field);
  if (!p || !control?.group) return undefined;
  const ids: XliffToken[][] = control.groupName
    ? [[control.groupOwner ? ['PageExtension', control.groupOwner] : ['Page', p.name], ['Control', control.groupName]]]
    : [];
  return pick(translations, ids, control.group);
}

/** An action's caption. Actions Business Central adds itself (New, Edit, ...) are not in the symbols. */
export function actionCaption(index: SymbolIndex, page: string | PageSymbols, action: string, translations?: Translations): Caption | undefined {
  const p = findPage(index, page);
  const a = p?.actions.get(action);
  if (!p || !a) return undefined;
  return pick(translations, [[a.owner ? ['PageExtension', a.owner] : ['Page', p.name], ['Action', action]]], a.caption);
}

/** The caption of an enum value, given by its AL name or by its source caption (without case). */
export function enumValueCaption(index: SymbolIndex, enumName: string, value: string, translations?: Translations): Caption | undefined {
  const name = index.enumNames.get(enumName.toLowerCase());
  const wanted = value.toLowerCase();
  const values = index.enums.get(enumName.toLowerCase());
  const v = values?.find((x) => x.name.toLowerCase() === wanted) ?? values?.find((x) => x.caption?.toLowerCase() === wanted);
  if (!name || !v) return undefined;
  return pick(translations, [[v.owner ? ['EnumExtension', v.owner] : ['Enum', name], ['EnumValue', v.name]]], v.caption ?? v.name);
}

/**
 * What a value of an enum or option field shows in its dropdown, given by its AL name or by its
 * source caption (without case). Undefined when the field is neither, or has no such value.
 *
 * An option's captions are one comma list per language, so a value is found by its position: the
 * same place in the translated list. A translated list of another length is not trusted.
 */
export function fieldValueCaption(index: SymbolIndex, page: string | PageSymbols, field: string, value: string, translations?: Translations): Caption | undefined {
  const p = findPage(index, page);
  const control = p?.fields.get(field);
  if (!p || !control) return undefined;
  if (control.enumName) return enumValueCaption(index, control.enumName, value, translations);
  const table = p.sourceTable === undefined ? undefined : index.tables.get(p.sourceTable);
  const column = control.source ? table?.fields.get(control.source.toLowerCase()) : undefined;
  const members = control.optionMembers ?? column?.optionMembers;
  const sourceList = control.optionCaption ?? column?.optionCaption;
  const source = sourceList !== undefined ? splitOptions(sourceList) : members;
  if (!source) return undefined;
  const wanted = value.trim().toLowerCase();
  if (wanted === '') return undefined;
  let at = source.findIndex((v) => v.toLowerCase() === wanted);
  if (at < 0) at = (members ?? []).findIndex((v) => v.trim().toLowerCase() === wanted);
  if (at < 0 || source[at] === undefined) return undefined;
  // A control with its own option captions never shows the table field's.
  const ids: XliffToken[][] = [];
  if (control.optionCaption !== undefined) ids.push([control.owner ? ['PageExtension', control.owner] : ['Page', p.name], ['Control', field]]);
  else if (table && column) ids.push([column.owner ? ['TableExtension', column.owner] : ['Table', table.name], ['Field', column.name]]);
  if (translations) {
    for (const tokens of ids) {
      const list = translated(translations, tokens, 'OptionCaption');
      const values = list === undefined ? undefined : splitOptions(list);
      if (values && values.length === source.length && values[at]) return { text: values[at]!, translated: true };
    }
  }
  return { text: source[at]!, translated: !translations };
}
