import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { isNative, platform } from './lib/platform';
import { HEALTH_CONNECT_BUILT } from './lib/healthConnect';
import { getCustomSymptomList } from './db';
import { setCustomSymptoms } from './types';

// iPhone and iPad: lets the CSS follow the phone's Text Size setting.
if (platform === 'ios') document.documentElement.classList.add('ios');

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
    // Then a backup file outside the app, once a day or so when something changed.
    import('./lib/autoBackup').then(m => m.startAutoBackup()).catch(e => console.error('auto backup failed', e));
    // Weigh-ins from Health Connect, if turned on (Android only).
    if (platform === 'android' && HEALTH_CONNECT_BUILT) {
      import('./lib/healthConnectSync').then(m => m.startHealthConnectSync()).catch(e => console.error('Health Connect sync failed', e));
    }
  }
  // The person's own symptoms, so every list shows their names from the start.
  try {
    setCustomSymptoms(await getCustomSymptomList());
  } catch (e) {
    console.error('custom symptoms load failed', e);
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
