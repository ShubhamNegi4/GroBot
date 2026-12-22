import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { SHOP_DIRECTORY, STORE_MONITORING_UNITS } from '../data/mockGrobotData';
import {
  fetchAllCloudData,
  fetchAdminData,
  fetchShopImages,
  fetchMongoBootstrap,
  fetchMongoState,
  fetchWorkflowConfig,
  saveMongoReview,
  createMongoTicket,
  updateMongoTicket,
  syncMongoAwsSnapshot,
  notifyTechnicianFaults,
  mongoSignIn,
  mongoFetchMe,
  mongoLogout,
  getStoredAuthToken,
  setStoredAuthToken,
} from '../services/grobotApi';

import { mlScore, confidenceText } from '../utils/sighting';

const GrobotContext = createContext(null);

// The five-second camera demo used scripted labels. Keep these 38 records
// in the AWS archive, but omit them from dashboard counts, photos and exports.
const cameraDemoIds = new Set([
  746, 748, 749, 750, 751, 752, 753, 754, 755, 756,
  757, 758, 759, 760, 761, 762, 763, 764, 765, 766,
  767, 768, 769, 770, 771, 772, 773, 774, 775, 776,
  777, 778, 779, 780, 781, 786, 787, 788,
].map(n => `SHOP-001-F${n}`));
const cameraDemoStart = Date.parse('2026-12-18T17:11:00+05:30');
const cameraDemoEnd = Date.parse('2026-12-18T17:16:00+05:30');

function isCameraDemo(row) {
  if (row.shop_id !== 'SHOP-001' || !cameraDemoIds.has(row.event_id)) return false;
  const captured = Date.parse(row.observed_at);
  return captured >= cameraDemoStart && captured < cameraDemoEnd &&
    row.trigger_source !== 'PIR' && String(row.detection_mode).toUpperCase() !== 'ML';
}

function normalizeReviewStatus(status) {
  const s = String(status || '').trim();
  if (s === 'Seen' || s === 'Acknowledged' || s === 'To Check') return 'To Check';
  if (s === 'Reviewed' || s === 'Resolved' || s === 'Checked') return 'Checked';
  if (s === 'False detection' || s === 'False Alert' || s === 'False Notice' || s === 'Incorrect Detection') {
    return 'Incorrect Detection';
  }
  return 'New';
}

export function normalizeAreaName(rawLocation, pirDeviceId) {
  const loc = String(rawLocation || '').trim();
  const lower = loc.toLowerCase();

  if (lower.includes('camera_patrol') || lower === 'general store aisle') {
    return 'camera_patrol';
  }
  if (!pirDeviceId && loc) return loc.split(/ [–-] /)[0];
  if (lower.includes('dairy') || pirDeviceId === 'PIR-01') return 'Dairy Section';
  if (lower.includes('grocery') || lower.includes('bottom shelf') || pirDeviceId === 'PIR-02') {
    return 'Grocery Section';
  }
  if (lower.includes('storage') || lower.includes('grain') || lower.includes('rice') || pirDeviceId === 'PIR-03') {
    return 'Storage Room';
  }
  if (lower.includes('back') || lower.includes('drain') || lower.includes('entrance') || pirDeviceId === 'PIR-04') {
    return 'Back Entrance';
  }
  if (!loc) return 'camera_patrol';
  return loc.split(' – ')[0].split(' - ')[0].trim();
}

function mapTicketStatusToEquipmentCondition(ticketStatus) {
  if (ticketStatus === 'Investigating') return 'Technician Assigned';
  if (ticketStatus === 'Repairing') return 'Under Maintenance';
  if (ticketStatus === 'Resolved & Verified') return 'Working';
  return 'Needs Repair';
}

function buildDeviceListForShop(shopId, healthItems, mergedTickets) {
  return STORE_MONITORING_UNITS.map((unit) => {
    const h = healthItems.find((x) => x.shop_id === shopId && x.device_id === unit.id);
    const activeTicket = mergedTickets.find(
      (t) =>
        t.shop_id === shopId &&
        t.device_id === unit.id &&
        t.status !== 'Resolved & Verified'
    );

    if (activeTicket) {
      return {
        id: unit.id,
        type: unit.formalName,
        area: unit.area,
        pin: unit.location,
        status: mapTicketStatusToEquipmentCondition(activeTicket.status),
        lastCheck: activeTicket.reported_at || 'Recent',
        faultTitle: activeTicket.title,
        ticketStatus: activeTicket.status,
      };
    }

    if (h) {
      const isFault = h.reported_condition === 'FAULT' || h.status === 'attention';
      return {
        id: unit.id,
        type: unit.formalName,
        area: unit.area,
        pin: unit.location,
        status: isFault ? 'Needs Repair' : 'Working',
        lastCheck: h.last_seen ? new Date(h.last_seen).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Recent',
        faultTitle: isFault ? 'Attention needed' : null,
        ticketStatus: null,
      };
    }

    return {
      id: unit.id,
      type: unit.formalName,
      area: unit.area,
      pin: unit.location,
      status: 'Status Unavailable',
      lastCheck: 'Unavailable',
      faultTitle: null,
      ticketStatus: null,
    };
  });
}

function mapCloudFaultToTicket(f, shops) {
  const shopObj = shops.find((s) => s.shop_id === f.shop_id);
  const unitMeta = STORE_MONITORING_UNITS.find((u) => u.id === f.device_id);
  const rawStatus = String(f.status || 'OPEN').toUpperCase();
  const statusMap = {
    OPEN: 'Open',
    INVESTIGATING: 'Investigating',
    REPAIRING: 'Repairing',
    RESOLVED: 'Resolved & Verified',
  };
  const normStatus = statusMap[rawStatus] || f.status || 'Open';
  const severity =
    String(f.severity || 'HIGH').charAt(0).toUpperCase() +
    String(f.severity || 'HIGH').slice(1).toLowerCase();

  return {
    ticket_id: f.ticket_key || `FLT-${f.shop_id}-${f.device_id}`,
    shop_id: f.shop_id,
    shop_name: shopObj?.name || f.shop_id,
    device_id: f.device_id || 'UNKNOWN',
    formal_unit_name: unitMeta?.formalName || 'Store Detector',
    formal_area: unitMeta?.area || 'Store Floor',
    component: `${f.device_type || 'Unit'} (${f.device_id})`,
    pin_interface: f.device_type === 'PIR' ? 'Area Motion Detector (ESP32)' : 'Central Pi 5 Unit',
    severity,
    status: normStatus,
    fault_code: f.fault_code || 'DEVICE_FAULT',
    occurrence_count: f.occurrence_count || 1,
    first_seen: f.first_seen || null,
    title: `${unitMeta?.area || 'Store'} unit needs a check`,
    technical_title: `${f.device_id} ${f.fault_code ? f.fault_code.replace(/_/g, ' ') : 'Hardware Fault'} (${f.occurrence_count || 1}x)`,
    description: `Unusual activity reported for the ${unitMeta?.area || 'store'} unit. Our technician is automatically notified by email to check and fix it.`,
    reported_at: f.last_seen
      ? new Date(f.last_seen).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
      : 'Recent',
    assigned_to: 'Karthik Rao (Tech-01)',
    blocks_observations: normStatus !== 'Resolved & Verified',
    diagnostics: [
      { id: 'd1', label: `Inspect ${f.device_id} physical wiring & power supply`, passed: normStatus === 'Resolved & Verified' },
      { id: 'd2', label: `Verify ${f.device_id} clean signal readings in cloud health`, passed: normStatus === 'Resolved & Verified' },
      { id: 'd3', label: 'Confirm normal event pipeline upload without fault code', passed: normStatus === 'Resolved & Verified' },
    ],
    notes: f.resolved_at
      ? `Resolved at ${f.resolved_at}`
      : `Cloud ticket key: ${f.ticket_key} · Occurrences: ${f.occurrence_count || 1}`,
  };
}

export function GrobotProvider({ children }) {
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(() => Boolean(getStoredAuthToken()));
  const customShopRef = useRef(null);
  const [shops, setShops] = useState(() =>
    SHOP_DIRECTORY.map((s) => ({
      ...s,
      confirmedTotal: 0,
      pirCount: 0,
      patrolCount: 0,
      lastHeartbeat: 'Loading...',
      devices: buildDeviceListForShop(s.shop_id, [], []),
    }))
  );
  const [events, setEvents] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [logs, setLogs] = useState([]);

  const [reviewOverrides, setReviewOverrides] = useState({});
  const [ticketOverrides, setTicketOverrides] = useState({});

  const [workflowConfig, setWorkflowConfig] = useState({
    users: {
      adminName: 'Shubham Negi',
      defaultShopId: 'SHOP-001',
      defaultShopkeeperName: 'Ramesh Nair',
      defaultTechnicianName: 'Karthik Rao (Tech-01)',
    },
    maintenance: {
      autoBlockObservations: true,
      defaultSeverity: 'High',
      requireAllChecks: true,
      cooldownSeconds: 120,
    },
  });

  const [cloudState, setCloudState] = useState({
    loading: true,
    hasLoadedOnce: false,
    error: null,
    lastSyncedAt: null,
    days: 'all',
    totalEvents: 0,
    summary: null,
    globalDiagnostics: null,
    shopDiagnostics: null,
    deviceHealth: [],
    mongoConnected: false,
    mongoError: null,
  });

  const viewerRef = useRef(null);
  const [restoreError, setRestoreError] = useState(false);
  // A late login response must never replace a newer shop or refresh.
  const syncSequence = useRef(0);
  const syncCloudData = useCallback(
    async ({ shopId = null, days = 'all', forceRefresh = false } = {}) => {
      const viewer = viewerRef.current;
      if (!viewer || !getStoredAuthToken()) return;
      if (viewer.role === 'admin') shopId = null;
      if (viewer.role === 'shopkeeper') {
        if (!viewer.shopId) return;
        shopId = viewer.shopId;
      }
      const sequence = ++syncSequence.current;
      setCloudState((prev) => ({ ...prev, loading: true, error: null, days }));
      try {
        const [awsBundle, mongoState, cfgRes] = await Promise.all([
          viewer.role === 'admin'
            ? fetchAdminData(SHOP_DIRECTORY.map(s => s.shop_id), forceRefresh)
            : fetchAllCloudData({ shopId, days, forceRefresh, technician: viewer.role==='technician' }).catch((err) => ({
            shops: [],
            summary: null,
            globalDiagnostics: null,
            shopDiagnostics: null,
            events: [],
            eventsTotal: 0,
            images: [],
            faults: [],
            deviceHealth: [],
            warnings: [err?.message || 'Cloud unavailable'],
          })),
          fetchMongoState(shopId).catch((err) => ({
            ok: false,
            connected: false,
            error: err?.message,
          })),
          shopId ? null : fetchWorkflowConfig().catch(() => null),
        ]);

        if (sequence !== syncSequence.current) return;

        // Read the large Mongo event archive only when the primary read failed.
        const primaryReady = awsBundle.eventsLoaded;
        const mongoBoot = primaryReady
          ? { ...mongoState, shopDetails: mongoState?.shops || [] }
          : await fetchMongoBootstrap(shopId).catch(() => null);
        if (sequence !== syncSequence.current) return;
        if (!primaryReady && !mongoBoot?.connected) {
          throw new Error('Cloud records unavailable. Please refresh.');
        }

        if (viewer.role === 'admin' && (!mongoBoot?.ok || !mongoBoot?.connected)) {
          throw new Error('Unable to verify review and ticket status.');
        }
        const activeConfig = cfgRes?.ok ? cfgRes : workflowConfig;
        if (cfgRes?.ok) {
          setWorkflowConfig(cfgRes);
        }

        const mongoConnected = Boolean(mongoBoot?.ok && mongoBoot?.connected);
        const bundle = primaryReady
          ? awsBundle
          : {
              shops: mongoBoot.shops || [],
              summary: mongoBoot.summary || null,
              globalDiagnostics: mongoBoot.globalDiagnostics || null,
              shopDiagnostics: mongoBoot.shopDiagnostics || null,
              events: mongoBoot.events || [],
              eventsTotal: mongoBoot.events?.length || 0,
              images: [],
              faults: [],
              deviceHealth: [],
              warnings: awsBundle.warnings || [],
            };

        if (shopId) {
          for (const key of ['events', 'faults', 'deviceHealth', 'images']) {
            bundle[key] = bundle[key].filter(row => row.shop_id === shopId ||
              (!row.shop_id && row.event_id?.startsWith(shopId + '-F')));
          }
        }
        const mongoRes = mongoBoot;
        const mongoReviewMap = { ...reviewOverrides };
        if (mongoConnected && Array.isArray(mongoRes.reviews)) {
          mongoRes.reviews.forEach((r) => {
            if (r.event_id && r.review_status) {
              mongoReviewMap[r.event_id] = normalizeReviewStatus(r.review_status);
            }
          });
        }
        const mongoTickets = mongoConnected && Array.isArray(mongoRes.tickets)
          ? mongoRes.tickets.filter(t => !shopId || t.shop_id === shopId) : [];

        const hasCloudData =
          primaryReady ||
          Boolean(bundle.summary) ||
          Boolean(bundle.globalDiagnostics) ||
          bundle.events.length > 0 ||
          bundle.faults.length > 0;

        if (!hasCloudData && bundle.warnings?.length > 0) {
          throw new Error(bundle.warnings[0]);
        }

        const imageByEventId = new Map();
        bundle.images.forEach((img) => {
          if (img.event_id && img.image_url) {
            imageByEventId.set(img.event_id, img.image_url);
          }
        });

        const shopMap = new Map();
        SHOP_DIRECTORY.forEach((s) => shopMap.set(s.shop_id, { ...s }));
        if (mongoConnected && Array.isArray(mongoRes.shopDetails)) {
          mongoRes.shopDetails.forEach((ms) => {
            if (ms?.shop_id) {
              shopMap.set(ms.shop_id, { ...(shopMap.get(ms.shop_id) || {}), ...ms });
            }
          });
        }
        if (customShopRef.current?.shop_id) {
          const cs = customShopRef.current;
          shopMap.set(cs.shop_id, { ...(shopMap.get(cs.shop_id) || {}), ...cs });
        }
        const shopIds = shopId ? [shopId] : Array.from(
          new Set([
            ...(bundle.shops.length > 0 ? bundle.shops : []),
            ...Array.from(shopMap.keys()),
          ])
        );
        const byShop = bundle.summary?.by_shop || {};
        // A stale fallback snapshot can still contain this deleted sighting.
        const scopedEvents = bundle.events.filter(ev =>
          (!shopId || ev.shop_id === shopId) &&
          !(ev.shop_id === 'SHOP-001' && ev.event_id === 'SHOP-001-F878' &&
            Date.parse(ev.observed_at) === Date.parse('2026-12-21T17:27:39+05:30'))
        );
        const visibleEvents = scopedEvents.filter(ev => !isCameraDemo(ev));
        const hiddenCount = scopedEvents.length - visibleEvents.length;

        const tempShops = shopIds.map((sid) => {
          return (
            shopMap.get(sid) || {
              shop_id: sid,
              name: `Store ${sid}`,
              owner: 'Store Owner',
              area: 'Retail Store',
            }
          );
        });

        const mappedFaults = bundle.faults.map((f) => {
          const base = mapCloudFaultToTicket(f, tempShops);
          base.assigned_to = activeConfig?.users?.defaultTechnicianName || base.assigned_to;
          const dbTicket = mongoTickets.find((mt) => mt.ticket_id === base.ticket_id);
          const ov = ticketOverrides[base.ticket_id];
          return dbTicket ? { ...base, ...dbTicket } : ov ? { ...base, ...ov } : base;
        });

        const awsTicketIds = new Set(mappedFaults.map((t) => t.ticket_id));
        mongoTickets.forEach((mt) => {
          if (!awsTicketIds.has(mt.ticket_id)) {
            mappedFaults.unshift(mt);
          }
        });

        const mergedShops = tempShops.map((meta) => {
          const shopEventsSubset = visibleEvents.filter((e) => e.shop_id === meta.shop_id);
          const pirCount = shopEventsSubset.filter((e) => e.trigger_source === 'PIR').length;
          const camCount = shopEventsSubset.filter((e) => e.trigger_source !== 'PIR').length;
          return {
            ...meta,
            confirmedTotal: hiddenCount && meta.shop_id === 'SHOP-001'
              ? shopEventsSubset.length
              : byShop[meta.shop_id] ?? shopEventsSubset.length,
            pirCount,
            patrolCount: camCount,
            lastHeartbeat: bundle.missingShops?.includes(meta.shop_id) ? null : 'Synced',
            devices: buildDeviceListForShop(meta.shop_id, bundle.deviceHealth, mappedFaults),
          };
        });

        const mapEvent = (ev) => {
          const triggerSrc = ev.trigger_source === 'PIR' ? 'PIR' : 'CAMERA_PATROL';
          const rawLoc = ev.zone_name || ev.location || '';
          const normalizedArea = normalizeAreaName(rawLoc, ev.pir_device_id);
          const localOverride = mongoReviewMap[ev.event_id];
          const rawPest = ev.pest_type ? String(ev.pest_type).toUpperCase() : null;
          const normalizedPest = rawPest
            ? ['RAT', 'COCKROACH', 'LIZARD', 'SNAKE', 'CAT'].includes(rawPest)
              ? rawPest
              : 'OTHER'
            : null;

          // Check if event falls during an active fault period of the originating unit
          const activeDeviceFault = mappedFaults.find((t) => {
            if (t.shop_id !== ev.shop_id || t.status === 'Resolved & Verified') return false;
            const matchesDevice =
              (ev.pir_device_id && t.device_id === ev.pir_device_id) ||
              (ev.camera_id && t.device_id === ev.camera_id);
            if (!matchesDevice || !t.first_seen) return false;
            return new Date(ev.observed_at).getTime() >= new Date(t.first_seen).getTime();
          });

          const source = ev.data_source || null;
          return {
            event_id: ev.event_id,
            event_key: `confirmed#${ev.event_id}`,
            shop_id: ev.shop_id,
            camera_id: ev.camera_id || 'CAM-01',
            pir_device_id: ev.pir_device_id || null,
            trigger_source: triggerSrc,
            location: normalizedArea === 'camera_patrol' ? 'General Store Area' : normalizedArea,
            normalized_area: normalizedArea,
            location_detail: rawLoc.split(/ [–-] /).slice(1).join(' · '),
            status: ev.status || 'PEST_DETECTED',
            pest_type: normalizedPest,
            confidence: mlScore(ev),
            bbox_xyxy: ev.bbox_xyxy ?? null,
            data_source: source,
            model_version: ev.model_version || null,
            observed_at: ev.observed_at,
            image_url: ev.status === 'PEST_DETECTED' ? imageByEventId.get(ev.event_id) || null : null,
            detection_mode: ev.detection_mode || 'CLOUD',
            is_test_record: source === 'SIMULATED' || String(ev.detection_mode || '').toUpperCase() === 'SIMULATED',
            suppressed_by_fault: Boolean(activeDeviceFault),
            review_status: normalizeReviewStatus(localOverride || ev.review_status || 'New'),
            verified_product_damage: null, // Never claim product damage unless verified in DB
          };
        };
        const mappedEvents = visibleEvents.map(mapEvent);

        // The snapshot is a fallback data source and retains the original rows.
        if (viewer.role === 'admin' && primaryReady && !bundle.missingShops?.length && mongoConnected && scopedEvents.length > 0) {
          syncMongoAwsSnapshot({ events: scopedEvents.slice(0, 100).map(mapEvent), faults: mappedFaults }).catch(() => {});
        }

        const openFaultsForEmail = mappedFaults.filter(
          (t) => !t.ticket_id.startsWith('TKT-') && t.status !== 'Resolved & Verified'
        );
        if (viewer.role === 'admin' && openFaultsForEmail.length > 0) {
          notifyTechnicianFaults({ faults: openFaultsForEmail, trigger: 'auto' })
            .then((mailRes) => {
              if (sequence !== syncSequence.current || !mailRes?.ok || !Array.isArray(mailRes.results)) return;
              const byTicket = new Map(mailRes.results.map((r) => [r.ticket_id, r]));
              setTickets((prev) =>
                prev.map((t) => {
                  const mr = byTicket.get(t.ticket_id);
                  if (!mr) return t;
                  return {
                    ...t,
                    email_notified: Boolean(mr.sent || mr.alreadySent),
                    email_status: mr,
                  };
                })
              );
            })
            .catch(() => {});
        }

        const liveLogs = [
          ...bundle.faults.map((f, idx) => ({
            id: `FLT-LOG-${idx}`,
            time: f.last_seen ? new Date(f.last_seen).toTimeString().slice(0, 8) : 'Live',
            shop: f.shop_id,
            stage: 'Service Telemetry',
            outcome: String(f.status).toUpperCase() === 'OPEN' ? 'FAULT' : 'SAVED',
            detail: `${f.ticket_key} (${f.occurrence_count || 1} occurrences)`,
          })),
          ...mappedEvents.slice(0, 12).map((ev, idx) => ({
            id: `EV-LOG-${idx}`,
            time: ev.observed_at ? new Date(ev.observed_at).toTimeString().slice(0, 8) : 'Live',
            shop: ev.shop_id,
            stage: ev.trigger_source === 'PIR' ? `Area Detector (${ev.pir_device_id})` : 'Camera Patrol',
            outcome: 'SAVED',
            detail: `${ev.event_id} · ${ev.pest_type || ev.status} (${confidenceText(ev)})`,
          })),
        ];

        setShops(mergedShops);
        setEvents(mappedEvents);
        setTickets(mappedFaults);
        setLogs(liveLogs);
        setCloudState({
          loading: false,
          hasLoadedOnce: true,
          archived: !primaryReady,
          missingShops: bundle.missingShops || [],
          partial: primaryReady && (bundle.warnings.length > 0 || !mongoConnected),
          error: null,
          lastSyncedAt: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
          days,
          totalEvents: hiddenCount ? mappedEvents.length : bundle.summary?.confirmed_events ?? bundle.eventsTotal,
          summary: bundle.summary,
          globalDiagnostics: bundle.globalDiagnostics,
          shopDiagnostics: bundle.shopDiagnostics,
          deviceHealth: bundle.deviceHealth,
          mongoConnected,
          mongoError: mongoConnected ? null : mongoRes?.error || 'MongoDB unavailable',
        });
      } catch (err) {
        if (sequence !== syncSequence.current) return;
        setCloudState((prev) => ({
          ...prev,
          loading: false,
          error: err?.message || 'Unable to load data',
        }));
      }
    },
    [reviewOverrides, ticketOverrides]
  );

  const ensureEventImage = useCallback(async (ev) => {
    if (!ev || ev.image_url || ev.status !== 'PEST_DETECTED') return ev;
    try {
      const imgs = await fetchShopImages(ev.shop_id, 100, ev.event_id);
      const map = new Map(imgs.map((i) => [i.event_id, i.image_url]));
      if (map.size > 0) {
        setEvents((prev) =>
          prev.map((item) =>
            item.status === 'PEST_DETECTED' && map.has(item.event_id)
              ? { ...item, image_url: map.get(item.event_id) }
              : item
          )
        );
      }
      return map.has(ev.event_id) ? { ...ev, image_url: map.get(ev.event_id) } : ev;
    } catch {
      return ev;
    }
  }, []);

  const preloadShopImages = useCallback(async (shopId) => {
    if (!shopId || shopId === 'ALL') return;
    try {
      const imgs = await fetchShopImages(shopId, 100);
      const map = new Map(imgs.map((i) => [i.event_id, i.image_url]));
      if (map.size > 0) {
        setEvents((prev) =>
          prev.map((item) =>
            item.status === 'PEST_DETECTED' && map.has(item.event_id)
              ? { ...item, image_url: map.get(item.event_id) }
              : item
          )
        );
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  const ROLE_PERMISSIONS_MAP = {
    admin: [
      'view_all_shops',
      'manage_users',
      'manage_shops',
      'view_cloud_logs',
      'review_sightings',
      'manage_tickets',
      'create_ticket',
      'resolve_tickets',
      'run_diagnostics',
      'switch_portal',
    ],
    shopkeeper: ['view_own_shop', 'review_sightings', 'view_equipment', 'create_ticket'],
    technician: ['view_faults', 'view_equipment', 'run_diagnostics', 'resolve_tickets', 'create_ticket'],
  };

  const hasPermission = (permission) => {
    if (!user) return false;
    const perms = user.permissions || ROLE_PERMISSIONS_MAP[user.role] || [];
    return perms.includes(permission);
  };

  const clearSession = () => {
    syncSequence.current++;
    viewerRef.current = null;
    customShopRef.current = null;
    setStoredAuthToken('');
    setUser(null);
    setRestoreError(false);
    setReviewError('');
    savingReviews.current = new Set();
    setAuthChecking(false);
    setShops([]);
    setEvents([]);
    setTickets([]);
    setLogs([]);
    setReviewOverrides({});
    setTicketOverrides({});
    setCloudState({ loading: false, hasLoadedOnce: false, days: 'all', error: null });
  };

  const startSession = ({ user: account, shop, token }) => {
    if (!ROLE_PERMISSIONS_MAP[account?.role] ||
        (account.role === 'shopkeeper' && !/^SHOP-00[1-8]$/.test(account.shop_id))) {
      throw new Error('Account needs a valid shop assignment.');
    }
    if (token) setStoredAuthToken(token);
    if (!getStoredAuthToken()) throw new Error('Session storage unavailable.');
    const viewer = {
      restoredSession: !token,
      role: account.role, name: account.name, username: account.username, email: account.email,
      shopId: account.shop_id, shop: shop || null,
      permissions: account.permissions || ROLE_PERMISSIONS_MAP[account.role], mode: 'mongo',
    };
    customShopRef.current = shop || null;
    viewerRef.current = viewer;
    setUser(viewer);
    setAuthChecking(false);
    void syncCloudData();
    return viewer;
  };

  useEffect(() => {
    let active = true;
    const token = getStoredAuthToken();
    const onStorage = (event) => {
      if (event.key === 'grobot_auth_token_v1' || event.key == null) window.location.reload();
    };
    window.addEventListener('grobot:expired', clearSession);
    window.addEventListener('storage', onStorage);
    if (token) {
      mongoFetchMe().then(result => {
        if (active && token === getStoredAuthToken()) startSession(result);
      }).catch(err => {
        if (!active || token !== getStoredAuthToken()) return;
        if ([401, 403].includes(err.status)) clearSession();
        else {
          setRestoreError(true);
          setAuthChecking(false);
        }
      });
    } else setAuthChecking(false);
    return () => {
      active = false;
      syncSequence.current++;
      window.removeEventListener('grobot:expired', clearSession);
      window.removeEventListener('storage', onStorage);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const signInWithMongo = async (credentials) => startSession(await mongoSignIn(credentials));

  const logout = () => {
    mongoLogout().catch(() => {});
    clearSession();
  };

  const refreshData = () => syncCloudData({ days: cloudState.days || 'all', forceRefresh: true });

  const savingReviews = useRef(new Set());
  const [reviewError, setReviewError] = useState('');
  const updateEventReview = async (eventId, reviewStatus) => {
    if (!hasPermission('review_sightings')) return;
    const norm = normalizeReviewStatus(reviewStatus);
    const evObj = events.find((e) => e.event_id === eventId);
    if (!evObj || (user.role === 'shopkeeper' && evObj.shop_id !== user.shopId)) return false;
    const pending = savingReviews.current;
    if (pending.has(eventId)) return false;
    pending.add(eventId);
    setReviewError('');
    try {
      const result = await saveMongoReview({
        event_id: eventId, shop_id: evObj.shop_id, review_status: norm, updated_by: user.name,
      });
      if (user !== viewerRef.current) return false;
      if (!result?.ok) throw new Error('Review failed');
      setReviewOverrides(prev => ({ ...prev, [eventId]: norm }));
      setEvents(prev => prev.map(ev => ev.event_id === eventId ? { ...ev, review_status: norm } : ev));
      return true;
    } catch {
      if (user === viewerRef.current) setReviewError('Could not save your review. Please try again.');
      return false;
    } finally {
      pending.delete(eventId);
    }
  };

  const ticketBusy = useRef(false);
  const ticketEpoch = useRef(0);
  const installTickets = useCallback((rows) => {
    setTickets(rows);
    setShops(prev=>prev.map(shop=>({...shop,
      devices:buildDeviceListForShop(shop.shop_id, cloudState.deviceHealth || [],rows)})));
    setEvents(prev=>prev.map(ev=>{
      const fault=rows.some(t=>t.shop_id===ev.shop_id && t.status!=='Resolved & Verified' &&
        (t.device_id===ev.pir_device_id || t.device_id===ev.camera_id) &&
        t.first_seen && Date.parse(ev.observed_at)>=Date.parse(t.first_seen));
      return fault===ev.suppressed_by_fault?ev:{...ev,suppressed_by_fault:fault};
    }));
  },[cloudState.deviceHealth]);

  // Poll only the small state endpoint, never the image feed.
  useEffect(()=>{
    if(!user || cloudState.loading) return;
    let stopped=false, running=false;
    async function poll(){
      if(document.hidden || running || ticketBusy.current) return;
      const epoch=ticketEpoch.current;
      running=true;
      try {
        const result=await fetchMongoState(user.shopId);
        if(stopped || ticketBusy.current || epoch!==ticketEpoch.current || !result.ok || !result.connected) return;
        const fresh=result.tickets.filter(t=>!user.shopId || t.shop_id===user.shopId);
        const ids=new Set(tickets.map(t=>t.ticket_id));
        const merged=tickets.map(t=>({...t,...fresh.find(r=>r.ticket_id===t.ticket_id)}));
        const next=[...fresh.filter(t=>!ids.has(t.ticket_id)),...merged];
        if(JSON.stringify(next)!==JSON.stringify(tickets)) installTickets(next);
      } catch { /* Retain last saved state during a network interruption. */ }
      finally {running=false;}
    }
    const id=setInterval(poll,30000);
    document.addEventListener('visibilitychange',poll);
    return ()=>{stopped=true;clearInterval(id);document.removeEventListener('visibilitychange',poll);};
  },[user,tickets,cloudState.loading,installTickets]);

  async function persistTicket(t,patch){
    if(ticketBusy.current) return false;
    ticketBusy.current=true;
    ticketEpoch.current++;
    try{
      const response=patch ? await updateMongoTicket(t.ticket_id,{...patch,shop_id:t.shop_id,
        device_id:t.device_id,title:t.title,severity:t.severity}) : await createMongoTicket(t);
      if(!response?.ok || !response.ticket || response.persistedToMongo===false) throw Error();
      if(viewerRef.current!==user) return false;
      const saved={...t,...response.ticket};
      installTickets(patch?tickets.map(row=>row.ticket_id===t.ticket_id?saved:row):[saved,...tickets]);
      return true;
    }catch{
      window.alert('Could not save the service request. Refresh and try again.');
      return false;
    }finally{ticketBusy.current=false;}
  }
  const toggleTicketDiagnostic=(id,diag)=>{
    const t=tickets.find(row=>row.ticket_id===id);
    if(t) return persistTicket(t,{diagnostics:t.diagnostics.map(d=>d.id===diag?{...d,passed:!d.passed}:d)});
  };
  const updateTicketStatus=(id,status,note)=>{
    const t=tickets.find(row=>row.ticket_id===id);
    if(t) return persistTicket(t,{status,notes:note||t.notes,
      blocks_observations:status==='Resolved & Verified'?false:t.blocks_observations});
  };
  const createFaultTicket = ({ shop_id, device_id, component, severity, title, description }) => {
    const shopObj = shops.find((s) => s.shop_id === shop_id);
    const unitMeta = STORE_MONITORING_UNITS.find((u) => u.id === device_id);
    const shouldBlock =
      workflowConfig?.maintenance?.autoBlockObservations !== false &&
      ((severity || workflowConfig?.maintenance?.defaultSeverity) === 'Critical' ||
        (severity || workflowConfig?.maintenance?.defaultSeverity) === 'High');

    const newTicket = {
      ticket_id: `TKT-${crypto.randomUUID()}`,
      shop_id,
      shop_name: shopObj ? shopObj.name : shop_id,
      device_id,
      formal_unit_name: unitMeta?.formalName || 'Store Detector',
      formal_area: unitMeta?.area || 'Store Floor',
      component,
      pin_interface: 'Store Service Request',
      severity: severity || workflowConfig?.maintenance?.defaultSeverity || 'High',
      status: 'Open',
      title,
      description,
      reported_at: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      assigned_to: workflowConfig?.users?.defaultTechnicianName || 'Karthik Rao (Tech-01)',
      technician_email: workflowConfig?.users?.defaultTechnicianEmail || 'tech01@grobot.retail',
      blocks_observations: shouldBlock,
      diagnostics: [
        { id: 'd1', label: `Inspect ${device_id} wiring & power`, passed: false },
        { id: 'd2', label: `Run live ${device_id} test check`, passed: false },
        { id: 'd3', label: 'Confirm clean readings in cloud', passed: false },
      ],
      notes: 'Service request submitted by shopkeeper.',
      email_notified: false,
      trigger: 'manual',
    };
    return persistTicket(newTicket);
  };

  const downloadCsvReport = (shopId) => {
    const rows = events.filter((e) => !shopId || e.shop_id === shopId);
    const header = 'observed_at,shop_id,event_id,status,pest_type,location,confidence,review_status';
    const lines = rows.map((r) =>
      [
        r.observed_at,
        r.shop_id,
        r.event_id,
        r.status,
        r.pest_type || '',
        `"${(r.location || '').replace(/"/g, '""')}"`,
        r.confidence,
        r.review_status,
      ].join(',')
    );
    const csv = [header, ...lines].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `grobot-${shopId || 'all'}-pest-report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <GrobotContext.Provider
      value={{
        user,
        authChecking,
        hasPermission,
        cloudState,
        workflowConfig,
        syncCloudData,
        ensureEventImage,
        preloadShopImages,
        signInWithMongo,
        logout,
        restoreError,
        refreshData,
        downloadCsvReport,
        shops,
        events,
        tickets,
        logs,
        reviewError,
        updateEventReview,
        toggleTicketDiagnostic,
        updateTicketStatus,
        createFaultTicket,
      }}
    >
      {children}
    </GrobotContext.Provider>
  );
}

export function useGrobot() {
  const ctx = useContext(GrobotContext);
  if (!ctx) throw new Error('useGrobot must be used inside GrobotProvider');
  return ctx;
}
