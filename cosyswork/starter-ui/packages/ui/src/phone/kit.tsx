/** @jsxImportSource @app/ui/phone-elements */
/** The components as the phone's own views, through NativeScript. */
import type { Kit } from '../kit.ts';

export const kit: Kit = {
  Screen: (props) => (
    <>
      <actionbar title={props.title} />
      <scrollview>
        <stacklayout class="screen">{props.children}</stacklayout>
      </scrollview>
    </>
  ),
  Row: (props) => <flexboxlayout class="row">{props.children}</flexboxlayout>,
  Section: (props) => (
    <stacklayout class="section">
      <label class="heading" text={props.title} textWrap={true} />
      {props.children}
    </stacklayout>
  ),
  Words: (props) => <label class={props.tone ?? ''} text={props.text} textWrap={true} />,
  Field: (props) => (
    <textfield
      class="field"
      hint={props.label}
      accessibilityLabel={props.label}
      text={props.value}
      returnKeyType="done"
      on:textChange={(event) => props.onInput(event.target.text)}
      on:returnPress={() => props.onDone()}
    />
  ),
  Button: (props) => (
    <button
      class={props.chosen ? 'button chosen' : 'button'}
      text={props.label}
      accessibilityLabel={props.about ? `${props.label}: ${props.about}` : props.label}
      accessibilityState={props.chosen ? 'selected' : undefined}
      on:tap={() => props.onPress()}
    />
  ),
  Code: (props) => <textview class="code" editable={false} accessibilityLabel={props.label} text={props.text} />,
  Check: (props) => (
    <flexboxlayout class="check">
      <switch
        checked={props.on}
        accessibilityLabel={props.label}
        // A switch also reports a change the app made itself, which is not the person's.
        on:checkedChange={(event) => {
          if (event.target.checked !== props.on) props.onChange();
        }}
      />
      <label class={props.on ? 'done' : ''} text={props.label} textWrap={true} />
    </flexboxlayout>
  ),
};
