// Entry point placeholder. Phase 0 establishes contracts only: no UI
// components or Three.js viewports are mounted yet.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<StrictMode>{null}</StrictMode>);
}
