import express from 'express';
import cookieParser from 'cookie-parser';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { getCookieSecret } from './lib/db.js';
import { connectHsync } from './lib/hsyncManager.js';
import { startCloudflared } from './lib/cloudflareManager.js';
import { initSocket } from './lib/socketManager.js';
import { apiKeyAuth, readOnlyEnforce, writeProxy, serviceAccessCheck, sidecarSecretCheck } from './lib/middleware.js';
import { globalRateLimit } from './lib/rateLimiter.js';
import githubRoutes from './routes/github.js';
import blueskyRoutes from './routes/bluesky.js';
import redditRoutes from './routes/reddit.js';
import calendarRoutes from './routes/calendar.js';
import gmailRoutes from './routes/gmail.js';
import mastodonRoutes from './routes/mastodon.js';
import linkedinRoutes from './routes/linkedin.js';
import youtubeRoutes from './routes/youtube.js';
import jiraRoutes from './routes/jira.js';
import fitbitRoutes from './routes/fitbit.js';
import braveRoutes from './routes/brave.js';
import googleSearchRoutes from './routes/google-search.js';
import homeassistantRoutes from './routes/homeassistant.js';
import twilioRoutes from './routes/twilio.js';
import queueRoutes from './routes/queue.js';
import agentsRoutes from './routes/agents.js';
import mementoRoutes from './routes/memento.js';
import uiRoutes from './routes/ui/index.js';
import webhooksRoutes from './routes/webhooks.js';
import servicesRoutes from './routes/services.js';
import readmeRoutes from './routes/readme.js';
import skillRoutes from './routes/skill.js';
import { createProxyRouter, setupWebSocketProxy } from './routes/proxy.js';
import { setupHumanChannelProxy, setAdminTokenValidator } from './routes/channel.js';
import { setupAgentChannelProxy } from './routes/channel-agent.js';
import { validateAdminChatToken } from './routes/ui/keys.js';
import llmRoutes from './routes/llm.js';
import { createMCPPostHandler, createMCPGetHandler, createMCPDeleteHandler } from './routes/mcp.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3050;

// Gateway proxy — transparent reverse proxy to agent gateways
// Mounted BEFORE body parsers so request bodies pass through untouched
// No API key auth — the target gateway handles its own authentication
app.use('/px/:proxyId', createProxyRouter());

// Global rate limit — 200 req/min per IP
app.use(globalRateLimit);

app.use(express.json({
  limit: '10mb',
  verify: (req, res, buf) => {
    // Capture raw body for webhook signature verification
    if (req.originalUrl.startsWith('/webhooks')) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser(getCookieSecret()));
app.use('/public', express.static(join(__dirname, '../public')));

// EJS template engine
app.set('view engine', 'ejs');
app.set('views', join(__dirname, '../views'));

// Health endpoint - public, no auth required
// Used by tunnel test button and Docker healthcheck
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

// Sidecar secret check — applied to ALL /api/* routes before any other middleware
app.use('/api', sidecarSecretCheck);

// API routes - require auth, read-only, and service access check
// Pattern: /api/{service}/{accountName}/...
app.use('/api/github', apiKeyAuth, serviceAccessCheck('github'), writeProxy('github'), githubRoutes);
app.use('/api/bluesky', apiKeyAuth, serviceAccessCheck('bluesky'), writeProxy('bluesky'), blueskyRoutes);
app.use('/api/reddit', apiKeyAuth, serviceAccessCheck('reddit'), writeProxy('reddit'), redditRoutes);
app.use('/api/calendar', apiKeyAuth, serviceAccessCheck('calendar'), writeProxy('calendar'), calendarRoutes);
app.use('/api/gmail', apiKeyAuth, serviceAccessCheck('gmail'), readOnlyEnforce, gmailRoutes);
app.use('/api/mastodon', apiKeyAuth, serviceAccessCheck('mastodon'), writeProxy('mastodon'), mastodonRoutes);
app.use('/api/linkedin', apiKeyAuth, serviceAccessCheck('linkedin'), writeProxy('linkedin'), linkedinRoutes);
app.use('/api/youtube', apiKeyAuth, serviceAccessCheck('youtube'), writeProxy('youtube'), youtubeRoutes);
app.use('/api/jira', apiKeyAuth, serviceAccessCheck('jira'), writeProxy('jira'), jiraRoutes);
app.use('/api/fitbit', apiKeyAuth, serviceAccessCheck('fitbit'), writeProxy('fitbit'), fitbitRoutes);
app.use('/api/brave', apiKeyAuth, serviceAccessCheck('brave'), writeProxy('brave'), braveRoutes);
app.use('/api/google_search', apiKeyAuth, serviceAccessCheck('google_search'), writeProxy('google_search'), googleSearchRoutes);
app.use('/api/homeassistant', apiKeyAuth, serviceAccessCheck('homeassistant'), writeProxy('homeassistant'), homeassistantRoutes);
app.use('/api/twilio', apiKeyAuth, serviceAccessCheck('twilio'), writeProxy('twilio'), twilioRoutes);

// Service access management - admin API (requires auth)
app.use('/api/services', apiKeyAuth, servicesRoutes);

// Queue routes - require auth but allow POST for submitting write requests
app.use('/api/queue', apiKeyAuth, queueRoutes);

// Agent messaging routes - require auth, allow POST for sending messages
app.use('/api/agents', apiKeyAuth, (req, res, next) => {
  req.apiKeyName = req.apiKeyInfo.name;
  next();
}, agentsRoutes);

// Memento routes - require auth, allow POST for creating mementos
app.use('/api/agents/memento', apiKeyAuth, (req, res, next) => {
  req.apiKeyName = req.apiKeyInfo.name;
  next();
}, mementoRoutes);

// LLM proxy - require auth, no read-only enforcement (POST for completions)
app.use('/api/llm', apiKeyAuth, llmRoutes);

// MCP server - Streamable HTTP transport (requires auth)
// POST handles initialization + messages, GET opens optional SSE stream, DELETE terminates session
app.post('/mcp', apiKeyAuth, createMCPPostHandler());
app.get('/mcp', apiKeyAuth, createMCPGetHandler());
app.delete('/mcp', apiKeyAuth, createMCPDeleteHandler());

// Agent docs endpoint - require auth
app.use('/api/agent_start_here', apiKeyAuth, readmeRoutes);
app.use('/api/readme', apiKeyAuth, readmeRoutes); // backwards-compatible alias
// Skill setup script is public (no auth) so users can: curl $AGENT_GATE_URL/api/skill/setup | node
// The script itself uses AGENT_GATE_TOKEN env var to call back to /api/skill
app.use('/api/skill', (req, res, next) => {
  if (req.path === '/setup') return next();
  return apiKeyAuth(req, res, next);
}, skillRoutes);

// UI routes - no API key needed (local admin access)
app.use('/ui', uiRoutes);

// Webhook routes - no API key needed (uses signature verification instead)
app.use('/webhooks', webhooksRoutes);

// Root redirect to UI
app.get('/', (req, res) => {
  res.redirect('/ui');
});

const server = app.listen(PORT, async () => {
  console.log(`Server running at: http://localhost:${PORT}`);

  // Initialize socket.io for real-time updates
  initSocket(server);

  // Set up WebSocket proxy for agent gateways (after socket.io)
  setupWebSocketProxy(server);

  // Set up channel WebSocket proxy for chat clients
  setAdminTokenValidator(validateAdminChatToken);
  setupHumanChannelProxy(server);
  setupAgentChannelProxy(server);

  // Start tunnels if configured
  try {
    await connectHsync(PORT);
  } catch (err) {
    console.error('hsync connection error:', err);
  }

  try {
    startCloudflared();
  } catch (err) {
    console.error('cloudflared error:', err);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Error: Port ${PORT} is already in use. Is another instance running?`);
  } else {
    console.error('Server error:', err.message);
  }
  process.exit(1);
});
