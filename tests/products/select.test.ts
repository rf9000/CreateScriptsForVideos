import { describe, test, expect } from 'bun:test';
import { selectProduct } from '../../src/products/select.ts';
import { testProducts } from '../helpers/products.ts';

const banking = testProducts().find((p) => p.key === 'banking')!;
const payments = { ...banking, key: 'payments', areaPaths: ['Continia Software\\Continia Banking\\Payments'] };
const products = [banking, payments];
const key = (areaPath: string) => selectProduct(products, areaPath)?.key;

describe('selectProduct', () => {
  test("a product's own area path selects it", () => {
    expect(key('Continia Software\\Continia Banking')).toBe('banking');
  });

  test('a path under it selects it', () => {
    expect(key('Continia Software\\Continia Banking\\Reconciliation')).toBe('banking');
  });

  test('the longest matching area path wins', () => {
    expect(key('Continia Software\\Continia Banking\\Payments\\SEPA')).toBe('payments');
    expect(selectProduct([payments, banking], 'Continia Software\\Continia Banking\\Payments')?.key).toBe('payments');
  });

  test('is case-insensitive', () => {
    expect(key('continia software\\CONTINIA BANKING')).toBe('banking');
  });

  test('a path that only shares a text prefix does not match', () => {
    expect(key('Continia Software\\Continia Banking2')).toBeUndefined();
  });

  test('an ancestor of the area path does not match', () => {
    expect(key('Continia Software')).toBeUndefined();
  });

  test('an empty area path matches nothing', () => {
    expect(key('')).toBeUndefined();
    expect(key('   ')).toBeUndefined();
  });

  test('a trailing backslash on either side changes nothing', () => {
    expect(key('Continia Software\\Continia Banking\\')).toBe('banking');
    const trailing = { ...banking, areaPaths: ['Continia Software\\Continia Banking\\'] };
    expect(selectProduct([trailing], 'Continia Software\\Continia Banking\\X')?.key).toBe('banking');
    expect(selectProduct([trailing], 'Continia Software\\Continia Banking2')).toBeUndefined();
  });

  test('a product with several area paths matches on any of them', () => {
    const two = { ...banking, areaPaths: ['A\\One', 'B\\Two'] };
    expect(selectProduct([two], 'B\\Two\\Deep')?.key).toBe('banking');
  });

  test('no products: undefined', () => {
    expect(selectProduct([], 'Continia Software\\Continia Banking')).toBeUndefined();
  });
});
