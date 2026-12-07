/**
 * How a region writes numbers and dates. A recording gives them the way its own language writes
 * them (`1234.56`, `12/31/2026`); Business Central reads what is typed by the region of the user,
 * so on a Danish client `1234.56` becomes 123.456 without any error. These turn a recording's
 * value into the region's form before it is typed, and read a shown number back.
 */

export type Separators = { decimal: string; group: string };

export function separators(language: string): Separators {
  const parts = new Intl.NumberFormat(language).formatToParts(1234567.5);
  return {
    decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.',
    group: parts.find((p) => p.type === 'group')?.value ?? ',',
  };
}

/** A number as a recording writes it: digits, an optional decimal point, optional commas between thousands. */
const SOURCE_NUMBER = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;

/**
 * A recording's number in the region's form, without a thousands separator: `1234.56` and
 * `1,234.56` give `1234,56` for da-DK. Undefined when the value is not a plain number.
 */
export function localNumber(value: unknown, language: string): string | undefined {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!SOURCE_NUMBER.test(text)) return undefined;
  return text.replace(/,/g, '').replace('.', separators(language).decimal);
}

/** The number a text shows in the region's form (`1.234,56` for da-DK), or NaN. */
export function shownNumber(text: string, language: string): number {
  const { decimal, group } = separators(language);
  // Regions write the space between thousands as a no-break or narrow space; a client may show any.
  let plain = text.trim().replace(/[\s  ]/g, '');
  if (!/\s/.test(group)) plain = plain.split(group).join('');
  plain = plain.replace(decimal, '.');
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN;
}

/** A date as a recording writes it: month/day/year, or year-month-day. */
function sourceDate(text: string): Date | undefined {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const [y, m, d] = us ? [Number(us[3]), Number(us[1]), Number(us[2])] : iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : [0, 0, 0];
  if (!y) return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date : undefined;
}

/**
 * A recording's date in the region's form: `12/31/2026` gives `31-12-2026` for da-DK. Undefined
 * when the value is not a full date (a shortcut such as `t` or `+1M` is left as it is).
 */
export function localDate(value: unknown, language: string): string | undefined {
  const date = typeof value === 'string' ? sourceDate(value.trim()) : undefined;
  if (!date) return undefined;
  return new Intl.DateTimeFormat(language, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(date);
}
