/** What a shared screen may write in JSX: components, and no element of a page or a phone. */
export namespace JSX {
  type Element = any;
  type ElementType = (props: any) => any;
  interface IntrinsicElements {}
  interface ElementChildrenAttribute { children: unknown }
}
