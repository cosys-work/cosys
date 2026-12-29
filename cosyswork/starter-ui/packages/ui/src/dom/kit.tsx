/** @jsxImportSource @solidjs/web */
/** The components on a page: a browser, or the window Tauri opens. */
import { Show } from 'solid-js';

import type { Kit } from '../kit.ts';

export const kit: Kit = {
  Screen: (props) => (
    <main>
      <h1>{props.title}</h1>
      {props.children as any}
    </main>
  ),
  Row: (props) => <div class="row">{props.children as any}</div>,
  Section: (props) => (
    <section>
      <h2>{props.title}</h2>
      {props.children as any}
    </section>
  ),
  Words: (props) => (
    <p class={props.tone} role={props.tone === 'problem' ? 'alert' : undefined}>{props.text}</p>
  ),
  Field: (props) => (
    <input
      type="text"
      aria-label={props.label}
      placeholder={props.label}
      value={props.value}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => {
        // While Enter only accepts a word from an input method, the person is still typing.
        if (event.key === 'Enter' && !event.isComposing) props.onDone();
      }}
    />
  ),
  Button: (props) => (
    <button
      type="button"
      aria-label={props.about ? `${props.label}: ${props.about}` : undefined}
      // Solid writes a bare attribute for `true`, and this one needs the word.
      aria-pressed={props.chosen === undefined ? undefined : props.chosen ? 'true' : 'false'}
      onClick={() => props.onPress()}
    >
      {props.label}
    </button>
  ),
  Code: (props) => (
    <textarea readonly rows="3" aria-label={props.label} value={props.text} onFocus={(event) => event.currentTarget.select()} />
  ),
  Check: (props) => (
    <label class="check">
      <input type="checkbox" checked={props.on} onChange={() => props.onChange()} />
      <Show when={props.on} fallback={<span>{props.label}</span>}>
        <s>{props.label}</s>
      </Show>
    </label>
  ),
};
