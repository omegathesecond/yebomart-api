/** Shared product transport. Credentials stay on the server. No fallback model. */
export async function yeboAI(path: string, payload: unknown): Promise<any> {
  const base = process.env.YEBOAI_BASE_URL;
  const key = process.env.YEBOAI_API_KEY;
  if (!base || !key) throw new Error('Yebo AI service not configured');
  let response: Response;
  try {
    response = await fetch(base.replace(/\/$/, '') + '/api/v1/' + path, {
      method: 'POST',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(55000),
    });
  } catch {
    throw new Error('Yebo AI could not connect. Please try again.');
  }
  if (!response.ok) throw new Error('Yebo AI could not complete this request. Please try again.');
  try { return await response.json(); }
  catch { throw new Error('Yebo AI returned an unreadable response. Please try again.'); }
}
