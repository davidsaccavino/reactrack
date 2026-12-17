import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { isNative } from './lib/platform';

async function start() {
  if (isNative) {
    // Restore from the app's saved copy if the web view's storage was cleared,
    // before anything reads the database.
    try {
      const { initNativeStore } = await import('./lib/nativeStore');
      await initNativeStore();
    } catch (e) {
      console.error('native store init failed', e);
    }
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
void start();

// The native app ships its files inside the app, so a service worker would only
// risk serving an old bundle after an update.
if (!isNative && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}
