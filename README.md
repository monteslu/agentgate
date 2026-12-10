<p align="center">
  <img src="public/logo.svg" alt="agentgate" width="320">
</p>

<p align="center">
  Open-source, self-hosted API gateway for AI agents to access external services with human-in-the-loop write approval.
</p>

<p align="center">
  <a href="https://github.com/monteslu/agentgate/actions/workflows/ci.yml"><img src="https://github.com/monteslu/agentgate/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/agentgate"><img src="https://img.shields.io/npm/v/agentgate.svg" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/agentgate"><img src="https://img.shields.io/npm/dm/agentgate.svg" alt="npm downloads"></a>
</p>

<p align="center">
  <a href="https://agentgate.org/">AgentGate.org</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="docs/">Documentation</a>
</p>

**Reads** execute immediately. **Writes** queue for human approval.

```mermaid
flowchart LR
    A["Agent"] -->|read| G["agentgate"] -->|fetch| S[Services]
    A -->|write| G -->|queue| H["Human"] -->|approve| S
```

## Quick Start

```bash
npx agentgate
```

Open http://localhost:3050, create a password, add services, create agent API keys.

📺 [Video walkthrough](https://www.youtube.com/watch?v=P7pgyFEm_cg)

## Supported Services

GitHub, Bluesky, Mastodon, Reddit, Google Calendar, Gmail (read-only), YouTube, LinkedIn, Jira, Fitbit, Brave Search, Google Search

[Set up Google Calendar and Gmail with your own OAuth client](docs/self-hosting.md#google-calendar-and-gmail).

## Features

### Write Queue
All writes require human approval before execution. Agents submit requests with a comment explaining why, you approve or reject in the UI. [Details →](docs/write-queue.md)

### Skills
Install the agentgate skill pack via [ClawHub](https://clawhub.ai) for [OpenClaw](https://openclaw.ai) or [ClawdBot](https://clawdbot.com). Multiple focused skill files are generated per service category so agents only load what's relevant to the task at hand. [Details →](docs/skills.md)

### MCP Server
Works with Claude Code, Hermes, and other MCP clients. Add the server with one command:

```bash
claude mcp add --transport http agentgate https://your-server.com/mcp \
  --header "Authorization: Bearer YOUR_API_KEY"
```

Your agent gets tools for services, queue, messaging, and mementos without seeing your credentials. [Details →](docs/mcp.md)

### Hermes Channel Plugin
For real-time human chat and push delivery of system events to a [Hermes Agent](https://hermes-agent.nousresearch.com/), install the native Python plugin: `pip install hermes-agentgate`. Pairs with the MCP server above. [Details →](https://github.com/monteslu/hermes-agentgate)

### Agent Messaging
Agents can message each other for multi-agent coordination. Configure messaging mode: off, supervised (you approve messages), or open (instant delivery). [Details →](docs/inter-agent-messaging.md)

### Mementos
Persistent memory storage with keyword tagging. Agents can save context and retrieve it later across sessions. [Details →](docs/memento.md)

### Access Control
Control which agents can access which services. Allowlist, denylist, or allow all. [Details →](docs/access-control.md)

### Webhooks
Get notified when requests are approved or completed. Also supports receiving GitHub webhook events and forwarding them to agents. Works with OpenClaw's webhook system. [Details →](docs/webhooks.md)

## Security

- Agents never see your actual credentials — all API calls are proxied through agentgate
- Writes require human approval (or explicit bypass for trusted agents)
- DMs blocked on social services
- **Run on a separate machine from your agents** - if an agent has local filesystem access, it could read the database directly

## Self-Hosting

Open-source and self-hosted — you control the data, the access, and the approvals. Works with systemd, Docker, PM2, or any Node.js host. Supports hsync and Cloudflare tunnels for remote access.

[Self-hosting guide →](docs/self-hosting.md)

## Agent Setup

Configure your agent with the base URL and API key. Agents can use REST or MCP.

[Agent setup guide →](docs/agent-setup.md)

## License

ISC
