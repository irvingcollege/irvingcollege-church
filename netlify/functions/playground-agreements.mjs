import { createHash, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import terms from '../../src/lib/playground-terms.json' with { type: 'json' };

export const config = {
  path: '/api/playground-agreements',
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

const maxBody = 64 * 1024;
const keyPattern = /^[0-9a-f]{64}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256 = value => createHash('sha256').update(value).digest();
const store = () => getStore({ name: 'playground-signed-agreements', consistency: 'strong' });

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

function field(value, maxLength) {
  if (typeof value !== 'string' || value.length > maxLength) return '';
  return value.trim();
}

function phone(value) {
  const number = field(value, 40);
  return /^(?=(?:\D*\d){7})[\d+().\s-]+$/.test(number) ? number : '';
}

function validSignature(signature) {
  if (!Array.isArray(signature) || !signature.length || signature.length > 100) return false;
  let count = 0;
  let hasLine = false;
  for (const stroke of signature) {
    if (!Array.isArray(stroke) || !stroke.length) return false;
    count += stroke.length;
    if (count > 2500) return false;
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2) return false;
      const [x, y] = point;
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 1000 || y < 0 || y > 350) return false;
      if (x !== stroke[0][0] || y !== stroke[0][1]) hasLine = true;
    }
  }
  return hasLine;
}

async function submit(body) {
  if (body.version !== terms.version) {
    return json({ error: 'The agreement has changed. Reload this page and review the current agreement.' }, 409);
  }
  const children = field(body.children, 800).split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  const guardian = field(body.guardian, 120);
  const guardianPhone = phone(body.guardianPhone);
  const emergencyContact = field(body.emergencyContact, 120);
  const emergencyPhone = phone(body.emergencyPhone);
  if (!children.length || children.length > 20 || children.some(name => name.length > 120) ||
      !guardian || !guardianPhone || !emergencyContact || !emergencyPhone || body.acknowledged !== true) {
    return json({ error: 'Enter the children’s names, both contacts and valid phone numbers, and check the acknowledgment.' }, 400);
  }
  if (typeof body.submissionId !== 'string' || !uuidPattern.test(body.submissionId) || !validSignature(body.signature)) {
    return json({ error: 'Please draw your electronic signature.' }, 400);
  }
  const signed = { children, guardian, guardianPhone, emergencyContact, emergencyPhone, acknowledged: true, signature: body.signature, terms };
  const key = sha256(JSON.stringify([body.submissionId, signed])).toString('hex');
  const signedAt = new Date().toISOString();
  await store().setJSON(key, { ...signed, signedAt }, {
    onlyIfNew: true,
    metadata: { children, guardian, guardianPhone, signedAt },
  });
  return json({ saved: true }, 201);
}

async function admin(body) {
  const password = process.env.PLAYGROUND_ADMIN_PASSWORD;
  if (!password) return json({ error: 'Leader access is unavailable.' }, 503);
  const supplied = typeof body.password === 'string' ? body.password : '';
  if (!timingSafeEqual(sha256(supplied), sha256(password))) {
    return json({ error: 'Incorrect admin password.' }, 401);
  }
  if (body.action === 'view') {
    if (typeof body.key !== 'string' || !keyPattern.test(body.key)) return json({ error: 'Invalid agreement ID.' }, 400);
    const record = await store().get(body.key, { type: 'json' });
    return record ? json({ record }) : json({ error: 'Agreement not found.' }, 404);
  }
  const agreements = store();
  const { blobs } = await agreements.list();
  const records = [];
  for (let i = 0; i < blobs.length; i += 25) {
    const batch = await Promise.all(blobs.slice(i, i + 25).map(async ({ key }) => {
      const result = await agreements.getMetadata(key);
      return result && { ...result.metadata, key };
    }));
    records.push(...batch.filter(Boolean));
  }
  records.sort((a, b) => b.signedAt.localeCompare(a.signedAt));
  return json({ records });
}

export default async function handler(request) {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'POST' });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return json({ error: 'Invalid request origin.' }, 403);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return json({ error: 'Expected a JSON request.' }, 415);
  }

  let body;
  try {
    if (Number(request.headers.get('content-length')) > maxBody) return json({ error: 'Request is too large.' }, 413);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > maxBody) return json({ error: 'Request is too large.' }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: 'Invalid request.' }, 400);
  }

  try {
    if (body?.action === 'submit') return await submit(body);
    if (body?.action === 'list' || body?.action === 'view') return await admin(body);
    return json({ error: 'Invalid request.' }, 400);
  } catch {
    return json({ error: 'The agreement service is temporarily unavailable. Please try again.' }, 503);
  }
}
