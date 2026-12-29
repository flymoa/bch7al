import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/db';
import { authorizeScan, hasConsent, requireConsent, saveConsent } from '../src/security/consent';

async function testConsent() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE prefs(key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const db = {
    async getFirstAsync(q: string, args: string[]) { return sql.prepare(q).get(...args); },
    async runAsync(q: string, args: string[]) { sql.prepare(q).run(...args); },
  } as unknown as Db;
  await assert.rejects(requireConsent(db));
  assert.equal(await authorizeScan(db, async () => false), false);
  assert.equal(await hasConsent(db), false);
  assert.equal(await authorizeScan(db, async () => true), true);
  await requireConsent(db);
  await authorizeScan(db, async () => assert.fail('duplicate prompt'));
  sql.exec("UPDATE prefs SET value='old'");
  await assert.rejects(requireConsent(db));
  await saveConsent(db, true);
  await saveConsent(db, false);
  await assert.rejects(requireConsent(db));
  sql.close();
  await assert.rejects(authorizeScan(db, async () => true));
}

function testConfig() {
  const configure = require('../app.config.js');
  const config = require('../app.json').expo;
  const production = require('../eas.json').build.production;
  assert.equal(config.version, require('../package.json').version);
  assert.equal(production.android.buildType, 'app-bundle');
  assert.equal(production.credentialsSource, 'remote');
  assert.equal(production.autoIncrement, true);
  assert.equal(production.env.EXPO_PUBLIC_BCH7AL_SCANNER, 'local');
  const dir = mkdtempSync(join(tmpdir(), 'release-check-'));
  const file = join(dir, 'fixture.json');
  const build = () => configure({ config });
  const previous = process.env;
  try {
    process.env = { ...previous, ...production.env, GOOGLE_SERVICES_JSON: file,
      EAS_BUILD_PROFILE: 'production', EXPO_PUBLIC_BCH7AL_SCAN_URL: '' };
    assert.equal(build().android.googleServicesFile, undefined);
    assert.equal(JSON.stringify(build().plugins).includes('@react-native-firebase'), false);
    process.env.EXPO_PUBLIC_BCH7AL_SCANNER = 'private-gemini';
    assert.throws(build, /Production requires/);
    process.env.EAS_BUILD_PROFILE = 'private';
    assert.throws(build, /GOOGLE_SERVICES_JSON/);
    const fixture = {
      project_info: { project_id: 'bch7al-security', project_number: '123' },
      client: [{ client_info: { mobilesdk_app_id: '1:123:android:abc',
        android_client_info: { package_name: 'wrong' } }, api_key: [{ current_key: 'test-only' }] }],
    };
    writeFileSync(file, JSON.stringify(fixture));
    assert.throws(build, /mismatch/);
    fixture.client[0].client_info.android_client_info.package_name = config.android.package;
    writeFileSync(file, JSON.stringify(fixture));
    assert.equal(build().android.googleServicesFile, file);
    process.env.EAS_BUILD_PROFILE = 'production';
    process.env.EXPO_PUBLIC_BCH7AL_SCANNER = 'local';
    assert.equal(build().android.googleServicesFile, undefined);
    for (const [key, value] of Object.entries({
      EXPO_PUBLIC_BCH7AL_SCAN_URL: 'https://example.org/scan',
      EXPO_PUBLIC_BCH7AL_RUNTIME_DIAGNOSTICS: 'true',
      EXPO_PUBLIC_BCH7AL_PRIVACY_URL: 'http://example.org',
    })) {
      const saved = process.env[key];
      process.env[key] = value;
      assert.throws(build, /Production requires/);
      process.env[key] = saved;
    }
  } finally {
    process.env = previous;
    rmSync(dir, { recursive: true });
  }
}
testConfig();
testConsent().then(() => console.log('Consent and production configuration checks passed.'));
