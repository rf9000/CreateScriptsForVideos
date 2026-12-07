import { describe, test, expect } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { checkLocalizedNarration, loadVideoInputs, narrationFile } from '../../src/video/recording.ts';
import { expandAbbreviations, loadVideoLocale, voiceForLocale } from '../../src/video/narration.ts';
import { buildIndex, describePage } from '../../src/video/symbols.ts';
import { localCaptions } from '../../src/video/captions.ts';
import { xliffId, type Translations } from '../../src/video/translations.ts';
import { regionName } from '../../src/video/region.ts';

const RECORDING = 'description: d\nsteps:\n  - type: validate\n    value: x\n';

function item(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'loc-narr-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('narrationFile', () => {
  test('the language recordings are written in keeps narration.yml', () => {
    expect(narrationFile()).toBe('narration.yml');
    expect(narrationFile('en-US')).toBe('narration.yml');
    expect(narrationFile('da-DK')).toBe('narration.da-DK.yml');
  });
});

describe('loadVideoInputs in another language', () => {
  test('reads the narration of that language', () => {
    const dir = item({
      'recording.yml': RECORDING,
      'narration.yml': 'steps:\n  0: Choose New.\n',
      'narration.da-DK.yml': 'steps:\n  0: Vælg Ny.\n',
    });
    expect(loadVideoInputs(dir, 'da-DK').narration).toEqual({ 0: 'Vælg Ny.' });
    expect(loadVideoInputs(dir).narration).toEqual({ 0: 'Choose New.' });
  });

  test('a narrated recording without that file is an error, not an English voice', () => {
    const dir = item({ 'recording.yml': RECORDING, 'narration.yml': 'steps:\n  0: Choose New.\n' });
    expect(() => loadVideoInputs(dir, 'da-DK')).toThrow(/narration\.da-DK\.yml not found/);
  });

  test('a recording without narration needs no file', () => {
    const dir = item({ 'recording.yml': RECORDING });
    expect(loadVideoInputs(dir, 'da-DK').narration).toEqual({});
  });
});

describe('checkLocalizedNarration', () => {
  const source = 'steps:\n  0: Choose New.\n  2: Enter the name.\n';

  test('the same steps pass', () => {
    const dir = item({ 'narration.yml': source, 'narration.da-DK.yml': 'steps:\n  0: Vælg Ny.\n  2: Angiv navnet.\n' });
    expect(checkLocalizedNarration(dir, 'da-DK')).toEqual([]);
  });

  test('a missing file, a missing step and an extra step are named', () => {
    expect(checkLocalizedNarration(item({ 'narration.yml': source }), 'da-DK')).toEqual(['narration.da-DK.yml was not written']);
    const dir = item({ 'narration.yml': source, 'narration.da-DK.yml': 'steps:\n  0: Vælg Ny.\n  3: Gem.\n' });
    expect(checkLocalizedNarration(dir, 'da-DK')).toEqual([
      'narration.da-DK.yml has no text for step(s) 2',
      'narration.da-DK.yml has text for step(s) 3 that narration.yml does not narrate',
    ]);
  });

  test('nothing to translate, nothing to check', () => {
    expect(checkLocalizedNarration(item({}), 'da-DK')).toEqual([]);
  });
});

describe('narration settings per language', () => {
  const dir = item({
    'xx-XX.json': JSON.stringify({ voice: 'onyx', speed: 0.9, abbreviations: [['(?<![\\p{L}])(\\p{L}*)nr\\.', '$1nummer']] }),
    'bad-XX.json': '{ not json',
  });

  test('a language file gives voice, speed and abbreviations', () => {
    expect(voiceForLocale('xx-XX', dir)).toEqual({ voice: 'onyx', speed: 0.9 });
    expect(expandAbbreviations('Angiv Kontonr. og Nr. her.', 'xx-XX', dir)).toBe('Angiv Kontonummer og nummer her.');
  });

  test('the English table is for English only', () => {
    expect(expandAbbreviations('Bank Acc. No.')).toBe('Bank Account Number');
    expect(expandAbbreviations('Bank Acc. No.', 'en-GB', dir)).toBe('Bank Account Number');
    expect(expandAbbreviations('Bank Acc. No.', 'xx-XX', dir)).toBe('Bank Acc. No.');
    expect(expandAbbreviations('Bank Acc. No.', 'yy-YY', dir)).toBe('Bank Acc. No.');
  });

  test('a language without a file has the defaults; a broken file is an error', () => {
    expect(loadVideoLocale('yy-YY', dir)).toBeUndefined();
    expect(voiceForLocale('yy-YY', dir)).toEqual({ voice: 'nova', speed: 1.0 });
    expect(() => loadVideoLocale('bad-XX', dir)).toThrow(/bad-XX\.json/);
    expect(loadVideoLocale('../secrets', dir)).toBeUndefined();
  });

  test('the Danish file that ships', () => {
    expect(voiceForLocale('da-DK')).toEqual({ voice: 'nova', speed: 0.95 });
    expect(expandAbbreviations('Kontonr. og saldo (RV)', 'da-DK')).toBe('Kontonummer og saldo i regnskabsvaluta');
  });
});

describe('describePage with another language', () => {
  const props = (p: Record<string, string>) => Object.entries(p).map(([Name, Value]) => ({ Name, Value }));
  const index = buildIndex([{
    Tables: [{ Id: 1, Name: 'Rule', Fields: [{ Id: 1, Name: 'Code', Properties: props({ Caption: 'Code' }) }] }],
    Pages: [{
      Id: 10, Name: 'Rule Card', Properties: props({ Caption: 'Rule', SourceTable: '1' }),
      Controls: [{ Kind: 1, Name: 'General', Controls: [
        { Kind: 8, Name: 'Code', TypeDefinition: { Name: 'Code[20]' }, Properties: props({ SourceExpression: 'Rec.Code' }) },
        { Kind: 8, Name: 'Kind', TypeDefinition: { Name: 'Enum', Subtype: { Name: 'Kind' } }, Properties: props({ Caption: 'Kind', SourceExpression: 'KindVar' }) },
        { Kind: 8, Name: 'Plain', TypeDefinition: { Name: 'Text[10]' }, Properties: props({ Caption: 'Plain', SourceExpression: 'PlainVar' }) },
      ] }],
      Actions: [{ Kind: 2, Name: 'Post', Properties: props({ Caption: '&Post' }) }],
    }],
    EnumTypes: [{ Id: 1, Name: 'Kind', Values: [{ Name: 'Fixed', Properties: props({ Caption: 'Fixed' }) }, { Name: 'Open', Properties: props({ Caption: 'Open' }) }] }],
  }]);
  const da: Translations = {
    language: 'da-DK',
    units: new Map([
      [xliffId([['Page', 'Rule Card']]), 'Regel'],
      [xliffId([['Table', 'Rule'], ['Field', 'Code']]), 'Kode'],
      [xliffId([['Page', 'Rule Card'], ['Control', 'Kind']]), 'Art'],
      [xliffId([['Page', 'Rule Card'], ['Action', 'Post']]), '&Bogfør'],
      [xliffId([['Enum', 'Kind'], ['EnumValue', 'Fixed']]), 'Fast'],
    ]),
  };

  test('each caption is followed by what the page shows in the language', () => {
    const text = describePage(index, 'Rule Card', localCaptions(index, da));
    expect(text).toContain('Rule Card (page 10)  "Rule"  => "Regel"');
    expect(text).toContain('field Code  => "Kode"');
    expect(text).toContain('field Kind  "Kind"  => "Art"');
    // A value without a translation is shown as written; the shortcut mark is not shown.
    expect(text).toContain('[values in da-DK: Fast | Open]');
    expect(text).toContain('action Post  "&Post"  => "Bogfør"');
    expect(text).toMatch(/^field Plain {2}"Plain" {2}\[FastTab: General\]$/m);
  });

  test('without a language the text is as before', () => {
    const text = describePage(index, 'Rule Card');
    expect(text).not.toContain('=>');
    expect(text).toContain('field Kind  "Kind"  [FastTab: General]  [values, give the caption: Fixed | Open]');
  });
});

describe('every language a product offers', () => {
  const products = readdirSync('products').filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join('products', f), 'utf-8')) as { key: string; languages?: Record<string, string> });
  const languages = [...new Set(products.flatMap((p) => Object.keys(p.languages ?? {})))];

  test('has narration settings that load, and a region name', () => {
    expect(languages.length).toBeGreaterThan(0);
    for (const language of languages) {
      expect(loadVideoLocale(language), language).toBeDefined();
      expect(regionName(language), language).toBeDefined();
      // An abbreviation never changes a text that has none.
      expect(expandAbbreviations('Continia Banking 2026', language)).toBe('Continia Banking 2026');
    }
  });

  test('is written as a language tag', () => {
    for (const language of languages) expect(language).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/);
  });
});
