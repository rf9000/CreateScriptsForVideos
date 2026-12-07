import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { strFromU8, unzipSync } from 'fflate';

/**
 * The text Business Central shows in another language, read from the translation files
 * (Translations/<app>.<language>.xlf) inside the same compiled packages (.app) the symbols come
 * from. A language file names a text only by hashed id, so a caption is found by building that id
 * from the AL names: object, control or action, property.
 */

/** One step of an id: the kind as the file writes it (Page, Control, Action, Table, Field, EnumType, EnumValue, ...) and the AL name. */
export type XliffToken = [kind: string, name: string];

/** The language the products' captions and every recording are written in. */
export const SOURCE_LANGUAGE = 'en-US';

export type Translations = { language: string; units: Map<string, string> };

/**
 * The hash the AL compiler puts in translation ids for a name: FNV-1a over the UTF-16LE bytes,
 * as a signed 32-bit number plus Int32.MaxValue.
 */
export function alFnv(name: string): number {
  let hash = 0x811c9dc5 | 0;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    hash = Math.imul(hash ^ (code & 0xff), 16777619);
    hash = Math.imul(hash ^ (code >> 8), 16777619);
  }
  return hash + 2147483647;
}

/** `Page <hash> - Action <hash> - Property <hash>`, the id of one text in a language file. */
export function xliffId(tokens: XliffToken[], property = 'Caption'): string {
  return [...tokens, ['Property', property] as XliffToken].map(([kind, name]) => `${kind} ${alFnv(name)}`).join(' - ');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref.toLowerCase()] ?? whole;
    const code = ref[1]!.toLowerCase() === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });

/** id -> translated text of every unit that has one. */
export function parseXliff(xml: string): Map<string, string> {
  const units = new Map<string, string>();
  const unit = /<trans-unit\b[^>]*?\bid="([^"]*)"[^>]*>([\s\S]*?)<\/trans-unit>/g;
  for (let m = unit.exec(xml); m; m = unit.exec(xml)) {
    const target = /<target\b[^>]*>([\s\S]*?)<\/target>/.exec(m[2]!);
    if (target && target[1] !== '') units.set(decode(m[1]!), decode(target[1]!));
  }
  return units;
}

/** The units of one language in a .app (NAVX header, then a zip). A package without that language gives none. */
export function readTranslations(app: Uint8Array, language: string): Map<string, string> {
  const units = new Map<string, string>();
  let start = -1;
  for (let i = 0; i < app.length - 3; i++) {
    if (app[i] === 0x50 && app[i + 1] === 0x4b && app[i + 2] === 0x03 && app[i + 3] === 0x04) {
      start = i;
      break;
    }
  }
  if (start < 0) return units;
  const suffix = `.${language.toLowerCase()}.xlf`;
  const files = unzipSync(app.subarray(start), {
    filter: (f) => /^translations\//i.test(f.name) && f.name.toLowerCase().endsWith(suffix),
  });
  for (const bytes of Object.values(files)) {
    for (const [id, text] of parseXliff(strFromU8(bytes))) units.set(id, text);
  }
  return units;
}

/** One language from every .app in the given folders (missing folders are skipped). */
export function loadTranslations(dirs: string[], language: string): Translations {
  const units = new Map<string, string>();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.app'))) {
      try {
        for (const [id, text] of readTranslations(new Uint8Array(readFileSync(join(dir, file))), language)) units.set(id, text);
      } catch {
        // a package that cannot be read has no translations to give
      }
    }
  }
  return { language, units };
}

/** The translated text of a named object, control or action; undefined when the language has none. */
export function translated(translations: Translations, tokens: XliffToken[], property = 'Caption'): string | undefined {
  return translations.units.get(xliffId(tokens, property));
}
