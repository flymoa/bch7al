// Android: photograph or pick a receipt. Recognition is Gemini-only.
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { ReceiptResult } from './receipt';
import { geminiRead } from './gemini';

export const scanAvailable = true;

export type ScanResult = ReceiptResult & { engine: 'gemini'; warning?: string; model?: string; /** retained even when Gemini fails, to retry without taking another picture */ photo?: Photo };

export type Photo = { uri: string; base64?: string | null; mimeType?: string | null };

/** A photo taken by the app's own camera screen, waiting to be read by the trip screen. */
let pending: Photo | null = null;
export function setPendingPhoto(p: Photo) { pending = p; }
export function takePendingPhoto(): Photo | null { const p = pending; pending = null; return p; }

export async function scanReceipt(source: 'camera' | 'gallery' | 'photo', geminiKey?: string | null, geminiModel?: string | null): Promise<ScanResult | null> {
  if (source === 'photo') {
    const photo = takePendingPhoto();
    return photo ? readPhoto(photo, geminiKey, geminiModel) : null;
  }
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error("L'accès à l'appareil photo a été refusé. Tu peux l'autoriser dans les réglages du téléphone.");
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.85, allowsEditing: true };
  const picked = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (picked.canceled || !picked.assets?.length) return null;
  return readPhoto(picked.assets[0], geminiKey, geminiModel);
}

/** Return a real failure, not fake OCR results; keep the image for Retry. */
export async function readPhoto(asset: Photo, geminiKey?: string | null, geminiModel?: string | null): Promise<ScanResult> {
  const failed = (warning: string): ScanResult => ({
    store: null, date: null, items: [], total: null, expected: null, rows: [], stamp: null,
    engine: 'gemini', photo: asset, warning,
  });
  if (!geminiKey?.trim()) return failed('Configure ta clé Gemini dans les réglages pour scanner un ticket.');
  try {
    const small = await shrink(asset.uri);
    const res = await geminiRead(small, 'image/jpeg', geminiKey, geminiModel);
    const unnamed = res.items.filter(item => item.unnamed).length;
    return { ...res, engine: 'gemini', photo: asset,
      ...(unnamed > 0 ? { warning: 'Certains noms sont illisibles. Vérifie-les ou réessaie.' } : {}) };
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    const status = (e as { status?: number }).status;
    const warning = status === 429
      ? 'Quota Gemini atteint. Réessaie plus tard ou saisis le ticket à la main.'
      : status === 503 || status === 502 || status === 504 || /high demand|overload|temporarily unavailable/i.test(msg)
      ? 'Le service de lecture est temporairement indisponible. Réessaie dans quelques instants.'
      : status === 401 || status === 403
      ? 'Accès Gemini refusé. Vérifie la clé et les quotas dans Google AI Studio.'
      : /abort/i.test(msg) || (e as Error).name === 'AbortError'
      ? 'Gemini a mis trop de temps à répondre. Réessaie.'
      : /network|fetch|timeout/i.test(msg)
      ? 'Connexion impossible. Vérifie internet et réessaie.'
      : `Lecture Gemini impossible : ${msg}`;
    return failed(warning);
  }
}

/** Width 1400 px, JPEG 0.65: about 250-400 KB instead of several MB. */
async function shrink(uri: string): Promise<string> {
  const ctx = ImageManipulator.manipulate(uri);
  ctx.resize({ width: 1400 });
  const img = await ctx.renderAsync();
  const out = await img.saveAsync({ compress: 0.65, format: SaveFormat.JPEG, base64: true });
  if (!out.base64) throw new Error('Photo illisible');
  return out.base64;
}
