// Test the real Worker entry point under intentionally enabled synthetic config.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/index.ts',import.meta.url))],
  bundle:true,format:'esm',platform:'browser',target:'es2022',external:['cloudflare:workers'],write:false});
const mf=new Miniflare(convertV4MiniflareOptions({
  modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-12-18',
  durableObjects:{SCAN_QUOTA:{className:'ScanQuota',useSQLite:true}},
  bindings:{SCAN_ENABLED:'true',GEMINI_API_KEY:'synthetic-only',GEMINI_INPUT_TOKEN_UPPER_BOUND:'30000',
    GLOBAL_DAILY_LIMIT:'100',GLOBAL_MONTHLY_LIMIT:'1000',GLOBAL_CONCURRENT_LIMIT:'2',GLOBAL_ADMISSIONS_PER_MINUTE:'10',
    PROVIDER_LIMITS_JSON:'{}',FIREBASE_PROJECT_NUMBER:'123',FIREBASE_ANDROID_APP_ID:'synthetic'}
}));
try {
  const health=await mf.dispatchFetch('http://localhost/health');
  assert.deepEqual(await health.json(),{status:'ok',scanning:false});
  const scan=await mf.dispatchFetch('http://localhost/scan',{method:'POST',headers:{Authorization:'Bearer synthetic','X-Firebase-AppCheck':'synthetic'},body:'{}'});
  assert.equal(scan.status,503);
  assert.deepEqual(await scan.json(),{error:'scanner_disabled'});
  console.log('Real Worker release gate remains closed even with enabled synthetic configuration.');
} finally {await mf.dispose();}
