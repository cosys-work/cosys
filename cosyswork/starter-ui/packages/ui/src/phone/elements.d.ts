/** The NativeScript elements the phone's components use. Add the ones you need. */
type Event = { readonly target: any };
interface View {
  class?: string;
  children?: any;
  accessibilityLabel?: string;
  accessibilityState?: 'selected' | 'checked' | 'unchecked';
}
export namespace JSX {
  type Element = any;
  type ElementType = keyof IntrinsicElements | ((props: any) => any);
  interface ElementChildrenAttribute { children: unknown }
  interface IntrinsicElements {
    actionbar: View & { title: string };
    scrollview: View;
    stacklayout: View;
    flexboxlayout: View;
    label: View & { text: string; textWrap?: boolean };
    button: View & { text: string; 'on:tap': () => void };
    textfield: View & {
      hint: string;
      text: string;
      returnKeyType?: 'done' | 'next';
      'on:textChange': (event: Event) => void;
      'on:returnPress': () => void;
    };
    textview: View & { text: string; editable: boolean };
    switch: View & { checked: boolean; 'on:checkedChange': (event: Event) => void };
  }
}
