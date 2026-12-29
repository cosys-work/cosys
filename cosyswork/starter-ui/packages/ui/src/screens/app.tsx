/** The screens, written once. They use the kit they are given and Solid's control flow, and nothing else. */
import { FILTERS, type App, type Filter, type How } from '@app/model';
import { createSignal, For, Match, Show, Switch } from 'solid-js';

import type { Kit } from '../kit.ts';

const NAMES: Record<Filter, string> = { all: 'All', open: 'To do', done: 'Done' };
const REACHED: Record<How, string> = { live: 'up to date', mail: 'a letter is waiting for them', waiting: 'not reached yet' };

export function createScreens({ Screen, Section, Row, Words, Field, Button, Code, Check }: Kit) {
  function List(props: { readonly app: App }) {
    const [title, setTitle] = createSignal('');
    const add = async () => {
      const text = title();
      const kept = await props.app.send({ type: 'add', title: text });
      // What could not be kept stays in the field, and so does anything typed since.
      if (kept && title() === text) setTitle('');
    };
    return (
      <>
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
        <For each={props.app.shown()} keyed={(item) => item.id}>
          {(item) => (
            <Row>
              <Check label={item().title} on={item().done} onChange={() => void props.app.send({ type: 'toggle', id: item().id })} />
              <Show when={item().mine}>
                <Button label="Remove" about={item().title} onPress={() => void props.app.send({ type: 'remove', id: item().id })} />
              </Show>
            </Row>
          )}
        </For>
        <Show when={props.app.ready()}>
          <Words tone="quiet" text={props.app.left() === 0 ? 'Nothing left to do.' : `${props.app.left()} left to do.`} />
        </Show>
      </>
    );
  }

  function People(props: { readonly app: App }) {
    // Each starts as what is kept, and starts again when that changes.
    const [name, setName] = createSignal(() => props.app.name());
    const [relay, setRelay] = createSignal(() => props.app.relay());
    const [invite, setInvite] = createSignal('');
    const save = () => void props.app.send({ type: 'introduce', name: name(), relay: relay() });
    const join = async () => {
      if (await props.app.send({ type: 'join', invite: invite() })) setInvite('');
    };
    const digits = () => {
      const step = props.app.pairing();
      return step.at === 'comparing' ? step.digits : '';
    };
    const made = () => {
      const step = props.app.pairing();
      return step.at === 'invited' ? step.invite : '';
    };
    return (
      <Section title="People">
        <For each={props.app.people()} keyed={(person) => person.key}>
          {(person) => (
            <Row>
              <Words text={`${person().name}: ${REACHED[person().how]}`} />
              <Button label="Stop sharing" about={person().name} onPress={() => void props.app.send({ type: 'stop', person: person().key })} />
            </Row>
          )}
        </For>
        <Switch>
          <Match when={props.app.pairing().at === 'nothing'}>
            <Row>
              <Button label="Invite someone" onPress={() => void props.app.send({ type: 'invite' })} />
            </Row>
            <Row>
              <Field label="An invite you were given" value={invite()} onInput={setInvite} onDone={() => void join()} />
              <Button label="Join" onPress={() => void join()} />
            </Row>
          </Match>
          <Match when={props.app.pairing().at === 'invited'}>
            <Words text="Give this to one person, and keep the app open until they have used it." />
            <Code label="Your invite" text={made()} />
            <Button label="Cancel" onPress={() => void props.app.send({ type: 'compared', same: false })} />
          </Match>
          <Match when={props.app.pairing().at === 'comparing'}>
            <Words text={`Ask them which number they see. Yours is ${digits()}.`} />
            <Row>
              <Button label="It is the same" onPress={() => void props.app.send({ type: 'compared', same: true })} />
              <Button label="It is different" onPress={() => void props.app.send({ type: 'compared', same: false })} />
            </Row>
          </Match>
        </Switch>
        <Row>
          <Field label="Your name" value={name()} onInput={setName} onDone={save} />
          <Field label="Relay, if you use one" value={relay()} onInput={setRelay} onDone={save} />
          <Button label="Save" onPress={save} />
        </Row>
        <Show when={props.app.key()}>
          <Words tone="quiet" text="Whoever runs your relay may ask for this device's key." />
          <Code label="This device's key" text={props.app.key()} />
        </Show>
      </Section>
    );
  }

  return function Main(props: { readonly app: App }) {
    return (
      <Screen title="Shared list">
        <List app={props.app} />
        <People app={props.app} />
      </Screen>
    );
  };
}
