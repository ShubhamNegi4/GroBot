import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { SHOP_DIRECTORY, STORE_MONITORING_UNITS } from '../data/mockGrobotData';
import {
  fetchAllCloudData,
  fetchShopImages,
  awsSessionLogin,
  awsSessionLogout,
  fetchMongoBootstrap,
  fetchMongoState,
  fetchWorkflowConfig,
  saveMongoReview,
  createMongoTicket,
  updateMongoTicket,
  syncMongoAwsSnapshot,
  notifyTechnicianFaults,
  mongoSignIn,
  mongoSignUp,
  mongoFetchMe,
  mongoLogout,
  getStoredAuthToken,
  setStoredAuthToken,
  setDemoModeActive,
} from '../services/grobotApi';

const REVIEW_STORAGE_KEY = 'grobot_local_reviews_v3';
const TICKET_STORAGE_KEY = 'grobot_local_ticket_overrides_v3';

const GrobotContext = createContext(null);

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function normalizeReviewStatus(status) {
  const s = String(status || '').trim();
  if (s === 'Seen' || s === 'Acknowledged' || s === 'To Check') return 'To Check';
  if (s === 'Resolved' || s === 'Checked') return 'Checked';
  if (s === 'False Alert' || s === 'False Notice' || s === 'Incorrect Detection') {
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

function buildDeviceListForShop(shopId, healthItems, mergedTickets, hasCloudData) {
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

    if (!hasCloudData) {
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
    }

    return {
      id: unit.id,
      type: unit.formalName,
      area: unit.area,
      pin: unit.location,
      status: 'Working',
      lastCheck: 'Active',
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
      devices: buildDeviceListForShop(s.shop_id, [], [], false),
    }))
  );
  const [events, setEvents] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [logs, setLogs] = useState([]);

  const [reviewOverrides, setReviewOverrides] = useState(() => loadJson(REVIEW_STORAGE_KEY, {}));
  const [ticketOverrides, setTicketOverrides] = useState(() => loadJson(TICKET_STORAGE_KEY, {}));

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

  useEffect(() => {
    try {
      localStorage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(reviewOverrides));
    } catch {
      // ignore
    }
  }, [reviewOverrides]);

  useEffect(() => {
    try {
      localStorage.setItem(TICKET_STORAGE_KEY, JSON.stringify(ticketOverrides));
    } catch {
      // ignore
    }
  }, [ticketOverrides]);

  const syncSequence = useRef(0);
  const syncCloudData = useCallback(
    async ({ shopId = null, days = 'all', forceRefresh = false, preview = false } = {}) => {
      const sequence = ++syncSequence.current;
      setCloudState((prev) => ({ ...prev, loading: true, error: null, days }));
      try {
        const [awsBundle, mongoState, cfgRes] = await Promise.all([
          fetchAllCloudData({ shopId, days, forceRefresh, preview }).catch((err) => ({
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
          preview ? null : fetchMongoState(shopId).catch((err) => ({
            ok: false,
            connected: false,
            error: err?.message,
          })),
          preview ? null : fetchWorkflowConfig().catch(() => null),
        ]);

        if (sequence !== syncSequence.current) return;
        // An empty event page is valid. Only load the snapshot on a failed read.
        const needsSnapshot = !preview && !awsBundle.eventsAvailable;
        const snapshot = needsSnapshot
          ? await fetchMongoBootstrap(shopId).catch(() => null)
          : null;
        if (sequence !== syncSequence.current) return;
        const mongoBoot = snapshot?.ok && snapshot.connected ? snapshot : mongoState;
        const activeConfig = cfgRes?.ok ? cfgRes : workflowConfig;
        if (cfgRes?.ok) {
          setWorkflowConfig(cfgRes);
        }

        const mongoConnected = Boolean(mongoBoot?.ok && mongoBoot?.connected);
        const bundle = snapshot?.ok && snapshot.connected && Array.isArray(snapshot.events)
          ? {
              ...awsBundle,
              shops: snapshot.shops || awsBundle.shops,
              events: snapshot.events,
              eventsTotal: snapshot.events.length,
              summary: awsBundle.summary || snapshot.summary || null,
              globalDiagnostics: awsBundle.globalDiagnostics || snapshot.globalDiagnostics || null,
              shopDiagnostics: awsBundle.shopDiagnostics || snapshot.shopDiagnostics || null,
            }
          : awsBundle;

        const mongoRes = mongoBoot;
        const mongoReviewMap = { ...reviewOverrides };
        if (mongoConnected && Array.isArray(mongoRes.reviews)) {
          mongoRes.reviews.forEach((r) => {
            if (r.event_id && r.review_status) {
              mongoReviewMap[r.event_id] = normalizeReviewStatus(r.review_status);
            }
          });
        }
        const mongoTickets = mongoConnected && Array.isArray(mongoRes.tickets) ? mongoRes.tickets : [];

        const hasCloudData =
          bundle.eventsAvailable ||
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
        const shopIds = Array.from(
          new Set([
            ...(bundle.shops.length > 0 ? bundle.shops : []),
            ...Array.from(shopMap.keys()),
          ])
        );
        const byShop = bundle.summary?.by_shop || {};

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
          const shopEventsSubset = bundle.events.filter((e) => e.shop_id === meta.shop_id);
          const pirCount = shopEventsSubset.filter((e) => e.trigger_source === 'PIR').length;
          const camCount = shopEventsSubset.filter((e) => e.trigger_source !== 'PIR').length;
          return {
            ...meta,
            confirmedTotal: byShop[meta.shop_id] ?? shopEventsSubset.length,
            pirCount,
            patrolCount: camCount,
            lastHeartbeat: 'Synced',
            devices: buildDeviceListForShop(meta.shop_id, bundle.deviceHealth, mappedFaults, hasCloudData),
          };
        });

        const mappedEvents = bundle.events.map((ev) => {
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

          return {
            event_id: ev.event_id,
            event_key: `confirmed#${ev.event_id}`,
            shop_id: ev.shop_id,
            camera_id: ev.camera_id || 'CAM-01',
            pir_device_id: ev.pir_device_id || null,
            trigger_source: triggerSrc,
            location: normalizedArea === 'camera_patrol' ? 'General Store Area' : normalizedArea,
            normalized_area: normalizedArea,
            status: ev.status || 'PEST_DETECTED',
            pest_type: normalizedPest,
            confidence: typeof ev.confidence === 'number' ? ev.confidence : 0.9,
            observed_at: ev.observed_at,
            image_url: ev.status === 'PEST_DETECTED' ? imageByEventId.get(ev.event_id) || null : null,
            detection_mode: ev.detection_mode || 'CLOUD',
            is_test_record: String(ev.detection_mode || '').toUpperCase() === 'SIMULATED',
            suppressed_by_fault: Boolean(activeDeviceFault),
            review_status: normalizeReviewStatus(localOverride || 'New'),
            verified_product_damage: null, // Never claim product damage unless verified in DB
          };
        });

        if (awsBundle.eventsAvailable && mongoConnected && mappedEvents.length > 0) {
          syncMongoAwsSnapshot({ events: mappedEvents.slice(0, 100), faults: mappedFaults }).catch(() => {});
        }

        const openFaultsForEmail = mappedFaults.filter(
          (t) => t.status !== 'Resolved & Verified'
        );
        if (!preview && openFaultsForEmail.length > 0) {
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
            detail: `${ev.event_id} · ${ev.pest_type || ev.status} (${Math.round(ev.confidence * 100)}%)`,
          })),
        ];

        setShops(mergedShops);
        setEvents(mappedEvents);
        setTickets(mappedFaults);
        setLogs(liveLogs);
        setCloudState({
          loading: false,
          hasLoadedOnce: !preview,
          error: null,
          lastSyncedAt: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
          days,
          totalEvents: bundle.summary?.confirmed_events ?? bundle.eventsTotal,
          summary: bundle.summary,
          globalDiagnostics: bundle.globalDiagnostics,
          shopDiagnostics: bundle.shopDiagnostics,
          deviceHealth: bundle.deviceHealth,
          mongoConnected,
          mongoError: preview || mongoConnected ? null : mongoRes?.error || 'MongoDB unavailable',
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
      const imgs = await fetchShopImages(ev.shop_id, 100);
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

  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      const token = getStoredAuthToken();
      if (token) {
        try {
          const meRes = await mongoFetchMe();
          const me = meRes?.user || meRes;
          if (active && me) {
            setDemoModeActive(false);
            customShopRef.current = meRes?.shop || null;
            const restored = {
              role: me.role,
              name: me.name,
              username: me.username,
              email: me.email,
              shopId: me.shop_id || 'SHOP-001',
              shop: meRes?.shop || null,
              permissions: me.permissions || [],
              mode: 'mongo',
            };
            setUser(restored);
            await syncCloudData({
              shopId: restored.role === 'shopkeeper' ? restored.shopId : null,
              days: 'all',
            });
            if (active) setAuthChecking(false);
            return;
          }
        } catch {
          setStoredAuthToken('');
        }
      }
      if (active) setAuthChecking(false);
      if (active) await syncCloudData({ preview: true });
    };
    restoreSession();
    return () => {
      active = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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

  const signInWithMongo = async ({ identifier, password }) => {
    const res = await mongoSignIn({ identifier, password });
    setStoredAuthToken(res.token);
    setDemoModeActive(false);
    customShopRef.current = res.shop || null;
    const signedUser = {
      role: res.user.role,
      name: res.user.name,
      username: res.user.username,
      email: res.user.email,
      shopId: res.user.shop_id || 'SHOP-001',
      shop: res.shop || null,
      permissions: res.user.permissions || ROLE_PERMISSIONS_MAP[res.user.role] || [],
      mode: 'mongo',
    };
    setUser(signedUser);
    await syncCloudData({
      shopId: signedUser.role === 'shopkeeper' ? signedUser.shopId : null,
      days: 'all',
    });
    return signedUser;
  };

  const signUpWithMongo = async ({
    name,
    username,
    email,
    password,
    role,
    shop_id,
    store_name,
    store_area,
    phone,
  }) => {
    const res = await mongoSignUp({
      name,
      username,
      email,
      password,
      role,
      shop_id,
      store_name,
      store_area,
      phone,
    });
    setStoredAuthToken(res.token);
    setDemoModeActive(false);
    customShopRef.current = res.shop || null;
    const createdUser = {
      role: res.user.role,
      name: res.user.name,
      username: res.user.username,
      email: res.user.email,
      shopId: res.user.shop_id || 'SHOP-001',
      shop: res.shop || null,
      permissions: res.user.permissions || ROLE_PERMISSIONS_MAP[res.user.role] || [],
      mode: 'mongo',
    };
    setUser(createdUser);
    await syncCloudData({
      shopId: createdUser.role === 'shopkeeper' ? createdUser.shopId : null,
      days: 'all',
    });
    return createdUser;
  };

  // Demo fallback login (used when user opens Demo Portal in the corner or when login fails)
  const login = async ({ role, name, shopId }) => {
    const chosenShop = shopId || 'SHOP-001';
    customShopRef.current = null;
    setStoredAuthToken('');
    setDemoModeActive(true);
    setUser({
      role,
      name,
      shopId: chosenShop,
      permissions: ROLE_PERMISSIONS_MAP[role] || [],
      mode: 'demo',
    });
    await syncCloudData({
      shopId: role === 'shopkeeper' ? chosenShop : null,
      days: 'all',
    });
  };

  const loginWithAwsCredentials = async ({ username, password }) => {
    const me = await awsSessionLogin(username, password);
    const rawRole = String(me?.role || '').toLowerCase();
    const role = rawRole.includes('admin')
      ? 'admin'
      : rawRole.includes('tech')
        ? 'technician'
        : 'shopkeeper';
    const shopId = me?.shop_id || (Array.isArray(me?.shop_ids) && me.shop_ids[0]) || 'SHOP-001';
    setStoredAuthToken('');
    setDemoModeActive(true);
    setUser({
      role,
      name: me?.username || username,
      shopId,
      permissions: ROLE_PERMISSIONS_MAP[role] || [],
      mode: 'cloud',
    });
    await syncCloudData({ shopId: role === 'shopkeeper' ? shopId : null, days: 'all' });
  };

  const logout = () => {
    mongoLogout();
    customShopRef.current = null;
    setStoredAuthToken('');
    setDemoModeActive(false);
    awsSessionLogout();
    setUser(null);
    syncCloudData({ preview: true });
  };

  const resetLocalOverrides = () => {
    localStorage.removeItem(REVIEW_STORAGE_KEY);
    localStorage.removeItem(TICKET_STORAGE_KEY);
    setReviewOverrides({});
    setTicketOverrides({});
    syncCloudData({
      shopId: user?.role === 'shopkeeper' ? user.shopId : null,
      days: cloudState.days || 'all',
      forceRefresh: true,
    });
  };

  const updateEventReview = (eventId, reviewStatus) => {
    if (!hasPermission('review_sightings')) return;
    const norm = normalizeReviewStatus(reviewStatus);
    const evObj = events.find((e) => e.event_id === eventId);
    if (user?.role === 'shopkeeper' && evObj?.shop_id && evObj.shop_id !== user.shopId) return;
    setReviewOverrides((prev) => ({ ...prev, [eventId]: norm }));
    setEvents((prev) =>
      prev.map((ev) => (ev.event_id === eventId ? { ...ev, review_status: norm } : ev))
    );
    saveMongoReview({
      event_id: eventId,
      shop_id: evObj?.shop_id || user?.shopId || null,
      review_status: norm,
      updated_by: user?.name || 'shopkeeper',
    }).catch(() => {});
  };

  const toggleTicketDiagnostic = (ticketId, diagId) => {
    setTickets((prev) =>
      prev.map((t) => {
        if (t.ticket_id !== ticketId) return t;
        const nextDiags = t.diagnostics.map((d) =>
          d.id === diagId ? { ...d, passed: !d.passed } : d
        );
        setTicketOverrides((o) => ({
          ...o,
          [ticketId]: { ...(o[ticketId] || {}), diagnostics: nextDiags },
        }));
        updateMongoTicket(ticketId, {
          diagnostics: nextDiags,
          shop_id: t.shop_id,
          device_id: t.device_id,
          title: t.title,
          severity: t.severity,
        }).catch(() => {});
        return { ...t, diagnostics: nextDiags };
      })
    );
  };

  const updateTicketStatus = (ticketId, nextStatus, resolutionNote) => {
    setTickets((prev) =>
      prev.map((t) => {
        if (t.ticket_id !== ticketId) return t;
        const patch = {
          status: nextStatus,
          notes: resolutionNote || t.notes,
          blocks_observations: nextStatus === 'Resolved & Verified' ? false : t.blocks_observations,
        };
        setTicketOverrides((o) => ({
          ...o,
          [ticketId]: { ...(o[ticketId] || {}), ...patch },
        }));
        updateMongoTicket(ticketId, {
          ...patch,
          shop_id: t.shop_id,
          device_id: t.device_id,
          title: t.title,
          severity: t.severity,
        }).catch(() => {});
        setShops((prevShops) =>
          prevShops.map((s) =>
            s.shop_id === t.shop_id
              ? {
                  ...s,
                  devices: s.devices.map((d) =>
                    d.id === t.device_id
                      ? {
                          ...d,
                          status: mapTicketStatusToEquipmentCondition(nextStatus),
                          lastCheck: 'Just updated',
                          ticketStatus: nextStatus === 'Resolved & Verified' ? null : nextStatus,
                        }
                      : d
                  ),
                }
              : s
          )
        );
        return { ...t, ...patch };
      })
    );
  };

  const createFaultTicket = ({ shop_id, device_id, component, severity, title, description }) => {
    const shopObj = shops.find((s) => s.shop_id === shop_id);
    const unitMeta = STORE_MONITORING_UNITS.find((u) => u.id === device_id);
    const shouldBlock =
      workflowConfig?.maintenance?.autoBlockObservations !== false &&
      ((severity || workflowConfig?.maintenance?.defaultSeverity) === 'Critical' ||
        (severity || workflowConfig?.maintenance?.defaultSeverity) === 'High');

    const newTicket = {
      ticket_id: `TKT-LOCAL-${Math.floor(100 + Math.random() * 899)}`,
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
    setTickets((prev) => [newTicket, ...prev]);
    createMongoTicket(newTicket)
      .then((res) => {
        if (!res?.emailNotification) return;
        setTickets((prev) =>
          prev.map((t) =>
            t.ticket_id === newTicket.ticket_id
              ? {
                  ...t,
                  email_notified: Boolean(res.emailNotification.sent || res.emailNotification.alreadySent),
                  email_status: res.emailNotification,
                }
              : t
          )
        );
      })
      .catch(() => {});
    setShops((prev) =>
      prev.map((s) =>
        s.shop_id === shop_id
          ? {
              ...s,
              devices: s.devices.map((d) =>
                d.id === device_id
                  ? { ...d, status: 'Needs Repair', lastCheck: 'Service requested', faultTitle: title }
                  : d
              ),
            }
          : s
      )
    );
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
        signUpWithMongo,
        login,
        loginWithAwsCredentials,
        logout,
        resetDemoData: resetLocalOverrides,
        downloadCsvReport,
        shops,
        events,
        tickets,
        logs,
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
