// Groq vision transport. No request contents, credentials or provider error text are logged.
import { GeminiError, geminiToReceipt, ScanGateError } from './gemini';
import { GROQ_MODEL_ID, GROQ_TOKEN_RESERVATION } from './quota';
export const GROQ_MODEL = GROQ_MODEL_ID;
export const GROQ_RESERVATION = GROQ_TOKEN_RESERVATION;
const URL = 'https://api.groq.com/openai/v1/chat/completions';
const MAX_COMPLETION = 3600;
import { RECEIPT_PROMPT as PROMPT } from './receipt-prompt';

export function groqBody(image: string) {
  return { model: GROQ_MODEL, messages: [{ role: 'user', content: [
    { type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + image } }
  ] }], response_format: { type: 'json_object' }, reasoning_effort: 'none', temperature: 0,
  max_completion_tokens: MAX_COMPLETION, stream: false };
}
export async function callGroq(body: object, key: string, ms: number): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(URL, { method: 'POST', redirect: 'manual', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body) });
    if (res.status >= 300 && res.status < 400) throw new TypeError('Groq redirect rejected');
    if (!res.ok) throw new GeminiError('Groq request failed', res.status);
    const json: any = await res.json();
    if (json?.error) throw new GeminiError('Groq request failed', 502);
    return json;
  } finally { clearTimeout(timer); }
}
export async function groqRead(image: string, key: string, transport: typeof callGroq = callGroq) {
  const json = await transport(groqBody(image), key, 25000);
  const choice = json?.choices?.[0];
  if (choice?.finish_reason !== 'stop' || typeof choice?.message?.content !== 'string')
    throw new ScanGateError('unreadable', 422);
  let result;
  try { result = geminiToReceipt(choice.message.content); }
  catch { throw new ScanGateError('unreadable', 422); }
  if (!result.items.some(i => !i.unnamed)) throw new ScanGateError('unreadable', 422);
  return { ...result, model: GROQ_MODEL };
}
