/** What `model.d.rx` declares: the app these screens are drawn for. */
import type { App } from '@app/model';
import { createContext, useContext } from 'solid-js';

export const AppContext = createContext<App>();
export const useApp = (): App => useContext(AppContext)!;
