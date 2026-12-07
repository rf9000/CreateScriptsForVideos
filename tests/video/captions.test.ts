import { describe, test, expect } from 'bun:test';
import { buildIndex, sourceField } from '../../src/video/symbols.ts';
import { xliffId, type Translations, type XliffToken } from '../../src/video/translations.ts';
import { actionCaption, enumValueCaption, fieldCaption, pageCaption } from '../../src/video/captions.ts';

const props = (p: Record<string, string>) => Object.entries(p).map(([Name, Value]) => ({ Name, Value }));
const field = (name: string, p: Record<string, string>, type: unknown = { Name: 'Text[50]' }) => ({ Kind: 8, Name: name, TypeDefinition: type, Properties: props(p) });

// Shapes as found in the Continia Banking and Microsoft Base Application SymbolReference.json.
const banking = {
  Tables: [{
    Id: 71554187, Name: 'CTS-PI Split Rule Header',
    Fields: [
      { Id: 1, Name: 'Code', Properties: props({ Caption: 'Code' }) },
      { Id: 20, Name: 'Split By', Properties: props({ Caption: 'Split By' }) },
    ],
  }],
  TableExtensions: [{
    TargetObject: '#437dbf0e#Bank Account', Name: 'CTS-CB Bank Account',
    Fields: [{ Id: 71553575, Name: 'CTS-CB Bank Code', Properties: props({ Caption: 'Bank Code' }) }],
  }],
  Pages: [{
    Id: 71554192, Name: 'CTS-PI Split Rule', Properties: props({ Caption: 'Split Rule', SourceTable: '71554187' }),
    Controls: [{ Kind: 1, Name: 'General', Controls: [
      field('Code', { SourceExpression: 'Rec.Code' }),
      field('Split By', { SourceExpression: 'Rec."Split By"' }, { Name: 'Enum', Subtype: { Name: 'CTS-PI Split By' } }),
      field('Total', { Caption: 'Total Amount', SourceExpression: 'Rec.Code' }),
      field('Computed', { SourceExpression: 'GetStatus()' }),
    ] }],
    Actions: [{ Kind: 2, Name: 'ActionBack', Properties: props({ Caption: 'Back' }) }],
  }],
  PageExtensions: [{
    TargetObject: '#437dbf0e#Bank Account Card', Name: 'CTS-CB Bank Account',
    ControlChanges: [{ Anchor: 'Blocked', Controls: [field('CTS-CB Bank Code', { SourceExpression: 'Rec."CTS-CB Bank Code"' })] }],
    ActionChanges: [{ Actions: [{ Kind: 2, Name: 'CTS-CB Setup', Properties: props({ Caption: 'Set Up Bank' }) }] }],
  }],
  EnumTypes: [{
    Id: 71554200, Name: 'CTS-PI Split By',
    Values: [{ Name: 'Percentage', Properties: props({ Caption: 'Percentage' }) }, { Ordinal: 1, Name: 'FixedAmount', Properties: props({ Caption: 'Fixed Amount' }) }],
  }],
  EnumExtensionTypes: [{
    TargetObject: '#83461f48#CTS-PI Split By', Name: 'CTS-PI Split By Ext',
    Values: [{ Ordinal: 71554175, Name: 'Remainder', Properties: props({ Caption: 'Remainder' }) }],
  }],
};
const baseApp = {
  Tables: [{ Id: 270, Name: 'Bank Account', Fields: [{ Id: 1, Name: 'No.', Properties: props({ Caption: 'No.' }) }] }],
  Pages: [{
    Id: 370, Name: 'Bank Account Card', Properties: props({ SourceTable: '270' }),
    Controls: [{ Kind: 1, Name: 'General', Controls: [field('No.', { SourceExpression: 'Rec."No."' }), field('Blocked', { SourceExpression: 'Rec.Blocked' })] }],
  }],
};

const index = buildIndex([baseApp, banking]);

const danish = (entries: Array<[XliffToken[], string]>): Translations => ({
  language: 'da-DK',
  units: new Map(entries.map(([tokens, text]) => [xliffId(tokens), text])),
});

const da = danish([
  [[['Page', 'CTS-PI Split Rule']], 'Opdelingsregel'],
  [[['Table', 'CTS-PI Split Rule Header'], ['Field', 'Code']], 'Kode'],
  [[['Table', 'CTS-PI Split Rule Header'], ['Field', 'Split By']], 'Opdel efter'],
  [[['Page', 'CTS-PI Split Rule'], ['Control', 'Total']], 'Beløb i alt'],
  [[['Page', 'CTS-PI Split Rule'], ['Action', 'ActionBack']], 'Tilbage'],
  [[['TableExtension', 'CTS-CB Bank Account'], ['Field', 'CTS-CB Bank Code']], 'Bankkode'],
  [[['PageExtension', 'CTS-CB Bank Account'], ['Action', 'CTS-CB Setup']], 'Opsæt bank'],
  [[['Enum', 'CTS-PI Split By'], ['EnumValue', 'FixedAmount']], 'Fast beløb'],
  [[['EnumExtension', 'CTS-PI Split By Ext'], ['EnumValue', 'Remainder']], 'Rest'],
]);

describe('sourceField', () => {
  test('reads a plain table field', () => {
    expect(sourceField('Rec.Code')).toBe('Code');
    expect(sourceField('Rec."Split By"')).toBe('Split By');
    expect(sourceField('"No."')).toBe('No.');
  });

  test('anything else is not a table field', () => {
    expect(sourceField('GetStatus()')).toBeUndefined();
    expect(sourceField('Rec.Amount + 1')).toBeUndefined();
    expect(sourceField(undefined)).toBeUndefined();
  });
});

describe('symbol index for captions', () => {
  test('keeps the source table, the table fields and what extensions add', () => {
    expect(index.pages.get('cts-pi split rule')!.sourceTable).toBe(71554187);
    expect(index.tables.get(71554187)!.fields.get('split by')).toEqual({ name: 'Split By', caption: 'Split By' });
    expect(index.tables.get(270)!.fields.get('cts-cb bank code')).toEqual({ name: 'CTS-CB Bank Code', caption: 'Bank Code', owner: 'CTS-CB Bank Account' });
    expect(index.pages.get('bank account card')!.fields.get('CTS-CB Bank Code')!.owner).toBe('CTS-CB Bank Account');
    expect(index.enums.get('cts-pi split by')!.map((v) => v.name)).toEqual(['Percentage', 'FixedAmount', 'Remainder']);
  });
});

describe('captions in the source language', () => {
  test('page, action and a control with its own caption', () => {
    expect(pageCaption(index, 'CTS-PI Split Rule')).toEqual({ text: 'Split Rule', translated: true });
    expect(actionCaption(index, 'cts-pi split rule', 'ActionBack')).toEqual({ text: 'Back', translated: true });
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Total')).toEqual({ text: 'Total Amount', translated: true });
  });

  test('a control without a caption takes the table field caption', () => {
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Split By')?.text).toBe('Split By');
    expect(fieldCaption(index, 'Bank Account Card', 'CTS-CB Bank Code')?.text).toBe('Bank Code');
  });

  test('unknown names and captions that cannot be worked out give undefined', () => {
    expect(pageCaption(index, 'No Such Page')).toBeUndefined();
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Nope')).toBeUndefined();
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Computed')).toBeUndefined();
    expect(actionCaption(index, 'CTS-PI Split Rule', 'Control_New')).toBeUndefined();
    expect(pageCaption(index, 'Bank Account Card')).toBeUndefined();
  });
});

describe('captions in another language', () => {
  test('page and action', () => {
    expect(pageCaption(index, 'CTS-PI Split Rule', da)).toEqual({ text: 'Opdelingsregel', translated: true });
    expect(actionCaption(index, 'CTS-PI Split Rule', 'ActionBack', da)?.text).toBe('Tilbage');
  });

  test('a control without a caption takes the translated table field caption', () => {
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Code', da)).toEqual({ text: 'Kode', translated: true });
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Split By', da)?.text).toBe('Opdel efter');
  });

  test('a control with its own caption never takes the table field translation', () => {
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Total', da)?.text).toBe('Beløb i alt');
    const withoutControl = danish([[[['Table', 'CTS-PI Split Rule Header'], ['Field', 'Code']], 'Kode']]);
    expect(fieldCaption(index, 'CTS-PI Split Rule', 'Total', withoutControl)).toEqual({ text: 'Total Amount', translated: false });
  });

  test('what an extension adds is found under the extension', () => {
    expect(fieldCaption(index, 'Bank Account Card', 'CTS-CB Bank Code', da)?.text).toBe('Bankkode');
    expect(actionCaption(index, 'Bank Account Card', 'CTS-CB Setup', da)?.text).toBe('Opsæt bank');
  });

  test('no translation: the source caption, marked as not translated', () => {
    expect(fieldCaption(index, 'Bank Account Card', 'No.', da)).toEqual({ text: 'No.', translated: false });
  });

  test('enum value by AL name or by source caption, extension values included', () => {
    expect(enumValueCaption(index, 'CTS-PI Split By', 'FixedAmount', da)?.text).toBe('Fast beløb');
    expect(enumValueCaption(index, 'cts-pi split by', 'fixed amount', da)?.text).toBe('Fast beløb');
    expect(enumValueCaption(index, 'CTS-PI Split By', 'Remainder', da)?.text).toBe('Rest');
    expect(enumValueCaption(index, 'CTS-PI Split By', 'Percentage', da)).toEqual({ text: 'Percentage', translated: false });
    expect(enumValueCaption(index, 'CTS-PI Split By', 'Fixed Amount')).toEqual({ text: 'Fixed Amount', translated: true });
    expect(enumValueCaption(index, 'CTS-PI Split By', 'Nope', da)).toBeUndefined();
    expect(enumValueCaption(index, 'No Enum', 'X', da)).toBeUndefined();
  });
});
