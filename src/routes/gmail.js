import { Router } from 'express';
import { getGoogleAccessToken } from '../lib/googleOAuth.js';

const router = Router();
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1';

export const serviceInfo = {
  key: 'gmail',
  name: 'Gmail (read-only)',
  shortDesc: 'Search and read email',
  description: 'Search and read messages in the connected Gmail mailbox; no sends or mailbox changes',
  authType: 'oauth',
  authMethods: ['oauth'],
  docs: 'https://developers.google.com/workspace/gmail/api/reference/rest',
  examples: [
    'GET /api/gmail/{accountName}/users/me/profile',
    'GET /api/gmail/{accountName}/users/me/messages?q=is%3Aunread&maxResults=10',
    'GET /api/gmail/{accountName}/users/me/messages/{messageId}?format=full'
  ]
};

function readQueryFields(path) {
  if (path === 'users/me/profile') return ['fields'];
  if (path === 'users/me/messages') return ['q', 'labelIds', 'includeSpamTrash', 'maxResults', 'pageToken', 'fields'];
  if (/^users\/me\/messages\/[A-Za-z0-9_-]{1,256}$/.test(path)) return ['format', 'metadataHeaders', 'fields'];
  return null;
}

// Shared by REST and MCP; callers never choose an upstream host, mailbox, method, or auth header.
export async function readService(accountName, path, { query = {}, expectedGrantVersion } = {}) {
  const fields = readQueryFields(path);
  if (!fields) return { status: 404, data: { error: 'Unsupported Gmail read path' } };

  const accessToken = expectedGrantVersion ? await getGoogleAccessToken('gmail', accountName, expectedGrantVersion) : null;
  if (!accessToken) {
    return { status: 401, data: { error: 'Gmail authorization is unavailable. Connect or re-authorize the account in the admin UI.' } };
  }

  const params = new URLSearchParams();
  for (const field of fields) {
    for (const value of [query[field]].flat()) {
      if (typeof value === 'string') params.append(field, value);
    }
  }
  try {
    const response = await fetch(`${GMAIL_API}/${path}${params.size ? `?${params}` : ''}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    });
    return { status: response.status, data: await response.json() };
  } catch {
    return { status: 502, data: { error: 'Gmail API request failed' } };
  }
}

router.get('/:accountName/*', async (req, res) => {
  const grant = req.gmailReadGrant;
  const result = await readService(req.params.accountName, req.params[0], {
    query: req.query, expectedGrantVersion: grant?.accountName === req.params.accountName ? grant.version : undefined
  });
  res.set('Cache-Control', 'no-store').status(result.status).json(result.data);
});

export default router;