// Camera barcode scanning: native BarcodeDetector where available
// (Chrome/Android), @zxing/browser fallback (iOS Safari, Firefox).

import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

export type StopFn = () => void;

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
declare global {
  interface Window {
    BarcodeDetector?: {
      new (opts?: { formats: string[] }): BarcodeDetectorLike;
      getSupportedFormats(): Promise<string[]>;
    };
  }
}

const WANTED_NATIVE = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'];

export async function startScanner(
  video: HTMLVideoElement,
  onResult: (barcode: string) => void,
  onError: (msg: string) => void
): Promise<StopFn> {
  // Prefer native detector
  if (window.BarcodeDetector) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const formats = WANTED_NATIVE.filter(f => supported.includes(f));
      if (formats.length > 0) {
        return await startNative(video, formats, onResult, onError);
      }
    } catch { /* fall through to ZXing */ }
  }
  return startZxing(video, onResult, onError);
}

async function getStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
}

async function startNative(
  video: HTMLVideoElement, formats: string[],
  onResult: (b: string) => void, onError: (m: string) => void
): Promise<StopFn> {
  let stream: MediaStream;
  try {
    stream = await getStream();
  } catch {
    onError('Camera access denied. Allow camera permission, or type the barcode below.');
    return () => {};
  }
  video.srcObject = stream;
  await video.play();
  const detector = new window.BarcodeDetector!({ formats });
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      if (video.readyState >= 2) {
        const codes = await detector.detect(video);
        if (codes.length > 0 && codes[0].rawValue) {
          onResult(codes[0].rawValue);
        }
      }
    } catch { /* per-frame errors are ignorable */ }
    if (!stopped) setTimeout(tick, 180);
  };
  tick();
  return () => {
    stopped = true;
    stream.getTracks().forEach(t => t.stop());
    video.srcObject = null;
  };
}

async function startZxing(
  video: HTMLVideoElement,
  onResult: (b: string) => void, onError: (m: string) => void
): Promise<StopFn> {
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13, BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128,
  ]);
  const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 200 });
  try {
    const controls = await reader.decodeFromConstraints(
      { video: { facingMode: { ideal: 'environment' } }, audio: false },
      video,
      (result) => { if (result) onResult(result.getText()); }
    );
    return () => controls.stop();
  } catch {
    onError('Camera unavailable. Allow camera permission (requires HTTPS), or type the barcode below.');
    return () => {};
  }
}
