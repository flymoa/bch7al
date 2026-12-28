// Test-only in-memory Worker entry point. Never bundled into the deployed Worker.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';

const source = `
import { ScanQuota } from './src/index.ts';
export { ScanQuota };
export default { async fetch(request, env) {
  const args = await request.json();
  const stub = env.SCAN_QUOTA.getByName('global-v1');
  if (args.op === 'begin') return Response.json(await stub.beginScan(args.uid,args.id));
  if (args.op === 'attempt') return Response.json(await stub.reserveProviderAttempt(args.uid,args.id,args.lease,args.ordinal,args.model,100));
  if (args.op === 'settle') return Response.json(await stub.settleProviderAttempt(args.uid,args.id,args.lease,args.ordinal));
  if (args.op === 'finish') return Response.json(await stub.finishScan(args.uid,args.id,args.lease,args.refund));
  if (args.op === 'remaining') return Response.json(await stub.remaining(args.uid));
  return new Response(null,{status:404});
} };
`;
const bundle = await build({
  stdin: { contents: source, resolveDir: fileURLToPath(new URL('../',import.meta.url)), loader:'ts' },
  bundle:true, format:'esm', platform:'browser', target:'es2022', external:['cloudflare:workers'], write:false
});
const models=['gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite'];
const mf = new Miniflare(convertV4MiniflareOptions({
  modules:true, script:bundle.outputFiles[0].text, compatibilityDate:'2026-12-18',
  durableObjects:{SCAN_QUOTA:{className:'ScanQuota',useSQLite:true}},
  bindings:{SCAN_ENABLED:'true',GLOBAL_DAILY_LIMIT:'1',GLOBAL_MONTHLY_LIMIT:'10',
    GLOBAL_CONCURRENT_LIMIT:'4',GLOBAL_ADMISSIONS_PER_MINUTE:'100',
    PROVIDER_LIMITS_JSON:JSON.stringify(Object.fromEntries(models.map(m=>[m,{rpm:10,rpd:100,tpm:10000}])))}
}));
async function call(op, args) {
  const response = await mf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify({op,...args})});
  assert.equal(response.status,200);
  return response.json();
}
try {
  const attempts = await Promise.all(Array.from({ length: 12 }, () => {
    const args={uid:'synthetic-user-a',id:crypto.randomUUID()};
    return call('begin',args).then(result=>({args,result}));
  }));
  const allowed=attempts.filter(x=>x.result.allowed);
  assert.equal(allowed.length,1,'one active lease per UID under concurrent RPCs');
  const a={...allowed[0].args,lease:allowed[0].result.lease};
  const b={uid:'synthetic-user-b',id:crypto.randomUUID()};
  const br=await call('begin',b); assert.equal(br.allowed,true);
  const both=await Promise.all([a,{...b,lease:br.lease}].map(args=>
    call('attempt',{...args,ordinal:1,model:models[0]}).then(result=>({args,result}))));
  const winner=both.find(x=>x.result.allowed);
  assert.equal(both.filter(x=>x.result.allowed).length,1,'global budget is atomic across users');
  assert.equal(both.find(x=>!x.result.allowed).result.reason,'global_daily');
  const dup=await call('attempt',{...winner.args,ordinal:1,model:models[0]});
  assert.equal(dup.reason,'duplicate');
  assert.equal(await call('settle',{...winner.args,ordinal:1}),true);
  const fallback=await call('attempt',{...winner.args,ordinal:2,model:models[1]});
  assert.equal(fallback.allowed,true,'fallback does not spend another global scan');
  assert.equal(await call('settle',{...winner.args,ordinal:2}),true);
  assert.equal(await call('finish',winner.args),true);
  console.log('Actual SQLite-backed Durable Object RPC concurrency passed.');
} finally { await mf.dispose(); }

// Exercise the production RPC's identity-bound exemption, not just the pure policy.
const ownerMf = new Miniflare(convertV4MiniflareOptions({
  modules:true, script:bundle.outputFiles[0].text, compatibilityDate:'2026-12-18',
  durableObjects:{SCAN_QUOTA:{className:'ScanQuota',useSQLite:true}},
  bindings:{SCAN_ENABLED:'true',PILOT_ENABLED:'true',PILOT_UID:'synthetic-owner',PILOT_OWNER_UNLIMITED:'true',
    GLOBAL_DAILY_LIMIT:'1',GLOBAL_MONTHLY_LIMIT:'1',GLOBAL_CONCURRENT_LIMIT:'1',GLOBAL_ADMISSIONS_PER_MINUTE:'100',
    PROVIDER_LIMITS_JSON:JSON.stringify(Object.fromEntries(models.map(m=>[m,{rpm:10,rpd:100,tpm:10000}])))} 
}));
async function ownerCall(op,args) {
  const response=await ownerMf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify({op,...args})});
  assert.equal(response.status,200); return response.json();
}
try {
  for(let n=0;n<6;n++) {
    const args={uid:'synthetic-owner',id:crypto.randomUUID()};
    const b=await ownerCall('begin',args); assert.ok(b.allowed);
    const a={...args,lease:b.lease};
    const r=await ownerCall('attempt',{...a,ordinal:1,model:models[0]});
    assert.ok(r.allowed); assert.equal(r.dailyRemaining,null);
    assert.ok(await ownerCall('settle',{...a,ordinal:1})); assert.ok(await ownerCall('finish',a));
  }
  assert.deepEqual(await ownerCall('begin',{uid:'synthetic-other',id:crypto.randomUUID()}),{allowed:false,reason:'global_daily'});
  console.log('Owner exemption is bound to configured UID in actual Durable Object.');
} finally {await ownerMf.dispose();}

const publicMf=new Miniflare(convertV4MiniflareOptions({
  modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-12-18',
  durableObjects:{SCAN_QUOTA:{className:'ScanQuota',useSQLite:true}},
  bindings:{SCAN_ENABLED:'true',PILOT_ENABLED:'true',PILOT_UID:'synthetic-owner',PILOT_OWNER_UNLIMITED:'true',PUBLIC_SCANNING_ENABLED:'true',
    GLOBAL_DAILY_LIMIT:'5',GLOBAL_MONTHLY_LIMIT:'20',GLOBAL_CONCURRENT_LIMIT:'1',GLOBAL_ADMISSIONS_PER_MINUTE:'100',
    PROVIDER_LIMITS_JSON:JSON.stringify(Object.fromEntries(models.map(m=>[m,{rpm:100,rpd:100,tpm:100000}])))}
}));
async function publicCall(op,args) {
  const response=await publicMf.dispatchFetch('http://localhost/',{method:'POST',body:JSON.stringify({op,...args})});
  assert.equal(response.status,200);return response.json();
}
try {
  const failed = {uid:'refund-test-user',id:crypto.randomUUID()};
  const lease = await publicCall('begin',failed); assert.ok(lease.allowed);
  const failure = {...failed,lease:lease.lease};
  assert.ok((await publicCall('attempt',{...failure,ordinal:1,model:models[0]})).allowed);
  assert.ok(await publicCall('settle',{...failure,ordinal:1}));
  assert.ok(await publicCall('finish',{...failure,refund:true}));
  assert.deepEqual(await publicCall('remaining',failed),{daily:5,monthly:20,dailyUsed:0,monthlyUsed:0});
  for(const uid of ['synthetic-owner','new-installation-a','new-installation-b']) {
    for(let n=0;n<(uid==='synthetic-owner'?6:5);n++) {
      const args={uid,id:crypto.randomUUID()};
      const b=await publicCall('begin',args);assert.ok(b.allowed);
      const a={...args,lease:b.lease};
      const r=await publicCall('attempt',{...a,ordinal:1,model:models[0]});
      assert.ok(r.allowed);assert.equal(r.dailyRemaining,uid==='synthetic-owner'?null:4-n);
      assert.ok(await publicCall('settle',{...a,ordinal:1}));assert.ok(await publicCall('finish',a));
    }
    if(uid!=='synthetic-owner') assert.deepEqual(await publicCall('begin',{uid,id:crypto.randomUUID()}),{allowed:false,reason:'user_daily'});
  }
  console.log('Multi-installation Durable Object: separate allowances and owner exemption verified.');
}finally{await publicMf.dispose();}
