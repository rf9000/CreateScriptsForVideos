import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { strToU8, zipSync } from 'fflate';
import { alFnv, loadTranslations, parseXliff, readTranslations, translated, xliffId } from '../../src/video/translations.ts';

// Ids and texts as found in Continia Banking.da-DK.xlf.
const xlf = `<?xml version="1.0" encoding="utf-8"?>
<xliff version="1.2">
  <file datatype="xml" source-language="en-US" target-language="da-DK" original="Continia Banking">
    <body>
      <group id="body">
        <trans-unit id="Page 1439365748 - Property 2879900210" size-unit="char" translate="yes" xml:space="preserve" approved="yes">
          <source>Setup ABN AMRO</source>
          <target state="final">Opsæt ABN AMRO</target>
        </trans-unit>
        <trans-unit id="Page 1439365748 - Action 2438272767 - Property 2879900210" size-unit="char" translate="yes" xml:space="preserve">
          <source>Back</source>
          <target state="final">Tilbage</target>
        </trans-unit>
        <trans-unit id="Page 1439365748 - Control 1 - Property 2879900210" translate="yes">
          <source>Fees &amp; "charges" &lt;all&gt;</source>
          <target state="needs-review-translation" state-qualifier="leveraged-tm">Gebyrer &amp; &quot;omkostninger&quot; &lt;alle&gt;</target>
        </trans-unit>
        <trans-unit id="Page 1439365748 - Control 2 - Property 2879900210" translate="yes">
          <source>Not translated yet</source>
          <target/>
        </trans-unit>
        <trans-unit id="Page 1439365748 - Control 3 - Property 2879900210" translate="yes">
          <source>No target at all</source>
        </trans-unit>
      </group>
    </body>
  </file>
</xliff>`;

/** A .app is a NAVX header followed by a zip; translation file names are URL-encoded. */
const app = (files: Record<string, string>) => {
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8('﻿' + text)])));
  const out = new Uint8Array(40 + zip.length);
  out.set(strToU8('NAVX'), 0);
  out.set(zip, 40);
  return out;
};

describe('alFnv', () => {
  test('gives the ids the AL compiler writes for property names', () => {
    expect(alFnv('Caption')).toBe(2879900210);
    expect(alFnv('ToolTip')).toBe(1295455071);
    expect(alFnv('OptionCaption')).toBe(62802879);
    expect(alFnv('AdditionalSearchTerms')).toBe(3863440606);
  });

  test('gives the ids the AL compiler writes for object and control names', () => {
    expect(alFnv('CTS-CB ABN-AMRO Assisted Setup')).toBe(1439365748);
    expect(alFnv('ActionBack')).toBe(2438272767);
  });
});

describe('xliffId', () => {
  test('joins hashed tokens the way the language files do', () => {
    expect(xliffId([['Page', 'CTS-CB ABN-AMRO Assisted Setup'], ['Action', 'ActionBack']], 'Caption'))
      .toBe('Page 1439365748 - Action 2438272767 - Property 2879900210');
    expect(xliffId([['Page', 'CTS-CB ABN-AMRO Assisted Setup']], 'Caption')).toBe('Page 1439365748 - Property 2879900210');
  });
});

describe('parseXliff', () => {
  const units = parseXliff(xlf);

  test('reads id -> target', () => {
    expect(units.get('Page 1439365748 - Property 2879900210')).toBe('Opsæt ABN AMRO');
    expect(units.get('Page 1439365748 - Action 2438272767 - Property 2879900210')).toBe('Tilbage');
  });

  test('decodes XML entities', () => {
    expect(units.get('Page 1439365748 - Control 1 - Property 2879900210')).toBe('Gebyrer & "omkostninger" <alle>');
  });

  test('leaves out units without a translation', () => {
    expect(units.has('Page 1439365748 - Control 2 - Property 2879900210')).toBe(false);
    expect(units.has('Page 1439365748 - Control 3 - Property 2879900210')).toBe(false);
    expect(units.size).toBe(3);
  });
});

describe('readTranslations', () => {
  const pkg = app({
    'SymbolReference.json': '{}',
    'Translations/Continia%20Banking.da-DK.xlf': xlf,
    'Translations/Continia%20Banking.de-DE.xlf': xlf.replace('Tilbage', 'Zurück'),
    'Translations/Continia%20Banking.g.xlf': xlf.replace('Tilbage', 'never'),
  });

  test('reads only the asked language, without case', () => {
    expect(readTranslations(pkg, 'da-DK').get('Page 1439365748 - Action 2438272767 - Property 2879900210')).toBe('Tilbage');
    expect(readTranslations(pkg, 'DE-de').get('Page 1439365748 - Action 2438272767 - Property 2879900210')).toBe('Zurück');
  });

  test('a language the package does not carry gives nothing', () => {
    expect(readTranslations(pkg, 'sv-SE').size).toBe(0);
  });

  test('a file that is not a package gives nothing', () => {
    expect(readTranslations(strToU8('not a package'), 'da-DK').size).toBe(0);
  });
});

describe('loadTranslations and translated', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'translations-'));
    writeFileSync(join(dir, 'banking.app'), app({ 'Translations/Continia%20Banking.da-DK.xlf': xlf }));
    writeFileSync(join(dir, 'other.app'), app({ 'SymbolReference.json': '{}' }));
    writeFileSync(join(dir, 'notes.txt'), 'ignored');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test('merges every package in the folders; missing folders are skipped', () => {
    const t = loadTranslations([dir, join(dir, 'missing')], 'da-DK');
    expect(t.language).toBe('da-DK');
    expect(t.units.size).toBe(3);
  });

  test('finds the text of a named control', () => {
    const t = loadTranslations([dir], 'da-DK');
    expect(translated(t, [['Page', 'CTS-CB ABN-AMRO Assisted Setup'], ['Action', 'ActionBack']])).toBe('Tilbage');
    expect(translated(t, [['Page', 'CTS-CB ABN-AMRO Assisted Setup']], 'Caption')).toBe('Opsæt ABN AMRO');
  });

  test('gives undefined when there is no translation', () => {
    const t = loadTranslations([dir], 'da-DK');
    expect(translated(t, [['Page', 'Unknown Page'], ['Action', 'ActionBack']])).toBeUndefined();
  });
});
