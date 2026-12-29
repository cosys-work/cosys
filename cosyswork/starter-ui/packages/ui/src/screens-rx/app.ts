/** Makes the ReactiveScript screens look like the TypeScript ones from outside: give it a kit, and it gives a component. */
import type { App } from '@app/model';
import { createApp } from '@reactivescript/runtime/web';
import { createComponent } from 'solid-js';

import type { Kit } from '../kit.ts';
import screens from './app.rx';
import { AppContext } from './model.ts';

export function createScreens(kit: Kit) {
  return function Main(props: { readonly app: App }): any {
    // It is drawn into whatever draws this component, so it has no place of its own on the page.
    const main = screens(Object.assign(createApp({ root: null }), { kit }));
    return createComponent(AppContext, { value: props.app, get children() { return main() as any; } });
  };
}
