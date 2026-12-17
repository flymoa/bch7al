import { File, Paths } from 'expo-file-system';
import { exportCsv, type Db } from './db';

/** The latest pre-merge recovery point. CSV contains purchases, aliases, list and budget,
 * not Gemini credentials. Stored locally; export it for recovery off the device.
 */
export function mergeCheckpointFile() { return new File(Paths.document, 'bch7al-avant-fusion.csv'); }

export async function saveMergeCheckpoint(db: Db): Promise<void> {
  const { csv, rows } = await exportCsv(db);
  if (!rows) throw new Error('Aucun achat à sauvegarder.');
  const file = mergeCheckpointFile();
  file.create({ overwrite: true });
  await file.write(csv);
  if (await file.text() !== csv) throw new Error('Sauvegarde non vérifiée. Fusion annulée.');
}
