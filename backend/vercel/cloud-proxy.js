import { authorize, limitResponse } from '../access.js';
const DEFAULT_AWS_BASE = 'https://xtcr07t17c.execute-api.ap-southeast-2.amazonaws.com';
const cloudCache = new Map();
const CACHE_TTL_MS = 30 * 1000;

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
    if (upstream.status !== 503 && upstream.status !== 429) {
      return upstream;
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  return lastRes;
}

export default async function handler(req, res) {
  try {
    const awsBase = (process.env.GROBOT_API_BASE || DEFAULT_AWS_BASE).replace(/\/+$/, '');
    const apiToken = process.env.GROBOT_API_TOKEN || '';

    if (!apiToken) {
      res.status(500).json({
        ok: false,
        error: 'Missing GROBOT_API_TOKEN environment variable on Vercel.',
      });
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://localhost');
    const subPath = (urlObj.searchParams.get('__path') || '').replace(/^\/+/, '');

    res.setHeader('Cache-Control', 'private, no-store');
    urlObj.searchParams.delete('__path');
    const result = await authorize(req, 'cloud', subPath, urlObj.searchParams);
    if (result.error) return res.status(result.status).json({ok:false,error:result.error});
    req.viewer = result.user;
    const bypassCache = urlObj.searchParams.get('nocache') === '1';
    urlObj.searchParams.delete('nocache');

    const qs = urlObj.searchParams.toString();
    const cacheKey = `/${subPath}${qs ? `?${qs}` : ''}`;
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

    const targetUrl = `${awsBase}/api${cacheKey}`;
    const upstream = await fetchUpstreamWithRetry(targetUrl, apiToken, 2);
    const contentType = upstream.headers.get('content-type') || 'application/json';
    const body = Buffer.from(await upstream.arrayBuffer());

    if (upstream.status === 200) {
      cloudCache.set(cacheKey, {
        status: upstream.status,
        contentType,
        body,
        timestamp: Date.now(),
      });
    }

    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Grobot-Cache', 'MISS');
    res.send(upstream.ok ? limitResponse(req.viewer, body) : Buffer.from('{}'));
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: err?.message || 'Vercel cloud proxy error',
    });
  }
}
