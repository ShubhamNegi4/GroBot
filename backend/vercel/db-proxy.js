import { handleDemand } from '../demand.js';
import { authorize } from '../access.js';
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
} from '../dbHandlers.js';
import {
  handleSignUp,
  handleSignIn,
  handleGetMe,
  handleLogout,
  handleListUsers,
} from '../auth.js';

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

export default async function handler(req, res) {
  try {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const subPath = (urlObj.searchParams.get('__path') || '').replace(/^\/+/, '');
    res.setHeader('Cache-Control', 'private, no-store');
    if (process.env.GROBOT_AWS_CONFIG) res.setHeader('X-GroBot-Store','aws');
    urlObj.searchParams.delete('__path');
    const result = await authorize(req, 'db', subPath, urlObj.searchParams);
    if (result.error) return res.status(result.status).json({ok:false,error:result.error});
    req.viewer = result.user;
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'POST' && subPath === 'demand') {
      const out = await handleDemand(req.viewer, await readJsonBody(req));
      return res.status(out.status).json(out.body);
    }

    if (method === 'GET' && subPath === 'config') {
      if (req.viewer?.role === 'shopkeeper') return res.status(200).json({ok:true,maintenance:handleGetConfig().body.maintenance});
      const out = handleGetConfig();
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'GET' && subPath === 'health') {
      const out = await handleDbHealth();
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'GET' && subPath === 'state') {
      const shopId = req.viewer?.role === 'shopkeeper' ? req.viewer.shop_id : urlObj.searchParams.get('shop_id');
      const out = await handleGetState(shopId);
      if(req.viewer?.role==='technician' && out.body.ok) out.body.reviews=[];
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'GET' && subPath === 'bootstrap') {
      const shopId = req.viewer?.role === 'shopkeeper' ? req.viewer.shop_id : urlObj.searchParams.get('shop_id');
      const out = await handleBootstrapFromMongo(shopId);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'auth/signup') {
      const body = await readJsonBody(req);
      const ip = req.headers['x-forwarded-for'] || 'vercel';
      const out = await handleSignUp(body, String(ip));
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'auth/signin') {
      const body = await readJsonBody(req);
      const ip = req.headers['x-forwarded-for'] || 'vercel';
      const out = await handleSignIn(body, String(ip));
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'GET' && subPath === 'auth/me') {
      const out = await handleGetMe(req);
      if (out.status === 401) out.body.store = process.env.GROBOT_AWS_CONFIG ? 'aws' : 'atlas';
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'auth/logout') {
      const out = await handleLogout(req);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'GET' && subPath === 'auth/users') {
      const out = await handleListUsers(req);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'reviews') {
      const body = await readJsonBody(req);
      const out = await handleSaveReview(body, req);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'tickets') {
      const body = await readJsonBody(req);
      const out = await handleCreateTicket(body, req);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'PATCH' && subPath.startsWith('tickets/')) {
      const ticketId = decodeURIComponent(subPath.slice('tickets/'.length));
      const body = await readJsonBody(req);
      const out = await handleUpdateTicket(ticketId, body, req);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'sync-aws') {
      const body = await readJsonBody(req);
      const out = await handleSyncAwsEvents(body);
      res.status(out.status).json(out.body);
      return;
    }

    if (method === 'POST' && subPath === 'notify-faults') {
      const body = await readJsonBody(req);
      const out = await handleNotifyFaults(body);
      res.status(out.status).json(out.body);
      return;
    }

    res.status(404).json({ ok: false, error: `Unknown db route: ${method} /${subPath}` });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || 'Vercel DB handler error' });
  }
}
