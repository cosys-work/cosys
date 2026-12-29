/** The screens, written once. They use the kit they are given and Solid's control flow, and nothing else. */
import { FILTERS, type App, type Filter } from '@app/model';
import { createSignal, For, Show } from 'solid-js';

import type { Kit } from '../kit.ts';

const NAMES: Record<Filter, string> = { all: 'All', open: 'To do', done: 'Done' };

export function createScreens({ Screen, Row, Words, Field, Button, Check }: Kit) {
  return function List(props: { readonly app: App }) {
    const [title, setTitle] = createSignal('');
    const add = async () => {
      const text = title();
      const kept = await props.app.send({ type: 'add', title: text });
      // What could not be kept stays in the field, and so does anything typed since.
      if (kept && title() === text) setTitle('');
    };
    return (
      <Screen title="Shared list">
        <Row>
          <Field label="What needs doing?" value={title()} onInput={setTitle} onDone={() => void add()} />
          <Button label="Add" onPress={() => void add()} />
        </Row>
        <Show when={props.app.problem()}>{(problem) => <Words tone="problem" text={problem()} />}</Show>
        <Row>
          <For each={FILTERS}>
            {(filter) => (
              <Button
                label={NAMES[filter]}
                chosen={props.app.filter() === filter}
                onPress={() => void props.app.send({ type: 'filter', filter })}
              />
            )}
          </For>
        </Row>
        <For each={props.app.shown()} keyed={(item) => item.added}>
          {(item) => (
            <Row>
              <Check label={item().title} on={item().done} onChange={() => void props.app.send({ type: 'toggle', id: item().id })} />
              <Button label="Remove" about={item().title} onPress={() => void props.app.send({ type: 'remove', id: item().id })} />
            </Row>
          )}
        </For>
        <Show when={props.app.ready()}>
          <Words tone="quiet" text={props.app.left() === 0 ? 'Nothing left to do.' : `${props.app.left()} left to do.`} />
        </Show>
      </Screen>
    );
  };
}
