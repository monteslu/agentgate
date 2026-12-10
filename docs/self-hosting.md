# Self-Hosting

## Basic Setup

```bash
npm install
npm start
```

Runs on port 3050 by default. Set `PORT` environment variable to change.

## systemd (Linux)

Create `/etc/systemd/system/agentgate.service`:

```ini
[Unit]
Description=agentgate API gateway
After=network.target

[Service]
Type=simple
User=youruser
WorkingDirectory=/path/to/agentgate
ExecStart=/usr/bin/node src/index.js
Restart=on-failure
Environment=PORT=3050
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable agentgate
sudo systemctl start agentgate
```

## Docker

```dockerfile
FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .
EXPOSE 3050
CMD ["node", "src/index.js"]
```

```bash
docker build -t agentgate .
docker run -d -p 3050:3050 -v ./data.db:/app/data.db agentgate
```

## PM2

```bash
npm install -g pm2
pm2 start src/index.js --name agentgate
pm2 save
pm2 startup
```

## Remote Access

### hsync

Built-in support for [hsync](https://hsync.tech). Configure in Admin UI → Settings → hsync.

### Cloudflare Tunnel

Quick free tunnel:
```bash
cloudflared tunnel --url http://localhost:3050
```

For persistent tunnels, create a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/).

## Reverse Proxy (nginx)

```nginx
server {
    listen 443 ssl;
    server_name agentgate.yourdomain.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:3050;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Set `BASE_URL` for OAuth callbacks:
```bash
BASE_URL=https://agentgate.yourdomain.com npm start
```

## Google Calendar and Gmail

AgentGate connects directly to Google using one OAuth **Web application** client from your own Google Cloud project. Calendar and Gmail use separate consent flows and separate local grants; neither goes through a hosted OAuth broker.

1. Set `BASE_URL` to the HTTPS origin of your AgentGate admin UI, with no subpath. For local testing from the same machine, the default is `http://localhost:3050` (or `http://localhost:$PORT` if you set `PORT`). Open the admin UI at that exact origin for the whole consent flow.
2. In your Google Cloud project, enable the **Google Calendar API** and/or the **Gmail API**. Configure the Google Auth Platform consent screen and audience. If your app is External and in Testing, add the Google accounts you will connect as test users.
3. In [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), create a **Web application** client. Add the exact **Authorized redirect URI** displayed under **Configure the shared Google OAuth client** on your AgentGate Services page. It is `<BASE_URL>/ui/google/callback`; for example, `https://agentgate.yourdomain.com/ui/google/callback`. Save the client ID and secret on that AgentGate page. Do not put the secret in an agent's configuration.
4. In **Add Service**, choose **Google Calendar** or **Gmail (read-only)**, enter a local alias using letters, digits, hyphens or underscores, and finish Google consent. Repeat separately for the other service. New Calendar connections request `calendar.readonly`; Gmail requests `gmail.readonly`. New grants must match the requested permission and include an offline refresh token. For Gmail, open the account's **Details → Access Control** and allow only the agents that should read it; the default allowlist is empty.

The client secret and service grants are stored in AgentGate's local SQLite database. Protect its data directory and backups. If you change the shared client ID, re-authorize the accounts that use it from their Details pages. Successful Gmail re-authorization resets access to an empty allowlist: approve agents again even if you reuse the same alias. Previous Calendar accounts keep their existing per-account credentials and can re-authorize with those credentials; no manual migration is required. Removing an account deletes its local grant but does not revoke the Google application's access. To disconnect at Google too, review the application in your Google Account; doing so may affect the other connection using the same registration.

Pending authorizations expire after ten minutes and do not survive an AgentGate restart. In a multi-process deployment, route setup and its callback to the same process. Google says External apps in Testing normally get [refresh tokens that expire after seven days](https://developers.google.com/identity/protocols/oauth2#expiration) for these scopes. Gmail read-only is a [restricted scope](https://developers.google.com/workspace/gmail/api/auth/scopes); Google verification, a security assessment, or Workspace administrator approval may apply depending on your deployment and audience.

### Gmail read access

Use an authorized AgentGate API key with these GET endpoints:

```text
/api/gmail/<alias>/users/me/profile
/api/gmail/<alias>/users/me/messages?q=is%3Aunread&maxResults=10
/api/gmail/<alias>/users/me/messages/<messageId>?format=full
```

`messages` returns message IDs and, if more results exist, a `nextPageToken` for the next request's `pageToken`. Read individual messages to get their contents. Responses use Gmail's native JSON. In MCP, use the `mail` tool with `action: "read"`, `service: "gmail"`, the account alias, and a path such as `/users/me/messages?q=is%3Aunread`. AgentGate does not expose Gmail sending, mailbox changes, a Gmail write queue, or a dedicated attachment endpoint. A message requested with `format=raw` can still include attachments inside its raw MIME content.
