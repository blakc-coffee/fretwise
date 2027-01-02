import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { alphaTab } from '@coderline/alphatab-vite';
import { precache } from './scripts/precache-plugin.mjs';
import { privateSongs } from './scripts/private-songs-plugin.mjs';

export default defineConfig({
  plugins: [react(), alphaTab(), precache(), privateSongs()],
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
});
