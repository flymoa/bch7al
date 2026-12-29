import type { Db } from './db';
import { requireNativeModule } from 'expo';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { parseReceipt, toRows, type OcrLine, type ReceiptResult } from './receipt';
import { privateScan, secureScan, secureScanConfigured } from './security/secure-scan';
import { newScanRequestId, ScanTransportError } from './security/scan-transport';

export const scanAvailable = true;

export type ScanResult = ReceiptResult & { engine: 'local' | 'gemini'; warning?: string; model?: string; /** retained even when Gemini fails, to retry without taking another picture */ photo?: Photo };

export type Photo = { uri: string; base64?: string | null; mimeType?: string | null; scanRequestId?: string };

/** A photo taken by the app's own camera screen, waiting to be read by the trip screen. */
let pending: Photo | null = null;
export function setPendingPhoto(p: Photo) { pending = p; }
export function takePendingPhoto(): Photo | null { const p = pending; pending = null; return p; }

export async function scanReceipt(db: Db, source: 'camera' | 'gallery' | 'photo', geminiModel?: string | null, onStage?: (stage: 'preparation' | 'lecture') => void): Promise<ScanResult | null> {
  if (source === 'photo') {
    const photo = takePendingPhoto();
    return photo ? readPhoto(db, photo, geminiModel, onStage) : null;
  }
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error("L'accès à l'appareil photo a été refusé. Tu peux l'autoriser dans les réglages du téléphone.");
  }
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.85, allowsEditing: true };
  const picked = source === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
  if (picked.canceled || !picked.assets?.length) return null;
  return readPhoto(db, picked.assets[0], geminiModel, onStage);
}

/** Return a real failure, not fake OCR results; keep the image for Retry. */
export async function readPhoto(db: Db, asset: Photo, geminiModel?: string | null, onStage?: (stage: 'preparation' | 'lecture') => void): Promise<ScanResult> {
  if (!privateScan) {
    try {
      onStage?.('lecture');
      const reader = requireNativeModule<{ readLines(source: string): Promise<OcrLine[]> }>('Bch7alReceiptReader');
      const lines = await reader.readLines(asset.uri);
      const result = parseReceipt(toRows(lines));
      return { ...result, engine: 'local', photo: asset,
        warning: result.items.length ? 'Vérifie les noms, quantités et prix avant de sauvegarder.' :
          'Aucun article reconnu. Essaie une photo nette avec du texte en caractères latins ou saisis les articles à la main.' };
    } catch {
      return { ...parseReceipt([]), engine: 'local', photo: asset,
        warning: 'Lecture sur le téléphone impossible. Réessaie ou utilise la saisie manuelle.' };
    }
  }
  const requestId = asset.scanRequestId ?? newScanRequestId();
  const failed = (warning: string, ambiguous = false): ScanResult => ({
    store: null, date: null, items: [], total: null, expected: null, rows: [], stamp: null,
    engine: 'gemini', photo: { ...asset, scanRequestId: ambiguous ? requestId : undefined }, warning,
  });
  if (!secureScanConfigured) return failed('Le service de lecture sécurisé est indisponible. La saisie manuelle reste disponible.');
  try {
    onStage?.('preparation');
    const small = await shrink(asset.uri);
    onStage?.('lecture');
    const res = await secureScan(db, small, requestId, geminiModel);
    const unnamed = res.items.filter(item => item.unnamed).length;
    return { ...res, engine: 'gemini', photo: { ...asset, scanRequestId: undefined },
      ...(unnamed > 0 ? { warning: 'Certains noms sont illisibles. Vérifie-les ou réessaie.' } : {}) };
  } catch (e) {
    if (!(e instanceof ScanTransportError)) return failed('Photo illisible. Réessaie avec une photo nette.');
    const warnings: Record<string, string> = {
      user_daily_limit: 'Limite de 5 scans par jour atteinte. La saisie manuelle reste disponible.',
      user_monthly_limit: 'Limite de 20 scans par mois atteinte. La saisie manuelle reste disponible.',
      service_quota: 'Quota du service atteint. Réessaie plus tard ou saisis le ticket à la main.',
      scan_busy: 'Une lecture est déjà en cours. Réessaie dans quelques instants.',
      duplicate_scan: 'Ce scan a déjà été envoyé. Son résultat est indisponible. Réessaie pour lancer une nouvelle lecture.',
      unauthorized: 'Connexion sécurisée refusée. Réessaie dans quelques instants.',
      security_unavailable: 'Connexion sécurisée indisponible. Vérifie internet et réessaie.',
      network: 'Connexion interrompue. Réessaie pour vérifier la demande précédente.',
      invalid_response: 'Réponse incomplète. Réessaie pour vérifier la demande précédente.',
      payload_too_large: 'La photo est trop volumineuse. Reprends le ticket ou saisis-le à la main.',
      upload_timeout: 'Envoi de la photo trop lent. Réessaie.',
      unreadable: 'Gemini n’a pas pu lire le ticket. Réessaie avec une photo nette.',
    };
    return failed(warnings[e.code] ?? 'Le service de lecture est temporairement indisponible. Réessaie dans quelques instants.', e.ambiguous);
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

