/** One person at two screens: the page and the phone, read and used in the same words. */
import { createApp, type App } from '@app/model';
import { createMemoryHost, type MemoryHost } from '@app/host-memory';
import { kit as dom } from '@app/ui/dom';
import { kit as phone } from '@app/ui/phone';
import { createScreens } from '@app/ui/screens';
import { render as renderPhone } from '@nativescript-community/solid-js';
import { render as renderPage } from '@solidjs/web';
import { flush } from 'solid-js';
import { createEnvironment } from 'undom-ng';

export interface View {
  readonly app: App;
  readonly host: MemoryHost;
  /** What someone meets on the screen, in order. */
  read(): string[];
  type(text: string): Promise<void>;
  enter(): Promise<void>;
  /** Presses the button, or turns the switch, that a screen reader calls `name`. */
  press(name: string, nth?: number): Promise<void>;
  close(): void;
}

const button = (name: string, chosen: boolean | undefined) => `button ${name}${chosen ? ' (chosen)' : ''}`;
const check = (name: string, on: boolean) => `check ${name}${on ? ' (on)' : ''}`;
const pick = <T>(found: readonly T[], name: string, nth: number): T => {
  const one = found[nth];
  if (one === undefined) throw new Error(`nothing on the screen is called ${name}`);
  return one;
};

export async function openPage(): Promise<View> {
  const host = createMemoryHost();
  const app = createApp(host);
  const root = document.body.appendChild(document.createElement('div'));
  const List = createScreens(dom);
  const stop = renderPage(() => List({ app }), root);
  const settle = async () => {
    await app.settled();
    flush();
  };
  await settle();
  const all = () => [...root.querySelectorAll<HTMLElement>('h1, p, button, input')];
  const nameOf = (node: HTMLElement) =>
    node.getAttribute('aria-label') ?? (node.closest('label') ?? node).textContent ?? '';
  const field = () => root.querySelector<HTMLInputElement>('input[type=text]')!;
  return {
    app,
    host,
    read: () =>
      all().map((node) => {
        if (node.tagName === 'H1') return `title ${node.textContent}`;
        if (node.tagName === 'P') return `words ${node.textContent}`;
        if (node instanceof HTMLButtonElement) return button(nameOf(node), node.getAttribute('aria-pressed') === 'true');
        const input = node as HTMLInputElement;
        return input.type === 'checkbox' ? check(nameOf(input), input.checked) : `field ${nameOf(input)}: ${input.value}`;
      }),
    type(text) {
      field().value = text;
      field().dispatchEvent(new InputEvent('input', { bubbles: true }));
      return settle();
    },
    enter() {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return settle();
    },
    press(name, nth = 0) {
      pick(all().filter((node) => node.matches('button, [type=checkbox]') && nameOf(node) === name), name, nth).click();
      return settle();
    },
    close() {
      stop();
      app.dispose();
      root.remove();
    },
  };
}

/**
 * The phone's screen without a phone: the binding's own renderer over a small document in memory, where
 * the real one keeps native views. How a view looks, and what NativeScript does with it, needs a device.
 */
export async function openPhone(): Promise<View> {
  const host = createMemoryHost();
  const app = createApp(host);
  const device: any = createEnvironment().createDocument('http://www.w3.org/1999/xhtml', 'phone');
  const root = device.createElement('page');
  const List = createScreens(phone);
  // The renderer makes its nodes with whatever `document` is at that moment, so the phone's is in place
  // for as long as something here is being drawn. One view is used at a time.
  const page = globalThis.document;
  const use = (value: unknown) => Object.defineProperty(globalThis, 'document', { value, configurable: true, writable: true });
  const onPhone = async (work: () => void = () => {}): Promise<void> => {
    use(device);
    try {
      work();
      await app.settled();
      flush();
    } finally {
      use(page);
    }
  };
  let stop = () => {};
  await onPhone(() => {
    stop = renderPhone(() => List({ app }), root);
  });
  const all = (node: any = root): any[] => {
    const below: any[] = [];
    for (let child = node.firstChild; child; child = child.nextSibling) if (child.nodeType === 1) below.push(child, ...all(child));
    return below;
  };
  const kind = (node: any): string => node.localName.toLowerCase();
  const get = (node: any, name: string) => node.getAttribute(name);
  const nameOf = (node: any): string => get(node, 'accessibilityLabel') ?? get(node, 'text');
  const field = () => all().find((node) => kind(node) === 'textfield');
  const say = (node: any, event: string, now: Record<string, unknown> = {}) =>
    onPhone(() => {
      for (const [name, value] of Object.entries(now)) node[name] = value;
      node.dispatchEvent(device.createEvent(event));
    });
  return {
    app,
    host,
    read: () =>
      all().flatMap((node) => {
        switch (kind(node)) {
          case 'actionbar': return [`title ${get(node, 'title')}`];
          // A switch and the words beside it are one thing to a person.
          case 'label': return kind(node.parentNode) === 'flexboxlayout' && get(node.parentNode, 'class') === 'check' ? [] : [`words ${get(node, 'text')}`];
          case 'button': return [button(nameOf(node), get(node, 'accessibilityState') === 'selected')];
          case 'switch': return [check(nameOf(node), Boolean(get(node, 'checked')))];
          case 'textfield': return [`field ${nameOf(node)}: ${get(node, 'text')}`];
          default: return [];
        }
      }),
    type: (text) => say(field(), 'textChange', { text }),
    enter: () => say(field(), 'returnPress'),
    press(name, nth = 0) {
      const node = pick(all().filter((one) => ['button', 'switch'].includes(kind(one)) && nameOf(one) === name), name, nth);
      if (kind(node) === 'switch') return say(node, 'checkedChange', { checked: !get(node, 'checked') });
      return say(node, 'tap');
    },
    close() {
      stop();
      app.dispose();
    },
  };
}
