import { describe, test, expect } from 'bun:test';
import { buildIndex } from '../../src/video/symbols.ts';
import { xliffId, type Translations } from '../../src/video/translations.ts';
import { fieldValueCaption, fieldValueNumber } from '../../src/video/captions.ts';
import { localizeHints, localizeRecording, storedNumbers } from '../../src/video/localize.ts';
import type { Recording } from '../../src/video/recording.ts';

const props = (p: Record<string, string>) => Object.entries(p).map(([Name, Value]) => ({ Name, Value }));
const option = { Name: 'Option', OptionMembers: ['Percentage', 'Amount'] };

const app = {
  Tables: [{
    Id: 270, Name: 'Bank Account',
    Fields: [
      { Id: 1, Name: 'No.', TypeDefinition: { Name: 'Code[20]' }, Properties: props({ Caption: 'No.' }) },
      { Id: 2, Name: 'Tolerance Type', TypeDefinition: option, Properties: props({ Caption: 'Tolerance Type', OptionCaption: 'Percentage,Amount' }) },
      { Id: 4, Name: 'Limit', TypeDefinition: { Name: 'Decimal' }, Properties: [] },
      { Id: 5, Name: 'Opened', TypeDefinition: { Name: 'Date' }, Properties: [] },
      { Id: 3, Name: 'Bare', TypeDefinition: { Name: 'Option', OptionMembers: [' ', 'First', 'Second'] }, Properties: [] },
    ],
  }],
  Pages: [
    {
      Id: 370, Name: 'Bank Account Card', Properties: props({ SourceTable: '270' }),
      Controls: [
        { Kind: 8, Name: 'No.', TypeDefinition: { Name: 'Code[20]' }, Properties: props({ SourceExpression: 'Rec."No."' }) },
        { Kind: 8, Name: 'Tolerance Type', TypeDefinition: option, Properties: props({ SourceExpression: 'Rec."Tolerance Type"' }) },
        { Kind: 8, Name: 'Bare', TypeDefinition: { Name: 'Option', OptionMembers: [' ', 'First', 'Second'] }, Properties: props({ SourceExpression: 'Rec.Bare' }) },
        { Kind: 8, Name: 'Own', TypeDefinition: option, Properties: props({ SourceExpression: 'Rec."Tolerance Type"', OptionCaption: 'Percent,Sum' }) },
        { Kind: 8, Name: 'Kind', TypeDefinition: { Name: 'Enum', Subtype: { Name: 'Kind' } }, Properties: props({ SourceExpression: 'KindVar' }) },
        { Kind: 8, Name: 'Limit', TypeDefinition: { Name: 'Decimal' }, Properties: props({ SourceExpression: 'Rec.Limit' }) },
        { Kind: 8, Name: 'Opened', TypeDefinition: { Name: 'Date' }, Properties: props({ SourceExpression: 'Rec.Opened' }) },
        { Kind: 6, Name: 'Lines', RelatedPagePartId: { Id: 371 } },
      ],
    },
    {
      Id: 371, Name: 'Bank Lines', Properties: props({ SourceTable: '270' }),
      Controls: [{ Kind: 3, Name: 'Rows', Controls: [
        { Kind: 8, Name: 'Line Type', TypeDefinition: option, Properties: props({ SourceExpression: 'Rec."Tolerance Type"' }) },
      ] }],
    },
  ],
  EnumTypes: [{ Id: 1, Name: 'Kind', Values: [{ Ordinal: 10, Name: 'FixedAmount', Properties: props({ Caption: 'Fixed Amount' }) }] }],
};
const index = buildIndex([app]);

const da: Translations = {
  language: 'da-DK',
  units: new Map([
    [xliffId([['Table', 'Bank Account'], ['Field', 'Tolerance Type']], 'OptionCaption'), 'Procent,Beløb'],
    [xliffId([['Table', 'Bank Account'], ['Field', 'Bare']], 'OptionCaption'), ' ,Første'],
    [xliffId([['Page', 'Bank Account Card'], ['Control', 'Own']], 'OptionCaption'), 'Pct.,Sum i alt'],
    [xliffId([['Enum', 'Kind'], ['EnumValue', 'FixedAmount']]), 'Fast beløb'],
  ]),
};

describe('the number a field stores for a value', () => {
  test('an enum value has its ordinal, an option its position', () => {
    expect(fieldValueNumber(index, 'Bank Account Card', 'Kind', 'Fixed Amount')).toBe(10);
    expect(fieldValueNumber(index, 'Bank Account Card', 'Kind', 'fixedamount')).toBe(10);
    expect(fieldValueNumber(index, 'Bank Account Card', 'Tolerance Type', 'Amount')).toBe(1);
    expect(fieldValueNumber(index, 'Bank Account Card', 'Own', 'Sum')).toBe(1);
    expect(fieldValueNumber(index, 'Bank Account Card', 'Bare', 'Second')).toBe(2);
  });

  test('no number for another kind of field or an unknown value', () => {
    expect(fieldValueNumber(index, 'Bank Account Card', 'No.', 'A')).toBeUndefined();
    expect(fieldValueNumber(index, 'Bank Account Card', 'Kind', 'Other')).toBeUndefined();
    expect(fieldValueNumber(index, 'Bank Account Card', 'Tolerance Type', '')).toBeUndefined();
  });

  test('storedNumbers lists the checks of enum and option fields only', () => {
    const rec: Recording = { description: 'd', steps: [
      { type: 'input', target: [{ page: 'Bank Account Card' }, { field: 'Kind' }], value: 'Fixed Amount' },
      { type: 'validate', target: [{ page: 'Bank Account Card' }, { field: 'Kind' }], value: 'Fixed Amount' },
      { type: 'validate', target: [{ page: 'Bank Account Card' }, { field: 'No.' }], value: 'A' },
      { type: 'validate', target: [{ page: 'Bank Account Card' }, { part: 'Lines' }, { repeater: 'Rows' }, { field: 'Line Type' }], value: 'Amount' },
    ] };
    expect([...storedNumbers(rec, index)]).toEqual([[1, 10], [3, 1]]);
  });
});

describe('fieldValueCaption', () => {
  test('an option value is found by its place in the translated list', () => {
    expect(fieldValueCaption(index, 'Bank Account Card', 'Tolerance Type', 'Amount', da)).toEqual({ text: 'Beløb', translated: true });
    expect(fieldValueCaption(index, 'Bank Account Card', 'Tolerance Type', 'percentage', da)?.text).toBe('Procent');
    expect(fieldValueCaption(index, 'Bank Account Card', 'Tolerance Type', 'Amount')).toEqual({ text: 'Amount', translated: true });
  });

  test('a control with its own option captions takes its own translation', () => {
    expect(fieldValueCaption(index, 'Bank Account Card', 'Own', 'Sum', da)?.text).toBe('Sum i alt');
    // By value name too.
    expect(fieldValueCaption(index, 'Bank Account Card', 'Own', 'Percentage', da)?.text).toBe('Pct.');
  });

  test('a translated list of another length is not used', () => {
    expect(fieldValueCaption(index, 'Bank Account Card', 'Bare', 'Second', da)).toEqual({ text: 'Second', translated: false });
  });

  test('an enum field goes through the enum', () => {
    expect(fieldValueCaption(index, 'Bank Account Card', 'Kind', 'Fixed Amount', da)?.text).toBe('Fast beløb');
  });

  test('other fields and unknown values give undefined', () => {
    expect(fieldValueCaption(index, 'Bank Account Card', 'No.', 'Amount', da)).toBeUndefined();
    expect(fieldValueCaption(index, 'Bank Account Card', 'Tolerance Type', 'Nope', da)).toBeUndefined();
    expect(fieldValueCaption(index, 'Bank Account Card', 'Bare', ' ', da)).toBeUndefined();
  });
});

describe('a row picked by a caption', () => {
  const pick = (value: unknown, target: Record<string, unknown>[] = [{ page: 'Bank Account Card' }, { part: 'Lines' }, { page: 'Bank Lines' }, { repeater: 'Rows' }]): Recording =>
    ({ steps: [{ type: 'set-current-row', target, targetRecord: { where: { value } } }] }) as unknown as Recording;
  const where = (rec: Recording) => (rec.steps[0]!['targetRecord'] as { where: Record<string, unknown> }).where;

  test('the caption is put in the language, the written value is kept', () => {
    const { recording, changes } = localizeRecording(pick('Amount'), index, da);
    expect(where(recording)).toEqual({ value: 'Beløb', sourceValue: 'Amount' });
    expect(changes).toEqual([{ list: 'steps', step: 0, field: 'Line Type', from: 'Amount', to: 'Beløb' }]);
  });

  test('in a list of values only the captions change', () => {
    const { recording } = localizeRecording(pick(['GIRO', 'Amount']), index, da);
    expect(where(recording)).toEqual({ value: ['GIRO', 'Beløb'], sourceValue: ['GIRO', 'Amount'] });
  });

  test('a key, and a caption that two fields of the page translate differently, stay as written', () => {
    const keyed = pick('GIRO');
    expect(localizeRecording(keyed, index, da).recording.steps[0]).toBe(keyed.steps[0]!);
    // On the card, "Tolerance Type" shows Beløb for Amount and "Own" shows Sum i alt.
    const split = pick('Amount', [{ page: 'Bank Account Card' }, { repeater: 'Rows' }]);
    expect(localizeRecording(split, index, da).recording.steps[0]).toBe(split.steps[0]!);
  });
});

describe('localizeRecording', () => {
  const card = { page: 'Bank Account Card', runtimeRef: 'b1' };
  const rec: Recording = {
    description: 'demo',
    prepare: [{ type: 'input', target: [card, { field: 'Kind' }], value: 'Fixed Amount' }],
    steps: [
      { type: 'input', target: [card, { field: 'No.' }], value: 'Amount' },
      { type: 'input', target: [card, { field: 'Tolerance Type' }], value: 'Amount' },
      { type: 'validate', target: [card, { field: 'Tolerance Type' }], value: 'Amount' },
      { type: 'input', target: [card, { part: 'Lines' }, { page: 'Bank Lines' }, { repeater: 'Rows' }, { field: 'Line Type' }], value: 'Percentage' },
      { type: 'input', target: [card, { field: 'Tolerance Type', scope: 'filter' }], value: 'Amount' },
      { type: 'input', target: [card, { field: 'Tolerance Type' }], value: 'Beløb' },
      { type: 'input', target: [card, { field: 'No.', scope: 'filter' }], value: 'Amount' },
    ],
  };

  test('turns enum and option values into the language, and nothing else', () => {
    const { recording, changes } = localizeRecording(rec, index, da);
    // Step 4 types into the filter pane: an option column is filtered by the caption of the language.
    expect(recording.steps.map((s) => s.value)).toEqual(['Amount', 'Beløb', 'Beløb', 'Procent', 'Beløb', 'Beløb', 'Amount']);
    expect(recording.prepare![0]!.value).toBe('Fast beløb');
    expect(changes).toEqual([
      { list: 'steps', step: 1, field: 'Tolerance Type', from: 'Amount', to: 'Beløb' },
      { list: 'steps', step: 2, field: 'Tolerance Type', from: 'Amount', to: 'Beløb' },
      { list: 'steps', step: 3, field: 'Line Type', from: 'Percentage', to: 'Procent' },
      { list: 'steps', step: 4, field: 'Tolerance Type', from: 'Amount', to: 'Beløb' },
      { list: 'prepare', step: 0, field: 'Kind', from: 'Fixed Amount', to: 'Fast beløb' },
    ]);
  });

  test('numbers and dates take the form of the region; codes and texts do not', () => {
    const typed: Recording = {
      description: 'demo',
      steps: [
        { type: 'input', target: [card, { field: 'Limit' }], value: '1234.56' },
        { type: 'validate', target: [card, { field: 'Limit' }], value: 1234.5 },
        { type: 'input', target: [card, { field: 'Opened' }], value: '12/31/2026' },
        { type: 'input', target: [card, { field: 'Opened' }], value: 't' },
        { type: 'input', target: [card, { field: 'No.' }], value: '1234.56' },
      ],
    };
    const { recording, changes } = localizeRecording(typed, index, da);
    expect(recording.steps.map((s) => s.value)).toEqual(['1234,56', '1234,5', expect.stringMatching(/^31\D12\D2026$/), 't', '1234.56']);
    expect(changes.map((c) => c.step)).toEqual([0, 1, 2]);
  });

  test('leaves the recording it was given as it was', () => {
    localizeRecording(rec, index, da);
    expect(rec.steps[1]!.value).toBe('Amount');
  });
});

describe('localizeHints', () => {
  const group = (name: string, caption: string, controls: unknown[]) => ({ Kind: 1, Name: name, Properties: props({ Caption: caption }), Controls: controls });
  const text = (name: string) => ({ Kind: 8, Name: name, TypeDefinition: { Name: 'Text[50]' }, Properties: [] });
  const tabs = buildIndex([
    {
      Pages: [{
        Id: 1, Name: 'Card', Properties: [],
        Controls: [{ Kind: 0, Name: 'Content', Controls: [group('General', 'General', [text('Name')]), group('Posting', 'Posting', [text('Group')]), text('Loose')] }],
      }],
    },
    {
      PageExtensions: [{
        TargetObject: '#abc#Card', Name: 'Card Ext',
        ControlChanges: [
          { Anchor: 'Name', Controls: [text('Added')] },
          { Anchor: 'Posting', Controls: [group('Bank', 'Bank', [text('Bank Code')])] },
        ],
      }],
    },
  ]);
  const danish: Translations = {
    language: 'da-DK',
    units: new Map([
      [xliffId([['Page', 'Card'], ['Control', 'General']]), 'Generelt'],
      [xliffId([['PageExtension', 'Card Ext'], ['Control', 'Bank']]), 'Bankoplysninger'],
    ]),
  };
  const step = (field: string) => ({ type: 'input', target: [{ page: 'Card' }, { field }], value: 'x' });

  test('gives each field the caption its FastTab shows in the language', () => {
    const rec: Recording = { description: 'd', prepare: [step('Added')], steps: [step('Name'), step('Group'), step('Loose')] };
    expect(localizeHints(rec, tabs, danish)).toEqual({
      // Name: on the page's own FastTab. Added: next to Name, so on the same one.
      // Group: its FastTab has no translation, so it shows the source caption.
      fieldGroups: { Name: 'Generelt', Added: 'Generelt', Group: 'Posting' },
    });
  });
});
