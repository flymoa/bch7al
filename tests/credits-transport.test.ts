import assert from 'node:assert/strict';
import { createCreditsTransport, CreditsError } from '../src/security/credits-transport';

const url = 'https://bch7al-api.roomleft-usb-scanner.workers.dev/scan';
const calls: boolean[] = [];
const tokens = async (force: boolean) => { calls.push(force); return { ok: true as const, idToken: 'id', appCheckToken: 'check' }; };
async function main() {
  let requests = 0;
  const get = createCreditsTransport(url, tokens, async (input, init) => {
    assert.equal(input, url.replace('/scan', '/scan-credits'));
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer id');
    return ++requests === 1 ? new Response('{}', { status: 401 }) : Response.json({ daily: 3, monthly: 12 });
  });
  assert.deepEqual(await get(), { daily: 3, monthly: 12 });
  assert.deepEqual(calls, [false, true]);
  await assert.rejects(createCreditsTransport(undefined, tokens)(), (e: unknown) => e instanceof CreditsError && e.reason === 'configuration');
  await assert.rejects(createCreditsTransport(url, async () => ({ ok: false, reason: 'unsupported' }))(), (e: unknown) => e instanceof CreditsError && e.reason === 'unsupported');
  await assert.rejects(createCreditsTransport(url, tokens, async () => new Response('{}', { status: 403 }))(), (e: unknown) => e instanceof CreditsError && e.reason === 'access');
  await assert.rejects(createCreditsTransport(url, tokens, async () => { throw Error('offline'); })(), (e: unknown) => e instanceof CreditsError && e.reason === 'connection');
  await assert.rejects(createCreditsTransport(url, tokens, async () => Response.json({ daily: null, monthly: 12 }))(), (e: unknown) => e instanceof CreditsError && e.reason === 'service');
  console.log('credits transport checks passed');
}
void main();
