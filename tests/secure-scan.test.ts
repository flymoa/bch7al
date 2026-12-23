import assert from 'node:assert/strict';
import { createScanHandler, type ScanQuotaRpc, type ScanConfig } from '../backend/src/scan-handler';
import { callGroq, groqRead, groqBody, GROQ_MODEL, GROQ_RESERVATION } from '../backend/src/groq';
import { RECEIPT_PROMPT } from '../backend/src/receipt-prompt';
import { GEMINI_MODELS, GeminiError, geminiToReceipt } from '../backend/src/gemini';
import { createScanTransport, scanEndpoint, ScanTransportError } from '../src/security/scan-transport';

const id = '7a8c1b2d-1234-4abc-8234-000000000001';
const image = '/9j/AA=='; // synthetic JPEG signature only; no real photo
const url = 'https://bch7al-api.roomleft-usb-scanner.workers.dev/scan';
const env: ScanConfig = { SCAN_ENABLED: 'true', GEMINI_API_KEY: 'synthetic-secret', GEMINI_INPUT_TOKEN_UPPER_BOUND: '30000' };
const extraction = JSON.stringify({store:'BIM',date:null,total:10,article_count:1,stamp_duty:null,
  items:[{n:'LAIT',q:2,k:false,p:5,t:10}]});
const reply = {status:'completed',steps:[{type:'model_output',content:[{type:'text',text:extraction}]}]};
let uid = 0;
function setup(options: { deny?: 'user_daily'|'duplicate'; denyModel?: boolean; failFirst?: boolean; failAll?: 'provider'|'network'; failSettle?: boolean; ambiguous?: boolean; expired?: boolean } = {}) {
  const events: string[] = [];
  const user = 'synthetic-' + ++uid;
  const quota: ScanQuotaRpc = {
    async beginScan(u, i) {
      assert.equal(u,user); assert.equal(i,id); events.push('begin');
      return options.deny ? {allowed:false, reason:options.deny} : {allowed:true,lease:'lease',expiresAt:Date.now()+120000};
    },
    async reserveProviderAttempt(u,i,l,n,m,b) {
      assert.equal(u,user); assert.equal(i,id); assert.equal(l,'lease'); assert.equal(b,30000);
      events.push('reserve:'+n+':'+m);
      if(options.ambiguous) throw Error('unknown RPC');
      if(options.denyModel && m===GEMINI_MODELS[0]) return {allowed:false,reason:'provider_rpm'};
      return {allowed:true,attemptNumber:n,permitExpiresAt:Date.now()+(options.expired?-1:5000),dailyRemaining:4,monthlyRemaining:19};
    },
    async settleProviderAttempt(_u,_i,_l,n) {events.push('settle:'+n); return !options.failSettle;},
    async finishScan(_u,_i,_l,refund) {events.push(refund ? 'refund' : 'finish'); return true;}
  };
  const handler = createScanHandler(async request => request.headers.get('Authorization')==='Bearer synthetic'
    ? {ok:true,uid:user,appId:'synthetic'} : {ok:false,status:401,error:'unauthorized'},
    async (body,key,ms) => {
      assert.equal(key,'synthetic-secret'); assert(ms>0 && ms<=25000);
      const b=body as {model:string;store:boolean;input:{type:string;data?:string}[]};
      assert.equal(b.store,false); assert.equal(b.input[1].data,image);
      events.push('provider:'+b.model);
      if(options.failAll === 'provider') throw new GeminiError('synthetic unavailable',503);
      if(options.failAll === 'network') throw new Error('synthetic network failure');
      if(options.failFirst && b.model===GEMINI_MODELS[0]) throw new GeminiError('synthetic provider quota',429);
      return reply;
    });
  const request = (data: object = {requestId:id,image}, config=env, auth=true) => handler(new Request(url,{
    method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer synthetic'}:{})},body:JSON.stringify(data)
  }),{PILOT_UID:user,...config},()=>quota);
  return {events,request};
}
async function main() {
  let s=setup();
  assert.equal((await s.request(undefined,env,false)).status,401);
  assert.equal((await s.request(undefined,{...env,PILOT_UID:'different-user'})).status,403);
  assert.equal((await s.request(undefined,{...env,PILOT_UID:''})).status,503);
  assert.equal((await s.request({requestId:id,image,key:'injection'})).status,400);
  assert.equal((await s.request({requestId:id,image:'notjpeg'})).status,400);
  assert.equal((await s.request(undefined,{...env,GEMINI_INPUT_TOKEN_UPPER_BOUND:'0'})).status,503);
  assert.deepEqual(s.events,[]);
  s=setup();
  const publicEnv={...env,PILOT_UID:'original-owner',PILOT_ENABLED:'true',PUBLIC_SCANNING_ENABLED:'true'};
  assert.equal((await s.request(undefined,publicEnv,false)).status,401);
  assert.deepEqual(s.events,[]);
  assert.equal((await s.request(undefined,publicEnv)).status,200);
  s=setup({deny:'user_daily'}); assert.equal((await s.request(undefined,publicEnv)).status,429);
  s=setup({failFirst:true});
  let r=await s.request({requestId:id,image,preferred:'unsupported'});
  assert.equal(r.status,200);
  const body=await r.json();
  assert.deepEqual(body.receipt,{...geminiToReceipt(extraction),model:GEMINI_MODELS[1]});
  assert.deepEqual(s.events,['begin','reserve:1:'+GEMINI_MODELS[0],'provider:'+GEMINI_MODELS[0],'settle:1',
    'reserve:2:'+GEMINI_MODELS[1],'provider:'+GEMINI_MODELS[1],'settle:2','finish']);
  s=setup({failAll:'provider'}); assert.equal((await s.request()).status,503);
  assert.equal(s.events.at(-1), 'refund');
  s=setup({failAll:'network'}); assert.equal((await s.request()).status,503);
  assert.equal(s.events.at(-1), 'finish');
  s=setup({denyModel:true}); assert.equal((await s.request()).status,200);
  assert.deepEqual(s.events,['begin','reserve:1:'+GEMINI_MODELS[0],'reserve:1:'+GEMINI_MODELS[1],
    'provider:'+GEMINI_MODELS[1],'settle:1','finish']);
  for(const deny of ['user_daily','duplicate'] as const) {
    s=setup({deny}); r=await s.request(); assert.equal(r.status,deny==='duplicate'?409:429); assert.deepEqual(s.events,['begin']);
  }
  for(const opts of [{ambiguous:true},{expired:true},{failSettle:true}]){
    s=setup(opts); r=await s.request(); assert.equal(r.status,503); assert.deepEqual(await r.json(),{error:'scan_unavailable'});
    assert.equal(s.events.filter(e=>e.startsWith('provider:')).length,opts.failSettle?1:0);
    assert.equal(s.events.at(-1),'finish');
  }
  s=setup(); assert.equal((await s.request(undefined,{...env,GEMINI_INPUT_TOKEN_UPPER_BOUND:'1'})).status,503);
  assert.deepEqual(s.events,['begin','finish']);
  assert.equal(scanEndpoint(url),url);
  for(const u of ['http://bch7al-api.example.workers.dev/scan','https://evil.example/scan',url+'?key=x','https://bch7al-api.example.workers.dev.evil/scan']) assert.equal(scanEndpoint(u),null);
  const forces:boolean[]=[]; let sends=0;
  const tokens=async(force:boolean)=>{forces.push(force);return {ok:true as const,idToken:'synthetic-auth',appCheckToken:'synthetic-check'};};
  const scan=createScanTransport(url,tokens,async(input,init)=>{
    assert.equal(input,url); assert.deepEqual(JSON.parse(String(init?.body)),{requestId:id,image,preferred:GEMINI_MODELS[1]});
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer synthetic-auth');
    assert.equal(new Headers(init?.headers).get('X-Firebase-AppCheck'),'synthetic-check');
    return ++sends===1?Response.json({error:'unauthorized'},{status:401}):Response.json(body);
  });
  assert.deepEqual(await scan(image,id,GEMINI_MODELS[1]),body.receipt); assert.deepEqual(forces,[false,true]);
  const discounted = createScanTransport(url, tokens, async () => Response.json({ receipt: { ...body.receipt, discount: 5 } }));
  assert.equal((await discounted(image, id)).discount, 5);
  const invalidDiscount = createScanTransport(url, tokens, async () => Response.json({ receipt: { ...body.receipt, discount: -5 } }));
  await assert.rejects(invalidDiscount(image, id), e => e instanceof ScanTransportError && e.code === 'invalid_response');
  const network=createScanTransport(url,tokens,async()=>{throw Error('synthetic network error');});
  await assert.rejects(network(image,id),e=>e instanceof ScanTransportError && e.code==='network' && e.ambiguous);
  const disabled=createScanTransport(undefined,async()=>{throw Error('must not request tokens');});
  await assert.rejects(disabled(image,id),e=>e instanceof ScanTransportError && e.code==='scanner_disabled');
  const bad=createScanTransport(url,tokens,async()=>Response.json({receipt:{model:GEMINI_MODELS[0]}}));
  await assert.rejects(bad(image,id),e=>e instanceof ScanTransportError && e.code==='invalid_response');
  const groqEnv: ScanConfig = {SCAN_ENABLED:'true', PILOT_UID:'owner', SCAN_PROVIDER:'groq', GROQ_API_KEY:'synthetic-groq', GROQ_ZDR_CONFIRMED:'true'};
  let calls=0, refunds=0, failureMode='', cooldown=false;
  const quota: ScanQuotaRpc = {
    async beginScan(){ return cooldown ? {allowed:false,reason:'provider_rpm',retryAfterSeconds:17} : {allowed:true,lease:'lease',expiresAt:Date.now()+120000}; },
    async reserveProviderAttempt(_u,_i,_l,n,m,b){ assert.equal(m,GROQ_MODEL); assert.equal(b,GROQ_RESERVATION); return {allowed:true,attemptNumber:n,permitExpiresAt:Date.now()+5000,dailyRemaining:4,monthlyRemaining:19}; },
    async settleProviderAttempt(){ return true; },
    async finishScan(_u,_i,_l,refund){if(refund)refunds++;return true;}
  };
  const groqHandler=createScanHandler(async()=>({ok:true,uid:'owner',appId:'synthetic'}),async()=>{throw new Error('Gemini fallback forbidden');},async(body,key)=>{
    calls++; assert.equal(key,'synthetic-groq'); const b=body as any;
    assert.equal(b.model,GROQ_MODEL); assert.equal(b.messages[0].content[1].image_url.url,'data:image/jpeg;base64,'+image);
    assert.equal(b.messages[0].content[0].text, RECEIPT_PROMPT);
    assert.equal(b.response_format.type,'json_object'); assert.equal(b.reasoning_effort,'none');
    if(failureMode==='quota')throw new GeminiError('fake upstream',429);
    return {usage:{total_tokens:3200},choices:[{finish_reason:failureMode==='truncated'?'length':'stop',message:{content:extraction}}]};
  });
  const groqRequest=(config=groqEnv)=>groqHandler(new Request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId:id,image,preferred:GEMINI_MODELS[0]})}),config,()=>quota);
  assert.equal((await groqRequest({...groqEnv,GROQ_ZDR_CONFIRMED:'false'})).status,503); assert.equal(calls,0);
  const g=await groqRequest(); assert.equal(g.status,200); const gBody=await g.json();
  assert.deepEqual(gBody.receipt,{...geminiToReceipt(extraction),model:GROQ_MODEL});
  const gClient=createScanTransport(url,tokens,async()=>Response.json(gBody));
  assert.equal((await gClient(image,id)).model,GROQ_MODEL);
  cooldown=true;
  const cooling=await groqRequest();
  assert.equal(cooling.status,429);
  assert.equal(cooling.headers.get('Retry-After'),'17');
  assert.deepEqual(await cooling.json(),{error:'service_quota',retryAfterSeconds:17});
  const coolingClient=createScanTransport(url,tokens,async()=>Response.json({error:'service_quota',retryAfterSeconds:17},{status:429}));
  await assert.rejects(coolingClient(image,id),e=>e instanceof ScanTransportError && e.code==='service_quota' && e.retryAfterSeconds===17 && !e.ambiguous);
  assert.equal(calls,1);
  cooldown=false;
  failureMode='quota'; assert.equal((await groqRequest()).status,429); assert.equal(refunds,1);
  failureMode='truncated'; assert.equal((await groqRequest()).status,422); assert.equal(refunds,1);
  assert.equal(calls,3);
  // Mock provider output, not OCR accuracy: isolate parsing, original labels,
  // quantities, commercial names, weight and cancellation behavior across stores.
  const cases = [
    { store:'Soufi', total:18, items:[{n:'شعرية صنية 250 غ',f:'Vermicelles chinois 250 g',q:2,k:false,t:18}], expected:'Vermicelles chinois 250 g', raw:'شعرية صنية 250 غ', qty:2, unit:'pièce' },
    { store:'El Herri', total:9, items:[{n:'حليب كامل الدسم',f:'Lait entier',q:1,k:false,t:9}], expected:'Lait entier', raw:'حليب كامل الدسم', qty:1, unit:'pièce' },
    { store:'Carrefour', total:5, items:[{n:'(4)2303641 CHAMPIGNON DE PARIS',f:'Champignon de Paris',c:'2303641',q:2,k:false,t:5}], expected:'Champignon de Paris', raw:'CHAMPIGNON DE PARIS', qty:2, unit:'pièce' },
    { store:'Marjane', total:32.62, items:[{n:'POMMES',f:'Pommes',q:0.628,k:true,p:51.95,t:32.62}], expected:'Pommes', raw:'POMMES', qty:0.628, unit:'kg' },
    { store:'BIM', total:10, items:[{n:'LAIT UHT 1L',f:'Lait UHT 1 L',q:2,k:false,t:10},{n:'SUCRE',f:'Sucre',q:1,k:false,t:8},{n:'SUCRE',f:'Sucre',q:1,k:false,t:-8}], expected:'Lait UHT 1 L', raw:'LAIT UHT 1L', qty:2, unit:'pièce' }
  ];
  for (const sample of cases) {
    const read=await groqRead(image,'synthetic-key',async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(sample)}}]}));
    assert.equal(read.items.length,1);
    assert.equal(read.items[0].name,sample.expected);
    assert.equal(read.items[0].rawName,sample.raw);
    assert.equal(read.items[0].qty,sample.qty);
    assert.equal(read.items[0].unit,sample.unit);
    assert.equal(read.total,sample.total);
    if(sample.store==='Carrefour') assert.equal(read.items[0].productCode,'2303641');
  }
  const uncertain=await groqRead(image,'synthetic-key',async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:[{n:'ماركة غير واضحة',f:null,q:1,t:4}],total:4})}}]}));
  assert.equal(uncertain.items[0].name,'ماركة غير واضحة');
  assert.ok(!uncertain.items[0].unnamed);
  const savedFetch=globalThis.fetch;
  try {
    globalThis.fetch=async (input,init)=>{
      assert.equal(input,'https://api.groq.com/openai/v1/chat/completions');
      assert.equal(init?.redirect,'manual');
      assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer synthetic-key');
      return Response.json({choices:[]});
    };
    await callGroq(groqBody(image),'synthetic-key',1000);
    globalThis.fetch=async()=>new Response('',{status:302,headers:{Location:'https://example.invalid'}});
    await assert.rejects(callGroq(groqBody(image),'synthetic-key',1000),/redirect rejected/);
  } finally {globalThis.fetch=savedFetch;}
  console.log('Secure scan transport, quota gating and extraction parity passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});

