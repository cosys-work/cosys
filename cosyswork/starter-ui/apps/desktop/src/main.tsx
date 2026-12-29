import '@app/ui/dom.css';

import { createApp } from '@app/model';
import { createMemoryHost } from '@app/host-memory';
import { createTauriHost, isTauri } from '@app/host-tauri';
import { kit } from '@app/ui/dom';
import { createScreens } from '@app/ui/screens';
import { render } from '@solidjs/web';

// In a browser there is no device to keep anything on, so what you write there goes when you reload.
const app = createApp(isTauri() ? createTauriHost() : createMemoryHost());
const List = createScreens(kit);
render(() => <List app={app} />, document.getElementById('app')!);
