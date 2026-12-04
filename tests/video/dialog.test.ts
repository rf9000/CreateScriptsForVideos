import { describe, test, expect } from 'bun:test';
import { engineSteps, formsText, topDialog } from '../../src/video/dialog.ts';
import type { FormFacts } from '../../src/video/dialog.ts';
import { dialogStepOf, lintRecording } from '../../src/video/recording.ts';
import type { Recording, RecordingStep } from '../../src/video/recording.ts';

const page: FormFacts = { designName: 'Sales Order', automationId: 'p1', caption: 'Sales Order - 101005', modal: false, kind: 'page', text: 'Sales Order - 101005', buttons: [] };
const confirm: FormFacts = {
  designName: null, automationId: 'c1', caption: 'Confirm', modal: true, kind: 'dialog',
  text: "Confirm | Delete 01121212 ∙ Spotsmeyer's Furnishings?",
  buttons: [{ designName: null, automationId: 'yes-id', caption: 'Yes' }, { designName: null, automationId: 'no-id', caption: 'No' }],
};
const menu: FormFacts = {
  designName: null, automationId: 'm1', caption: 'Choose', modal: true, kind: 'dialog',
  text: 'Choose | Information | Ship and Invoice | Ship | Invoice',
  buttons: [{ designName: null, automationId: 'ok-id', caption: 'OK' }, { designName: null, automationId: 'cancel-id', caption: 'Cancel' }],
  optionField: { designName: 'AL:STRMENU', automationId: 'opt-id', caption: null },
};
const message: FormFacts = {
  designName: null, automationId: 'g1', caption: null, modal: true, kind: 'message', text: 'There is nothing to post.', buttons: [],
  message: { automationId: 'msg-id', text: 'There is nothing to post.' },
};

describe('dialogStepOf', () => {
  test('reads the words, the button, the choice and optional', () => {
    const step: RecordingStep = { type: 'invoke', target: [{ dialog: ' Do you want to post ' }, { button: 'Yes' }], choose: 'Ship', optional: true };
    expect(dialogStepOf(step)).toEqual({ text: 'Do you want to post', button: 'Yes', choose: 'Ship', optional: true });
  });

  test('a step on a page is not a dialog step', () => {
    expect(dialogStepOf({ type: 'invoke', target: [{ page: 'P' }, { action: 'Post' }] })).toBeUndefined();
  });

  test('a malformed dialog step is left to lint, not played as a dialog', () => {
    expect(dialogStepOf({ type: 'invoke', target: [{ dialog: 'x' }] })).toBeUndefined();
  });
});

describe('lint of dialog steps', () => {
  const rec = (step: RecordingStep): Recording => ({
    description: 'd',
    steps: [step, { type: 'validate', target: [{ page: 'P' }, { field: 'F' }], value: '1' }],
  });

  test('a well-formed dialog step passes', () => {
    expect(lintRecording(rec({ type: 'invoke', target: [{ dialog: 'Delete' }, { button: 'No' }] }))).toEqual([]);
  });

  test('missing button, wrong type and a page reference are reported', () => {
    expect(lintRecording(rec({ type: 'invoke', target: [{ dialog: 'Delete' }] }))[0]).toContain('a dialog step is `type: invoke`');
    expect(lintRecording(rec({ type: 'input', target: [{ dialog: 'Delete' }, { button: 'No' }], value: 'x' }))[0]).toContain('a dialog step is `type: invoke`');
    expect(lintRecording(rec({ type: 'invoke', target: [{ dialog: 'Delete', runtimeRef: 'a' }, { button: 'No' }] })).join(' ')).toContain('no page and no runtimeRef');
  });
});

describe('engineSteps', () => {
  test('a Confirm is answered with the ids read from the open dialog', () => {
    const built = engineSteps({ text: 'delete 01121212', button: 'no', optional: false }, confirm);
    expect(built).toEqual({
      slices: [[{
        type: 'invoke',
        target: [{ page: null, automationId: 'c1' }, { action: null, automationId: 'no-id', caption: 'No' }],
        description: 'Invoke <caption>No</caption>',
      }]],
    });
  });

  test('a StrMenu gets its choice first, then the button, as two slices', () => {
    const built = engineSteps({ text: 'Ship', button: 'OK', choose: 'Ship and Invoice', optional: false }, menu);
    if ('error' in built) throw new Error(built.error);
    expect(built.slices).toHaveLength(2);
    expect(built.slices[0]![0]).toMatchObject({ type: 'input', value: 'Ship and Invoice', target: [{ page: null, automationId: 'm1' }, { field: 'AL:STRMENU', automationId: 'opt-id' }] });
    expect(built.slices[1]![0]).toMatchObject({ type: 'invoke', target: [{ page: null, automationId: 'm1' }, { automationId: 'ok-id' }] });
  });

  test('a Message is closed with the message step', () => {
    expect(engineSteps({ text: 'nothing to post', button: 'OK', optional: false }, message)).toEqual({
      slices: [[{ type: 'message', automationId: 'msg-id', text: 'There is nothing to post.', description: 'Message There is nothing to post.' }]],
    });
  });

  test('another dialog than the recording means is an error that shows what is open', () => {
    const built = engineSteps({ text: 'Do you want to post', button: 'Yes', optional: false }, confirm);
    expect(built).toEqual({ error: expect.stringContaining("Spotsmeyer's Furnishings") });
    expect((built as { error: string }).error).toContain('expects it to show "Do you want to post"');
  });

  test('a button the dialog does not have lists the ones it has', () => {
    const built = engineSteps({ text: 'Delete', button: 'OK', optional: false }, confirm) as { error: string };
    expect(built.error).toContain('no button "OK"; its buttons: Yes, No');
  });

  test('a choice on a dialog without options, and an error dialog, are refused', () => {
    expect((engineSteps({ text: 'Delete', button: 'Yes', choose: 'Ship', optional: false }, confirm) as { error: string }).error).toContain('no option list');
    const error: FormFacts = { ...confirm, kind: 'error', text: 'Page Sales Orders has to close.' };
    expect((engineSteps({ text: 'Delete', button: 'Yes', optional: false }, error) as { error: string }).error).toContain('an error is open');
  });
});

describe('topDialog and formsText', () => {
  test('only a dialog on top counts', () => {
    expect(topDialog([page, confirm])).toBe(confirm);
    expect(topDialog([confirm, page])).toBeUndefined();
    expect(topDialog([])).toBeUndefined();
  });

  test('lists pages by name and dialogs by what they show and their buttons', () => {
    const text = formsText([page, confirm]);
    expect(text).toContain('0: Sales Order "Sales Order - 101005"');
    expect(text).toContain('1: (dialog, automationId c1) [modal]');
    expect(text).toContain('buttons: Yes, No');
  });
});
