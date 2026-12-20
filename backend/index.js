import { handleDemand } from './demand.js';
import { gate, limitResponse } from './access.js';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express from 'express';
import {
  handleGetConfig,
  handleDbHealth,
  handleGetState,
  handleBootstrapFromMongo,
  handleSaveReview,
  handleCreateTicket,
  handleUpdateTicket,
  handleSyncAwsEvents,
  handleNotifyFaults,
} from './dbHandlers.js';
import {
  handleSignUp,
  handleSignIn,
  handleGetMe,
  handleLogout,
  handleListUsers,
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '.env.local') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env.local') });
dotenv.config();

const DEFAULT_AWS_BASE = 'https://xtcr07t17c.execute-api.ap-southeast-2.amazonaws.com';
const cloudCache = new Map();
const CACHE_TTL_MS = 30 * 1000;

const app = express();
const PORT = Number(process.env.PORT || 5000);

// CORS middleware so https://grobott-six.vercel.app and local dev work seamlessly
app.use((req, res, next) => {
  const rawCors = process.env.CORS_ORIGIN || '*';
  const reqOrigin = req.headers.origin;
  if (rawCors === '*') {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin || '*');
  } else {
    const allowedList = rawCors.split(',').map((s) => s.trim()).filter(Boolean);
    if (reqOrigin && allowedList.includes(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    } else if (allowedList.length > 0) {
      res.setHeader('Access-Control-Allow-Origin', allowedList[0]);
    }
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: false }));



// Health check for Render / Railway / Vercel
app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'grobot-backend', status: 'running' });
});

app.get('/health', (_req, res) => res.json({ok:true}));

// --- MongoDB Routes (both /api/db/* and /db-api/* aliases supported) ---
const dbRouter = express.Router();
dbRouter.use(gate('db'));
dbRouter.post('/demand', async (req, res) => {
  const out = await handleDemand(req.viewer, req.body);
  res.status(out.status).json(out.body);
});

dbRouter.get('/config', (req, res) => {
  if (req.viewer?.role === 'shopkeeper') return res.json({ok:true,maintenance:handleGetConfig().body.maintenance});
  const out = handleGetConfig();
  res.status(out.status).json(out.body);
});

dbRouter.get('/health', async (_req, res) => {
  const out = await handleDbHealth();
  res.status(out.status).json(out.body);
});

dbRouter.get('/state', async (req, res) => {
  const shopId = req.viewer?.role === 'shopkeeper' ? req.viewer.shop_id : req.query.shop_id ? String(req.query.shop_id) : null;
  const out = await handleGetState(shopId);
  res.status(out.status).json(out.body);
});

dbRouter.get('/bootstrap', async (req, res) => {
  const shopId = req.viewer?.role === 'shopkeeper' ? req.viewer.shop_id : req.query.shop_id ? String(req.query.shop_id) : null;
  const out = await handleBootstrapFromMongo(shopId);
  res.status(out.status).json(out.body);
});

dbRouter.post('/auth/signup', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'global';
  const out = await handleSignUp(req.body, String(ip));
  res.status(out.status).json(out.body);
});

dbRouter.post('/auth/signin', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'global';
  const out = await handleSignIn(req.body, String(ip));
  res.status(out.status).json(out.body);
});

dbRouter.get('/auth/me', async (req, res) => {
  const out = await handleGetMe(req);
  res.status(out.status).json(out.body);
});

dbRouter.post('/auth/logout', async (req, res) => {
  const out = await handleLogout(req);
  res.status(out.status).json(out.body);
});

dbRouter.get('/auth/users', async (req, res) => {
  const out = await handleListUsers(req);
  res.status(out.status).json(out.body);
});

dbRouter.post('/reviews', async (req, res) => {
  const out = await handleSaveReview(req.body, req);
  res.status(out.status).json(out.body);
});

dbRouter.post('/tickets', async (req, res) => {
  const out = await handleCreateTicket(req.body, req);
  res.status(out.status).json(out.body);
});

dbRouter.patch('/tickets/:ticketId', async (req, res) => {
  const out = await handleUpdateTicket(decodeURIComponent(req.params.ticketId), req.body, req);
  res.status(out.status).json(out.body);
});

dbRouter.post('/sync-aws', async (req, res) => {
  const out = await handleSyncAwsEvents(req.body);
  res.status(out.status).json(out.body);
});

dbRouter.post('/notify-faults', async (req, res) => {
  const out = await handleNotifyFaults(req.body);
  res.status(out.status).json(out.body);
});

app.use('/api/db', dbRouter);
app.use('/db-api', dbRouter);

// --- AWS API Gateway Proxy (/cloud-api/*) for standalone backend deployments ---
async function fetchUpstreamWithRetry(targetUrl, apiToken, retries = 2) {
  let lastRes = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const upstream = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: 'application/json',
      },
    });
    lastRes = upstream;
    if (upstream.status !== 503 && upstream.status !== 429) return upstream;
    if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
  }
  return lastRes;
}

app.use('/cloud-api', gate('cloud'), async (req, res) => {
  try {
    const awsBase = (process.env.GROBOT_API_BASE || DEFAULT_AWS_BASE).replace(/\/+$/, '');
    const apiToken = process.env.GROBOT_API_TOKEN || '';
    if (!apiToken) {
      res.status(500).json({ ok: false, error: 'Missing GROBOT_API_TOKEN environment variable.' });
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://localhost');
    const bypassCache = urlObj.searchParams.get('nocache') === '1';
    if (bypassCache) urlObj.searchParams.delete('nocache');

    const cacheKey = urlObj.pathname + urlObj.search;
    const now = Date.now();
    if (!bypassCache && cloudCache.has(cacheKey)) {
      const cached = cloudCache.get(cacheKey);
      if (now - cached.timestamp < CACHE_TTL_MS) {
        res.status(cached.status);
        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('X-Grobot-Cache', 'HIT');
        res.send(limitResponse(req.viewer, cached.body));
        return;
      }
    }

    const upstream = await fetchUpstreamWithRetry(`${awsBase}/api${cacheKey}`, apiToken, 2);
    const contentType = upstream.headers.get('content-type') || 'application/json';
    const body = Buffer.from(await upstream.arrayBuffer());
    if (upstream.status === 200) {
      cloudCache.set(cacheKey, { status: upstream.status, contentType, body, timestamp: Date.now() });
    }
    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Grobot-Cache', 'MISS');
    res.send(upstream.ok ? limitResponse(req.viewer, body) : Buffer.from('{}'));
  } catch (err) {
    res.status(502).json({ ok: false, error: err?.message || 'Cloud proxy error' });
  }
});

// --- Optional AWS Session Cookie Proxy (/grobot-api/*) ---
app.use('/grobot-api', (_req, res) => res.status(410).json({ok:false}));

// Start HTTP listener when running on Render / Railway / Local Node.js (skipped on Vercel serverless)
if (!process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GROBOT Node.js backend listening on http://0.0.0.0:${PORT}`);
  });
}

export default app;
