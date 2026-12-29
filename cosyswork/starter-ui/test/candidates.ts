/** Every kind of screen this app has. `test/bisim.test.ts` checks that they all do the same thing. */
import { createScreens as inTypeScript } from '@app/ui/screens';
import { createScreens as inReactiveScript } from '@app/ui/screens-rx';

import { openPage, openPhone, type Open, type Screens } from './views.ts';

export const candidates: readonly { name: string; open: Open; screens: Screens }[] = [
  { name: 'the page', open: openPage, screens: inTypeScript },
  { name: 'the phone', open: openPhone, screens: inTypeScript },
  { name: 'the page in ReactiveScript', open: openPage, screens: inReactiveScript },
  { name: 'the phone in ReactiveScript', open: openPhone, screens: inReactiveScript },
];
