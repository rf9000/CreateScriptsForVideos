import { describe, test, expect } from 'bun:test';
import { localDate, localNumber, separators, shownNumber } from '../../src/video/formats.ts';
import { sameValue } from '../../src/video/recorder.ts';
import { regionName, settingsUrl } from '../../src/video/region.ts';
import { valueShapeProblem } from '../../src/video/symbols.ts';
import { localizationFor } from '../../src/products/profile.ts';

describe('separators', () => {
  test('per region', () => {
    expect(separators('en-US')).toEqual({ decimal: '.', group: ',' });
    expect(separators('da-DK')).toEqual({ decimal: ',', group: '.' });
    expect(separators('de-DE')).toEqual({ decimal: ',', group: '.' });
  });
});

describe('localNumber', () => {
  test('a plain number takes the decimal sign of the region, without thousands separators', () => {
    expect(localNumber('1234.56', 'da-DK')).toBe('1234,56');
    expect(localNumber(1234.56, 'da-DK')).toBe('1234,56');
    expect(localNumber('1,234.56', 'da-DK')).toBe('1234,56');
    expect(localNumber('-50', 'da-DK')).toBe('-50');
    expect(localNumber('1,234.56', 'en-US')).toBe('1234.56');
  });

  test('anything else is not a number to convert', () => {
    expect(localNumber('ABC-1', 'da-DK')).toBeUndefined();
    expect(localNumber('1.234,56', 'da-DK')).toBeUndefined();
    expect(localNumber('12,34', 'da-DK')).toBeUndefined();
    expect(localNumber('', 'da-DK')).toBeUndefined();
    expect(localNumber(undefined, 'da-DK')).toBeUndefined();
  });
});

describe('shownNumber', () => {
  test('reads a number the way the region writes it', () => {
    expect(shownNumber('1.234,56', 'da-DK')).toBe(1234.56);
    expect(shownNumber('1,234.56', 'en-US')).toBe(1234.56);
    expect(shownNumber('1\u00a0234,56', 'sv-SE')).toBe(1234.56);
    expect(shownNumber(' -50,00 ', 'da-DK')).toBe(-50);
  });

  test('a text that is not a number gives NaN', () => {
    expect(shownNumber('Beløb', 'da-DK')).toBeNaN();
    expect(shownNumber('', 'da-DK')).toBeNaN();
  });
});

describe('localDate', () => {
  test('a full date takes the order of the region', () => {
    expect(localDate('12/31/2026', 'de-DE')).toBe('31.12.2026');
    expect(localDate('2026-12-31', 'de-DE')).toBe('31.12.2026');
    expect(localDate('1/5/2026', 'en-US')).toBe('01/05/2026');
    expect(localDate('12/31/2026', 'da-DK')).toMatch(/^31\D12\D2026$/);
  });

  test('a shortcut or an impossible date is left alone', () => {
    expect(localDate('t', 'da-DK')).toBeUndefined();
    expect(localDate('+1M', 'da-DK')).toBeUndefined();
    expect(localDate('13/45/2026', 'da-DK')).toBeUndefined();
    expect(localDate(20261231, 'da-DK')).toBeUndefined();
  });
});

describe('sameValue on a client in another region', () => {
  test('a number is read by the region', () => {
    expect(sameValue('1.234,56', '1234,56', 'da-DK')).toBe(true);
    expect(sameValue('50,00', '50', 'da-DK')).toBe(true);
    expect(sameValue('1.234,56', '1234,57', 'da-DK')).toBe(false);
  });

  test('a date is the same with any sign between its parts', () => {
    expect(sameValue('31-12-2026', '31.12.2026', 'da-DK')).toBe(true);
    expect(sameValue('31-12-2026', '30.12.2026', 'da-DK')).toBe(false);
  });

  test('the language of the recording stays as it was', () => {
    expect(sameValue('1,234.56', '1234.56')).toBe(true);
    expect(sameValue('50.00', '50')).toBe(true);
    expect(sameValue('021000021', '21000021')).toBe(false);
    expect(sameValue('Fixed Amount', 'fixed amount')).toBe(true);
  });
});

describe('settingsUrl', () => {
  test('keeps the client, drops what belongs to the page that was open', () => {
    const url = new URL(settingsUrl('https://bc.example/env1/?company=CRONUS%20Danmark%20A%2FS&page=371&bookmark=27_xyz&filter=abc&dc=0'));
    expect(url.pathname).toBe('/env1/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ company: 'CRONUS Danmark A/S', page: '9204' });
  });
});

describe('regionName', () => {
  test('the English name the list of regions shows', () => {
    expect(regionName('da-DK')).toBe('Danish (Denmark)');
    expect(regionName('de-DE')).toBe('German (Germany)');
    expect(regionName('en-US')).toBe('English (United States)');
  });

  test('no name for what is not a language tag', () => {
    expect(regionName('not a tag')).toBeUndefined();
  });
});

describe('valueShapeProblem', () => {
  test('a number or date written another way than recordings write them is rejected', () => {
    expect(valueShapeProblem('Decimal', '1.234,56')).toContain('decimal point');
    expect(valueShapeProblem('Decimal', '12,5')).toContain('decimal point');
    expect(valueShapeProblem('Date', '31-12-2026')).toContain('month/day/year');
    expect(valueShapeProblem('Date', '31.12.2026')).toContain('month/day/year');
  });

  test('the form recordings are written in passes, and so does what is not a number or a full date', () => {
    expect(valueShapeProblem('Decimal', '1234.56')).toBeUndefined();
    expect(valueShapeProblem('Decimal', '1,234.56')).toBeUndefined();
    expect(valueShapeProblem('Integer', '-5')).toBeUndefined();
    expect(valueShapeProblem('Decimal', '=10*2')).toBeUndefined();
    expect(valueShapeProblem('Date', '12/31/2026')).toBeUndefined();
    expect(valueShapeProblem('Date', '2026-12-31')).toBeUndefined();
    expect(valueShapeProblem('Date', 't')).toBeUndefined();
    expect(valueShapeProblem('Code[20]', '1.234,56')).toBeUndefined();
    expect(valueShapeProblem('Decimal', 1234.56)).toBeUndefined();
  });

  test('a Boolean written as text is rejected; a real true or false passes', () => {
    expect(valueShapeProblem('Boolean', 'true')).toContain('without quotes');
    expect(valueShapeProblem('Boolean', 'No')).toContain('without quotes');
    expect(valueShapeProblem('Boolean', true)).toBeUndefined();
    expect(valueShapeProblem('Boolean', false)).toBeUndefined();
  });
});

describe('localizationFor', () => {
  test('the language of the video decides the localization, else the configured one', () => {
    const product = { languages: { 'da-DK': 'dk' } };
    expect(localizationFor(product, 'da-DK', 'base')).toBe('dk');
    expect(localizationFor(product, 'da-dk', 'base')).toBe('dk');
    expect(localizationFor(product, 'de-DE', 'base')).toBe('base');
    expect(localizationFor({}, 'da-DK', 'nl')).toBe('nl');
  });
});
