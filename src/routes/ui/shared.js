// Shared constants and helpers for UI routes

export const AUTH_COOKIE = 'rms_auth';
export const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 1 week

export const PORT = process.env.PORT || 3050;
export const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

export function requireAdminOrigin(req, res, next) {
  const origin = req.get('Origin');
  const site = req.get('Sec-Fetch-Site');
  const deny = () => res.status(403).send('Same-origin admin request required');
  if ((site && site !== 'same-origin') || origin === 'null') return deny();

  // A browser's same-origin signal also works behind a tunnel with no public BASE_URL.
  // Do not infer a public origin from client-supplied forwarding headers.
  const configured = process.env.BASE_URL;
  if (site === 'same-origin' && (!configured || origin === undefined)) return next();
  try {
    const expected = new URL(configured || `${req.protocol}://${req.get('Host')}`);
    if (origin && origin === expected.origin) return next();
  } catch {
    // Missing or invalid configuration is not proof of origin.
  }
  return deny();
}

/**
 * Derive the base URL from an incoming request.
 * Priority: BASE_URL env > X-Forwarded-* headers > req.protocol/host
 */
export function getBaseUrl(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

// HTML escape helper
export function escapeHtml(str) {
  if (typeof str !== 'string') str = JSON.stringify(str, null, 2);
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Render markdown links [text](url) while escaping everything else
export function renderMarkdownLinks(str) {
  if (!str) return '';
  let escaped = escapeHtml(str);
  escaped = escaped.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return escaped;
}

// Generate a consistent color from a string (for avatar fallback)
export function stringToColor(str) {
  if (!str) return '#6b7280';
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash % 360);
  return `hsl(${hue}, 60%, 45%)`;
}

// Render agent avatar with fallback to initials
export function renderAvatar(agentName, { size = 32, className = '' } = {}) {
  if (!agentName) return '';
  const safeName = escapeHtml(agentName);
  const initial = agentName.charAt(0).toUpperCase();
  const color = stringToColor(agentName);
  
  return `<span class="avatar ${className}" style="width: ${size}px; height: ${size}px; background-color: ${color};" data-agent="${safeName}">
    <img src="/ui/keys/avatar/${encodeURIComponent(agentName)}" alt="" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
    <span class="avatar-initials d-none">${initial}</span>
  </span>`;
}

// Status badge HTML
export function statusBadge(status) {
  const colors = {
    pending: 'background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3);',
    approved: 'background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3);',
    executing: 'background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(59, 130, 246, 0.3);',
    completed: 'background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3);',
    failed: 'background: rgba(239, 68, 68, 0.15); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3);',
    rejected: 'background: rgba(156, 163, 175, 0.15); color: #9ca3af; border: 1px solid rgba(156, 163, 175, 0.3);',
    withdrawn: 'background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3);',
    delivered: 'background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.3);'
  };
  return `<span class="status" style="${colors[status] || ''}">${status}</span>`;
}

export function autoApprovedBadge(autoApproved) {
  if (!autoApproved) return '';
  return '<span class="status badge-info">auto-approved</span>';
}

// Format date for display - outputs span with data-utc for client-side localization
export function formatDate(dateStr) {
  if (!dateStr) return '';
  // Return span with UTC timestamp - client JS will localize
  return `<span class="local-time" data-utc="${dateStr}"></span>`;
}

// Client-side script to localize all dates to browser timezone
export function localizeScript() {
  return `
  <script>
    document.addEventListener('DOMContentLoaded', function() {
      document.querySelectorAll('.help-hint[title]').forEach(function(el) {
        el.setAttribute('data-tooltip', el.getAttribute('title'));
        el.removeAttribute('title');
      });
      document.querySelectorAll('.local-time[data-utc]').forEach(function(el) {
        const utc = el.getAttribute('data-utc');
        if (utc) {
          const normalized = utc.endsWith('Z') || utc.includes('+') ? utc : utc + 'Z';
          const d = new Date(normalized);
          el.textContent = d.toLocaleString();
          el.title = utc + ' UTC';
        }
      });
    });
  </script>`;
}

// Shared HTML head with common styles/scripts
export function htmlHead(title, { includeSocket = false, includeMarkdown = false } = {}) {
  const safeTitle = escapeHtml(title);
  return `<!DOCTYPE html>
<html>
<head>
  <title>agentgate - ${safeTitle}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/svg+xml" href="/public/favicon.svg">
  <link rel="stylesheet" href="/public/style.css">
  <link rel="stylesheet" href="/public/mobile.css">
  ${includeSocket ? '<script src="/socket.io/socket.io.js"></script>' : ''}
  ${includeMarkdown ? '<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script><script src="https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.min.js"></script>' : ''}
</head>`;
}

// Main navigation header with hamburger menu
export function navHeader({ pendingQueueCount = 0, pendingMessagesCount = 0, messagingMode = 'off' } = {}) {
  return `
  <header class="site-header">
    <div class="header-left">
      <a href="/ui" class="logo-link">
        <img src="/public/favicon.svg" alt="agentgate" class="logo">
        <h1>agentgate</h1>
      </a>
    </div>
    <nav class="main-nav">
      <a href="/ui/queue" class="nav-btn nav-btn-default relative">
        Queue
        <span id="queue-badge" class="badge${pendingQueueCount > 0 ? '' : ' d-none'}">${pendingQueueCount}</span>
      </a>
      <a href="/ui/keys" class="nav-btn nav-btn-default">Agents</a>
      <a href="/ui" class="nav-btn nav-btn-default">Services</a>
      <a href="/ui/messages" id="messages-nav" class="nav-btn nav-btn-default" style="position: relative;${messagingMode === 'off' ? ' display:none;' : ''}">
        Messages
        <span id="messages-badge" class="badge${pendingMessagesCount > 0 ? '' : ' d-none'}">${pendingMessagesCount}</span>
      </a>
    </nav>
    <div class="header-right">
      <button class="hamburger" onclick="toggleMenu()" aria-label="Menu">
        <span></span>
        <span></span>
        <span></span>
      </button>
    </div>
    <div class="dropdown-menu" id="dropdown-menu">
      <a href="/ui/access" class="dropdown-item">Access Control</a>
      <a href="/ui/mementos" class="dropdown-item">Mementos</a>
      <a href="/ui/webhooks" class="dropdown-item">Service Hooks</a>
      <a href="/ui/llm" class="dropdown-item">LLM Providers</a>
      <a href="/ui/settings" class="dropdown-item">Settings</a>
      <div class="dropdown-divider"></div>
      <form method="POST" action="/ui/logout" class="m-0">
        <button type="submit" class="dropdown-item dropdown-item-danger">Logout</button>
      </form>
    </div>
  </header>`;
}

// Script for hamburger menu toggle
export function menuScript() {
  return `
  <script>
    function toggleMenu() {
      const menu = document.getElementById('dropdown-menu');
      const hamburger = document.querySelector('.hamburger');
      menu.classList.toggle('open');
      hamburger.classList.toggle('open');
    }

    // Close menu when clicking outside
    document.addEventListener('click', function(e) {
      const menu = document.getElementById('dropdown-menu');
      const hamburger = document.querySelector('.hamburger');
      if (!menu.contains(e.target) && !hamburger.contains(e.target)) {
        menu.classList.remove('open');
        hamburger.classList.remove('open');
      }
    });
  </script>`;
}

// Socket.io client script for real-time badge updates
export function socketScript() {
  return `
  <script>
    document.addEventListener('DOMContentLoaded', function() {
      const socket = io();

      socket.on('counts', function(data) {
        // Update queue badge
        const queueBadge = document.getElementById('queue-badge');
        if (queueBadge) {
          if (data.queue.pending > 0) {
            queueBadge.textContent = data.queue.pending;
            queueBadge.classList.remove('d-none');
          } else {
            queueBadge.classList.add('d-none');
          }
        }

        // Update messages badge
        const msgBadge = document.getElementById('messages-badge');
        if (msgBadge) {
          if (data.messages.pending > 0) {
            msgBadge.textContent = data.messages.pending;
            msgBadge.classList.remove('d-none');
          } else {
            msgBadge.classList.add('d-none');
          }
        }

        // Show/hide messages nav based on messaging mode
        const msgNav = document.getElementById('messages-nav');
        if (msgNav) {
          msgNav.style.display = data.messagingEnabled ? '' : 'none';
        }
      });

      socket.on('connect', function() {
        console.log('Socket.io connected for real-time updates');
      });
    });
  </script>`;
}

// Copy text helper script
export function copyScript() {
  return `
  <script>
    function copyText(text, btn) {
      navigator.clipboard.writeText(text).then(() => {
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => btn.textContent = orig, 1500);
      });
    }
    // Handle data-copy buttons
    document.querySelectorAll('[data-copy]').forEach(btn => {
      btn.addEventListener('click', function() {
        copyText(this.dataset.copy, this);
      });
    });
  </script>`;
}

// Styled error page for OAuth callbacks and other errors
export function renderErrorPage(title, message, { backUrl = '/ui', backText = 'Back to Settings' } = {}) {
  return `<!DOCTYPE html>
<html>
<head>
  <title>agentgate - ${escapeHtml(title)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/svg+xml" href="/public/favicon.svg">
  <link rel="stylesheet" href="/public/style.css">
  
</head>
<body>
  <div class="container">
    <div class="error-container">
      <div class="error-icon">⚠️</div>
      <h1 class="error-title">${escapeHtml(title)}</h1>
      <p class="error-message">${escapeHtml(message)}</p>
      <div class="error-actions">
        <a href="${escapeHtml(backUrl)}" class="btn btn-primary">${escapeHtml(backText)}</a>
      </div>
    </div>
  </div>
</body>
</html>`;
}

// Simple navigation header - now just calls navHeader for consistency
export function simpleNavHeader(options = {}) {
  return navHeader(options);
}
