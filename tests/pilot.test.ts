import assert from 'node:assert/strict';
import { pilotReady, type PilotConfig } from '../backend/src/pilot';
const caps = {
  'gemini-3.8-flash': {rpm:4,tpm:200000,rpd:16},
  'gemini-3.6-flash': {rpm:4,tpm:200000,rpd:16},
  'gemini-3.5-flash-lite': {rpm:12,tpm:200000,rpd:400},
};
const env: PilotConfig = {PILOT_ENABLED:'true',SCAN_ENABLED:'true',PILOT_UID:'test-user',
  GEMINI_API_KEY:'synthetic',GEMINI_INPUT_TOKEN_UPPER_BOUND:'30000',
  FIREBASE_PROJECT_NUMBER:'123',FIREBASE_ANDROID_APP_ID:'1:123:android:abc',
  GLOBAL_DAILY_LIMIT:'5',GLOBAL_MONTHLY_LIMIT:'20',GLOBAL_CONCURRENT_LIMIT:'1',
  GLOBAL_ADMISSIONS_PER_MINUTE:'4',PROVIDER_LIMITS_JSON:JSON.stringify(caps)};
assert.equal(pilotReady(env),true);
assert.equal(pilotReady({...env,PILOT_OWNER_UNLIMITED:'true'}),true);
assert.equal(pilotReady({...env,PILOT_OWNER_UNLIMITED:'false'}),true);
assert.equal(pilotReady({...env,PILOT_OWNER_UNLIMITED:'unexpected'}),false);
assert.equal(pilotReady({...env,PUBLIC_SCANNING_ENABLED:'true',PILOT_OWNER_UNLIMITED:'true'}),true);
assert.equal(pilotReady({...env,PUBLIC_SCANNING_ENABLED:'unexpected'}),false);
assert.equal(pilotReady({...env,PUBLIC_SCANNING_ENABLED:'true',PILOT_UID:''}),false);
for(const change of [{PILOT_UID:''},{PILOT_ENABLED:'false'},{SCAN_ENABLED:'false'},{GEMINI_API_KEY:''},
  {GLOBAL_DAILY_LIMIT:'6'},{GLOBAL_MONTHLY_LIMIT:'21'},{GLOBAL_CONCURRENT_LIMIT:'2'},
  {GLOBAL_ADMISSIONS_PER_MINUTE:'5'},{GEMINI_INPUT_TOKEN_UPPER_BOUND:'30001'},
  {FIREBASE_ANDROID_APP_ID:'1:456:android:abc'},
  {PROVIDER_LIMITS_JSON:'{}'},{PROVIDER_LIMITS_JSON:JSON.stringify({...caps,'gemini-3.8-flash':{rpm:5,tpm:200000,rpd:16}})}]) {
  assert.equal(pilotReady({...env,...change}),false,JSON.stringify(change));
}
console.log('Pilot limits and closed-by-default configuration passed.');


const groqEnv = {...env, SCAN_PROVIDER:'groq', GROQ_ZDR_CONFIRMED:'true', GROQ_API_KEY:'synthetic', GEMINI_API_KEY:undefined };
assert.equal(pilotReady(groqEnv),true);
assert.equal(pilotReady({...groqEnv,GROQ_ZDR_CONFIRMED:'false'}),false);
assert.equal(pilotReady({...groqEnv,GROQ_API_KEY:undefined}),false);
assert.equal(pilotReady({...groqEnv,SCAN_PROVIDER:'unknown'}),false);
