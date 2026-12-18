import { strict as assert } from 'node:assert';
import { createSecurityService, type SecurityAdapter } from '../src/security/firebase-core.ts';

function fixture(existing = false) {
  let user: string | null = existing ? 'persisted' : null;
  let signIns = 0, initializes = 0, loads = 0, restores = 0;
  const forced: boolean[] = [];
  const checkForced: boolean[] = [];
  const adapter: SecurityAdapter<string, string> = {
    restoredUser: async () => { restores++; return user; },
    currentUser: () => user,
    signIn: async () => { signIns++; user = 'anonymous'; return user; },
    idToken: async (_user, force) => { forced.push(force); return 'fake-id'; },
    initializeCheck: async () => { initializes++; return 'check'; },
    checkToken: async (_check, force) => { checkForced.push(force); return 'fake-check'; },
  };
  const service = createSecurityService(async () => { loads++; return adapter; });
  return { service, adapter, forced, checkForced, counts: () => ({ signIns, initializes, loads, restores }) };
}

async function main() {
  const f = fixture();
  assert.equal(f.counts().loads, 0, 'lazy startup');
  const results = await Promise.all([f.service.getTokens(), f.service.getTokens(), f.service.diagnose()]);
  assert.deepEqual(results[0], { ok: true, idToken: 'fake-id', appCheckToken: 'fake-check' });
  assert.deepEqual(results[2], { auth: 'ok', appCheck: 'ok' });
  assert.deepEqual(f.counts(), { signIns: 1, initializes: 1, loads: 1, restores: 1 });
  assert.deepEqual(f.forced, [false]);
  assert.deepEqual(f.checkForced, [false]);
  await f.service.getTokens(true);
  assert.deepEqual(f.forced, [false, true]);
  assert.deepEqual(f.checkForced, [false, true]);
  assert.equal(f.counts().signIns, 1);

  const persisted = fixture(true);
  await persisted.service.getTokens();
  assert.equal(persisted.counts().signIns, 0);

  const offline = fixture();
  const original = offline.adapter.signIn;
  offline.adapter.signIn = async () => { throw new Error('secret-sdk-message'); };
  assert.deepEqual(await offline.service.diagnose(), { auth: 'auth', appCheck: 'ok' });
  assert.deepEqual(await offline.service.getTokens(), { ok: false, reason: 'auth' });
  offline.adapter.signIn = original;
  assert.equal((await offline.service.getTokens()).ok, true);

  const checkFail = fixture();
  const init = checkFail.adapter.initializeCheck;
  checkFail.adapter.initializeCheck = async () => { throw new Error('private'); };
  assert.deepEqual(await checkFail.service.diagnose(), { auth: 'ok', appCheck: 'app-check' });
  checkFail.adapter.initializeCheck = init;
  assert.equal((await checkFail.service.getTokens()).ok, true);
  checkFail.adapter.checkToken = async () => '';
  assert.deepEqual(await checkFail.service.getTokens(), { ok: false, reason: 'app-check' });

  const pending = fixture();
  let release!: (value: string) => void;
  const waiting = new Promise<string>(resolve => { release = resolve; });
  let calls = 0;
  pending.adapter.signIn = () => { calls++; return waiting; };
  assert.equal((await pending.service.diagnose(false, 5)).auth, 'timeout');
  const other = pending.service.getTokens();
  assert.equal(calls, 1);
  release('anonymous');
  assert.equal((await other).ok, true);
  assert.equal(calls, 1);

  const refresh = fixture(true);
  const normal = refresh.service.getTokens();
  const forced = refresh.service.getTokens(true);
  await Promise.all([normal, forced]);
  assert.deepEqual(refresh.forced, [false, true]);
  assert.deepEqual(refresh.checkForced, [false, true]);

  let attempts = 0;
  const unavailable = createSecurityService(async () => {
    if (++attempts === 1) throw new Error('sensitive');
    return fixture().adapter;
  });
  assert.deepEqual(await unavailable.diagnose(), { auth: 'unavailable', appCheck: 'unavailable' });
  assert.equal((await unavailable.getTokens()).ok, true);
  console.log('Firebase security service checks passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
