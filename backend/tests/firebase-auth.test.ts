import assert from 'node:assert/strict';
import { createFirebaseVerifier, withFirebaseAuthentication } from '../src/firebase-auth.ts';

const config = { FIREBASE_PROJECT_NUMBER: '123456789', FIREBASE_ANDROID_APP_ID: '1:123456789:android:abcdef1234' };
let now = 1_800_000_000_000;
const auth = { iss: 'https://securetoken.google.com/bch7al-security', aud: 'bch7al-security',
  sub: 'anonymous-user', iat: now / 1000 - 60, auth_time: now / 1000 - 100, exp: now / 1000 + 3600 };
const app = { iss: 'https://firebaseappcheck.googleapis.com/123456789',
  aud: ['projects/123456789'], sub: config.FIREBASE_ANDROID_APP_ID, iat: auth.iat, exp: auth.exp };
const params = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
async function pair(kid: string) {
  const keys = await crypto.subtle.generateKey(params, true, ['sign', 'verify']);
  return { privateKey: keys.privateKey, publicKey: { ...await crypto.subtle.exportKey('jwk', keys.publicKey), kid, alg: 'RS256', use: 'sig' } };
}
const [a, b, rogue, rotated] = await Promise.all([pair('auth'), pair('app'), pair('rogue'), pair('rotated')]);
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
async function token(key: typeof a, claims: object, header: object = {}) {
  const data = b64({ alg: 'RS256', typ: 'JWT', kid: key.publicKey.kid, ...header }) + '.' + b64(claims);
  const sig = await crypto.subtle.sign(params.name, key.privateKey, new TextEncoder().encode(data));
  return data + '.' + Buffer.from(sig).toString('base64url');
}
let keys = [a.publicKey];
let requests = 0;
let broken = false;
const mock = (async (url: string) => {
  requests++;
  if (broken) throw new Error('network failure');
  assert.ok(url === 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com' ||
    url === 'https://firebaseappcheck.googleapis.com/v1/jwks');
  return Response.json({ keys: url.includes('securetoken') ? keys : [b.publicKey] },
    { headers: { 'Cache-Control': 'public, max-age=60' } });
}) as typeof fetch;
const verify = createFirebaseVerifier(mock, () => now);
const id = await token(a, auth);
const check = await token(b, app);
function req(idToken = id, appToken = check) {
  return new Request('https://example.invalid/scan', { method: 'POST',
    headers: { Authorization: 'Bearer ' + idToken, 'X-Firebase-AppCheck': appToken } });
}
const allowed = { ok: true, uid: auth.sub, appId: app.sub };
const denied = { ok: false, status: 401, error: 'unauthorized' };
const unavailable = { ok: false, status: 503, error: 'security_unavailable' };

assert.deepEqual(await verify(req(), {}), unavailable);
assert.deepEqual(await verify(req(), { ...config, FIREBASE_ANDROID_APP_ID: '1:999:android:abc' }), unavailable);
assert.deepEqual(await verify(new Request('https://example.invalid'), config), denied);
assert.equal(requests, 0);
assert.deepEqual(await Promise.all(Array.from({ length: 10 }, () => verify(req(), config))), Array(10).fill(allowed));
assert.equal(requests, 2, 'concurrent requests share key retrieval');
let admitted = 0;
const next = async (identity: { uid: string; appId: string }) => {
  admitted++;
  assert.deepEqual(identity, { uid: auth.sub, appId: app.sub });
  return new Response(null, { status: 204 });
};
const rejected = await withFirebaseAuthentication(req('invalid'), config, next, verify);
assert.equal(rejected.status, 401);
assert.equal(rejected.headers.get('Cache-Control'), 'no-store');
assert.deepEqual(await rejected.json(), { error: 'unauthorized' });
assert.equal(admitted, 0);
assert.equal((await withFirebaseAuthentication(req(), config, next, verify)).status, 204);
assert.equal(admitted, 1);
for (const patch of [
  { iss: 'https://securetoken.google.com/other' }, { aud: 'other' }, { sub: '' }, { sub: 'x'.repeat(129) },
  { exp: now / 1000 }, { iat: now / 1000 + 100 }, { auth_time: now / 1000 + 100 }, { nbf: now / 1000 + 1 },
  { iat: undefined }, { auth_time: undefined }, { exp: '123' }
]) assert.deepEqual(await verify(req(await token(a, { ...auth, ...patch })), config), denied);
for (const patch of [
  { iss: 'https://firebaseappcheck.googleapis.com/999' }, { aud: ['projects/999'] },
  { sub: '1:123456789:android:another' }, { exp: now / 1000 }, { aud: 'projects/123456789' }
]) assert.deepEqual(await verify(req(id, await token(b, { ...app, ...patch })), config), denied);
assert.deepEqual(await verify(req(await token(rogue, auth, { kid: 'auth' })), config), denied);
assert.deepEqual(await verify(req(id, await token(rogue, app, { kid: 'app' })), config), denied);
assert.deepEqual(await verify(req(await token(a, auth, { alg: 'none' })), config), denied);
assert.deepEqual(await verify(req(id, await token(b, app, { typ: 'wrong' })), config), denied);
assert.deepEqual(await verify(req(await token(a, auth, { crit: ['b64'], b64: false })), config), denied);
assert.deepEqual(await verify(req('bad.token', check), config), denied);
assert.deepEqual(await verify(req('a'.repeat(9000), check), config), denied);
assert.deepEqual(await verify(req(check, id), config), denied);
assert.deepEqual(await verify(req(await token(rogue, auth)), config), denied);
assert.equal(requests, 2, 'unknown kid does not trigger retrieval during cooldown');
// Rotation: unknown kid refreshes after cooldown, without trusting expired keys.
now += 31_000;
keys = [rotated.publicKey];
const newId = await token(rotated, auth);
assert.deepEqual(await verify(req(newId), config), allowed);
assert.deepEqual(await verify(req(id), config), denied);
now += 61_000;
broken = true;
assert.deepEqual(await verify(req(newId), config), unavailable);
assert.deepEqual(await verify(req(newId), config), unavailable);
const count = requests;
assert.deepEqual(await verify(req(newId), config), unavailable);
assert.equal(requests, count, 'outage cooldown limits repeated requests');
console.log('Firebase backend security checks passed (real RSA signatures, synthetic tokens only).');

// A transient failure of either primary Google endpoint must not prevent
// a legitimate signature from being checked against its official alternate.
let alternateCount = 0;
const fallbackVerify = createFirebaseVerifier((async (url: string) => {
  if (url.includes('securetoken@') || url.endsWith('/v1/jwks')) return new Response(null, { status: 503 });
  if (url.includes('securetoken%40')) {
    alternateCount++;
    return Response.json({ keys: [a.publicKey] }, { headers: { 'Cache-Control': 'max-age=60' } });
  }
  if (url.endsWith('/v1beta/jwks')) {
    alternateCount++;
    return Response.json({ keys: [b.publicKey] }, { headers: { 'Cache-Control': 'max-age=60' } });
  }
  throw new Error('Unexpected destination');
}) as typeof fetch, () => auth.iat * 1000 + 1000);
assert.deepEqual(await fallbackVerify(req(), config), allowed);
assert.equal(alternateCount, 2);
assert.deepEqual(await fallbackVerify(req(await token(rogue, auth, { kid: 'auth' })), config), denied);
console.log('Official alternate public-key endpoints preserve signature validation.');

// Cloudflare's pinned compatibility date predates redirect:error support.
const redirectVerify = createFirebaseVerifier((async (_url: string, init?: RequestInit) => {
  assert.equal(init?.redirect, 'manual');
  return new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } });
}) as typeof fetch, () => auth.iat * 1000 + 1000);
assert.deepEqual(await redirectVerify(req(), config), unavailable);
console.log('Key redirects rejected without following them.');
