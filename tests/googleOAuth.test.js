import { jest } from '@jest/globals';
import Database from 'better-sqlite3';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const CALLBACK = '/ui/google/callback';
const ORIGIN = 'https://gateway.example.test';
const dataDir = mkdtempSync(join(tmpdir(), 'agentgate-google-'));
const SHARED = { clientId: 'test-client', clientSecret: 'test-client-secret' };
const LEGACY_CALENDAR = { clientId: 'legacy-id', clientSecret: 'legacy-secret', refreshToken: 'legacy-refresh' };
const fetchMock = jest.fn(() => { throw new Error('Unexpected upstream call'); });
let db, app, adminCookie;

beforeAll(async () => {
  process.env.AGENTGATE_DATA_DIR = dataDir;
  process.env.BASE_URL = ORIGIN;
  const oldDb = new Database(join(dataDir, 'data.db'));
  oldDb.exec(`CREATE TABLE service_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, service TEXT NOT NULL, name TEXT NOT NULL,
    credentials TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(service, name)
  )`);
  oldDb.prepare('INSERT INTO service_accounts (service, name, credentials) VALUES (?, ?, ?)')
    .run('google_calendar', 'legacy account', JSON.stringify(LEGACY_CALENDAR));
  oldDb.close();
  db = await import('../src/lib/db.js');
  const { default: ui } = await import('../src/routes/ui/index.js');
  app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser(db.getCookieSecret()));
  app.set('view engine', 'ejs');
  app.set('views', fileURLToPath(new URL('../views', import.meta.url)));
  app.use('/ui', ui);
  const login = await request(app).post('/ui/setup-password').type('form')
    .send({ password: 'test-only-password', confirmPassword: 'test-only-password' }).expect(302);
  adminCookie = login.headers['set-cookie'][0].split(';')[0];
});

beforeEach(() => {
  globalThis.fetch = fetchMock;
  fetchMock.mockClear();
  db.setSetting('google_oauth_client', SHARED);
});

const originalFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = originalFetch;
  delete process.env.AGENTGATE_DATA_DIR;
  delete process.env.BASE_URL;
  db?.default.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function post(path, body) {
  return request(app).post(path).set('Cookie', adminCookie).type('form').send(body);
}

function start(path, accountName) {
  return post(`/ui/${path}`, { accountName }).set('X-Forwarded-Host', 'untrusted.example.test');
}

function flow(res) {
  const url = new URL(res.headers.location);
  const cookie = res.headers['set-cookie'][0];
  expect(cookie).toMatch(/; HttpOnly; Secure; SameSite=Lax/i);
  return { url, state: url.searchParams.get('state'), cookie: cookie.split(';')[0] };
}

function callback(state, cookie, params = { code: 'dummy-code' }) {
  return request(app).get(CALLBACK).query({ state, ...params })
    .set('Cookie', [adminCookie, cookie].filter(Boolean));
}

function tokens(scope, extra = {}) {
  return Response.json({ access_token: 'fake-access', refresh_token: 'fake-refresh', expires_in: 3600, scope, ...extra });
}

it('configures one admin-owned client and authorizes Calendar on the fixed callback', async () => {
  db.deleteSetting('google_oauth_client');
  await request(app).post('/ui/google/client').expect(302).expect('Location', '/ui/login');
  await post('/ui/google/client', SHARED).expect(303);
  const page = await request(app).get('/ui/google/client').set('Cookie', adminCookie).expect(200);
  expect(page.text).toContain(`${ORIGIN}${CALLBACK}`);
  expect(page.text).not.toContain('test-client-secret');
  const { url, state, cookie } = flow(await start('google/setup', 'calendar-demo').expect(302));
  expect(url.origin).toBe('https://accounts.google.com');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: 'test-client', redirect_uri: `${ORIGIN}${CALLBACK}`, scope: CALENDAR_SCOPE,
    include_granted_scopes: 'false', access_type: 'offline', prompt: 'consent'
  });
  expect(db.getAccountCredentials('google_calendar', 'calendar-demo')).toBeNull();
  fetchMock.mockResolvedValueOnce(tokens(CALENDAR_SCOPE));
  await callback(state, cookie).set('X-Forwarded-Host', 'other.example.test').expect(303);
  expect(fetchMock).toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.objectContaining({
    body: expect.any(URLSearchParams)
  }));
  expect(Object.fromEntries(fetchMock.mock.calls[0][1].body)).toMatchObject({
    client_id: 'test-client', client_secret: 'test-client-secret', redirect_uri: `${ORIGIN}${CALLBACK}`
  });
  const grant = db.getAccountCredentials('google_calendar', 'calendar-demo');
  expect(grant).toMatchObject({ refreshToken: 'fake-refresh', scope: CALENDAR_SCOPE });
  expect(grant).not.toHaveProperty('clientSecret');
});

it('uses the same registration for a separate Gmail read-only connection', async () => {
  const page = await request(app).get('/ui/services/add/gmail').set('Cookie', adminCookie).expect(200);
  expect(page.text).toContain('/ui/google/client');
  const calendar = flow(await start('google/setup', 'same-name').expect(302));
  const gmail = flow(await start('gmail/setup', 'same-name').expect(302));
  expect(gmail.state).not.toBe(calendar.state);
  expect(Object.fromEntries(gmail.url.searchParams)).toMatchObject({
    client_id: 'test-client', redirect_uri: `${ORIGIN}${CALLBACK}`, scope: GMAIL_SCOPE,
    include_granted_scopes: 'false'
  });
  fetchMock.mockResolvedValueOnce(tokens(GMAIL_SCOPE, { refresh_token: 'mail-refresh' }));
  await callback(gmail.state, gmail.cookie).expect(303);
  expect(db.getAccountCredentials('gmail', 'same-name')).toMatchObject({ refreshToken: 'mail-refresh', scope: GMAIL_SCOPE });
  expect(db.getAccountCredentials('google_calendar', 'same-name')).toBeNull();
  fetchMock.mockResolvedValueOnce(tokens(CALENDAR_SCOPE, { refresh_token: 'cal-refresh' }));
  await callback(calendar.state, calendar.cookie).expect(303);
  expect(db.getAccountCredentials('google_calendar', 'same-name')).toMatchObject({ refreshToken: 'cal-refresh', scope: CALENDAR_SCOPE });
});

it('refreshes shared Calendar grants with the central client in the API and queue token reader', async () => {
  const { readService } = await import('../src/routes/calendar.js');
  const { getAccessToken } = await import('../src/lib/queueExecutor.js');
  const grant = { sharedClientId: SHARED.clientId, refreshToken: 'cal-refresh', scope: CALENDAR_SCOPE };
  db.setAccountCredentials('google_calendar', 'shared-refresh', grant);
  fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'cal-access', expires_in: 3600 }));
  fetchMock.mockResolvedValueOnce(Response.json({ items: [] }));
  expect(await readService('shared-refresh', 'calendars/primary/events')).toEqual({ status: 200, data: { items: [] } });
  expect(Object.fromEntries(fetchMock.mock.calls[0][1].body)).toMatchObject({
    client_id: 'test-client', client_secret: 'test-client-secret', refresh_token: 'cal-refresh', grant_type: 'refresh_token'
  });
  db.setAccountCredentials('google_calendar', 'shared-refresh', grant);
  fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'next-access', expires_in: 3600, scope: CALENDAR_SCOPE }));
  expect(await getAccessToken('google_calendar', 'shared-refresh')).toBe('next-access');
});

it('publishes and serves access-controlled Gmail reads without exposing a write path', async () => {
  const { listAccessibleServices } = await import('../src/services/serviceService.js');
  const { submitWriteRequest } = await import('../src/services/queueService.js');
  const { SERVICE_READERS, SERVICE_CATEGORIES, getServiceCategory } = await import('../src/lib/serviceRegistry.js');
  const agent = await db.createApiKey('mail-reader');
  db.setAccountCredentials('gmail', 'mailbox', { sharedClientId: SHARED.clientId, refreshToken: 'mail-refresh', scope: GMAIL_SCOPE });
  expect(db.getServiceAccess('gmail', 'mailbox').access_mode).toBe('allowlist');
  expect(listAccessibleServices(agent.name, { includeDocs: true }).some(svc => svc.service === 'gmail')).toBe(false);
  expect(SERVICE_CATEGORIES[getServiceCategory('gmail')].hasWrite).toBe(false);
  expect(typeof SERVICE_READERS.gmail).toBe('function');

  const { default: gmail } = await import('../src/routes/gmail.js');
  const { apiKeyAuth, readOnlyEnforce, serviceAccessCheck } = await import('../src/lib/middleware.js');
  app.use('/api/gmail', apiKeyAuth, serviceAccessCheck('gmail'), readOnlyEnforce, gmail);
  const mail = (method, path) => request(app)[method](`/api/gmail/${path}`).set('Authorization', `Bearer ${agent.key}`);

  await request(app).get('/api/gmail/mailbox/users/me/profile').expect(401);
  await mail('get', '%6Dailbox/users/me/profile').expect(403);
  db.setServiceAgentAccess('gmail', 'mailbox', agent.name, true);
  expect(listAccessibleServices(agent.name, { includeDocs: true })).toEqual(expect.arrayContaining([
    expect.objectContaining({ service: 'gmail', base_path: '/api/gmail/mailbox', access_mode: 'allowlist', examples: expect.any(Array) })
  ]));
  await mail('post', 'mailbox/users/me/messages/send').expect(405);
  await mail('get', 'mailbox/users/me/messages/send/other').expect(404);
  await expect(submitWriteRequest(agent.name, 'gmail', 'mailbox', [{ method: 'POST', path: '/users/me/messages/send' }], 'no')).rejects.toThrow('Invalid service');
  expect(fetchMock).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(Response.json({ access_token: 'mail-access', expires_in: 3600, scope: GMAIL_SCOPE }));
  fetchMock.mockResolvedValueOnce(Response.json({ messages: [{ id: '123' }], nextPageToken: 'next-page' }));
  const list = await mail('get', 'mailbox/users/me/messages?q=is%3Aunread&labelIds=INBOX&labelIds=UNREAD&access_token=caller-token').expect(200);
  expect(list.headers['cache-control']).toBe('no-store');
  expect(list.body).toMatchObject({ messages: [{ id: '123' }], nextPageToken: 'next-page' });
  expect(fetchMock).toHaveBeenLastCalledWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is%3Aunread&labelIds=INBOX&labelIds=UNREAD', expect.objectContaining({
    method: 'GET', headers: expect.objectContaining({ Authorization: 'Bearer mail-access' }), redirect: 'error'
  }));
  fetchMock.mockResolvedValueOnce(Response.json({ id: '123', snippet: 'fake content' }));
  const expectedGrantVersion = db.getAccountGrant('gmail', 'mailbox').version;
  expect(await SERVICE_READERS.gmail('mailbox', 'users/me/messages/123', { expectedGrantVersion, query: { format: 'metadata' } })).toEqual({ status: 200, data: { id: '123', snippet: 'fake content' } });
  expect(fetchMock).toHaveBeenLastCalledWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/123?format=metadata', expect.anything());
});

it('carries the authorized Gmail account and grant version out of REST access middleware', async () => {
  const { serviceAccessCheck } = await import('../src/lib/middleware.js');
  const accountName = 'mail snapshot';
  const agentName = 'mail-reader';
  db.setAccountCredentials('gmail', accountName, { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE });
  db.setServiceAgentAccess('gmail', accountName, agentName, true);

  const req = { path: '/mail%20snapshot/users/me/profile', apiKeyInfo: { name: agentName } };
  const next = jest.fn();
  serviceAccessCheck('gmail')(req, {}, next);
  expect(next).toHaveBeenCalledTimes(1);
  expect(req.gmailReadGrant).toEqual({ accountName, version: db.getAccountGrant('gmail', accountName).version });
});

it.each([undefined, 'not-the-authorized-version'])('requires the authorized version for Gmail reads (%s)', async (expectedGrantVersion) => {
  const { readService } = await import('../src/routes/gmail.js');
  db.setAccountCredentials('gmail', 'mail-version', { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE,
    refreshToken: 'unused-refresh' });

  expect((await readService('mail-version', 'users/me/profile', { expectedGrantVersion })).status).toBe(401);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects shared client changes and consent starts posted from a different browser origin', async () => {
  const untrusted = 'https://neighbor.example.test';
  await post('/ui/google/client', { clientId: 'other', clientSecret: 'unused' }).set('Origin', untrusted).expect(403);
  expect(db.getSetting('google_oauth_client')).toEqual(SHARED);
  await start('gmail/setup', 'foreign-origin').set('Origin', untrusted).expect(403);
  await start('gmail/setup', 'correct-origin').set('Origin', ORIGIN).expect(302);
});

it('rejects forged, cross-browser, expired and replayed OAuth callbacks', async () => {
  const first = flow(await start('gmail/setup', 'state-test').expect(302));
  const second = flow(await start('gmail/setup', 'second-state-test').expect(302));
  expect(first.state).toMatch(/^[a-f0-9]{64}$/);
  await callback('agentgate_google_state-test', first.cookie).expect(400);
  await callback(first.state, second.cookie).expect(400);
  await callback(first.state, null).expect(400);
  await request(app).get(CALLBACK).query({ state: first.state, code: 'fake' }).set('Cookie', first.cookie).expect(302).expect('Location', '/ui/login');
  expect(fetchMock).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(tokens(GMAIL_SCOPE));
  await callback(first.state, first.cookie).expect(303);
  await callback(first.state, first.cookie).expect(400);
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
  try {
    await callback(second.state, second.cookie).expect(400);
  } finally {
    clock.mockRestore();
  }
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(db.getAccountCredentials('gmail', 'second-state-test')).toBeNull();
});

it.each([
  [undefined, 'fake-refresh'],
  [CALENDAR_SCOPE, 'fake-refresh'],
  [`${GMAIL_SCOPE} ${CALENDAR_SCOPE}`, 'fake-refresh'],
  [GMAIL_SCOPE, undefined]
])('rejects unexpected authorization scope or absent offline token (%s / %s)', async (scope, refresh_token) => {
  const attempt = flow(await start('gmail/setup', 'invalid-grant').expect(302));
  fetchMock.mockResolvedValueOnce(tokens(scope, { refresh_token }));
  await callback(attempt.state, attempt.cookie).expect(400);
  await callback(attempt.state, attempt.cookie).expect(400);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(db.getAccountCredentials('gmail', 'invalid-grant')).toBeNull();
});

it('keeps pre-migration Calendar credentials usable after denied re-authorization', async () => {
  const { readService } = await import('../src/routes/calendar.js');
  const denied = flow(await start('google/retry', 'legacy account').expect(302));
  expect(denied.url.searchParams.get('client_id')).toBe('legacy-id');
  await callback(denied.state, denied.cookie, { error: 'access_denied' }).expect(400);
  await callback(denied.state, denied.cookie).expect(400);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(db.getAccountCredentials('google_calendar', 'legacy account')).toEqual(LEGACY_CALENDAR);
  fetchMock.mockResolvedValueOnce(globalThis.Response.json({ access_token: 'legacy-access', expires_in: 3600 }));
  fetchMock.mockResolvedValueOnce(globalThis.Response.json({ items: [] }));
  expect((await readService('legacy account', 'calendars/primary/events')).status).toBe(200);
  expect(Object.fromEntries(fetchMock.mock.calls[0][1].body)).toMatchObject({ client_id: 'legacy-id', client_secret: 'legacy-secret' });
});

it('does not persist an over-scoped Gmail refresh or reuse a grant under a different client ID', async () => {
  const { readService } = await import('../src/routes/gmail.js');
  const grant = { sharedClientId: SHARED.clientId, refreshToken: 'mail-refresh', scope: GMAIL_SCOPE };
  db.setAccountCredentials('gmail', 'mail-scope', grant);
  fetchMock.mockResolvedValueOnce(tokens(`${GMAIL_SCOPE} ${CALENDAR_SCOPE}`));
  const read = () => readService('mail-scope', 'users/me/profile', { expectedGrantVersion: db.getAccountGrant('gmail', 'mail-scope').version });
  expect((await read()).status).toBe(401);
  expect(db.getAccountCredentials('gmail', 'mail-scope')).toEqual(grant);
  db.setAccountCredentials('gmail', 'mail-scope', { ...grant, accessToken: 'cached', expiresAt: Date.now() + 3600_000 });
  db.setSetting('google_oauth_client', { clientId: 'different-client', clientSecret: 'test-next-secret' });
  expect((await read()).status).toBe(401);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('rejects a callback started under a replaced shared client before exchanging the code', async () => {
  const attempt = flow(await start('gmail/setup', 'replaced-client').expect(302));
  db.setSetting('google_oauth_client', { ...SHARED, clientSecret: 'replacement-secret' });
  await callback(attempt.state, attempt.cookie).expect(409);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(db.getAccountCredentials('gmail', 'replaced-client')).toBeNull();
});

it('does not resurrect a grant removed while re-authorization is exchanging its code', async () => {
  db.setAccountCredentials('gmail', 'removed-grant', { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'old-grant' });
  const attempt = flow(await start('gmail/retry', 'removed-grant').expect(302));
  fetchMock.mockImplementationOnce(async () => {
    await post('/ui/gmail/delete', { accountName: 'removed-grant' }).expect(303);
    return tokens(GMAIL_SCOPE);
  });
  await callback(attempt.state, attempt.cookie).expect(409);
  expect(db.getAccountCredentials('gmail', 'removed-grant')).toBeNull();
});

it('shares one Google expiry refresh between concurrent readers', async () => {
  const name = 'concurrent-calendar';
  const { getGoogleAccessToken } = await import('../src/lib/googleOAuth.js');
  const { getAccessToken } = await import('../src/lib/queueExecutor.js');
  db.setAccountCredentials('google_calendar', name, { sharedClientId: SHARED.clientId, scope: CALENDAR_SCOPE, refreshToken: 'old-refresh' });
  let finishRefresh;
  fetchMock.mockReturnValueOnce(new Promise(resolve => { finishRefresh = resolve; }));

  const readers = Promise.all([getGoogleAccessToken('google_calendar', name), getAccessToken('calendar', name)]);
  finishRefresh(tokens(CALENDAR_SCOPE, { refresh_token: 'rotated-refresh' }));
  expect(await readers).toEqual(['fake-access', 'fake-access']);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(db.getAccountCredentials('google_calendar', name).refreshToken).toBe('rotated-refresh');
});

it.each([
  ['matching', {}, 'winning-access'],
  ['expired', { expiresAt: 0 }, null],
  ['wrong scope', { scope: CALENDAR_SCOPE }, null],
  ['wrong grant client', { sharedClientId: 'different-client' }, null],
  ['changed client settings', {}, null],
  ['different grant version', {}, null]
])('accepts only a matching unexpired cache winner (%s)', async (scenario, overrides, expected) => {
  const name = 'cache-winner';
  const { getGoogleAccessToken } = await import('../src/lib/googleOAuth.js');
  const credentials = { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'initial-refresh' };
  db.setAccountCredentials('gmail', name, credentials);
  const version = db.getAccountGrant('gmail', name).version;
  let finishRefresh;
  fetchMock.mockReturnValueOnce(new Promise(resolve => { finishRefresh = resolve; }));
  const reader = getGoogleAccessToken('gmail', name, version);

  const winner = { ...credentials, expiresAt: Date.now() + 3600_000, accessToken: 'winning-access',
    refreshToken: 'winning-refresh', ...overrides };
  const otherConnection = new Database(join(dataDir, 'data.db'));
  try {
    otherConnection.prepare('UPDATE service_accounts SET credentials = ?, grant_version = ? WHERE service = ? AND name = ?')
      .run(JSON.stringify(winner), scenario === 'different grant version' ? 'different-version' : version, 'gmail', name);
  } finally {
    otherConnection.close();
  }
  if (scenario === 'changed client settings') db.setSetting('google_oauth_client', { ...SHARED, clientSecret: 'new-test-secret' });
  finishRefresh(tokens(GMAIL_SCOPE, { access_token: 'losing-access' }));

  expect(await reader).toBe(expected);
  expect(db.getAccountGrant('gmail', name).credentials).toEqual(winner);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('does not let a late refresh overwrite an identically configured replacement grant', async () => {
  const name = 'replaced-during-refresh';
  const { getGoogleAccessToken } = await import('../src/lib/googleOAuth.js');
  const grant = { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'initial-refresh' };
  db.setAccountCredentials('gmail', name, grant);
  let finishRefresh;
  fetchMock.mockReturnValueOnce(new Promise(resolve => { finishRefresh = resolve; }));

  const oldRefresh = getGoogleAccessToken('gmail', name);
  db.setAccountCredentials('gmail', name, grant);
  let finishReplacementRefresh;
  fetchMock.mockReturnValueOnce(new Promise(resolve => { finishReplacementRefresh = resolve; }));
  const newRefresh = getGoogleAccessToken('gmail', name);
  finishRefresh(tokens(GMAIL_SCOPE, { access_token: 'outdated-access' }));

  const oldToken = await oldRefresh;
  finishReplacementRefresh(tokens(GMAIL_SCOPE, { access_token: 'replacement-access' }));
  expect(oldToken).toBeNull();
  expect(await newRefresh).toBe('replacement-access');
  expect(db.getAccountCredentials('gmail', name).accessToken).toBe('replacement-access');
});

it('allows re-authorization through a concurrent refresh that rotates the prior refresh token', async () => {
  const name = 'refresh-during-authorization';
  const { getGoogleAccessToken } = await import('../src/lib/googleOAuth.js');
  db.setAccountCredentials('gmail', name, { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'prior-refresh' });
  const attempt = flow(await start('gmail/retry', name).expect(302));
  fetchMock.mockImplementationOnce(async () => {
    expect(await getGoogleAccessToken('gmail', name)).toBe('old-grant-access');
    expect(db.getAccountCredentials('gmail', name).refreshToken).toBe('rotated-refresh');
    return tokens(GMAIL_SCOPE, { refresh_token: 'fresh-approval' });
  }).mockResolvedValueOnce(tokens(GMAIL_SCOPE, { access_token: 'old-grant-access', refresh_token: 'rotated-refresh' }));

  await callback(attempt.state, attempt.cookie).expect(303);
  expect(db.getAccountCredentials('gmail', name).refreshToken).toBe('fresh-approval');
});

it('rejects re-authorization after an identically configured grant was replaced', async () => {
  const name = 'replaced-during-authorization';
  const grant = { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'initial-refresh' };
  db.setAccountCredentials('gmail', name, grant);
  const attempt = flow(await start('gmail/retry', name).expect(302));
  fetchMock.mockImplementationOnce(async () => {
    db.setAccountCredentials('gmail', name, grant);
    return tokens(GMAIL_SCOPE);
  });

  await callback(attempt.state, attempt.cookie).expect(409);
  expect(db.getAccountCredentials('gmail', name)).toEqual(grant);
});

it('applies Calendar account access rules under both its API name and stored service name', () => {
  db.setServiceAccessMode('google_calendar', 'private-calendar', 'allowlist');
  expect(db.checkServiceAccess('calendar', 'private-calendar', 'blocked-agent').allowed).toBe(false);
  db.setServiceAgentAccess('google_calendar', 'private-calendar', 'allowed-agent', true);
  expect(db.checkServiceAccess('calendar', 'private-calendar', 'allowed-agent').allowed).toBe(true);
  db.setServiceAgentAccess('calendar', 'private-calendar', 'allowed-agent', false);
  expect(db.checkServiceAccess('google_calendar', 'private-calendar', 'allowed-agent').allowed).toBe(false);
});

it.each(['name', 'id'])('removes Gmail access rules on deletion by %s', (method) => {
  const name = `delete-by-${method}`;
  const grant = { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'mail-refresh' };
  db.setAccountCredentials('gmail', name, grant);
  db.setServiceAccessMode('gmail', name, 'all');
  db.setServiceAgentAccess('gmail', name, 'mail-reader', true, true);

  if (method === 'name') db.deleteAccount('gmail', name);
  else db.deleteAccountById(db.listAccounts('gmail').find(account => account.name === name).id);

  expect(db.getServiceAccess('gmail', name)).toMatchObject({ access_mode: 'allowlist', agents: [] });
  db.setAccountCredentials('gmail', name, grant);
  expect(db.checkServiceAccess('gmail', name, 'mail-reader').allowed).toBe(false);
});

it('preserves Gmail restrictions on refresh but requires fresh approvals on successful re-authorization', async () => {
  const name = 'mailbox-reauthorization';
  const { getGoogleAccessToken } = await import('../src/lib/googleOAuth.js');
  db.setAccountCredentials('gmail', name, { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, refreshToken: 'old-refresh' });
  db.setServiceAccessMode('gmail', name, 'all');
  db.setServiceAgentAccess('gmail', name, 'mail-reader', true, true);
  db.setServiceAgentAccess('gmail', name, 'blocked-reader', false);
  const access = db.getServiceAccess('gmail', name);

  fetchMock.mockResolvedValueOnce(tokens(GMAIL_SCOPE));
  expect(await getGoogleAccessToken('gmail', name)).toBe('fake-access');
  expect(db.getServiceAccess('gmail', name)).toEqual(access);

  const denied = flow(await start('gmail/retry', name).expect(302));
  await callback(denied.state, denied.cookie, { error: 'access_denied' }).expect(400);
  expect(db.getServiceAccess('gmail', name)).toEqual(access);

  const next = flow(await start('gmail/retry', name).expect(302));
  fetchMock.mockResolvedValueOnce(tokens(GMAIL_SCOPE, { refresh_token: 'fresh-grant' }));
  await callback(next.state, next.cookie).expect(303);
  expect(db.getAccountCredentials('gmail', name).refreshToken).toBe('fresh-grant');
  expect(db.getServiceAccess('gmail', name)).toMatchObject({ access_mode: 'allowlist', agents: [] });
});

it.each(['access', 'detail'])('requires same-origin evidence for all %s ACL mutations', async (page) => {
  const name = `admin-${page}`;
  db.setAccountCredentials('gmail', name, { sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE });
  const id = db.listAccounts('gmail').find(account => account.name === name).id;
  const path = page === 'access' ? `/ui/access/gmail/${name}` : `/ui/services/${id}/access`;
  const initial = db.getServiceAccess('gmail', name);
  const mutations = [
    ['/mode', { mode: 'all' }],
    ['/agent/reader', { allowed: 'true' }],
    ['/agent/reader/bypass', { enabled: 'true' }]
  ];

  for (const [suffix, body] of mutations) {
    await post(path + suffix, body).expect(403);
    await post(path + suffix, body).set('Origin', 'null').expect(403);
    await post(path + suffix, body).set('Origin', 'https://neighbor.example.test').expect(403);
  }
  expect(db.getServiceAccess('gmail', name)).toEqual(initial);

  for (const [suffix, body] of mutations) {
    await request(app).post(path + suffix).set('Cookie', adminCookie).set('Origin', ORIGIN)
      .set('Accept', 'application/json').send(body).expect(200);
  }
  expect(db.getServiceAccess('gmail', name)).toMatchObject({
    access_mode: 'all', agents: [{ name: 'reader', allowed: true, bypass_auth: true }]
  });
  db.deleteAccount('gmail', name);
});

it('exposes the Gmail MCP read tool only to allowed agents', async () => {
  const { createMCPPostHandler, createMCPDeleteHandler } = await import('../src/routes/mcp.js');
  const { apiKeyAuth } = await import('../src/lib/middleware.js');
  app.post('/mcp', express.json(), apiKeyAuth, createMCPPostHandler());
  app.delete('/mcp', apiKeyAuth, createMCPDeleteHandler());
  db.setAccountCredentials('gmail', 'mcp-mailbox', {
    sharedClientId: SHARED.clientId, scope: GMAIL_SCOPE, accessToken: 'mcp-access', expiresAt: Date.now() + 3600_000
  });
  const reader = await db.createApiKey('mcp-reader');
  const id = db.listAccounts('gmail').find(account => account.name === 'mcp-mailbox').id;
  const detail = await request(app).get(`/ui/services/${id}`).set('Cookie', adminCookie).expect(200);
  expect(detail.text).toContain('/ui/gmail/retry');
  expect(detail.text).not.toContain('mcp-access');
  await post(`/ui/services/${id}/access/agent/${reader.name}`, { allowed: 'true' }).set('Origin', ORIGIN).expect(302);

  async function connect(agent) {
    const init = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test-client', version: '1.0.0' } };
    const rpc = (method, params, session, id) => {
      const req = request(app).post('/mcp').set('Authorization', `Bearer ${agent.key}`)
        .set('Accept', 'application/json, text/event-stream');
      if (session) req.set('mcp-session-id', session);
      return req.send({ jsonrpc: '2.0', id, method, params });
    };
    const initialized = await rpc('initialize', init, null, 1).expect(200);
    const session = initialized.headers['mcp-session-id'];
    expect(session).toBeTruthy();
    await rpc('notifications/initialized', {}, session).expect(202);
    return {
      async call(method, params = {}) {
        const res = await rpc(method, params, session, 2).expect(200);
        return res.headers['content-type'].includes('text/event-stream')
          ? JSON.parse(res.text.split('\n').find(line => line.startsWith('data: ')).slice(6)).result : res.body.result;
      },
      close() { return request(app).delete('/mcp').set('Authorization', `Bearer ${agent.key}`).set('mcp-session-id', session).expect(200); }
    };
  }

  const denied = await connect(await db.createApiKey('mcp-no-mail'));
  const allowed = await connect(reader);
  try {
    expect((await denied.call('tools/list')).tools.some(tool => tool.name === 'mail')).toBe(false);
    expect((await allowed.call('tools/list')).tools.some(tool => tool.name === 'mail')).toBe(true);
    const args = { service: 'gmail', account: 'mcp-mailbox', path: '/users/me/profile' };
    const write = await allowed.call('tools/call', { name: 'mail', arguments: { ...args, action: 'write' } });
    expect(write.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(Response.json({ emailAddress: 'fixture@example.test' }));
    const read = await allowed.call('tools/call', { name: 'mail', arguments: { ...args, action: 'read' } });
    expect(read.content[0].text).toContain('fixture@example.test');
  } finally {
    await Promise.all([denied.close(), allowed.close()]);
  }
});
