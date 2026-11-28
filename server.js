import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHarness, HttpError } from './harness.js';
import { createTelitModel } from './model.js';

const assets = new Map([
  ['/app.js', ['text/javascript; charset=utf-8', readFileSync(new URL('./public/app.js', import.meta.url))]],
  ['/styles.css', ['text/css; charset=utf-8', readFileSync(new URL('./public/styles.css', import.meta.url))]],
]);
const index = readFileSync(new URL('./public/index.html', import.meta.url));

function selectedModel() {
  const apiKey = process.env.TELIT_API_KEY?.trim();
  return apiKey ? createTelitModel({ apiKey }) : undefined;
}

function send(response, status, type, body) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

function json(response, status, data) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

async function readInput(request) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Send JSON for this action.');
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16_384) throw new HttpError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // The same response applies to invalid JSON and JSON with the wrong shape.
  }
  throw new HttpError(400, 'Enter a valid JSON object.');
}

function escapeHtml(text) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, character => entities[character]);
}

function sourcePage(title, passages, activityId) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · University AI Harness</title><link rel="stylesheet" href="/styles.css"></head>
<body class="source-page"><header class="topbar"><a class="brand" href="/" aria-label="Home"><span class="mark" aria-hidden="true">U</span><span>University AI Harness</span></a></header>
<main class="source-content"><a class="back-link" href="/courses/statistics/${activityId}">← Return to activity</a>
<article class="card source-article"><p class="eyebrow">STAT 101 · Course material</p><h1>${escapeHtml(title)}</h1>
${passages.map(({ anchor, text }) => '<p id="' + escapeHtml(anchor) + '">' + escapeHtml(text) + '</p>').join('')}</article></main></body></html>`;
}

export function createApp({ harness = createHarness({ model: selectedModel() }) } = {}) {
  const sessions = new Map();
  const server = createServer(async (request, response) => {
    const method = request.method;
    const path = request.url.split('?')[0];
    const token = request.headers.cookie?.match(/(?:^|;\s*)campus_session=([a-f0-9-]+)/)?.[1];
    const session = sessions.get(token);
    const accountId = session?.accountId;
    const source = path.match(/^\/courses\/statistics\/(lecture|lab)\/sources\/([a-z-]+)$/);
    try {
      if (method === 'GET') {
        if (assets.has(path)) return send(response, 200, ...assets.get(path));
        if (path === '/' || /^\/courses\/statistics\/(lecture|lab)$/.test(path)) {
          return send(response, 200, 'text/html; charset=utf-8', index);
        }
        if (source) {
          const material = harness.openSource(accountId, source[1], source[2]);
          return send(response, 200, 'text/html; charset=utf-8', sourcePage(material.title, material.passages, source[1]));
        }
        if (path === '/api/state') return json(response, 200, harness.view(accountId));
        if (path === '/api/summary') return json(response, 200, { topics: harness.summary(accountId) });
      }
      if (method === 'POST' && path.startsWith('/api/')) {
        const input = await readInput(request);
        if (path === '/api/session') {
          const account = harness.view().accounts.find(item => item.id === input.accountId);
          if (!account) throw new HttpError(400, 'Choose a campus test account.');
          sessions.delete(token);
          const newToken = randomUUID();
          sessions.set(newToken, { accountId: account.id });
          response.setHeader('Set-Cookie', 'campus_session=' + newToken + '; HttpOnly; SameSite=Strict; Path=/');
          return json(response, 200, harness.view(account.id));
        }
        if (path === '/api/signout') {
          sessions.delete(token);
          response.setHeader('Set-Cookie', 'campus_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
          return json(response, 200, harness.view());
        }
        if (!session) throw new HttpError(401, 'Sign in with a campus test account.');
        const activity = path.match(/^\/api\/activities\/(lecture|lab)\/(settings|chat)$/);
        if (activity?.[2] === 'chat') {
          const client = new AbortController();
          response.once('close', () => {
            if (!response.writableEnded) client.abort();
          });
          return json(response, 200, await harness.ask(session, activity[1], input, client.signal));
        }
        if (activity?.[2] === 'settings') harness.configure(accountId, activity[1], input);
        else if (path === '/api/profile') harness.assign(accountId, input);
        else if (path === '/api/allowance') harness.setAllowance(accountId, input.remaining);
        else if (path === '/api/release') harness.release(accountId, input.studentId, input.released);
        else throw new HttpError(404, 'Page not found.');
        return json(response, 200, harness.view(accountId));
      }
      throw new HttpError(404, 'Page not found.');
    } catch (error) {
      if (response.destroyed) return;
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : 'An unexpected error occurred.';
      if (status === 500) console.error(error);
      if (source) {
        return send(response, status, 'text/html; charset=utf-8',
          sourcePage('Source unavailable', [{ anchor: 'status', text: message }], source[1]));
      }
      json(response, status, { error: message });
    }
  });
  return { server, harness };
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000);
  const { server } = createApp();
  server.listen(port, '127.0.0.1', () => {
    console.log('University AI Harness is running at http://localhost:' + server.address().port);
  });
}
