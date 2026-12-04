/// <reference lib="dom" />
import type { Frame, Page } from 'playwright';
import { animateClick } from './cursor.ts';
import { awaitFrame, errorText, play } from './bc-session.ts';
import type { DialogStep, RecordingStep } from './recording.ts';

/**
 * Dialogs that AL code opens without a page: Confirm (Yes/No), StrMenu (an option list with
 * OK/Cancel) and Message (OK). They have no name in the symbols, so a recording cannot target them
 * the way it targets a page. BC's replay engine plays them when a step carries the dialog's and the
 * button's automation ids. Those ids are read here from BC's own form tree at the moment the dialog
 * is open, so no recording has to know them: the recording names the dialog by words it shows and
 * the button by its caption. Proven on BC 29 with a Confirm (delete a customer), a StrMenu (post a
 * sales order) and the Message behind an empty journal.
 */

export type FormControl = { designName: string | null; automationId: string | null; caption: string | null };
/** One open page or dialog, as BC's engine sees it. */
export type FormFacts = {
  /** The page's name; null for a Confirm, a StrMenu, a Message and an error. */
  designName: string | null;
  automationId: string | null;
  caption: string | null;
  modal: boolean;
  kind: 'page' | 'dialog' | 'message' | 'error';
  /** Everything the form shows as text: its title, labels, a StrMenu's options, a Message's text. */
  text: string;
  buttons: FormControl[];
  /** A StrMenu's option list. */
  optionField?: FormControl;
  /** A Message is closed by its own step type, which carries these. */
  message?: { automationId: string | null; text: string };
};

/** How long a dialog step waits for its dialog to open. An optional one gives up sooner. */
export const DIALOG_WAIT_MS = 6000;
export const OPTIONAL_DIALOG_WAIT_MS = 2000;
const POLL_MS = 250;
/** Between choosing an option and pressing the button, so the viewer sees the choice. */
const AFTER_CHOICE_MS = 700;

/**
 * The open forms, bottom to top, read from the web client's form manager. The client's modules are
 * found by what they export, never by their number: the numbers change with every build of BC.
 * Throws when this build of the client cannot be read.
 */
export async function readForms(frame: Frame): Promise<FormFacts[]> {
  return frame.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    // Found once per page load, then kept: the search reads the source of every client module.
    const locate = (): { container: any; dependency: any; lib: any } => {
      const chunks = w['webpackChunkDN'];
      if (!chunks?.push) throw new Error('the web client has no module table (webpackChunkDN)');
      let req: any;
      chunks.push([[Symbol('forms')], {}, (r: unknown) => { req = r; }]);
      // The page-scripting engine itself resolves its targets with
      // `x.Container.tryResolve(y.Dependency.FormManager)` and `instanceof z.ActionControl`. The
      // module that says so names the three modules it imports; those are the ones needed here.
      const use = /(\w+)\.Container\.tryResolve\((\w+)\.Dependency\.FormManager\)/;
      const action = /instanceof (\w+)\.ActionControl\b/;
      for (const factory of Object.values(req?.m ?? {}) as unknown[]) {
        const source = String(factory);
        const u = use.exec(source);
        const a = action.exec(source);
        if (!u || !a) continue;
        const idOf = (name: string) => new RegExp(`[\\s,;(]${name}=\\w+\\((\\d+)\\)`).exec(source)?.[1];
        const ids = [idOf(u[1]!), idOf(u[2]!), idOf(a[1]!)];
        if (ids.some((id) => id === undefined)) continue;
        try {
          const container = req(Number(ids[0])).Container;
          const dependency = req(Number(ids[1])).Dependency;
          const lib = req(Number(ids[2]));
          if (typeof container?.tryResolve === 'function' && dependency?.FormManager !== undefined && lib?.ActionControl) {
            return { container, dependency, lib };
          }
        } catch {
          // not this module; try the next one that matches
        }
      }
      throw new Error('the web client form manager was not found in this build of the client');
    };
    const found = (w['__demoFormModules'] ??= locate());
    const lib = found.lib;
    const manager = found.container.tryResolve(found.dependency.FormManager);
    if (!manager) throw new Error('the web client has no form manager yet');

    const control = (c: any) => ({ designName: c.designName ?? null, automationId: c.controlIdentifier ?? null, caption: c.caption ?? null });
    const describe = (form: any) => {
      const buttons: any[] = [];
      const texts: string[] = [];
      let optionField: any;
      const add = (t: unknown) => { if (typeof t === 'string' && t.trim() && !texts.includes(t.trim())) texts.push(t.trim()); };
      add(form.caption);
      const walk = (c: any, depth: number) => {
        if (!c || depth > 12) return;
        if (c !== form) {
          if (c instanceof lib.ActionControl) {
            if (c.visible !== false && c.caption) buttons.push(control(c));
          } else {
            add(c.caption);
            if (c.designName === 'AL:STRMENU') {
              optionField = control(c);
              add(c.stringValue);
              for (const o of c.options ?? c.items ?? []) add(typeof o === 'string' ? o : o?.caption ?? o?.text ?? o?.name);
            }
          }
        }
        for (const child of c.children ?? []) walk(child, depth + 1);
      };
      const isMessage = !!lib.MessageDialog && form instanceof lib.MessageDialog;
      const isError = typeof lib.isErrorDialog === 'function' && !!lib.isErrorDialog(form);
      // A named page lists hundreds of controls; only a dialog's content is read.
      if (!form.designName) walk(form, 0);
      if (isMessage) add(form.message?.text);
      return {
        designName: form.designName ?? null,
        automationId: form.controlIdentifier ?? null,
        caption: form.caption ?? null,
        modal: !!form.isModal,
        kind: isMessage ? 'message' : isError ? 'error' : form.designName ? 'page' : 'dialog',
        text: texts.join(' | ').replace(/&/g, ''),
        buttons,
        ...(optionField ? { optionField } : {}),
        ...(isMessage ? { message: { automationId: form.message?.automationId ?? null, text: String(form.message?.text ?? '') } } : {}),
      };
    };
    return (manager.interactiveForms as any[]).map(describe);
  }) as Promise<FormFacts[]>;
}

/** The open forms in one line each, for the dump of a failed step. */
export function formsText(forms: FormFacts[]): string {
  return forms
    .map((f, i) => {
      const name = f.designName ?? `(${f.kind}, automationId ${f.automationId ?? '?'})`;
      const buttons = f.buttons.length ? ` buttons: ${f.buttons.map((b) => b.caption).join(', ')}` : '';
      const text = f.designName ? ` "${f.caption ?? ''}"` : ` "${f.text.slice(0, 400)}"`;
      return `${i}: ${name}${f.modal ? ' [modal]' : ''}${text}${buttons}`;
    })
    .join('\n');
}

const norm = (s: string) => s.replace(/&/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The dialog on top, or undefined when the top form is a named page (or nothing is open). */
export function topDialog(forms: FormFacts[]): FormFacts | undefined {
  const top = forms.at(-1);
  return top && top.kind !== 'page' ? top : undefined;
}

/**
 * Pure: the engine steps that answer the open dialog as the recording asks, each list played as one
 * slice (the choice, then the button). An error instead when the dialog is not the one the recording
 * means: other words, no such button, no such option list.
 */
export function engineSteps(step: DialogStep, dialog: FormFacts): { slices: RecordingStep[][] } | { error: string } {
  const shown = `"${dialog.text.slice(0, 300)}"`;
  if (dialog.kind === 'error') return { error: `an error is open instead of the dialog "${step.text}": ${shown}` };
  if (!norm(dialog.text).includes(norm(step.text))) {
    return { error: `the open dialog shows ${shown}; the recording expects it to show "${step.text}"` };
  }
  if (dialog.kind === 'message' && dialog.message) {
    if (step.choose !== undefined) return { error: `the open dialog is a message ${shown}; it has no options to choose` };
    return { slices: [[{ type: 'message', automationId: dialog.message.automationId, text: dialog.message.text, description: `Message ${dialog.message.text}` }]] };
  }
  const button = dialog.buttons.find((b) => norm(b.caption ?? '') === norm(step.button));
  if (!button) {
    return { error: `the dialog ${shown} has no button "${step.button}"; its buttons: ${dialog.buttons.map((b) => b.caption).join(', ') || 'none'}` };
  }
  const pageRef = { page: null, automationId: dialog.automationId };
  const slices: RecordingStep[][] = [];
  if (step.choose !== undefined) {
    if (!dialog.optionField) return { error: `the dialog ${shown} has no option list to choose "${step.choose}" from` };
    slices.push([{
      type: 'input',
      target: [pageRef, { field: dialog.optionField.designName, automationId: dialog.optionField.automationId }],
      value: step.choose,
      description: `Input <value>${step.choose}</value>`,
    }]);
  }
  slices.push([{
    type: 'invoke',
    target: [pageRef, { action: button.designName, automationId: button.automationId, caption: button.caption }],
    description: `Invoke <caption>${button.caption}</caption>`,
  }]);
  return { slices };
}

export type DialogAnswer = { error?: string; skipped?: boolean; cursor: boolean };

async function pointAt(page: Page, frame: Frame, role: 'button' | 'radio' | 'text', name: string): Promise<boolean> {
  for (const f of [frame, ...page.frames().filter((x) => x !== frame)]) {
    const found = role === 'text'
      ? f.getByText(name, { exact: true }).filter({ visible: true })
      : f.getByRole(role, { name, exact: true }).filter({ visible: true });
    const box = await found.last().boundingBox({ timeout: 1000 }).catch(() => null);
    if (!box) continue;
    await animateClick(page, box.x + box.width / 2, box.y + box.height / 2);
    return true;
  }
  return false;
}

/**
 * Answers the dialog a recording step names. Waits for it to open, checks that it shows the words
 * the recording gives, holds it on screen (`holdMs`, counted from the moment it is seen), shows the
 * cursor on the choice and the button, and lets BC's engine do the answer. A step marked optional
 * is skipped when no dialog opens: some questions are asked only on some data.
 */
export async function answerDialog(
  page: Page,
  step: DialogStep,
  notes: string[],
  holdMs: (seenAtMs: number) => number = () => 0,
): Promise<DialogAnswer> {
  const limit = Date.now() + (step.optional ? OPTIONAL_DIALOG_WAIT_MS : DIALOG_WAIT_MS);
  let forms: FormFacts[] = [];
  let dialog: FormFacts | undefined;
  for (;;) {
    const frame = await awaitFrame(page);
    try {
      forms = await readForms(frame);
    } catch (err) {
      return { error: `dialog "${step.text}": ${err instanceof Error ? err.message : String(err)}`, cursor: false };
    }
    dialog = topDialog(forms);
    if (dialog || Date.now() >= limit) break;
    await page.waitForTimeout(POLL_MS);
  }
  if (!dialog) {
    if (step.optional) {
      notes.push(`no dialog "${step.text}" opened; optional step skipped`);
      return { skipped: true, cursor: false };
    }
    const top = forms.at(-1);
    return { error: `no dialog is open for "${step.text}"; on top is ${top ? `page "${top.designName}"` : 'nothing'}`, cursor: false };
  }
  const built = engineSteps(step, dialog);
  if ('error' in built) return { error: built.error, cursor: false };
  notes.push(`dialog ${dialog.kind} "${dialog.text.slice(0, 120)}"`);
  const hold = holdMs(Date.now());
  if (hold > 0) {
    notes.push(`held ${hold} ms: the dialog had just opened`);
    await page.waitForTimeout(hold);
  }
  let cursor = false;
  for (const [i, steps] of built.slices.entries()) {
    const last = i === built.slices.length - 1;
    const frame = await awaitFrame(page);
    const shown = last
      ? await pointAt(page, frame, 'button', dialog.kind === 'message' ? step.button : steps[0]!.target?.[1]?.['caption'] as string ?? step.button).catch(() => false)
      : (await pointAt(page, frame, 'radio', step.choose!).catch(() => false)) || (await pointAt(page, frame, 'text', step.choose!).catch(() => false));
    cursor = cursor || shown;
    try {
      const result = await play(page, { description: `dialog ${step.text}`, steps });
      const error = errorText(result.error) ?? errorText(result.fileErrors);
      if (error) return { error, cursor };
    } catch (err) {
      return { error: `recorder: ${String(err)}`, cursor };
    }
    if (!last) await page.waitForTimeout(AFTER_CHOICE_MS);
  }
  return { cursor };
}
