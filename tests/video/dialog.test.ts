import { describe, test, expect } from 'bun:test';
import { engineSteps, findButton, formsText, httpConsentOf, showsSourceLanguage, topDialog } from '../../src/video/dialog.ts';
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
    expect(text).toContain('buttons: Yes (yes-id), No (no-id)');
  });
});

describe('the platform question about outside services', () => {
  const buttons = [
    { designName: null, automationId: 'ok', caption: 'OK', role: 'Ok' },
    { designName: null, automationId: 'cancel', caption: 'Annuller', role: 'Cancel' },
  ];
  const consent: FormFacts = {
    designName: null, automationId: 'd1', caption: 'Vælg', modal: true, kind: 'dialog',
    text: "Vælg | Oplysninger | Udvidelsen 'Continia Banking by Continia Software' foretager en anmodning om en ekstern tjeneste. Vil du tillade denne anmodning? | Tillad altid | Tillad én gang | Bloker altid | Blokér én gang",
    buttons,
    optionField: { designName: 'AL:STRMENU', automationId: 'opt', caption: null },
    options: ['Tillad altid', 'Tillad én gang', 'Bloker altid', 'Blokér én gang'],
  };

  test('is known by its shape, in any language', () => {
    expect(httpConsentOf([page, consent])).toBe(consent);
    const english = { ...consent, text: "Choose | The extension 'Continia Banking by Continia Software' is making a request to an external service. Do you want to allow this request? | Allow Always | Allow Once | Block Always | Block Once", options: ['Allow Always', 'Allow Once', 'Block Always', 'Block Once'] };
    expect(httpConsentOf([english])).toBe(english);
  });

  test('an option list the demo itself opens is not taken for it', () => {
    // Another number of options, no extension named the platform's way, or not on top.
    expect(httpConsentOf([{ ...consent, options: ['Ship', 'Invoice', 'Ship and Invoice'] }])).toBeUndefined();
    expect(httpConsentOf([{ ...consent, text: 'Vælg | Hvad vil du bogføre? | A | B | C | D' }])).toBeUndefined();
    expect(httpConsentOf([consent, page])).toBeUndefined();
    expect(httpConsentOf([{ ...consent, buttons: [buttons[0]!] }])).toBeUndefined();
    expect(httpConsentOf([menu])).toBeUndefined();
    expect(httpConsentOf([])).toBeUndefined();
  });

  test('is answered with its first option and OK', () => {
    const built = engineSteps({ text: '', button: 'OK', choose: consent.options![0]!, optional: false }, consent, false);
    expect('slices' in built && built.slices.map((s) => s[0]!.type)).toEqual(['input', 'invoke']);
    expect('slices' in built && built.slices[0]![0]!.value).toBe('Tillad altid');
    expect('slices' in built && built.slices[1]![0]!.target![1]).toMatchObject({ automationId: 'ok' });
  });
});

describe('a dialog on a client in another language', () => {
  const danish: FormFacts = {
    designName: null, automationId: 'c1', caption: 'Bekræft', modal: true, kind: 'dialog',
    text: 'Bekræft | Slet 01121212 ∙ Møbelhuset?',
    buttons: [
      { designName: null, automationId: 'yes-id', caption: 'Ja', role: 'Yes' },
      { designName: null, automationId: 'no-id', caption: 'Nej', role: 'No' },
    ],
  };
  const step = { text: 'delete', button: 'No', optional: false };

  test('the button is found by its role when no caption matches', () => {
    expect(findButton(danish.buttons, 'Yes')?.caption).toBe('Ja');
    expect(findButton(danish.buttons, ' no ')?.automationId).toBe('no-id');
    expect(findButton(danish.buttons, 'OK')).toBeUndefined();
    expect(findButton([{ designName: null, automationId: 'x', caption: 'Annuller', role: 'LookupCancel' }], 'Cancel')?.automationId).toBe('x');
  });

  test('a caption that matches wins over a role', () => {
    const buttons = [
      { designName: null, automationId: 'a', caption: 'Ja', role: 'Ok' },
      { designName: null, automationId: 'b', caption: 'OK', role: null },
    ];
    expect(findButton(buttons, 'OK')?.automationId).toBe('b');
  });

  test('the words are compared only when the client shows the language of the recording', () => {
    expect(engineSteps(step, danish)).toEqual({ error: expect.stringContaining('the recording expects it to show "delete"') });
    const built = engineSteps(step, danish, false);
    expect('slices' in built && built.slices[0]![0]!.target![1]).toEqual({ action: null, automationId: 'no-id', caption: 'Nej' });
  });

  test('a button that is not there is reported with the roles', () => {
    expect(engineSteps({ ...step, button: 'OK' }, danish, false)).toEqual({ error: expect.stringContaining('its buttons: Ja (Yes), Nej (No)') });
  });

  test('which client languages count as the language of the recording', () => {
    expect(showsSourceLanguage('en-US')).toBe(true);
    expect(showsSourceLanguage('en-GB')).toBe(true);
    expect(showsSourceLanguage(undefined)).toBe(true);
    expect(showsSourceLanguage('')).toBe(true);
    expect(showsSourceLanguage('da-DK')).toBe(false);
  });
});
