// Read the ingredient list from a photo of a label, on the phone itself
// (ML Kit text recognition; the photo isn't uploaded or kept). Native app only.
import { extractIngredients, type LabelText } from './labelText';

/** Take a photo and read its ingredient list. Null when the person cancels. */
export async function readLabelPhoto(): Promise<LabelText | null> {
  const { Camera } = await import('@capacitor/camera');
  const { TextRecognition } = await import('@capacitor-mlkit/text-recognition');
  let uri: string | undefined;
  try {
    const photo = await Camera.takePhoto({ quality: 90, correctOrientation: true, saveToGallery: false });
    uri = photo.uri;
  } catch (e) {
    if (/cancel/i.test(e instanceof Error ? e.message : String(e))) return null;
    throw e;
  }
  if (!uri) throw new Error('The camera returned no photo');
  const { text } = await TextRecognition.processImage({ path: uri });
  return extractIngredients(text);
}
