import { solidConfig } from '@nativescript/vite/solid';
import { defineConfig, mergeConfig, type UserConfig } from 'vite';

export default defineConfig(({ mode }): UserConfig => mergeConfig(solidConfig({ mode }), {}));
