/** One person at a screen: the page or the phone, read and used in the same words. */
import { createApp, type App } from '@app/model';
import { createMemoryHost, type MemoryHost } from '@app/host-memory';
import { kit as dom } from '@app/ui/dom';
import type { Kit } from '@app/ui/kit';
import { kit as phone } from '@app/ui/phone';
import { createScreens as inTypeScript } from '@app/ui/screens';
import { render as renderPhone } from '@nativescript-community/solid-js';
import { render as renderPage } from '@solidjs/web';
import { flush } from 'solid-js';
import { createEnvironment } from 'undom-ng';

export type Screens = (kit: Kit) => (props: { readonly app: App }) => any;
export interface View {
  readonly app: App;
  readonly host: MemoryHost;
  /** What someone meets on the screen, in order. */
  read(): string[];
  /** Types into a field, in place of what is there. */
  type(text: string, field?: string): Promise<void>;
  enter(): Promise<void>;
  /** Presses the button, or turns the switch, that a screen reader calls `name`. */
  press(name: string, nth?: number): Promise<void>;
  /** Does something that may draw on this screen, and waits until it is drawn. */
  during(work: () => unknown): Promise<void>;
  close(): void;
}
export type Open = (host?: MemoryHost, screens?: Screens) => Promise<View>;

const LIST_FIELD = 'What needs doing?';
const button = (name: string, chosen: boolean) => `button ${name}${chosen ? ' (chosen)' : ''}`;
const check = (name: string, on: boolean) => `check ${name}${on ? ' (on)' : ''}`;
const pick = <T>(found: readonly T[], name: string, nth = 0): T => {
  const one = found[nth];
  if (one === undefined) throw new Error(`nothing on the screen is called ${name}`);
  return one;
};
/** Screens in ReactiveScript write a moment after the event, and not within it. */
const settled = async (app: App) => {
  for (let turn = 0; turn < 3; turn += 1) {
    await app.settled();
    await new Promise((next) => setTimeout(next));
    flush();
  }
};

export const openPage: Open = async (host = createMemoryHost(), screens = inTypeScript) => {
  const app = createApp(host, { auto: false });
  const root = document.body.appendChild(document.createElement('div'));
  const Main = screens(dom);
  const stop = renderPage(() => Main({ app }), root);
  await settled(app);
  const all = () => [...root.querySelectorAll<HTMLElement>('h1, h2, p, button, input, textarea')];
  const nameOf = (node: HTMLElement) =>
    node.getAttribute('aria-label') ?? (node.closest('label') ?? node).textContent ?? '';
  const field = (name: string) => pick([...root.querySelectorAll<HTMLInputElement>('input[type=text]')].filter((node) => nameOf(node) === name), name);
  const during = async (work: () => unknown) => {
    await work();
    await settled(app);
  };
  return {
    app, host, during,
    read: () =>
      all().map((node) => {
        if (node.tagName === 'H1') return `title ${node.textContent}`;
        if (node.tagName === 'H2') return `heading ${node.textContent}`;
        if (node.tagName === 'P') return `words ${node.textContent}`;
        if (node instanceof HTMLTextAreaElement) return `code ${nameOf(node)}: ${node.value}`;
        if (node instanceof HTMLButtonElement) return button(nameOf(node), node.getAttribute('aria-pressed') === 'true');
        const input = node as HTMLInputElement;
        return input.type === 'checkbox' ? check(nameOf(input), input.checked) : `field ${nameOf(input)}: ${input.value}`;
      }),
    type: (text, name = LIST_FIELD) =>
      during(() => {
        field(name).value = text;
        field(name).dispatchEvent(new InputEvent('input', { bubbles: true }));
      }),
    enter: () => during(() => field(LIST_FIELD).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))),
    press: (name, nth) =>
      during(() => pick(all().filter((node) => node.matches('button, [type=checkbox]') && nameOf(node) === name), name, nth).click()),
    close() {
      stop();
      app.dispose();
      root.remove();
    },
  };
};

// The renderer makes its nodes with whatever `document` is at that moment, so the phone's is in place for as
// long as something here is being drawn. A page and a phone are never drawn at the same time.
const phones: any = createEnvironment().createDocument('http://www.w3.org/1999/xhtml', 'phone');
export async function onPhone(work: () => unknown): Promise<void> {
  const before = globalThis.document;
  const use = (value: unknown) => Object.defineProperty(globalThis, 'document', { value, configurable: true, writable: true });
  use(phones);
  try {
    await work();
  } finally {
    use(before);
  }
}

/**
 * The phone's screen without a phone: the binding's own renderer over a small document in memory, where
 * the real one keeps native views. How a view looks, and what NativeScript does with it, needs a device.
 */
export const openPhone: Open = async (host = createMemoryHost(), screens = inTypeScript) => {
  const app = createApp(host, { auto: false });
  const root = phones.createElement('page');
  const Main = screens(phone);
  const during = (work: () => unknown) =>
    onPhone(async () => {
      await work();
      await settled(app);
    });
  let stop = () => {};
  await during(() => {
    stop = renderPhone(() => Main({ app }), root);
  });
  const all = (node: any = root): any[] => {
    const below: any[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) if (child.nodeType === 1) below.push(child, ...all(child));
    return below;
  };
  const kind = (node: any): string => node.localName.toLowerCase();
  const get = (node: any, name: string) => node.getAttribute(name);
  const nameOf = (node: any): string => get(node, 'accessibilityLabel') ?? get(node, 'text');
  const field = (name: string) => pick(all().filter((node) => kind(node) === 'textfield' && nameOf(node) === name), name);
  const say = (node: any, event: string, now: Record<string, unknown> = {}) =>
    during(() => {
      for (const [name, value] of Object.entries(now)) node[name] = value;
      node.dispatchEvent(phones.createEvent(event));
    });
  return {
    app, host, during,
    read: () =>
      all().flatMap((node) => {
        switch (kind(node)) {
          case 'actionbar': return [`title ${get(node, 'title')}`];
          case 'label':
            // A switch and the words beside it are one thing to a person.
            if (get(node.parentNode, 'class') === 'check') return [];
            return [`${get(node, 'class') === 'heading' ? 'heading' : 'words'} ${get(node, 'text')}`];
          case 'button': return [button(nameOf(node), get(node, 'accessibilityState') === 'selected')];
          case 'switch': return [check(nameOf(node), Boolean(get(node, 'checked')))];
          case 'textfield': return [`field ${nameOf(node)}: ${get(node, 'text')}`];
          case 'textview': return [`code ${nameOf(node)}: ${get(node, 'text')}`];
          default: return [];
        }
      }),
    type: (text, name = LIST_FIELD) => say(field(name), 'textChange', { text }),
    enter: () => say(field(LIST_FIELD), 'returnPress'),
    press(name, nth) {
      const node = pick(all().filter((one) => ['button', 'switch'].includes(kind(one)) && nameOf(one) === name), name, nth);
      if (kind(node) === 'switch') return say(node, 'checkedChange', { checked: !get(node, 'checked') });
      return say(node, 'tap');
    },
    close() {
      stop();
      app.dispose();
    },
  };
};
