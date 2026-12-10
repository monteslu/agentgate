import { randomBytes } from 'node:crypto';
import { getAccountGrant, setSetting, deleteAccount } from '../../lib/db.js';
import { getGoogleClient, GOOGLE_CLIENT_SETTING, hasExactScope, requestGoogleTokens, googleTokenExpiry, saveGoogleGrant } from '../../lib/googleOAuth.js';
import { renderPage } from '../../lib/render.js';
import { renderErrorPage } from './shared.js';

const CALLBACK_PATH = '/ui/google/callback';
const STATE_LIFETIME = 10 * 60 * 1000;
const MAX_PENDING = 256;

// OAuth callbacks use only the administrator's configured origin, never request headers.
export function googleCallbackUrl(baseUrl) {
  const url = new URL(baseUrl);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('BASE_URL must be an HTTPS origin or a localhost HTTP origin.');
  }
  return new URL(CALLBACK_PATH, url);
}

function oauthError(res, status, message) {
  return res.status(status).send(renderErrorPage('Google OAuth', message));
}

function validClient({ clientId, clientSecret }) {
  return [clientId, clientSecret].every(value => typeof value === 'string' && /^\S{1,512}$/.test(value));
}

function loadCallback(baseUrl, res) {
  try {
    return googleCallbackUrl(baseUrl);
  } catch {
    oauthError(res, 400, 'Set BASE_URL to your HTTPS origin (or a localhost HTTP origin) and restart AgentGate.');
    return null;
  }
}

function checkPostOrigin(req, res, redirectUri) {
  if (!redirectUri) return false;
  // Browser form submissions include Origin. Allow non-browser clients without it.
  const origin = req.get('Origin');
  if (origin && origin !== redirectUri.origin) {
    oauthError(res, 403, `Open the admin UI at ${redirectUri.origin} to configure Google OAuth.`);
    return false;
  }
  return true;
}

export function registerGoogleOAuth(router, baseUrl, services) {
  // Process-local and bounded; a restart invalidates unfinished consent, not grants.
  const pending = new Map();

  router.get('/google/client', (_req, res) => {
    const redirectUri = loadCallback(baseUrl, res);
    if (!redirectUri) return;
    const client = getGoogleClient();
    res.set('Cache-Control', 'no-store');
    return renderPage(res, 'pages/google-client', {
      title: 'Google OAuth client', redirectUri: redirectUri.href, clientId: client?.clientId || ''
    });
  });

  router.post('/google/client', (req, res) => {
    if (!checkPostOrigin(req, res, loadCallback(baseUrl, res))) return;
    const { clientId, clientSecret } = req.body;
    if (!validClient({ clientId, clientSecret })) return oauthError(res, 400, 'Enter a Google OAuth client ID and secret.');
    setSetting(GOOGLE_CLIENT_SETTING, { clientId, clientSecret });
    return res.redirect(303, '/ui/google/client');
  });

  function start(service, retry) {
    return (req, res) => {
      const { accountName } = req.body;
      if (typeof accountName !== 'string' || (retry ? !accountName : !/^[A-Za-z0-9_-]{1,100}$/.test(accountName))) {
        return oauthError(res, 400, 'Enter an account name using letters, numbers, hyphens or underscores.');
      }
      const redirectUri = loadCallback(baseUrl, res);
      if (!checkPostOrigin(req, res, redirectUri)) return;
      const grant = getAccountGrant(service.name, accountName);
      const previous = grant?.credentials;
      if (retry ? !previous : previous) {
        return oauthError(res, retry ? 404 : 409, retry ? 'Account not found.' : 'This account already exists. Re-authorize it from its Details page.');
      }
      // Legacy Calendar accounts retain their own registration. New accounts use the shared one.
      const legacy = Boolean(retry && previous.clientId && previous.clientSecret);
      const client = legacy ? { clientId: previous.clientId, clientSecret: previous.clientSecret } : getGoogleClient();
      if (!client || !validClient(client)) return oauthError(res, 400, 'Configure the shared Google OAuth client before connecting an account.');

      const now = Date.now();
      for (const [key, value] of pending) {
        if (value.expiresAt <= now) pending.delete(key);
      }
      if (pending.size >= MAX_PENDING) return oauthError(res, 429, 'Too many pending Google connections. Try again in a few minutes.');
      const state = randomBytes(32).toString('hex');
      const browser = randomBytes(32).toString('hex');
      const cookieName = `agentgate_google_${state}`;
      const cookieOptions = { signed: true, httpOnly: true, secure: redirectUri.protocol === 'https:', sameSite: 'lax', path: CALLBACK_PATH };
      pending.set(state, { service, accountName, client, legacy, version: grant?.version ?? null, browser, cookieName, cookieOptions,
        redirectUri: redirectUri.href, expiresAt: now + STATE_LIFETIME });

      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.search = new URLSearchParams({ client_id: client.clientId, redirect_uri: redirectUri.href,
        response_type: 'code', scope: service.scope, state, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false' });
      res.set('Cache-Control', 'no-store');
      res.cookie(cookieName, browser, { ...cookieOptions, maxAge: STATE_LIFETIME });
      return res.redirect(authUrl.href);
    };
  }

  for (const service of services) {
    router.post(`/${service.prefix}/setup`, start(service, false));
    router.post(`/${service.prefix}/retry`, start(service, true));
    router.post(`/${service.prefix}/delete`, (req, res) => {
      if (!checkPostOrigin(req, res, loadCallback(baseUrl, res))) return;
      if (typeof req.body.accountName !== 'string' || !req.body.accountName) return res.sendStatus(400);
      deleteAccount(service.name, req.body.accountName);
      return res.redirect(303, '/ui');
    });
  }

  router.get('/google/callback', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const { code, error, state } = req.query;
    const attempt = typeof state === 'string' ? pending.get(state) : null;
    if (!attempt || req.signedCookies[attempt.cookieName] !== attempt.browser) {
      return oauthError(res, 400, 'Invalid Google connection. Start again from the admin UI.');
    }
    pending.delete(state); // Consume before any network call, even for denial or a failed exchange.
    res.clearCookie(attempt.cookieName, attempt.cookieOptions);
    if (Date.now() >= attempt.expiresAt) return oauthError(res, 400, 'This Google connection has expired. Start again from the admin UI.');
    if (error || typeof code !== 'string' || !code) return oauthError(res, 400, 'Google authorization did not complete.');

    const { client, service, accountName, redirectUri, legacy, version } = attempt;
    const shared = legacy ? client : getGoogleClient();
    const changed = () => oauthError(res, 409, 'The client or account changed during authorization. Start again from the admin UI.');
    if (shared?.clientId !== client.clientId || shared.clientSecret !== client.clientSecret ||
        (getAccountGrant(service.name, accountName)?.version ?? null) !== version) return changed();

    try {
      const tokens = await requestGoogleTokens({ client_id: client.clientId, client_secret: client.clientSecret,
        code, grant_type: 'authorization_code', redirect_uri: redirectUri });
      if (!tokens || !hasExactScope(tokens.scope, service.scope) ||
          typeof tokens.refresh_token !== 'string' || !tokens.refresh_token) {
        return oauthError(res, 400, 'Google did not return an offline grant with exactly the requested read-only permission. Try authorizing again.');
      }
      const saved = saveGoogleGrant(service.name, accountName, {
        ...(legacy ? client : { sharedClientId: client.clientId }),
        accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
        expiresAt: googleTokenExpiry(tokens), scope: service.scope, authStatus: 'success'
      }, version, legacy ? null : client);
      if (!saved) return changed();
      return res.redirect(303, '/ui');
    } catch {
      return oauthError(res, 502, 'Could not complete the Google token exchange. Try authorizing again.');
    }
  });
}
