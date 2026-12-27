import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/anybody/standard.css';
import '@fontsource-variable/instrument-sans';
import '@fontsource/commit-mono/400.css';
import '@fontsource/commit-mono/700.css';
import App from './App';
import { setTransport } from './api/client';
import { useStore } from './state/store';
import './styles.css';

async function boot() {
  // Lets the review scripts drive the dev server; not present in the build.
  if (import.meta.env.DEV) Object.assign(window, { __store: useStore });
  // Fixtures exist only under the dev server; the whole branch is removed from the build.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('fixtures')) {
    setTransport((await import('./fixtures/transport')).fixtures);
    // Nothing on a fixture page may pass for a result: the bar is in every picture of it.
    const bar = document.createElement('div');
    bar.textContent = 'TEST DATA: development fixtures, not model results';
    bar.style.cssText = 'position:fixed;inset:0 0 auto 0;z-index:100;background:#c1121f;color:#fff;font:700 15px/26px system-ui,sans-serif;text-align:center';
    document.body.append(bar);
    document.head.insertAdjacentHTML('beforeend', '<style>@media (min-width: 769px) { .app { top: 26px !important; } }</style>');
  }
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
void boot();
