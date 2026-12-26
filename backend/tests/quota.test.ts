import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { QuotaPolicy, quotaUserKey, isUnlimitedPilot, publicScanningEnabled, MODELS, LEASE_MS, CALL_BUDGET_MS, MAX_ATTEMPTS, CALL_START_GRACE_MS, providerDay, type QuotaEnv, type QuotaDb } from '../src/quota.ts';

const base: QuotaEnv = {
  SCAN_ENABLED: 'true', GLOBAL_DAILY_LIMIT: '1000', GLOBAL_MONTHLY_LIMIT: '10000',
  GLOBAL_CONCURRENT_LIMIT: '10', GLOBAL_ADMISSIONS_PER_MINUTE: '1000',
  PROVIDER_LIMITS_JSON: JSON.stringify(Object.fromEntries(MODELS.map(m => [m, { rpm: 1000, rpd: 10000, tpm: 1000000 }])))
};
const start = Date.parse('2026-12-10T12:00:00Z');
const user = await quotaUserKey('user-a');
const other = await quotaUserKey('user-b');
const third = await quotaUserKey('user-c');
assert.notEqual(user, other);
assert.equal(user.length, 64);
const id = () => crypto.randomUUID();
function fixture(overrides: Partial<QuotaEnv> = {}, date = start) {
  let now = date;
  const sqlite = new DatabaseSync(':memory:');
  let fail = false;
  const db: QuotaDb = {
    query(sql, ...params) {
      if (fail && sql.startsWith('INSERT INTO provider_counts')) throw new Error('injected storage failure');
      return sqlite.prepare(sql).all(...params);
    },
    transaction(fn) {
      sqlite.exec('BEGIN IMMEDIATE');
      try { const result = fn(); sqlite.exec('COMMIT'); return result; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    }
  };
  const env = { ...base, ...overrides };
  const f = { p: new QuotaPolicy(db, env, () => now), db,
    now: () => now,
    advance: (ms: number) => { now += ms; },
    jump: (date: string) => { now = Date.parse(date); },
    fail: (value: boolean) => { fail = value; },
    restart: () => { f.p = new QuotaPolicy(db, env, () => now); }
  };
  return f;
}
const denied = (reason: string) => ({ allowed: false, reason });
function begin(f: ReturnType<typeof fixture>, uid = user, requestId = id()) {
  const r = f.p.begin(uid, requestId);
  assert.equal(r.allowed, true, JSON.stringify(r));
  if (!r.allowed) throw new Error(r.reason);
  return { ...r, requestId, uid };
}
type Scan = ReturnType<typeof begin>;
function attempt(f: ReturnType<typeof fixture>, s: Scan, n = 1, model: string = MODELS[0], tokens = 100) {
  return f.p.reserveAttempt(s.uid, s.requestId, s.lease, n, model, tokens);
}
function settle(f: ReturnType<typeof fixture>, s: Scan, n = 1) {
  assert.equal(f.p.settleAttempt(s.uid, s.requestId, s.lease, n), true);
}
function finish(f: ReturnType<typeof fixture>, s: Scan) {
  assert.equal(f.p.finish(s.uid, s.requestId, s.lease), true);
}
function scan(f: ReturnType<typeof fixture>, uid = user) {
  const s = begin(f, uid);
  const r = attempt(f, s);
  assert.ok(r.allowed);
  settle(f,s); finish(f,s);
  return r;
}
{
  const f = fixture();
  assert.deepEqual(f.p.remaining(user), { daily: 5, monthly: 20, dailyUsed: 0, monthlyUsed: 0 });
  scan(f);
  assert.deepEqual(f.p.remaining(user), { daily: 4, monthly: 19, dailyUsed: 1, monthlyUsed: 1 });
  assert.deepEqual(f.p.remaining(other), { daily: 5, monthly: 20, dailyUsed: 0, monthlyUsed: 0 });
  assert.deepEqual(f.p.remaining(user, true), { daily: null, monthly: null, dailyUsed: 1, monthlyUsed: 1 });
  f.jump('2026-12-11T00:00:00Z');
  assert.deepEqual(f.p.remaining(user), { daily: 5, monthly: 19, dailyUsed: 0, monthlyUsed: 1 });
  f.jump('2027-01-01T00:00:00Z');
  assert.deepEqual(f.p.remaining(user), { daily: 5, monthly: 20, dailyUsed: 0, monthlyUsed: 0 });
  assert.equal(fixture({ SCAN_ENABLED: 'false' }).p.remaining(user), null);
}
// A confirmed provider failure restores only the logical allowance, never provider permits.
{
  const f = fixture({ PROVIDER_LIMITS_JSON: JSON.stringify(Object.fromEntries(MODELS.map(m => [m, { rpm: 1, rpd: 100, tpm: 1000000 }]))) });
  const failed = begin(f);
  assert.ok(attempt(f, failed).allowed);
  assert.equal(f.p.finish(user, failed.requestId, failed.lease, true), false); // active permit
  settle(f, failed);
  assert.equal(f.p.finish(user, failed.requestId, failed.lease, true), true);
  assert.equal(f.p.finish(user, failed.requestId, failed.lease, true), true); // idempotent
  assert.deepEqual(f.p.remaining(user), { daily: 5, monthly: 20, dailyUsed: 0, monthlyUsed: 0 });
  const next = begin(f);
  assert.deepEqual(attempt(f, next), denied('provider_rpm'));
  finish(f, next);
  f.advance(61_000);
  scan(f);
  assert.deepEqual(f.p.remaining(user), { daily: 4, monthly: 19, dailyUsed: 1, monthlyUsed: 1 });
}
// Refund the periods charged at admission, even across the UTC day boundary.
{
  const f = fixture({}, Date.parse('2026-12-10T23:59:50Z'));
  const failed = begin(f);
  assert.ok(attempt(f, failed).allowed);
  settle(f, failed);
  f.advance(20_000);
  assert.ok(f.p.finish(user, failed.requestId, failed.lease, true));
  assert.deepEqual(f.p.remaining(user), { daily: 5, monthly: 20, dailyUsed: 0, monthlyUsed: 0 });
}
for (const overrides of [
  { SCAN_ENABLED: 'false' }, { GLOBAL_DAILY_LIMIT: '0' }, { GLOBAL_MONTHLY_LIMIT: 'NaN' },
  { GLOBAL_CONCURRENT_LIMIT: '0' }, { GLOBAL_ADMISSIONS_PER_MINUTE: '0' }, { PROVIDER_LIMITS_JSON: '{}' },
  { PROVIDER_LIMITS_JSON: JSON.stringify(Object.fromEntries(MODELS.map(m => [m,{rpm:1,rpd:1}])) ) }
]) assert.deepEqual(fixture(overrides).p.begin(user, id()), denied('disabled'));
{
  const f = fixture();
  assert.deepEqual(f.p.begin(user, 'bad'), denied('invalid'));
  assert.deepEqual(f.p.begin('raw-uid', id()), denied('invalid'));
  const s = begin(f);
  assert.deepEqual(f.p.begin(user, s.requestId.toUpperCase()), denied('duplicate'));
  assert.deepEqual(f.p.begin(user, id()), denied('busy'));
  assert.deepEqual(attempt(f, { ...s, uid: other }), denied('lease_expired'));
  assert.deepEqual(attempt(f, { ...s, lease: id() }), denied('lease_expired'));
  assert.deepEqual(attempt(f, s, 2), denied('invalid'));
  assert.deepEqual(attempt(f, s, 1, 'unknown'), denied('invalid'));
  assert.deepEqual(attempt(f, s, 1, MODELS[0], 0), denied('invalid'));
  assert.deepEqual(attempt(f, s), { allowed:true,dailyRemaining:4,monthlyRemaining:19,attemptNumber:1,permitExpiresAt:f.now()+CALL_START_GRACE_MS });
  assert.deepEqual(attempt(f, s), denied('duplicate'));
  assert.deepEqual(attempt(f, s, 2, MODELS[1]), denied('attempt_in_flight'));
  assert.equal(f.p.finish(s.uid,s.requestId,s.lease), false);
  assert.equal(f.p.settleAttempt(s.uid,s.requestId,s.lease,2), false);
  settle(f,s);
  for (let n=2; n<=MAX_ATTEMPTS; n++) {
    assert.deepEqual(attempt(f,s,n,MODELS[(n-1)%3]), {allowed:true,dailyRemaining:4,monthlyRemaining:19,attemptNumber:n,permitExpiresAt:f.now()+CALL_START_GRACE_MS});
    settle(f,s,n);
  }
  assert.deepEqual(attempt(f,s,MAX_ATTEMPTS+1), denied('attempt_limit'));
  finish(f,s);
  assert.deepEqual(f.p.begin(user,s.requestId), denied('duplicate'));
  for (let n=0;n<4;n++) scan(f);
  assert.deepEqual(f.p.begin(user,id()), denied('user_daily'));
  assert.equal(scan(f,other).dailyRemaining,4);
  f.restart();
  assert.deepEqual(f.p.begin(user,id()), denied('user_daily'), 'durable database survives policy restart');
  f.jump('2026-12-11T00:00:00Z');
  assert.equal(scan(f).monthlyRemaining,14);
  for (let n=0;n<4;n++) scan(f);
  for (const day of [12,13]) {
    f.jump('2026-12-' + day + 'T00:00:00Z');
    for (let n=0;n<5;n++) scan(f);
  }
  f.jump('2026-12-14T00:00:00Z');
  assert.deepEqual(f.p.begin(user,id()),denied('user_monthly'));
  f.jump('2027-01-01T00:00:00Z');
  assert.equal(scan(f).monthlyRemaining,19);
}
{
  const f=fixture({GLOBAL_DAILY_LIMIT:'1',GLOBAL_MONTHLY_LIMIT:'2',GLOBAL_CONCURRENT_LIMIT:'2'});
  const a=begin(f,user), b=begin(f,other);
  assert.deepEqual(f.p.begin(third,id()),denied('busy'));
  assert.ok(attempt(f,a).allowed);
  assert.deepEqual(attempt(f,b),denied('global_daily'));
  settle(f,a); finish(f,a); finish(f,b);
  f.jump('2026-12-11T00:00:00Z');
  scan(f,other);
  f.jump('2026-12-12T00:00:00Z');
  assert.deepEqual(f.p.begin(third,id()),denied('global_monthly'));
}
{
  const f=fixture({GLOBAL_ADMISSIONS_PER_MINUTE:'1'});
  const a=begin(f); finish(f,a); // abandoned before attempt: no user scan charged
  assert.deepEqual(f.p.begin(other,id()),denied('admission_rate'));
  f.advance(60000);
  assert.equal(scan(f).dailyRemaining,4);
}
{
  const f=fixture();
  const a=begin(f);
  f.advance(LEASE_MS-CALL_BUDGET_MS+1);
  assert.deepEqual(attempt(f,a),denied('lease_expired'));
  f.advance(CALL_BUDGET_MS);
  const b=begin(f);
  assert.deepEqual(f.p.begin(user,a.requestId),denied('duplicate'));
  assert.deepEqual(attempt(f,a),denied('lease_expired'));
  assert.equal(f.p.finish(user,a.requestId,a.lease),true);
  assert.deepEqual(f.p.begin(user,id()),denied('busy'), 'stale finish cannot release newer lease');
  assert.ok(attempt(f,b).allowed); settle(f,b); finish(f,b);
  assert.equal(f.p.cleanup().hasData,true);
  f.jump('2027-02-01T00:00:00Z');
  assert.equal(f.p.cleanup().hasData,false);
}
{
  const caps = JSON.stringify(Object.fromEntries(MODELS.map(m=>[m,{rpm:2,rpd:3,tpm:150}])));
  const f=fixture({PROVIDER_LIMITS_JSON:caps},Date.parse('2026-12-10T07:59:00Z'));
  const a=begin(f);
  assert.deepEqual(attempt(f,a,1,MODELS[0],151),denied('provider_tpm'));
  assert.equal(scan(f,other).dailyRemaining,4); // 100 TPM
  assert.deepEqual(attempt(f,a),denied('provider_tpm'));
  assert.ok(attempt(f,a,1,MODELS[0],50).allowed); settle(f,a);
  assert.deepEqual(attempt(f,a,2,MODELS[0],1),denied('provider_rpm'));
  assert.ok(attempt(f,a,2,MODELS[1],100).allowed); settle(f,a,2); finish(f,a);
  f.advance(60000); // Pacific midnight in winter, RPM/TPM window drained
  assert.ok(scan(f).allowed);
  f.advance(60000); scan(f); f.advance(60000); scan(f); f.advance(60000);
  const b=begin(f,third);
  assert.deepEqual(attempt(f,b),denied('provider_rpd'));
  assert.deepEqual(attempt(f,b,1,MODELS[2]),{allowed:true,dailyRemaining:4,monthlyRemaining:19,attemptNumber:1,permitExpiresAt:f.now()+CALL_START_GRACE_MS});
  settle(f,b); finish(f,b);
}
{
  const f=fixture(); const a=begin(f);
  f.fail(true); assert.throws(()=>attempt(f,a), /injected storage failure/);
  f.fail(false);
  assert.deepEqual(attempt(f,a),{allowed:true,dailyRemaining:4,monthlyRemaining:19,attemptNumber:1,permitExpiresAt:f.now()+CALL_START_GRACE_MS});
  settle(f,a); finish(f,a);
}
assert.equal(providerDay(Date.parse('2026-12-10T07:59:59Z')),'2026-12-09');
assert.equal(providerDay(Date.parse('2026-12-10T08:00:00Z')),'2026-12-10');
assert.equal(providerDay(Date.parse('2026-07-10T06:59:59Z')),'2026-07-09');
assert.equal(providerDay(Date.parse('2026-07-10T07:00:00Z')),'2026-07-10');
console.log('Quota policy passed: SQLite transactions, quotas, leases, retries, rollback, reset, cleanup and fail-closed configuration.');

// The server decides exemption from trusted config, not a client flag.
{
  const env = { ...base, PILOT_ENABLED: 'true', PILOT_UID: 'user-a', PILOT_OWNER_UNLIMITED: 'true' };
  assert.equal(isUnlimitedPilot(env, 'user-a'), true);
  assert.equal(isUnlimitedPilot(env, 'user-b'), false);
  assert.equal(isUnlimitedPilot({...env, PILOT_OWNER_UNLIMITED:'false'}, 'user-a'), false);
  assert.equal(isUnlimitedPilot({...env, PILOT_UID:''}, 'user-a'), false);
  assert.equal(isUnlimitedPilot({...env, PILOT_ENABLED:'false'}, 'user-a'), false);
  const f=fixture({GLOBAL_DAILY_LIMIT:'5',GLOBAL_MONTHLY_LIMIT:'20'});
  for (let n=0;n<21;n++) {
    const requestId=id();
    const b=f.p.begin(user,requestId,true);
    assert.ok(b.allowed);
    assert.deepEqual(f.p.begin(user,requestId,true),denied('duplicate'));
    const r=f.p.reserveAttempt(user,requestId,b.lease,1,MODELS[0],100,true);
    assert.ok(r.allowed);
    assert.equal(r.dailyRemaining,null);
    assert.equal(r.monthlyRemaining,null);
    assert.equal(f.p.settleAttempt(user,requestId,b.lease,1),true);
    assert.equal(f.p.finish(user,requestId,b.lease),true);
  }
  assert.deepEqual(f.p.begin(user,id()),denied('user_daily'));
  assert.deepEqual(f.p.begin(other,id()),denied('global_daily'));
  f.advance(86400000);
  assert.deepEqual(f.p.begin(other,id()),denied('global_monthly'));
}
{
  const f=fixture({GLOBAL_ADMISSIONS_PER_MINUTE:'1',GLOBAL_CONCURRENT_LIMIT:'1',
    PROVIDER_LIMITS_JSON:JSON.stringify(Object.fromEntries(MODELS.map(m=>[m,{rpm:1,rpd:1,tpm:100}])))});
  const req=id(); const b=f.p.begin(user,req,true); assert.ok(b.allowed);
  assert.deepEqual(f.p.begin(user,id(),true),denied('busy'));
  assert.deepEqual(f.p.reserveAttempt(user,req,b.lease,1,MODELS[0],101,true),denied('provider_tpm'));
  assert.ok(f.p.reserveAttempt(user,req,b.lease,1,MODELS[0],100,true).allowed);
  assert.ok(f.p.settleAttempt(user,req,b.lease,1));
  assert.deepEqual(f.p.reserveAttempt(user,req,b.lease,2,MODELS[0],100,true),denied('provider_rpm'));
  assert.ok(f.p.finish(user,req,b.lease));
  assert.deepEqual(f.p.begin(user,id(),true),denied('admission_rate'));
  f.advance(60000);
  const next=id(); const nb=f.p.begin(user,next,true); assert.ok(nb.allowed);
  assert.deepEqual(f.p.reserveAttempt(user,next,nb.lease,1,MODELS[0],100,true),denied('provider_rpd'));
}
console.log('Owner-only exemption: logical caps waived, provider and anti-abuse limits preserved.');

{
  const env = {...base, PILOT_ENABLED:'true', PILOT_UID:'user-a', PUBLIC_SCANNING_ENABLED:'true', PILOT_OWNER_UNLIMITED:'true'};
  assert.ok(publicScanningEnabled(env));
  assert.equal(publicScanningEnabled({...env,PUBLIC_SCANNING_ENABLED:'false'}),false);
  assert.equal(publicScanningEnabled({...env,PILOT_UID:''}),false);
  assert.equal(publicScanningEnabled({...env,PILOT_ENABLED:'false'}),false);
  const f=fixture({GLOBAL_DAILY_LIMIT:'5', GLOBAL_MONTHLY_LIMIT:'20'});
  const normalScan=(uid:string)=>{
    const req=id(); const b=f.p.begin(uid,req,false,true); assert.ok(b.allowed);
    const r=f.p.reserveAttempt(uid,req,b.lease,1,MODELS[0],100,false,true); assert.ok(r.allowed);
    assert.ok(f.p.settleAttempt(uid,req,b.lease,1)); assert.ok(f.p.finish(uid,req,b.lease));
    return r;
  };
  for(let day=0;day<4;day++) {
    for(let n=0;n<5;n++) { normalScan(other); normalScan(third); }
    assert.deepEqual(f.p.begin(other,id(),false,true),denied('user_daily'));
    assert.deepEqual(f.p.begin(third,id(),false,true),denied('user_daily'));
    f.advance(86400000);
  }
  assert.deepEqual(f.p.begin(other,id(),false,true),denied('user_monthly'));
  assert.deepEqual(f.p.begin(third,id(),false,true),denied('user_monthly'));
  for(let n=0;n<21;n++) {
    const req=id(); const b=f.p.begin(user,req,true,true); assert.ok(b.allowed);
    const r=f.p.reserveAttempt(user,req,b.lease,1,MODELS[0],100,true,true); assert.ok(r.allowed);
    assert.equal(r.dailyRemaining,null); assert.ok(f.p.settleAttempt(user,req,b.lease,1)); assert.ok(f.p.finish(user,req,b.lease));
  }
  assert.deepEqual(f.p.begin(other,id(),false,false),denied('user_monthly'));
  assert.deepEqual(f.p.begin(user,id(),false,true),denied('user_daily'));
  f.jump('2027-01-01T00:00:00Z');
  assert.equal(normalScan(other).monthlyRemaining,19);
}
console.log('Multi-installation quotas: independent 5/day and 20/month, owner exempt, reset verified.');


// Groq uses a separate, fixed budget. Cleanup must preserve the rolling 24h history.
{
  const f = fixture({ SCAN_PROVIDER:'groq', GROQ_ZDR_CONFIRMED:'true' });
  const model = 'qwen/qwen3.8-27b';
  for(let i=0;i<24;i++){
    const req=id(); const b=f.p.begin(user,req,true,true);
    assert.ok(b.allowed);
    assert.deepEqual(f.p.reserveAttempt(user,req,b.lease,1,MODELS[0],8000,true,true),denied('invalid'));
    assert.deepEqual(f.p.reserveAttempt(user,req,b.lease,1,model,7999,true,true),denied('invalid'));
    assert.ok(f.p.reserveAttempt(user,req,b.lease,1,model,8000,true,true).allowed);
    assert.ok(f.p.settleAttempt(user,req,b.lease,1));
    assert.ok(f.p.finish(user,req,b.lease,true)); // refund logical credit, never provider attempt
    if(i===0){
      f.advance(10_000);
      assert.deepEqual(f.p.begin(user,id(),true,true),{allowed:false,reason:'provider_rpm',retryAfterSeconds:50});
      f.advance(10_000);
      assert.deepEqual(f.p.begin(user,id(),true,true),{allowed:false,reason:'provider_rpm',retryAfterSeconds:40});
      f.advance(40_000);
    } else f.advance(61_000);
    f.p.cleanup();
    f.restart();
  }
  const req=id(); const b=f.p.begin(user,req,true,true); assert.ok(b.allowed);
  assert.deepEqual(f.p.reserveAttempt(user,req,b.lease,1,model,8000,true,true),denied('provider_rpd'));
  assert.ok(f.p.finish(user,req,b.lease));
  f.advance(24*60*60*1000); f.p.cleanup();
  const next=id(); const n=f.p.begin(user,next,true,true); assert.ok(n.allowed);
  assert.ok(f.p.reserveAttempt(user,next,n.lease,1,model,8000,true,true).allowed);
  assert.equal(fixture({SCAN_PROVIDER:'groq'}).p.remaining(user),null);
}
console.log('Groq-only provider caps, 24-hour cleanup and fail-closed ZDR gate passed.');
