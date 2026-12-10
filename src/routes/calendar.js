import { Router } from 'express';
import { getGoogleAccessToken } from '../lib/googleOAuth.js';
import { getForwardableHeaders, mergeHeaders } from '../lib/headerUtils.js';

const router = Router();
const GOOGLE_API = 'https://www.googleapis.com/calendar/v3';

// Service metadata - exported for /api/agent_start_here and /api/skill
export const serviceInfo = {
  key: 'calendar',
  name: 'Google Calendar',
  shortDesc: 'Events, calendars',
  description: 'Google Calendar API proxy',
  authType: 'oauth',
  authMethods: ['oauth'],
  dbKey: 'google_calendar',
  docs: 'https://developers.google.com/calendar/api/v3/reference',
  examples: [
    'GET /api/calendar/{accountName}/users/me/calendarList',
    'GET /api/calendar/{accountName}/calendars/primary/events',
    'GET /api/calendar/{accountName}/calendars/{calendarId}/events?timeMin={ISO8601}&timeMax={ISO8601}'
  ]
};


// Core read function - used by both Express routes and MCP
export async function readService(accountName, path, { query = {}, raw: _raw = false, reqHeaders = {} } = {}) {
  const accessToken = await getGoogleAccessToken('google_calendar', accountName);
  if (!accessToken) {
    return { status: 401, data: { error: 'Google Calendar authorization is unavailable', message: `Connect or re-authorize Google Calendar account "${accountName}" in the admin UI` } };
  }

  const queryString = new URLSearchParams(query).toString();
  const url = `${GOOGLE_API}/${path}${queryString ? '?' + queryString : ''}`;

  const defaults = {
    'Authorization': `Bearer ${accessToken}`,
    'Accept': 'application/json'
  };

  const response = await fetch(url, {
    headers: mergeHeaders(defaults, getForwardableHeaders(reqHeaders))
  });

  const data = await response.json();
  return { status: response.status, data };
}

// Proxy GET requests to Google Calendar API
router.get('/:accountName/*', async (req, res) => {
  try {
    const rawHeader = req.headers['x-agentgate-raw'];
    const raw = rawHeader !== undefined ? rawHeader === 'true' : !!(req.apiKeyInfo?.raw_results);
    const result = await readService(req.params.accountName, req.params[0] || '', { query: req.query, raw, reqHeaders: req.headers });
    res.status(result.status).json(result.data);
  } catch (error) {
    res.status(500).json({ error: 'Google Calendar API request failed', message: error.message });
  }
});

// Handle root path for account
router.get('/:accountName', async (req, res) => {
  res.json({
    service: 'google_calendar',
    account: req.params.accountName,
    description: 'Google Calendar API proxy. Append API path after account name.',
    examples: [
      `GET /api/calendar/${req.params.accountName}/users/me/calendarList`,
      `GET /api/calendar/${req.params.accountName}/calendars/primary/events`
    ]
  });
});

export default router;
