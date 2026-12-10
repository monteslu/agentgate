import db, { getAccountGrant, getSetting, setAccountCredentials, updateAccountTokenCache } from './db.js';

export const GOOGLE_CLIENT_SETTING = 'google_oauth_client';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export function getGoogleClient() {
  return getSetting(GOOGLE_CLIENT_SETTING);
}

function sameClient(a, b) {
  return b?.clientId === a.clientId && b?.clientSecret === a.clientSecret;
}

// Check shared client settings and update the grant under the same database lock.
function withCurrentClient(sharedClient, write) {
  if (!sharedClient) return write();
  return db.transaction(() => sameClient(sharedClient, getGoogleClient()) && write()).immediate();
}

export function saveGoogleGrant(service, accountName, credentials, expectedVersion, sharedClient) {
  return withCurrentClient(sharedClient, () => setAccountCredentials(service, accountName, credentials, expectedVersion));
}

export function hasExactScope(granted, expected) {
  if (typeof granted !== 'string') return false;
  const scopes = new Set(granted.trim().split(/\s+/));
  return scopes.size === 1 && scopes.has(expected);
}

export async function requestGoogleTokens(params) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) return null;
  const tokens = await response.json();
  if (!tokens || tokens.error || typeof tokens.access_token !== 'string' || !tokens.access_token ||
      !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) return null;
  return tokens;
}

export function googleTokenExpiry(tokens) {
  return Date.now() + Math.max(0, tokens.expires_in - 60) * 1000;
}

const pendingRefreshes = new Map();

export async function getGoogleAccessToken(service, accountName, expectedGrantVersion) {
  const grant = getAccountGrant(service, accountName);
  if (!grant || (expectedGrantVersion !== undefined && grant.version !== expectedGrantVersion)) return null;
  const creds = grant.credentials;
  const expected = service === 'gmail' ? GMAIL_SCOPE : GOOGLE_CALENDAR_SCOPE;
  const shared = 'sharedClientId' in creds;
  const client = shared ? getGoogleClient() : creds;
  // Existing Calendar grants predate recorded scopes; don't invalidate them on upgrade.
  const scoped = shared || service === 'gmail' || 'scope' in creds;
  if (scoped && !hasExactScope(creds.scope, expected)) return null;
  if ((shared && (!client || client.clientId !== creds.sharedClientId)) || (!shared && service === 'gmail')) return null;
  if (creds.accessToken && Date.now() < creds.expiresAt) return creds.accessToken;
  if (!creds.refreshToken || !client.clientId || !client.clientSecret) return null;

  const key = JSON.stringify([service, accountName, grant.version]);
  const pending = pendingRefreshes.get(key);
  if (pending && sameClient(client, pending.client) && grant.serialized === pending.serialized) return pending.promise;

  const promise = refreshToken(service, accountName, grant, client, shared, scoped ? expected : null);
  pendingRefreshes.set(key, { promise, client, serialized: grant.serialized });
  try {
    return await promise;
  } finally {
    if (pendingRefreshes.get(key)?.promise === promise) pendingRefreshes.delete(key);
  }
}

async function refreshToken(service, accountName, grant, client, shared, expectedScope) {
  const creds = grant.credentials;
  try {
    const tokens = await requestGoogleTokens({ client_id: client.clientId, client_secret: client.clientSecret,
      refresh_token: creds.refreshToken, grant_type: 'refresh_token' });
    if (!tokens || (expectedScope && tokens.scope !== undefined && !hasExactScope(tokens.scope, expectedScope))) return null;

    // A late refresh must not resurrect or overwrite a removed or re-authorized account.
    const updated = {
      ...creds, accessToken: tokens.access_token, expiresAt: googleTokenExpiry(tokens),
      refreshToken: typeof tokens.refresh_token === 'string' && tokens.refresh_token ? tokens.refresh_token : creds.refreshToken
    };
    return withCurrentClient(shared ? client : null, () => {
      if (updateAccountTokenCache(service, accountName, grant, updated)) return tokens.access_token;

      // Another process may have refreshed the same grant. Never return our losing token.
      // For shared grants, the client setting and winner are checked under the same lock.
      const winner = getAccountGrant(service, accountName);
      if (!winner || winner.version !== grant.version) return null;
      const cached = winner.credentials;
      if (shared ? cached.sharedClientId !== client.clientId : ('sharedClientId' in cached || !sameClient(client, cached))) return null;
      if (expectedScope ? !hasExactScope(cached.scope, expectedScope) : 'scope' in cached) return null;
      return typeof cached.accessToken === 'string' && cached.accessToken &&
        Number.isFinite(cached.expiresAt) && Date.now() < cached.expiresAt ? cached.accessToken : null;
    }) || null;
  } catch {
    return null;
  }
}
