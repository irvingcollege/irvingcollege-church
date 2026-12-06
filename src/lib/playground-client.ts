export async function agreementRequest(payload: Record<string, unknown>) {
  const response = await fetch('/api/playground-agreements', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (response.status === 429) throw new Error('Too many requests. Please wait a minute and try again.');
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new Error(result?.error || 'The agreement service is temporarily unavailable. Please try again.');
  }
  return result;
}
