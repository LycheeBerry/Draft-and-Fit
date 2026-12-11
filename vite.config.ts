import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  // GitHub Pages serves the app from /Draft-and-Fit/ (`vite build --mode pages`); local dev stays at /.
  base: mode === 'pages' ? '/Draft-and-Fit/' : '/',
  plugins: [react()],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
}));
