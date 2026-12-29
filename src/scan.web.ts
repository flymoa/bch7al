import type { Db } from './db';
// Web preview has no native receipt camera. Do not simulate a successful local scan.
import type { Photo, ScanResult } from './scan';
export const scanAvailable = false;
export function setPendingPhoto(_p: Photo) {}
function unavailable(): ScanResult {
  return { store: null, date: null, items: [], total: null, expected: null, rows: [], stamp: null,
    engine: 'local', warning: 'Le scan est disponible dans l’application Android.' };
}
export async function scanReceipt(_db: Db, _source: 'camera' | 'gallery' | 'photo', _geminiModel?: string | null, _onStage?: (stage: 'preparation' | 'lecture') => void): Promise<ScanResult | null> {
  return unavailable();
}
export async function readPhoto(_db: Db, _asset: Photo, _geminiModel?: string | null, _onStage?: (stage: 'preparation' | 'lecture') => void): Promise<ScanResult> {
  return unavailable();
}

export function takePendingPhoto(): Photo | null { return null; }
