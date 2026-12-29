import { createApp } from '@app/model';
import { createNativeScriptHost } from '@app/host-nativescript';
import { kit } from '@app/ui/phone';
import { createScreens } from '@app/ui/screens';
import { render } from '@nativescript-community/solid-js';
import { Application } from '@nativescript/core';
import { document } from 'dominative';

const app = createApp(createNativeScriptHost());
const List = createScreens(kit);
Application.run({
  create: () => {
    render(() => <List app={app} />, document.body);
    return document;
  },
});
