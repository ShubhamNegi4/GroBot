import { randomUUID } from 'node:crypto';
import { getDb } from './db.js';
import { getMailerStatus, sendTechnicianFaultEmail } from './mailer.js';
import { authenticateRequest, authorizeAction } from './auth.js';

async function checkMutationAuth(req, requiredPermission, targetShopId = null) {
  const auth = req?.viewer ? {authenticated:true,user:req.viewer} : await authenticateRequest(req);
  const authz = authorizeAction(auth, requiredPermission, targetShopId);
  if (!authz.authorized) {
    return { allowed: false, status: authz.status, error: authz.error };
  }
  return { allowed: true, user: authz.user };
}

export function handleGetConfig() {
  return {
    status: 200,
    body: {
      ok: true,
      users: {
        adminName: process.env.ADMIN_NAME || 'Shubham Negi',
        adminEmail: process.env.ADMIN_EMAIL || 'admin@grobot.retail',
        defaultShopId: process.env.DEFAULT_SHOP_ID || 'SHOP-001',
        defaultShopkeeperName: process.env.DEFAULT_SHOPKEEPER_NAME || 'Ramesh Nair',
        defaultTechnicianName: process.env.DEFAULT_TECHNICIAN_NAME || 'Karthik Rao (Tech-01)',
        defaultTechnicianEmail: process.env.DEFAULT_TECHNICIAN_EMAIL || 'tech01@grobot.retail',
        defaultTechnicianPhone: process.env.DEFAULT_TECHNICIAN_PHONE || '',
      },
      maintenance: {
        autoBlockObservations:
          String(process.env.MAINTENANCE_AUTO_BLOCK_OBSERVATIONS ?? 'true').toLowerCase() !== 'false',
        defaultSeverity: process.env.MAINTENANCE_DEFAULT_SEVERITY || 'High',
        requireAllChecks:
          String(process.env.MAINTENANCE_REQUIRE_ALL_CHECKS ?? 'true').toLowerCase() !== 'false',
        cooldownSeconds: Number(process.env.MAINTENANCE_COOLDOWN_SECONDS || 120),
      },
      email: getMailerStatus(),
    },
  };
}

export async function handleDbHealth() {
  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    const [shops, reviews, tickets, events] = await Promise.all([
      db.collection('shops').countDocuments(),
      db.collection('event_reviews').countDocuments(),
      db.collection('fault_tickets').countDocuments(),
      db.collection('pest_events').countDocuments(),
    ]);
    return {
      status: 200,
      body: {
        ok: true,
        connected: true,
        database: db.databaseName,
        collections: { shops, event_reviews: reviews, fault_tickets: tickets, pest_events: events },
      },
    };
  } catch (err) {
    return {
      status: 503,
      body: { ok: false, connected: false, error: err?.message || 'MongoDB unavailable' },
    };
  }
}

export async function handleGetState(shopId) {
  try {
    const db = await getDb();
    const reviewQuery = shopId ? { shop_id: shopId } : {};
    const ticketQuery = shopId ? { shop_id: shopId } : {};

    const [shops, reviews, tickets] = await Promise.all([
      db.collection('shops').find(shopId ? { shop_id: shopId } : {}, { projection: { _id: 0 } }).sort({ shop_id: 1 }).toArray(),
      db.collection('event_reviews').find(reviewQuery, { projection: { _id: 0 } }).toArray(),
      db
        .collection('fault_tickets')
        .find(ticketQuery, { projection: { _id: 0 } })
        .sort({ updated_at: -1 })
        .toArray(),
    ]);

    return {
      status: 200,
      body: { ok: true, connected: true, shops, reviews, tickets },
    };
  } catch (err) {
    return {
      status: 503,
      body: { ok: false, connected: false, error: err?.message || 'MongoDB unavailable' },
    };
  }
}

/**
 * Serves full dashboard data directly from MongoDB when AWS is unreachable or as primary DB fallback.
 */
export async function handleBootstrapFromMongo(shopId) {
  try {
    const db = await getDb();

    const [shops, allEvents, reviews, tickets] = await Promise.all([
      db.collection('shops').find(shopId ? { shop_id: shopId } : {}, { projection: { _id: 0 } }).sort({ shop_id: 1 }).toArray(),
      db.collection('pest_events').find(shopId ? { shop_id: shopId } : {}, { projection: { _id: 0 } }).sort({ observed_at: -1 }).toArray(),
      db.collection('event_reviews').find(shopId ? { shop_id: shopId } : {}, { projection: { _id: 0 } }).toArray(),
      db.collection('fault_tickets').find(shopId ? { shop_id: shopId } : {}, { projection: { _id: 0 } }).sort({ updated_at: -1 }).toArray(),
    ]);

    const scopedEvents = shopId ? allEvents.filter((e) => e.shop_id === shopId) : allEvents;

    const byShop = {};
    shops.forEach((s) => {
      byShop[s.shop_id] = 0;
    });
    allEvents.forEach((ev) => {
      if (ev.status === 'PEST_DETECTED' && ev.shop_id) {
        byShop[ev.shop_id] = (byShop[ev.shop_id] || 0) + 1;
      }
    });

    const buildDiagnostics = (list) => {
      const byPest = {};
      const dailyMap = new Map();
      let confirmed = 0;

      list.forEach((ev) => {
        if (ev.status !== 'PEST_DETECTED') return;
        confirmed += 1;
        const p = ev.pest_type || 'OTHER';
        byPest[p] = (byPest[p] || 0) + 1;
        if (ev.observed_at) {
          const day = String(ev.observed_at).slice(0, 10);
          dailyMap.set(day, (dailyMap.get(day) || 0) + 1);
        }
      });

      const daily_confirmed = Array.from(dailyMap.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, count]) => ({ date, count }));

      return { confirmed_events: confirmed, by_pest: byPest, daily_confirmed };
    };

    return {
      status: 200,
      body: {
        ok: true,
        connected: true,
        shops: shops.map((s) => s.shop_id),
        shopDetails: shops,
        summary: {
          confirmed_events: allEvents.filter((e) => e.status === 'PEST_DETECTED').length,
          by_shop: byShop,
        },
        globalDiagnostics: buildDiagnostics(allEvents),
        shopDiagnostics: buildDiagnostics(scopedEvents),
        events: scopedEvents,
        reviews,
        tickets,
      },
    };
  } catch (err) {
    return {
      status: 503,
      body: { ok: false, connected: false, error: err?.message || 'MongoDB unavailable' },
    };
  }
}

export async function handleSaveReview(payload, req = null) {
  const { event_id, shop_id, review_status, updated_by } = payload || {};
  if (!['New', 'To Check', 'Checked', 'Incorrect Detection'].includes(review_status)) {
    return { status: 400, body: { ok: false, error: 'Unsupported review status.' } };
  }
  if (!event_id || !review_status) {
    return { status: 400, body: { ok: false, error: 'event_id and review_status are required' } };
  }
  if (typeof shop_id !== 'string' || typeof event_id !== 'string' ||
      !event_id.startsWith(shop_id + '-F') || !/^SHOP-[0-9]+-F[0-9]{3,9}$/.test(event_id)) {
    return { status:400, body:{ ok:false, error:'Sighting and shop must match.' } };
  }
  const guard = await checkMutationAuth(req, 'review_sightings', shop_id || null);
  if (!guard.allowed) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }
  try {
    const db = await getDb();
    const doc = {
      event_id,
      shop_id: guard.user?.role === 'shopkeeper' ? guard.user.shop_id : shop_id || null,
      review_status,
      updated_by: guard.user?.name || updated_by || 'shopkeeper',
      updated_at: new Date().toISOString(),
    };
    await db
      .collection('event_reviews')
      .updateOne({ event_id }, { $set: doc }, { upsert: true });
    return { status: 200, body: { ok: true, review: doc } };
  } catch (err) {
    return { status: 503, body: { ok: false, error: err?.message || 'Failed to save review' } };
  }
}

function buildTicketDocument(payload) {
  const {
    ticket_id,
    shop_id,
    shop_name,
    device_id,
    formal_unit_name,
    formal_area,
    component,
    pin_interface,
    severity,
    status,
    title,
    description,
    diagnostics,
    notes,
    blocks_observations,
  } = payload || {};

  const now = new Date().toISOString();
  const autoBlockEnv =
    String(process.env.MAINTENANCE_AUTO_BLOCK_OBSERVATIONS ?? 'true').toLowerCase() !== 'false';

  return {
    ticket_id: ticket_id || `TKT-MDB-${Date.now()}`,
    shop_id,
    shop_name: shop_name || shop_id,
    device_id,
    formal_unit_name: formal_unit_name || 'Store Monitoring Unit',
    formal_area: formal_area || 'Store Floor',
    component: component || device_id,
    pin_interface: pin_interface || 'Store Service Request',
    severity: severity || process.env.MAINTENANCE_DEFAULT_SEVERITY || 'High',
    status: status || 'Open',
    title,
    description: description || '',
    reported_at: now,
    updated_at: now,
    assigned_to: process.env.DEFAULT_TECHNICIAN_NAME || 'Karthik Rao (Tech-01)',
    technician_email: process.env.DEFAULT_TECHNICIAN_EMAIL || 'tech01@grobot.retail',
    blocks_observations:
      blocks_observations !== undefined ? Boolean(blocks_observations) : autoBlockEnv,
    diagnostics: Array.isArray(diagnostics) ? diagnostics : [],
    notes: notes || '',
  };
}

export async function handleCreateTicket(payload, req = null) {
  const { shop_id, device_id, title } = payload || {};

  if (!shop_id || !device_id || !title) {
    return { status: 400, body: { ok: false, error: 'shop_id, device_id and title are required' } };
  }

  const guard = await checkMutationAuth(req, 'create_ticket', shop_id);
  if (!guard.allowed) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }

  const doc = buildTicketDocument(payload);
  if (guard.user?.role === 'shopkeeper') {
    doc.ticket_id = 'TKT-' + randomUUID();
    doc.status = 'Open';
    doc.origin = 'shopkeeper';
    doc.assigned_to = 'Technician';
    doc.diagnostics = [
      {id:'d1',label:'Check wiring and power',passed:false},
      {id:'d2',label:'Test the device after repair',passed:false},
      {id:'d3',label:'Confirm normal readings',passed:false}
    ];
  }
  let dbSaved = false;

  try {
    const db = await getDb();
    await db
      .collection('fault_tickets')
      .updateOne({ ticket_id: doc.ticket_id }, { $set: doc }, { upsert: true });
    dbSaved = true;
  } catch {
    dbSaved = false;
  }

  if (!dbSaved) return { status:503, body:{ok:false,error:'Ticket was not saved.'} };
  // Stream notifications only follow committed inserts. Do not send duplicate SMTP mail.
  const emailNotification = process.env.GROBOT_AWS_CONFIG ? null :
    await sendTechnicianFaultEmail(doc, {trigger:payload?.trigger === 'auto'?'auto':'manual'}).catch(()=>null);

  return {
    status: 201,
    body: {
      ok: true,
      persistedToMongo: true,
      ticket: {
        ...doc,
        email_notified: Boolean(emailNotification?.sent),
        email_status: emailNotification,
      },
      emailNotification,
    },
  };
}

export async function handleUpdateTicket(ticketId, payload, req = null) {
  if (!ticketId) {
    return { status: 400, body: { ok: false, error: 'ticketId is required' } };
  }
  const requiredPerm = payload?.status !== undefined ? 'resolve_tickets' : 'run_diagnostics';
  const guard = await checkMutationAuth(req, requiredPerm, payload?.shop_id || null);
  if (!guard.allowed) {
    return { status: guard.status, body: { ok: false, error: guard.error } };
  }
  try {
    const db = await getDb();
    if (ticketId.startsWith('TKT-')) {
      const ticket=await db.collection('fault_tickets').findOne({ticket_id:ticketId});
      if (!ticket) return {status:404,body:{ok:false,error:'Unknown ticket'}};
      if (ticket.status==='Resolved & Verified') return {status:409,body:{ok:false,error:'Ticket already closed'}};
      if (payload.status==='Resolved & Verified' && ticket.diagnostics?.some(d=>!d.passed))
        return {status:409,body:{ok:false,error:'Complete the device checks first'}};
    }
    const allowed = {};
    if (payload.status !== undefined) allowed.status = payload.status;
    if (payload.diagnostics !== undefined) allowed.diagnostics = payload.diagnostics;
    if (payload.notes !== undefined) allowed.notes = payload.notes;
    if (payload.blocks_observations !== undefined) {
      allowed.blocks_observations = Boolean(payload.blocks_observations);
    }
    allowed.updated_at = new Date().toISOString();

    await db
      .collection('fault_tickets')
      .updateOne(
        { ticket_id: ticketId },
        {
          $set: allowed,
          $setOnInsert: {
            ticket_id: ticketId,
            shop_id: payload.shop_id || 'SHOP-001',
            device_id: payload.device_id || 'PIR-01',
            title: payload.title || ticketId,
            severity: payload.severity || 'High',
            created_at: new Date().toISOString(),
          },
        },
        { upsert: true }
      );

    const updated = await db
      .collection('fault_tickets')
      .findOne({ ticket_id: ticketId }, { projection: { _id: 0 } });
    return { status: 200, body: { ok: true, ticket: updated } };
  } catch (err) {
    return { status: 503, body: { ok: false, error: err?.message || 'Failed to update ticket' } };
  }
}

export async function handleNotifyFaults(payload) {
  const { faults = [], trigger = 'auto' } = payload || {};
  const openFaults = Array.isArray(faults)
    ? faults.filter((f) => f && f.status !== 'Resolved' && f.status !== 'Closed')
    : [];

  const results = [];
  for (const fault of openFaults) {
    const res = await sendTechnicianFaultEmail(fault, { trigger });
    results.push({ ticket_id: fault.ticket_id, ...res });
  }

  return {
    status: 200,
    body: {
      ok: true,
      checked: openFaults.length,
      results,
      mailer: getMailerStatus(),
    },
  };
}

export async function handleSyncAwsEvents(payload) {
  const { events = [], faults = [] } = payload || {};
  const openFaults = Array.isArray(faults)
    ? faults.filter((f) => f && f.status !== 'Resolved' && f.status !== 'Closed')
    : [];

  const emailNotifications = [];
  for (const fault of openFaults) {
    const emailRes = await sendTechnicianFaultEmail(fault, { trigger: 'auto' });
    emailNotifications.push({ ticket_id: fault.ticket_id, ...emailRes });
  }

  try {
    const db = await getDb();
    const now = new Date().toISOString();

    if (Array.isArray(events) && events.length > 0) {
      const ops = events.slice(0, 500).map((ev) => ({
        updateOne: {
          filter: { event_id: ev.event_id },
          update: { $set: { ...ev, synced_at: now } },
          upsert: true,
        },
      }));
      await db.collection('pest_events').bulkWrite(ops, { ordered: false });
    }

    if (Array.isArray(faults) && faults.length > 0) {
      const fOps = faults.map((f) => ({
        updateOne: {
          filter: { ticket_id: f.ticket_id },
          update: { $setOnInsert: { ...f, synced_at: now } },
          upsert: true,
        },
      }));
      await db.collection('fault_tickets').bulkWrite(fOps, { ordered: false });
    }

    return {
      status: 200,
      body: {
        ok: true,
        syncedEvents: events.length,
        syncedFaults: faults.length,
        emailNotifications,
      },
    };
  } catch (err) {
    return {
      status: 503,
      body: {
        ok: false,
        error: err?.message || 'Sync failed',
        emailNotifications,
      },
    };
  }
}
