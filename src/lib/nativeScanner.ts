// Native barcode scanning in the Capacitor app: Google ML Kit through
// @capacitor-mlkit/barcode-scanning's ready-made scanner screen.
// On Android this uses the Google code scanner (part of Google Play
// services), which needs no camera permission; on iOS the plugin asks
// for camera access itself. The web build keeps using src/lib/scanner.ts.

import {
  BarcodeFormat, BarcodeScanner, GoogleBarcodeScannerModuleInstallState,
} from '@capacitor-mlkit/barcode-scanning';
import { platform } from './platform';

const FORMATS = [
  BarcodeFormat.Ean13, BarcodeFormat.Ean8,
  BarcodeFormat.UpcA, BarcodeFormat.UpcE, BarcodeFormat.Code128,
];

const CANCELED = 'scan canceled';

/** Android only: make sure Google's scanner module is on the device. */
async function ensureGoogleModule(onStatus: (msg: string | null) => void) {
  if (platform !== 'android') return;
  const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
  if (available) return;
  onStatus('Downloading the barcode scanner from Google Play services…');
  await new Promise<void>((resolve, reject) => {
    let handle: { remove: () => Promise<void> } | undefined;
    const done = (err?: Error) => {
      handle?.remove().catch(() => {});
      if (err) reject(err); else resolve();
    };
    BarcodeScanner.addListener('googleBarcodeScannerModuleInstallProgress', ev => {
      if (ev.state === GoogleBarcodeScannerModuleInstallState.COMPLETED) done();
      else if (ev.state === GoogleBarcodeScannerModuleInstallState.FAILED
        || ev.state === GoogleBarcodeScannerModuleInstallState.CANCELED) {
        done(new Error('The barcode scanner could not be downloaded. Check your connection and try again.'));
      } else if (typeof ev.progress === 'number') {
        onStatus(`Downloading the barcode scanner… ${Math.round(ev.progress)}%`);
      }
    }).then(h => {
      handle = h;
      return BarcodeScanner.installGoogleBarcodeScannerModule();
    }).catch(e => done(e instanceof Error ? e : new Error(String(e))));
  });
  onStatus(null);
}

/**
 * Open the native scanner and return the first barcode, or null if the
 * person backed out. Throws with a readable message on other failures.
 */
export async function scanNative(onStatus: (msg: string | null) => void): Promise<string | null> {
  await ensureGoogleModule(onStatus);
  try {
    const { barcodes } = await BarcodeScanner.scan({ formats: FORMATS, autoZoom: true });
    return barcodes[0]?.rawValue || null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.toLowerCase().includes(CANCELED)) return null;
    throw new Error(msg || 'The scanner failed to open.');
  }
}

/**
 * Android can kill the app while the scanner screen is open; the result then
 * arrives through the App plugin when the app comes back. Returns an unsubscribe.
 */
export async function onRestoredScan(cb: (barcode: string) => void): Promise<() => void> {
  const { App } = await import('@capacitor/app');
  const handle = await App.addListener('appRestoredResult', ev => {
    if (ev.pluginId !== 'BarcodeScanner' || ev.methodName !== 'scan' || !ev.success) return;
    const code = (ev.data as { barcodes?: { rawValue?: string }[] } | undefined)?.barcodes?.[0]?.rawValue;
    if (code) cb(code);
  });
  return () => { handle.remove().catch(() => {}); };
}
