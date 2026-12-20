import { toIstDate } from '../utils/shopAnalytics';
import { confidenceText, isChartSighting } from '../utils/sighting';
import React, { useMemo, useState } from 'react';
import {
  Globe,
  Store,
  BarChart3,
  Cloud,
  Users,
  Wrench,
  Eye,
  CheckCircle2,
  AlertTriangle,
  Server,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import AppShell from '../components/AppShell';
import NightVisionSnapshot from '../components/NightVisionSnapshot';
import { useGrobot } from '../context/GrobotContext';
import { CLOUD_CONFIG, PEST_META } from '../data/mockGrobotData';

export default function AdminPortal() {
  const {
    shops,
    events,
    tickets,
    logs,
    cloudState,
    syncCloudData,
    ensureEventImage,
    preloadShopImages,
  } = useGrobot();
  const [activeTab, setActiveTab] = useState('overview');
  const [shopFilter, setShopFilter] = useState('ALL');
  const [selectedEvent, setSelectedEvent] = useState(null);

  // Raw AWS summaries predate review decisions. Count the same reviewed rows as My Shop.
  const chartEvents = useMemo(() => events.filter(isChartSighting), [events]);
  const totalConfirmed = chartEvents.length;
  const openTickets = tickets.filter((t) => t.status !== 'Resolved & Verified');
  const ready = cloudState.hasLoadedOnce;
  const missing = cloudState.missingShops || [];
  const status = cloudState.error ? 'Sync failed' : cloudState.loading ? 'Syncing…'
    : missing.length ? (shops.length - missing.length) + ' of ' + shops.length + ' stores loaded'
    : cloudState.partial ? 'Partial sync' : 'Live AWS';
  const faultsFor = shop => shop.devices.filter(d => !['Working', 'Status Unavailable'].includes(d.status));
  const healthyShops = shops.filter(s => s.devices.length && s.devices.every(d => d.status === 'Working')).length;
  const affected = shops.filter(s => faultsFor(s).length).length;

  const shopBarData = useMemo(() => shops.filter(s => !missing.includes(s.shop_id)).map(s => {
    const rows = chartEvents.filter(e => e.shop_id === s.shop_id);
    const pir = rows.filter(e => e.trigger_source === 'PIR').length;
    return { shop: s.shop_id, confirmed: rows.length, patrol: rows.length - pir, pir };
  }), [shops, chartEvents, missing]);

  const speciesChartData = useMemo(() => Object.entries(PEST_META).map(([key, meta]) => {
    const rows = chartEvents.filter(e => e.pest_type === key);
    const pir = rows.filter(e => e.trigger_source === 'PIR').length;
    return { key, name: meta.label, camera: rows.length - pir, pir, total: rows.length };
  }), [chartEvents]);

  const pirZoneHotspots = useMemo(() => {
    const map = new Map();
    chartEvents.forEach((ev) => {
      if (ev.trigger_source === 'PIR' && ev.pir_device_id) {
        const cur = map.get(ev.pir_device_id) || {
          id: ev.pir_device_id,
          location: ev.location,
          count: 0,
        };
        cur.count += 1;
        map.set(ev.pir_device_id, cur);
      }
    });
    return Array.from(map.values()).sort((a, b) => a.id.localeCompare(b.id));
  }, [chartEvents]);

  const dailyTimeline = useMemo(() => {
    const byDate = new Map();
    chartEvents.forEach(event => {
      const day = toIstDate(event.observed_at)?.toISOString().slice(0, 10);
      if (day) byDate.set(day, (byDate.get(day) || 0) + 1);
    });
    return [...byDate.keys()].sort().map(day => ({
      date: new Date(day).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }),
      count: byDate.get(day),
    }));
  }, [chartEvents]);

  const filteredEvents = events.filter((ev) =>
    shopFilter === 'ALL' ? true : ev.shop_id === shopFilter
  );

  const navItems = [
    { id: 'overview', label: 'Multi-Store Overview', icon: Globe },
    { id: 'shops', label: 'Shop Management', icon: Store },
    { id: 'analytics', label: 'Pest Records & Photos', icon: BarChart3 },
    { id: 'users', label: 'Users & Maintenance', icon: Users, badge: openTickets.length },
  ];

  const topbarRight = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
      <span className="badge badge-info">
        <Cloud size={13} />
        {CLOUD_CONFIG.region}
      </span>
      <span className={'badge ' + (status === 'Live AWS' ? 'badge-success' : 'badge-warning')}>
        {status === 'Live AWS' ? totalConfirmed + ' confirmed sightings' : status}
      </span>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        disabled={cloudState.loading}
        onClick={() => syncCloudData({ shopId: null, days: cloudState.days || 'all', forceRefresh: true })}
      >
        <RefreshCw size={13} />
        {cloudState.loading ? 'Syncing...' : 'Sync AWS'}
      </button>
    </div>
  );

  return (
    <AppShell
      navItems={navItems}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      title="GROBOT Central Administration"
      subtitle={`Multi-store oversight across ${shops.length} retail nodes · S3: ${CLOUD_CONFIG.s3Bucket}`}
      topbarRight={topbarRight}
    >
      {missing.length > 0 && <p role="status">Totals exclude {missing.join(', ')}. Use Sync AWS to retry.</p>}
      {!ready && !cloudState.error && <p role="status">Loading store records…</p>}
      {ready && <>
      {/* TAB 1: MULTI-STORE OVERVIEW */}
      {activeTab === 'overview' && (
        <>
          <div className="grid-4">
            <div className="kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">Monitored Stores</span>
                <div className="kpi-icon">
                  <Store size={18} />
                </div>
              </div>
              <div className="kpi-value">{shops.length}</div>
              <div className="kpi-foot">{healthyShops} healthy · {affected} need attention · {shops.length - healthyShops - affected} unverified</div>
            </div>

            <div className="kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">Confirmed Detections</span>
                <div className="kpi-icon warning">
                  <BarChart3 size={18} />
                </div>
              </div>
              <div className="kpi-value">{totalConfirmed}</div>
              <div className="kpi-foot">From loaded stores ({events.length} events loaded)</div>
            </div>

            <div className="kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">Open Fault Tickets</span>
                <div className={`kpi-icon ${openTickets.length > 0 ? 'danger' : ''}`}>
                  <Wrench size={18} />
                </div>
              </div>
              <div className="kpi-value">{openTickets.length}</div>
              <div className="kpi-foot">
                {openTickets.length > 0 ? `${openTickets[0].shop_id} (${openTickets[0].device_id})` : 'No open tickets'}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-top">
                <span className="kpi-label">Cloud Pipeline</span>
                <div className="kpi-icon info">
                  <Server size={18} />
                </div>
              </div>
              <div className="kpi-value" style={{ fontSize: '20px' }}>
                {status}
              </div>
              <div className="kpi-foot">Last update {cloudState.lastSyncedAt} IST</div>
            </div>
          </div>

          <div className="grid-2">
            <div className="card">
              <div className="card-header">
                <div>
                  <div className="card-title">Confirmed Detections by Shop (Live DB)</div>
                  <div className="card-desc">
                    Total {totalConfirmed} across {shopBarData.length} shops
                  </div>
                </div>
              </div>
              <div style={{ width: '100%', height: 270 }}>
                <ResponsiveContainer>
                  <BarChart data={shopBarData} margin={{ top: 8, right: 12, left: 6, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                    <XAxis dataKey="shop" tick={{ fontSize: 12 }} label={{ value: 'Shops', position: 'insideBottom', offset: -12, fontSize: 12.5, fontWeight: 600, fill: '#334155' }} />
                    <YAxis label={{ value: 'Number of Pest Sightings', angle: -90, position: 'insideLeft', fontSize: 12.5, fontWeight: 600, fill: '#334155' }} />
                    <Tooltip />
                    <Legend verticalAlign="top" height={30} />
                    <Bar dataKey="patrol" stackId="a" name="Camera Patrol" fill="#2c7e5e" />
                    <Bar dataKey="pir" stackId="a" name="Area-Triggered" fill="#0f4630" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <div className="card-title">Pest Species Breakdown</div>
                  <div className="card-desc">
                    {speciesChartData.map((s) => `${s.name}: ${s.total}`).join(' · ')}
                  </div>
                </div>
              </div>
              <div style={{ width: '100%', height: 270 }}>
                <ResponsiveContainer>
                  <BarChart data={speciesChartData} margin={{ top: 8, right: 12, left: 6, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                    <XAxis dataKey="name" tick={{ fontSize: 12 }} label={{ value: 'Pest Type', position: 'insideBottom', offset: -12, fontSize: 12.5, fontWeight: 600, fill: '#334155' }} />
                    <YAxis label={{ value: 'Number of Pest Sightings', angle: -90, position: 'insideLeft', fontSize: 12.5, fontWeight: 600, fill: '#334155' }} />
                    <Tooltip />
                    <Legend verticalAlign="top" height={30} />
                    <Bar dataKey="camera" name="Camera Patrol" fill="#3ca078" />
                    <Bar dataKey="pir" name="Area-Triggered" fill="#114b33" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {dailyTimeline.length > 0 && (
            <div className="card">
              <div className="card-header">
                <div>
                  <div className="card-title">Daily Confirmed Events Across All Shops</div>
                  <div className="card-desc">Multi-store daily sighting trend (IST)</div>
                </div>
              </div>
              <div style={{ width: '100%', height: 240 }}>
                <ResponsiveContainer>
                  <LineChart data={dailyTimeline} margin={{ top: 8, right: 14, left: 6, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                    <XAxis dataKey="date" tick={{ fontSize: 12 }} label={{ value: 'Time Period', position: 'insideBottom', offset: -12, fontSize: 12.5, fontWeight: 600, fill: '#334155' }} />
                    <YAxis label={{ value: 'Number of Pest Sightings', angle: -90, position: 'insideLeft', fontSize: 12.5, fontWeight: 600, fill: '#334155' }} />
                    <Tooltip />
                    <Line type="monotone" dataKey="count" name="Confirmed Events" stroke="#0f4630" strokeWidth={2.5} dot={{ r: 2.5 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Area Hotspot Distribution (All Shops)</div>
                <div className="card-desc">
                  Computed from live area-triggered events in DynamoDB
                </div>
              </div>
              <span className="badge badge-neutral">Area Detectors Only</span>
            </div>
            <div className="grid-4">
              {pirZoneHotspots.map((z) => (
                <div
                  key={z.id}
                  style={{
                    padding: '14px',
                    borderRadius: '10px',
                    border: '1px solid var(--border-light)',
                    background: 'var(--bg-subtle)',
                  }}
                >
                  <div className="mono" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--grobot-emerald)' }}>
                    {z.id}
                  </div>
                  <div style={{ fontWeight: 700, fontSize: '14px', marginTop: '4px' }}>{z.location}</div>
                  <div style={{ marginTop: '10px', fontSize: '13px', color: 'var(--danger)' }}>
                    Confirmed Detections: <strong>{z.count}</strong>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* TAB 2: SHOP MANAGEMENT */}
      {activeTab === 'shops' && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">Shop Management</div>
              <div className="card-desc">
                Confirmed sightings and equipment status across all stores
              </div>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Shop ID &amp; Name</th>
                  <th>Owner / Area</th>
                  <th>Confirmed Detections</th>
                  <th>Last Sync (IST)</th>
                  <th>Unit Health</th>
                </tr>
              </thead>
              <tbody>
                {shops.map((s) => {
                  const faultedDevs = faultsFor(s);
                  const working = s.devices.filter(d => d.status === 'Working').length;
                  const unavailable = missing.includes(s.shop_id);
                  return (
                    <tr key={s.shop_id}>
                      <td>
                        <div className="mono" style={{ fontWeight: 700, color: 'var(--grobot-forest)' }}>
                          {s.shop_id}
                        </div>
                        <div style={{ fontWeight: 600 }}>{s.name}</div>
                      </td>
                      <td>
                        <div>{s.owner}</div>
                        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{s.area}</div>
                      </td>
                      <td className="mono" style={{ fontWeight: 700 }}>
                        {unavailable ? '—' : shopBarData.find(row => row.shop === s.shop_id)?.confirmed ?? 0}
                      </td>
                      <td className="mono" style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                        {unavailable ? 'Retry sync' : cloudState.lastSyncedAt}
                      </td>
                      <td>
                        {faultedDevs.length > 0 ? (
                          <span className="badge badge-danger" style={{whiteSpace:'normal'}}>
                            <AlertTriangle size={13} />
                            {faultedDevs.map(d => d.id + ' · ' + d.status).join(', ')}
                          </span>
                        ) : unavailable ? <span className="badge badge-warning">Sync unavailable</span>
                          : !working ? <span className="badge badge-neutral">No device reports</span>
                          : working === s.devices.length ? <span className="badge badge-success">
                              <CheckCircle2 size={13} /> All {working} units working</span>
                          : <span className="badge badge-info">{working} working · {s.devices.length - working} unreported</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PEST RECORDS & S3 PHOTOS */}
      {activeTab === 'analytics' && (
        <>
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Live S3 Captured Evidence Gallery</div>
                <div className="card-desc">
                  Actual JPEG snapshots stored in AWS S3 ({CLOUD_CONFIG.s3Bucket})
                </div>
              </div>
            </div>
            <div className="grid-4">
              {filteredEvents
                .filter((ev) => ev.image_url)
                .slice(0, 4)
                .map((ev) => {
                  const sp = ev.pest_type ? PEST_META[ev.pest_type] : null;
                  return (
                    <div
                      key={`admin-gal-${ev.event_id}`}
                      onClick={() => setSelectedEvent(ev)}
                      style={{
                        border: '1px solid var(--border-light)',
                        borderRadius: '12px',
                        padding: '10px',
                        cursor: 'pointer',
                        background: 'var(--bg-subtle)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }}
                    >
                      <NightVisionSnapshot event={ev} compact />
                      <div style={{ fontSize: '13px', fontWeight: 700 }}>
                        {ev.shop_id} · {sp ? `${sp.emoji} ${sp.label}` : ev.event_id}
                      </div>
                      <div className="mono" style={{ fontSize: '11.5px', color: 'var(--text-muted)' }}>
                        {ev.event_id} · {confidenceText(ev)}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Cross-Shop Pest Event Explorer ({filteredEvents.length} events)</div>
                <div className="card-desc">
                  Live records from DynamoDB paired with signed S3 JPEG images
                </div>
              </div>
              <select
                className="select-input"
                value={shopFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setShopFilter(val);
                  if (val !== 'ALL') preloadShopImages(val);
                }}
              >
                <option value="ALL">All Shops ({events.length})</option>
                {shops.map((s) => (
                  <option key={s.shop_id} value={s.shop_id}>
                    {s.shop_id} — {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Shop</th>
                    <th>Event ID</th>
                    <th>Source / Location</th>
                    <th>Species</th>
                    <th>Confidence</th>
                    <th>Observed At</th>
                    <th>Preview</th>
                    <th>S3 Image</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEvents.map((ev) => {
                    const sp = ev.pest_type ? PEST_META[ev.pest_type] : null;
                    return (
                      <tr key={ev.event_id}>
                        <td className="mono" style={{ fontWeight: 700 }}>{ev.shop_id}</td>
                        <td className="mono" style={{ fontSize: '12px' }}>{ev.event_id}</td>
                        <td>
                          <div>{ev.location}</div>
                          <div className="mono" style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {ev.trigger_source} {ev.pir_device_id ? `· ${ev.pir_device_id}` : ''}
                          </div>
                        </td>
                        <td>
                          {sp ? `${sp.emoji} ${sp.label}` : <span className="badge badge-neutral">Other</span>}
                        </td>
                        <td className="mono">{confidenceText(ev)}</td>
                        <td className="mono" style={{ fontSize: '12px' }}>
                          {ev.observed_at?.replace('T', ' ').slice(0, 19)}
                        </td>
                        <td>
                          <button
                            type="button"
                            onClick={async () => {
                              setSelectedEvent(ev);
                              const enriched = await ensureEventImage(ev);
                              if (enriched?.image_url) setSelectedEvent(enriched);
                            }}
                            style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer' }}
                          >
                            <NightVisionSnapshot event={ev} thumb />
                          </button>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={async () => {
                              setSelectedEvent(ev);
                              const enriched = await ensureEventImage(ev);
                              if (enriched?.image_url) setSelectedEvent(enriched);
                            }}
                          >
                            <Eye size={13} />
                            Inspect
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Recent Cloud Ingestion &amp; Fault Events</div>
                <div className="card-desc">Derived directly from live DynamoDB events &amp; faults</div>
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Shop</th>
                    <th>Source</th>
                    <th>Outcome</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => (
                    <tr key={log.id}>
                      <td className="mono">{log.time}</td>
                      <td className="mono" style={{ fontWeight: 700 }}>{log.shop}</td>
                      <td>{log.stage}</td>
                      <td>
                        <span
                          className={`badge ${
                            log.outcome === 'SAVED'
                              ? 'badge-success'
                              : log.outcome === 'FAULT'
                                ? 'badge-danger'
                                : 'badge-warning'
                          }`}
                        >
                          {log.outcome}
                        </span>
                      </td>
                      <td className="mono" style={{ fontSize: '12px' }}>{log.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* TAB 4: USERS & MAINTENANCE OVERSIGHT */}
      {activeTab === 'users' && (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Role-Based Access Directory</div>
                <div className="card-desc">Store authorization boundaries</div>
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>User / Role</th>
                    <th>Scope</th>
                    <th>Permissions</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>
                      <strong>Shubham Negi</strong>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Administrator</div>
                    </td>
                    <td>All {shops.length} Stores</td>
                    <td>Multi-store monitoring, shop &amp; user management, cloud oversight</td>
                  </tr>
                  <tr>
                    <td>
                      <strong>Store Owners (8 Shops)</strong>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Shopkeepers</div>
                    </td>
                    <td>Assigned Shop Only</td>
                    <td>Pest detection summary, store notifications, captured photos</td>
                  </tr>
                  <tr>
                    <td>
                      <strong>Karthik Rao (Tech-01)</strong>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Technician</div>
                    </td>
                    <td>Maintenance Queue</td>
                    <td>Hardware fault tickets, diagnostics, repair verification</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Live Fault Tickets</div>
                <div className="card-desc">Active maintenance items from DynamoDB</div>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {tickets.length === 0 ? (
                <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>No fault tickets found in cloud.</p>
              ) : (
                tickets.map((t) => (
                  <div
                    key={t.ticket_id}
                    style={{
                      padding: '12px 14px',
                      borderRadius: '10px',
                      border: '1px solid var(--border-light)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '13.5px' }}>
                        {t.shop_id} ({t.device_id}) · {t.fault_code || t.ticket_id}
                      </div>
                      <div style={{ fontSize: '12.5px', color: 'var(--text-secondary)' }}>{t.title}</div>
                    </div>
                    <span
                      className={`badge ${
                        t.status === 'Resolved & Verified'
                          ? 'badge-success'
                          : t.severity === 'High' || t.severity === 'Critical'
                            ? 'badge-danger'
                            : 'badge-warning'
                      }`}
                    >
                      {t.status}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {selectedEvent && (
        <div className="modal-backdrop" onClick={() => setSelectedEvent(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <div>
                <div className="card-title">
                  {selectedEvent.shop_id} · {selectedEvent.event_id}
                </div>
                <div className="card-desc">ML confidence · {confidenceText(selectedEvent)}</div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedEvent(null)}
              >
                Close
              </button>
            </div>
            <NightVisionSnapshot event={selectedEvent} />
          </div>
        </div>
      )}
      </>}
    </AppShell>
  );
}
