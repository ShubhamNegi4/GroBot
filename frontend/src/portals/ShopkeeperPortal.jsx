import React, { useEffect, useMemo, useState } from 'react';
import {
  LayoutDashboard,
  History,
  Cpu,
  CheckCircle2,
  Eye,
  PlusCircle,
  Bug,
  MapPin,
  ArrowRight,
  Wrench,
  ThermometerSnowflake,
  ShoppingBasket,
  Warehouse,
  DoorOpen,
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  ShieldCheck,
  List,
  LayoutGrid,
  X,
  Clock,
  Filter,
} from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  LabelList,
  Legend,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import AppShell from '../components/AppShell';
import NightVisionSnapshot from '../components/NightVisionSnapshot';
import { useGrobot } from '../context/GrobotContext';
import {
  PEST_META,
  STORE_MONITORING_UNITS,
  CONFIGURED_STORE_AREAS,
} from '../data/mockGrobotData';
import {
  formatIstDateTime,
  formatDayMonth,
  getReferenceAnchorMs,
  filterByPeriod,
  computeSightingsComparison,
  buildPestTrendsSeries,
  buildAffectedAreasData,
  getIstHour,
  formatHourWindow,
  buildPestDistributionData,
  buildHourlyActivitySeries,
  computeInspectionProgress,
} from '../utils/shopAnalytics';

function WrappedAreaTick({ x, y, payload }) {
  const text = String(payload?.value || '');
  const words = text.split(' ');
  const lines = [];
  let current = '';
  words.forEach((w) => {
    if ((current + ' ' + w).trim().length > 12 && current) {
      lines.push(current);
      current = w;
    } else {
      current = (current + ' ' + w).trim();
    }
  });
  if (current) lines.push(current);

  return (
    <g transform={`translate(${x},${y})`}>
      {lines.slice(0, 3).map((line, idx) => (
        <text
          key={idx}
          x={0}
          y={12 + idx * 13}
          textAnchor="middle"
          fill="#1e293b"
          fontSize={11.5}
          fontWeight={600}
        >
          {line}
        </text>
      ))}
    </g>
  );
}

function getEquipmentIcon(unitId) {
  if (unitId === 'PIR-01') return ThermometerSnowflake;
  if (unitId === 'PIR-02') return ShoppingBasket;
  if (unitId === 'PIR-03') return Warehouse;
  if (unitId === 'PIR-04') return DoorOpen;
  return Camera;
}

function getEquipmentBadgeStyle(status) {
  switch (status) {
    case 'Working':
      return { bg: '#f0fdf4', color: '#15803d', border: '#bbf7d0' };
    case 'Needs Repair':
      return { bg: '#fef2f2', color: '#dc2626', border: '#fecaca' };
    case 'Technician Assigned':
      return { bg: '#fff7ed', color: '#ea580c', border: '#fed7aa' };
    case 'Under Maintenance':
      return { bg: '#eff6ff', color: '#2563eb', border: '#bfdbfe' };
    default:
      return { bg: '#f1f5f9', color: '#475569', border: '#cbd5e1' };
  }
}

function getReviewBadgeClass(status) {
  if (status === 'Checked') return 'badge-success';
  if (status === 'New') return 'badge-danger';
  if (status === 'To Check') return 'badge-warning';
  return 'badge-neutral';
}

function FaultNotice({ event }) {
  if (!event.suppressed_by_fault) return null;
  return (
    <span style={{
      display: 'inline-block', margin: '4px 0', padding: '3px 8px',
      borderRadius: '6px', color: '#78350f', background: '#fef3c7',
      fontSize: '12px', fontWeight: 700, whiteSpace: 'normal',
    }}>
      Device fault · Review photo
    </span>
  );
}

export default function ShopkeeperPortal() {
  const {
    user,
    cloudState,
    syncCloudData,
    ensureEventImage,
    shops,
    events,
    tickets,
    updateEventReview,
    createFaultTicket,
  } = useGrobot();

  const [activeTab, setActiveTab] = useState('overview');
  const [headerRange, setHeaderRange] = useState('all');

  // Independent homepage card/graph filters
  const [sightingsMode, setSightingsMode] = useState('daily'); // 'daily' | 'weekly' | 'monthly'
  const [areaPeriod, setAreaPeriod] = useState('all'); // 'today' | '7' | '30' | '90' | 'all'
  const [trendMode, setTrendMode] = useState('7d'); // 'today' | 'yesterday' | '7d' | '30d' | '12m' | 'all'
  const [breakdownPeriod, setBreakdownPeriod] = useState('all'); // 'today' | '7' | '30' | '90' | 'all'

  // Unified Sighting History filters, view mode & pagination
  const [historyPestFilter, setHistoryPestFilter] = useState('ALL');
  const [historyAreaFilter, setHistoryAreaFilter] = useState('ALL');
  const [historyDateFilter, setHistoryDateFilter] = useState('7');
  const [historyCustomRange, setHistoryCustomRange] = useState({ start: '', end: '' });
  const [historyStatusFilter, setHistoryStatusFilter] = useState('ALL');
  const [historyHourFilter, setHistoryHourFilter] = useState(null);
  const [historyViewMode, setHistoryViewMode] = useState('list'); // 'list' | 'photo'
  const [historyPage, setHistoryPage] = useState(1);
  const [showHistoryGraphs, setShowHistoryGraphs] = useState(true);
  const [isSmallScreen, setIsSmallScreen] = useState(
    typeof window !== 'undefined' ? window.innerWidth <= 640 : false
  );

  useEffect(() => {
    const onResize = () => setIsSmallScreen(window.innerWidth <= 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Modals
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [galleryModalList, setGalleryModalList] = useState(null);
  const [selectedEquipment, setSelectedEquipment] = useState(null);
  const [faultModalOpen, setFaultModalOpen] = useState(false);
  const [faultForm, setFaultForm] = useState({
    device_id: 'CAM-01',
    severity: 'High',
    title: '',
    description: '',
  });

  const currentShop = shops.find((s) => s.shop_id === user.shopId) || shops[0];
  const isInitialLoading = cloudState.loading && !cloudState.hasLoadedOnce;

  const shopAllEvents = useMemo(
    () => events.filter((e) => e.shop_id === currentShop.shop_id),
    [events, currentShop.shop_id]
  );

  // Preserve captured evidence for review, even during an open device fault.
  const historySightings = useMemo(
    () => shopAllEvents.filter((ev) => ev.status === 'PEST_DETECTED'),
    [shopAllEvents]
  );

  // Fault flags still exclude these observations from the overview and charts.
  const verifiedPestSightings = useMemo(
    () => historySightings.filter((ev) => !ev.suppressed_by_fault),
    [historySightings]
  );

  // Separate No-Pest records so they are never mixed into Pest Sightings
  const noPestRecords = useMemo(
    () => shopAllEvents.filter((e) => e.status !== 'PEST_DETECTED'),
    [shopAllEvents]
  );

  const anchorMs = useMemo(() => getReferenceAnchorMs(shopAllEvents), [shopAllEvents]);

  const headerFilteredPestSightings = useMemo(
    () => filterByPeriod(verifiedPestSightings, headerRange, anchorMs),
    [verifiedPestSightings, headerRange, anchorMs]
  );

  const needsCheckingCount = useMemo(
    () =>
      historySightings.filter(
        (e) => e.review_status === 'New' || e.review_status === 'To Check'
      ).length,
    [historySightings]
  );

  const activeShopFaults = useMemo(
    () =>
      tickets.filter(
        (t) => t.shop_id === currentShop.shop_id && t.status !== 'Resolved & Verified'
      ),
    [tickets, currentShop.shop_id]
  );

  const workingDevicesCount = currentShop.devices.filter((d) => d.status === 'Working').length;
  const hasAnyUnavailable = currentShop.devices.some((d) => d.status === 'Status Unavailable');

  const sightingsComparison = useMemo(
    () => computeSightingsComparison(verifiedPestSightings, sightingsMode, anchorMs),
    [verifiedPestSightings, sightingsMode, anchorMs]
  );

  const affectedAreasData = useMemo(
    () =>
      buildAffectedAreasData(
        verifiedPestSightings,
        areaPeriod === 'all' ? headerRange : areaPeriod,
        anchorMs,
        cloudState.hasLoadedOnce
      ),
    [verifiedPestSightings, areaPeriod, headerRange, anchorMs, cloudState.hasLoadedOnce]
  );

  const topAffectedArea = useMemo(() => {
    if (!cloudState.hasLoadedOnce) return null;
    const top = affectedAreasData[0];
    return top && top.count > 0 ? top.area : 'No sightings';
  }, [affectedAreasData, cloudState.hasLoadedOnce]);

  const pestTrendsData = useMemo(
    () => buildPestTrendsSeries(verifiedPestSightings, shopAllEvents, trendMode, anchorMs),
    [verifiedPestSightings, shopAllEvents, trendMode, anchorMs]
  );

  const pestBreakdownCards = useMemo(() => {
    const effectivePeriod = breakdownPeriod === 'all' ? headerRange : breakdownPeriod;
    const filtered = filterByPeriod(verifiedPestSightings, effectivePeriod, anchorMs);
    const counts = { RAT: 0, COCKROACH: 0, LIZARD: 0, SNAKE: 0, CAT: 0, OTHER: 0 };

    filtered.forEach((ev) => {
      if (ev.pest_type && counts[ev.pest_type] !== undefined) {
        counts[ev.pest_type] += 1;
      } else {
        counts.OTHER += 1;
      }
    });

    const maxCount = Math.max(...Object.values(counts));
    return Object.entries(PEST_META).map(([key, meta]) => ({
      key,
      ...meta,
      count: counts[key],
      isHighest: maxCount > 0 && counts[key] === maxCount,
    }));
  }, [verifiedPestSightings, breakdownPeriod, headerRange, anchorMs]);

  const topSpottedPest = useMemo(() => {
    const withCount = [...pestBreakdownCards].sort((a, b) => b.count - a.count);
    return withCount[0] && withCount[0].count > 0 ? withCount[0] : null;
  }, [pestBreakdownCards]);

  const pestFreeAreas = useMemo(
    () => affectedAreasData.filter((a) => a.count === 0),
    [affectedAreasData]
  );

  const safeDaysSummary = useMemo(() => {
    const monitoredZeroDays = pestTrendsData.filter((pt) => pt.current === 0).length;
    return {
      monitoredZeroDays,
      totalBuckets: pestTrendsData.length,
    };
  }, [pestTrendsData]);

  // No-Pest Detected green statistics chart series
  const noPestChartData = useMemo(() => {
    const dailyMap = new Map();
    noPestRecords.forEach((ev) => {
      const iso = ev.observed_at ? ev.observed_at.slice(0, 10) : null;
      if (!iso) return;
      dailyMap.set(iso, (dailyMap.get(iso) || 0) + 1);
    });
    return Array.from(dailyMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-7)
      .map(([dateStr, count]) => ({
        date: formatDayMonth(dateStr),
        clearChecks: count,
      }));
  }, [noPestRecords]);

  // Recent 5 sightings on homepage
  const recentFiveSightings = useMemo(
    () => headerFilteredPestSightings.slice(0, 5),
    [headerFilteredPestSightings]
  );

  const availableStoreAreas = useMemo(() => {
    const extras = new Set();
    historySightings.forEach((ev) => {
      if (
        ev.normalized_area &&
        ev.normalized_area !== 'camera_patrol' &&
        !CONFIGURED_STORE_AREAS.includes(ev.normalized_area)
      ) {
        extras.add(ev.normalized_area);
      }
    });
    return [...CONFIGURED_STORE_AREAS, ...Array.from(extras).sort()];
  }, [historySightings]);

  // Review history respects date filters independently of chart eligibility.
  const historyDateScopedEvents = useMemo(
    () =>
      filterByPeriod(
        historySightings,
        historyDateFilter,
        anchorMs,
        historyCustomRange
      ),
    [historySightings, historyDateFilter, anchorMs, historyCustomRange]
  );

  // Scoped events before status filter (used by Inspection Progress bar & table filtering)
  const historyBaseBeforeStatus = useMemo(
    () =>
      historyDateScopedEvents.filter((ev) => {
        if (historyPestFilter !== 'ALL' && ev.pest_type !== historyPestFilter) return false;
        if (historyAreaFilter !== 'ALL' && ev.normalized_area !== historyAreaFilter) return false;
        if (historyHourFilter !== null && getIstHour(ev.observed_at) !== historyHourFilter) {
          return false;
        }
        return true;
      }),
    [historyDateScopedEvents, historyPestFilter, historyAreaFilter, historyHourFilter]
  );

  // Confirmed pest events strictly for graphs (excludes Incorrect Detection, faulty & no-pest)
  const historyDoughnutEvents = useMemo(
    () =>
      historyDateScopedEvents.filter((ev) => {
        if (ev.suppressed_by_fault || ev.review_status === 'Incorrect Detection') return false;
        if (historyAreaFilter !== 'ALL' && ev.normalized_area !== historyAreaFilter) return false;
        if (historyHourFilter !== null && getIstHour(ev.observed_at) !== historyHourFilter) {
          return false;
        }
        if (historyStatusFilter === 'NEEDS_CHECK') {
          return ev.review_status === 'New' || ev.review_status === 'To Check';
        }
        if (historyStatusFilter !== 'ALL' && historyStatusFilter !== 'Incorrect Detection') {
          return ev.review_status === historyStatusFilter;
        }
        return true;
      }),
    [historyDateScopedEvents, historyAreaFilter, historyHourFilter, historyStatusFilter]
  );

  const historyHourlyEvents = useMemo(
    () =>
      historyDateScopedEvents.filter((ev) => {
        if (ev.suppressed_by_fault || ev.review_status === 'Incorrect Detection') return false;
        if (historyPestFilter !== 'ALL' && ev.pest_type !== historyPestFilter) return false;
        if (historyAreaFilter !== 'ALL' && ev.normalized_area !== historyAreaFilter) return false;
        if (historyStatusFilter === 'NEEDS_CHECK') {
          return ev.review_status === 'New' || ev.review_status === 'To Check';
        }
        if (historyStatusFilter !== 'ALL' && historyStatusFilter !== 'Incorrect Detection') {
          return ev.review_status === historyStatusFilter;
        }
        return true;
      }),
    [historyDateScopedEvents, historyPestFilter, historyAreaFilter, historyStatusFilter]
  );

  const pestDistribution = useMemo(
    () => buildPestDistributionData(historyDoughnutEvents),
    [historyDoughnutEvents]
  );

  const hourlyActivity = useMemo(
    () =>
      buildHourlyActivitySeries(
        historyHourlyEvents,
        shopAllEvents,
        historyDateFilter,
        historyCustomRange,
        anchorMs
      ),
    [historyHourlyEvents, shopAllEvents, historyDateFilter, historyCustomRange, anchorMs]
  );

  const inspectionProgress = useMemo(
    () => computeInspectionProgress(historyBaseBeforeStatus),
    [historyBaseBeforeStatus]
  );

  // Final filtered records shared by List View and Photo View
  const filteredSightingHistory = useMemo(
    () =>
      historyBaseBeforeStatus.filter((ev) => {
        if (historyStatusFilter === 'NEEDS_CHECK') {
          return ev.review_status === 'New' || ev.review_status === 'To Check';
        }
        if (historyStatusFilter !== 'ALL' && ev.review_status !== historyStatusFilter) {
          return false;
        }
        return true;
      }),
    [historyBaseBeforeStatus, historyStatusFilter]
  );

  const HISTORY_PAGE_SIZE = 10;
  const totalHistoryPages = Math.max(
    1,
    Math.ceil(filteredSightingHistory.length / HISTORY_PAGE_SIZE)
  );
  const currentHistoryPage = Math.min(historyPage, totalHistoryPages);
  const paginatedSightings = useMemo(() => {
    const start = (currentHistoryPage - 1) * HISTORY_PAGE_SIZE;
    return filteredSightingHistory.slice(start, start + HISTORY_PAGE_SIZE);
  }, [filteredSightingHistory, currentHistoryPage]);

  const hasActiveHistoryFilters =
    historyPestFilter !== 'ALL' ||
    historyAreaFilter !== 'ALL' ||
    historyDateFilter !== '7' ||
    historyStatusFilter !== 'ALL' ||
    historyHourFilter !== null ||
    Boolean(historyCustomRange.start || historyCustomRange.end);

  const clearHistoryFilters = () => {
    setHistoryPestFilter('ALL');
    setHistoryAreaFilter('ALL');
    setHistoryDateFilter('7');
    setHistoryCustomRange({ start: '', end: '' });
    setHistoryStatusFilter('ALL');
    setHistoryHourFilter(null);
    setHistoryPage(1);
  };

  const jumpToSightings = ({ pest = 'ALL', area = 'ALL', date = '7', status = 'ALL' } = {}) => {
    setHistoryPestFilter(pest);
    setHistoryAreaFilter(area);
    setHistoryDateFilter(date);
    setHistoryCustomRange({ start: '', end: '' });
    setHistoryStatusFilter(status);
    setHistoryHourFilter(null);
    setHistoryPage(1);
    setActiveTab('sightings');
  };

  const handleOpenSightingModal = async (ev, listForNav = null) => {
    setGalleryModalList(listForNav);
    setSelectedEvent(ev);
    const enriched = await ensureEventImage(ev);
    if (enriched?.image_url) {
      setSelectedEvent(enriched);
    }
  };

  const handleHeaderRangeChange = (next) => {
    setHeaderRange(next);
    const apiDays = next === 'today' || next === '7' ? '7' : next === '30' ? '30' : next === '90' ? '90' : 'all';
    syncCloudData({ shopId: currentShop.shop_id, days: apiDays });
  };

  const handleReportIssue = (e) => {
    e.preventDefault();
    const unitObj = STORE_MONITORING_UNITS.find((u) => u.id === faultForm.device_id);
    createFaultTicket({
      shop_id: currentShop.shop_id,
      device_id: faultForm.device_id,
      component: unitObj ? unitObj.formalName : 'Store Unit',
      severity: faultForm.severity,
      title: faultForm.title.trim() || `Issue reported on ${unitObj?.formalName || 'Equipment'}`,
      description: faultForm.description.trim() || 'Requested technician inspection.',
    });
    setFaultModalOpen(false);
    setFaultForm({ device_id: 'CAM-01', severity: 'High', title: '', description: '' });
  };

  const navItems = [
    { id: 'overview', label: 'My Shop', icon: LayoutDashboard },
    { id: 'sightings', label: 'Sighting History', icon: History, badge: needsCheckingCount },
    { id: 'equipment', label: 'Equipment Status', icon: Cpu, badge: activeShopFaults.length },
  ];

  // Single store account: keep global Time Period selector on My Shop only (Sighting History has its own unified filters)
  const topbarRight =
    activeTab === 'overview' ? (
      <select
        aria-label="Time Period"
        className="select-input"
        value={headerRange}
        onChange={(e) => handleHeaderRangeChange(e.target.value)}
      >
        <option value="today">Today</option>
        <option value="7">Last 7 Days</option>
        <option value="30">Last 30 Days</option>
        <option value="90">Last 90 Days</option>
        <option value="all">All Time</option>
      </select>
    ) : null;

  // Modal prev/next navigation helper
  const galleryIndex =
    galleryModalList && selectedEvent
      ? galleryModalList.findIndex((item) => item.event_id === selectedEvent.event_id)
      : -1;

  return (
    <AppShell
      navItems={navItems}
      activeTab={activeTab}
      onTabChange={setActiveTab}
      title={activeTab === 'overview' ? 'My Shop' : activeTab === 'sightings' ? 'Sighting History' : 'Equipment Status'}
      subtitle={currentShop.name}
      topbarRight={topbarRight}
      onRetrySync={() => syncCloudData({ shopId: currentShop.shop_id, days: 'all', forceRefresh: true })}
    >
      {/* INITIAL LOADING SKELETONS */}
      {isInitialLoading && (
        <>
          <div className="grid-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="skeleton-box" style={{ height: '124px' }} />
            ))}
          </div>
          <div className="skeleton-box" style={{ height: '310px' }} />
          <div className="grid-2">
            <div className="skeleton-box" style={{ height: '270px' }} />
            <div className="skeleton-box" style={{ height: '270px' }} />
          </div>
        </>
      )}

      {/* TAB 1: MY SHOP (FOCUSED ON PEST DETECTION, NO CLUTTER OR TECHNICAL JARGON) */}
      {!isInitialLoading && activeTab === 'overview' && (
        <>
          {/* 1. PEST DETECTION INTRO BANNER */}
          <div
            className="card"
            style={{
              background: 'linear-gradient(135deg, #f0fdf4 0%, #ffffff 70%)',
              borderColor: '#bbf7d0',
              padding: '18px 22px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '16px',
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '12px',
                    fontWeight: 700,
                    color: '#15803d',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    marginBottom: '4px',
                  }}
                >
                  <ShieldCheck size={15} />
                  GROBOT · SMART STORE MONITORING
                </div>
                <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text-primary)' }}>
                  Automated Pest Detection
                </div>
                <div style={{ fontSize: '13.5px', color: 'var(--text-secondary)', marginTop: '3px' }}>
                  GROBOT detects and identifies pests, captures photographic evidence and highlights the areas that need your attention.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => jumpToSightings()}
              >
                View All Sightings <ArrowRight size={14} />
              </button>
            </div>
          </div>

          {/* 2. THREE PEST SUMMARY CARDS */}
          <div className="grid-3">
            <div
              className="stat-card clickable"
              onClick={() => jumpToSightings({ date: sightingsComparison.windowPeriodKey })}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                <div className="stat-card-row">
                  <div className="stat-icon-box blue">
                    <Bug size={22} />
                  </div>
                  <div>
                    <div className="stat-num">{sightingsComparison.count}</div>
                    <div className="stat-label">Pest Sightings</div>
                  </div>
                </div>
                <select
                  aria-label="Sightings Comparison Window"
                  className="select-input"
                  style={{ padding: '4px 6px', fontSize: '11.5px' }}
                  value={sightingsMode}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setSightingsMode(e.target.value)}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <div
                  className="stat-delta"
                  style={{
                    color:
                      sightingsComparison.direction === 'up'
                        ? '#dc2626'
                        : sightingsComparison.direction === 'down'
                          ? '#16a34a'
                          : '#64748b',
                  }}
                >
                  {sightingsComparison.pctText}
                </div>
                <div style={{ width: '64px', height: '26px', flexShrink: 0 }}>
                  <ResponsiveContainer>
                    <LineChart data={sightingsComparison.sparkline}>
                      <Line
                        type="monotone"
                        dataKey="count"
                        stroke={
                          sightingsComparison.direction === 'up'
                            ? '#dc2626'
                            : sightingsComparison.direction === 'down'
                              ? '#16a34a'
                              : '#64748b'
                        }
                        strokeWidth={2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            <div
              className="stat-card clickable"
              onClick={() =>
                jumpToSightings({
                  area: topAffectedArea && topAffectedArea !== 'No sightings' ? topAffectedArea : 'ALL',
                })
              }
            >
              <div className="stat-card-row">
                <div className="stat-icon-box red">
                  <MapPin size={22} />
                </div>
                <div>
                  <div className="stat-num" style={{ fontSize: '20px', lineHeight: 1.2 }}>
                    {topAffectedArea || 'Unavailable'}
                  </div>
                  <div className="stat-label">Most Affected Area</div>
                </div>
              </div>
              <div className="stat-delta" style={{ color: 'var(--text-secondary)' }}>
                Tap to inspect sightings in this area
              </div>
            </div>

            <div
              className="stat-card clickable"
              onClick={() =>
                jumpToSightings({
                  pest: topSpottedPest ? topSpottedPest.key : 'ALL',
                })
              }
            >
              <div className="stat-card-row">
                <div className="stat-icon-box amber" style={{ fontSize: '22px' }}>
                  {topSpottedPest ? topSpottedPest.emoji : <Bug size={22} />}
                </div>
                <div>
                  <div className="stat-num" style={{ fontSize: '20px', lineHeight: 1.2 }}>
                    {topSpottedPest ? `${topSpottedPest.label} (${topSpottedPest.count})` : 'None yet'}
                  </div>
                  <div className="stat-label">Most Spotted Pest</div>
                </div>
              </div>
              <div className="stat-delta" style={{ color: 'var(--text-secondary)' }}>
                Tap to view sightings by pest type
              </div>
            </div>
          </div>

          {/* EQUIPMENT CHECK NOTICE (Short & non-technical, above Most Affected Areas) */}
          {activeShopFaults.length > 0 && (
            <div className="fault-banner">
              <div className="fault-banner-left">
                <div className="fault-banner-icon">
                  <AlertTriangle size={20} />
                </div>
                <div>
                  <h3>
                    {activeShopFaults[0].formal_area} monitor needs a repair check
                  </h3>
                  <p>
                    Technician notified automatically ·{' '}
                    <span className="badge badge-warning">
                      {activeShopFaults[0].status === 'Open'
                        ? 'Needs Repair'
                        : activeShopFaults[0].status === 'Investigating'
                          ? 'Technician Assigned'
                          : 'Being Fixed'}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => setActiveTab('equipment')}
              >
                View Equipment
              </button>
            </div>
          )}

          {/* 3. MOST AFFECTED AREAS GRAPH (Vertical Bar Chart, Sorted High->Low, Priority Colors) */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Most Affected Areas</div>
              </div>
              <select
                aria-label="Affected Areas Time Filter"
                className="select-input"
                value={areaPeriod}
                onChange={(e) => setAreaPeriod(e.target.value)}
              >
                <option value="today">Today</option>
                <option value="7">Last 7 Days</option>
                <option value="30">Last 30 Days</option>
                <option value="90">Last 90 Days</option>
                <option value="all">All Time</option>
              </select>
            </div>
            <div style={{ width: '100%', height: 330 }}>
              <ResponsiveContainer>
                <BarChart
                  data={affectedAreasData}
                  margin={{ top: 24, right: 20, left: 26, bottom: 72 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                  <XAxis
                    dataKey="area"
                    interval={0}
                    tick={<WrappedAreaTick />}
                    height={58}
                    label={{
                      value: 'Store Areas',
                      position: 'insideBottom',
                      offset: -22,
                      style: { textAnchor: 'middle' },
                      fontSize: 13,
                      fontWeight: 600,
                      fill: '#334155',
                    }}
                  />
                  <YAxis
                    width={54}
                    allowDecimals={false}
                    tick={{ fontSize: 12.5, fill: '#334155' }}
                    label={{
                      value: 'Number of Pest Sightings',
                      angle: -90,
                      position: 'insideLeft',
                      offset: -4,
                      style: { textAnchor: 'middle' },
                      fontSize: 13,
                      fontWeight: 600,
                      fill: '#334155',
                    }}
                  />
                  <Tooltip formatter={(val) => [`${val} sightings`, 'Pest Sightings']} />
                  <Bar
                    dataKey="count"
                    name="Pest Sightings"
                    radius={[6, 6, 0, 0]}
                    barSize={52}
                    style={{ cursor: 'pointer' }}
                    onClick={(barData) => {
                      if (barData?.area) {
                        jumpToSightings({
                          area: barData.area,
                          date: areaPeriod === 'all' ? headerRange : areaPeriod,
                        });
                      }
                    }}
                  >
                    {affectedAreasData.map((entry) => (
                      <Cell key={entry.area} fill={entry.fill} />
                    ))}
                    <LabelList
                      dataKey="count"
                      position="top"
                      style={{ fontSize: 13, fontWeight: 800, fill: '#0f172a' }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* 4. RECENT SIGHTINGS (Latest 5 clickable cards) */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Recent Sightings</div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => jumpToSightings()}
              >
                View All <ArrowRight size={14} />
              </button>
            </div>

            {recentFiveSightings.length === 0 ? (
              <p style={{ fontSize: '14px', color: 'var(--text-muted)' }}>
                No pest sightings recorded for this period.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {recentFiveSightings.map((ev) => {
                  const sp = ev.pest_type ? PEST_META[ev.pest_type] : PEST_META.OTHER;
                  return (
                    <button
                      key={ev.event_id}
                      type="button"
                      className="sighting-card"
                      onClick={() => handleOpenSightingModal(ev, recentFiveSightings)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
                        <NightVisionSnapshot event={ev} thumb />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span>
                              {sp.emoji} {sp.label}
                            </span>
                            <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>·</span>
                            <span>{ev.location}</span>
                            {ev.is_test_record && (
                              <span className="badge badge-sim">Test Record</span>
                            )}
                          </div>
                          <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '3px' }}>
                            {formatIstDateTime(ev.observed_at)} IST
                            {ev.verified_product_damage ? ` · Possible affected product: ${ev.verified_product_damage}` : ''}
                          </div>
                        </div>
                      </div>
                      <span className={`badge ${getReviewBadgeClass(ev.review_status)}`}>
                        {ev.review_status}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 5. PEST ACTIVITY TRENDS WITH PERIOD COMPARISON */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Pest Activity Trends</div>
              </div>
              <select
                aria-label="Pest Activity Trends Period"
                className="select-input"
                value={trendMode}
                onChange={(e) => setTrendMode(e.target.value)}
              >
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="7d">Last 7 Days</option>
                <option value="30d">Last 30 Days</option>
                <option value="12m">Last 12 Months</option>
                <option value="all">All Time</option>
              </select>
            </div>
            <div style={{ width: '100%', height: 310 }}>
              <ResponsiveContainer>
                <LineChart data={pestTrendsData} margin={{ top: 14, right: 20, left: 26, bottom: 38 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 12, fill: '#334155' }}
                    interval={trendMode === 'today' || trendMode === 'yesterday' ? 2 : 0}
                    label={{
                      value: 'Time Period',
                      position: 'insideBottom',
                      offset: -20,
                      style: { textAnchor: 'middle' },
                      fontSize: 13,
                      fontWeight: 600,
                      fill: '#334155',
                    }}
                  />
                  <YAxis
                    width={54}
                    allowDecimals={false}
                    tick={{ fontSize: 12.5, fill: '#334155' }}
                    label={{
                      value: 'Number of Pest Sightings',
                      angle: -90,
                      position: 'insideLeft',
                      offset: -4,
                      style: { textAnchor: 'middle' },
                      fontSize: 13,
                      fontWeight: 600,
                      fill: '#334155',
                    }}
                  />
                  <Legend verticalAlign="top" height={34} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const pt = payload[0].payload;
                      return (
                        <div
                          style={{
                            background: '#ffffff',
                            border: '1px solid var(--border-strong)',
                            borderRadius: '10px',
                            padding: '10px 12px',
                            fontSize: '12.5px',
                            boxShadow: 'var(--shadow-md)',
                          }}
                        >
                          <div style={{ fontWeight: 700, marginBottom: '4px' }}>{pt.tooltipTitle}</div>
                          <div>
                            Current Period:{' '}
                            <strong>
                              {pt.current === null ? 'No monitoring data' : `${pt.current} sightings`}
                            </strong>
                          </div>
                          <div>
                            Previous Period:{' '}
                            <strong>
                              {pt.previous === null ? 'No monitoring data' : `${pt.previous} sightings`}
                            </strong>
                          </div>
                          {pt.pestDetails && pt.pestDetails.length > 0 && (
                            <div style={{ marginTop: '4px', color: 'var(--text-secondary)' }}>
                              {pt.pestDetails.join(' · ')}
                            </div>
                          )}
                        </div>
                      );
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="previous"
                    name="Previous Period"
                    stroke="#94a3b8"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    dot={false}
                    connectNulls={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="current"
                    name="Current Period"
                    stroke="#0f4630"
                    strokeWidth={3}
                    dot={{ r: 4, fill: '#0f4630' }}
                    activeDot={{ r: 6 }}
                    connectNulls={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* 6. PEST BREAKDOWN (6 equal cards in 3x2 grid, most frequent highlighted) */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Pest Breakdown</div>
              </div>
              <select
                aria-label="Pest Breakdown Time Range"
                className="select-input"
                value={breakdownPeriod}
                onChange={(e) => setBreakdownPeriod(e.target.value)}
              >
                <option value="today">Today</option>
                <option value="7">Last 7 Days</option>
                <option value="30">Last 30 Days</option>
                <option value="90">Last 90 Days</option>
                <option value="all">All Time</option>
              </select>
            </div>

            <div className="grid-3">
              {pestBreakdownCards.map((sp) => (
                <button
                  key={sp.key}
                  type="button"
                  className={`pest-card-tile ${sp.isHighest ? 'most-frequent' : ''}`}
                  style={{ background: sp.bg }}
                  onClick={() =>
                    jumpToSightings({
                      pest: sp.key,
                      date: breakdownPeriod === 'all' ? headerRange : breakdownPeriod,
                    })
                  }
                >
                  {sp.isHighest && (
                    <span className="badge badge-danger" style={{ marginBottom: '6px', fontSize: '11px' }}>
                      Most Frequent
                    </span>
                  )}
                  <span style={{ fontSize: '30px' }}>{sp.emoji}</span>
                  <span style={{ fontSize: '28px', fontWeight: 800, color: sp.color, marginTop: '4px' }}>
                    {sp.count}
                  </span>
                  <span style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text-primary)' }}>
                    {sp.label}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* 7. PEST-FREE STORE AREAS & SAFE DAYS (Meaningful clean-area summary) */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Pest-Free Areas &amp; Clean Days</div>
                <div className="card-desc">
                  Store areas and time slots where no pests were spotted
                </div>
              </div>
              <span className="badge badge-success">
                {noPestChartData.length > 0
                  ? `${noPestRecords.length} Safe Checks`
                  : `${pestFreeAreas.length} of ${affectedAreasData.length} Safe Areas`}
              </span>
            </div>
            {noPestChartData.length === 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {pestFreeAreas.length > 0 ? (
                  <div className="grid-4">
                    {pestFreeAreas.map((areaObj) => (
                      <div
                        key={areaObj.area}
                        style={{
                          padding: '14px 16px',
                          borderRadius: '10px',
                          background: '#f0fdf4',
                          border: '1px solid #bbf7d0',
                          color: '#14532d',
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: '14px' }}>{areaObj.area}</div>
                        <div style={{ fontSize: '12.5px', color: '#15803d', marginTop: '4px' }}>
                          0 pests spotted in this period
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    style={{
                      padding: '16px 18px',
                      borderRadius: '10px',
                      background: '#f0fdf4',
                      border: '1px solid #bbf7d0',
                      color: '#14532d',
                      fontSize: '14px',
                      fontWeight: 600,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '10px',
                    }}
                  >
                    <span>
                      {safeDaysSummary.monitoredZeroDays > 0
                        ? `${safeDaysSummary.monitoredZeroDays} out of ${safeDaysSummary.totalBuckets} monitored time slots had zero pest activity.`
                        : 'All listed store areas recorded at least 1 sighting in the selected range. Choose Today or Last 7 Days above to view pest-free areas.'}
                    </span>
                    <span className="badge badge-success">All cameras actively watching</span>
                  </div>
                )}
              </div>
            ) : (
              <div style={{ width: '100%', height: 220 }}>
                <ResponsiveContainer>
                  <BarChart data={noPestChartData} margin={{ top: 14, right: 20, left: 24, bottom: 32 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 12 }}
                      label={{
                        value: 'Time Period',
                        position: 'insideBottom',
                        offset: -18,
                        style: { textAnchor: 'middle' },
                        fontSize: 12.5,
                        fill: '#334155',
                      }}
                    />
                    <YAxis
                      width={50}
                      allowDecimals={false}
                      tick={{ fontSize: 12 }}
                      label={{
                        value: 'Clean Checks',
                        angle: -90,
                        position: 'insideLeft',
                        offset: -4,
                        style: { textAnchor: 'middle' },
                        fontSize: 12.5,
                        fill: '#334155',
                      }}
                    />
                    <Tooltip />
                    <Bar dataKey="clearChecks" name="No Pest Detected" fill="#16a34a" radius={[6, 6, 0, 0]} barSize={36} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: SIGHTING HISTORY (Common Filters, Doughnut + Hourly Line, Inspection Progress, List/Photo View + Pagination) */}
      {!isInitialLoading && activeTab === 'sightings' && (
        <>
          {/* 1. SIGHTING HISTORY HEADING + GRAPH COLLAPSE TOGGLE */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            <div>
              <h2 style={{ fontSize: '20px', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>
                Sighting History ({filteredSightingHistory.length})
              </h2>
              <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)', margin: '2px 0 0' }}>
                Review detected pests here. Sightings flagged for a device fault are excluded from pest charts.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowHistoryGraphs((prev) => !prev)}
            >
              {showHistoryGraphs ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              {showHistoryGraphs ? 'Hide Graphs' : 'Show Graphs'}
            </button>
          </div>

          {/* 2. COMMON FILTERS */}
          <div className="card" style={{ padding: '16px 20px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: 1 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '13px', fontWeight: 700, color: 'var(--text-secondary)', marginRight: '4px' }}>
                  <Filter size={14} />
                  Filters:
                </span>
                <select
                  aria-label="Filter History by Pest Type"
                  className="select-input"
                  value={historyPestFilter}
                  onChange={(e) => {
                    setHistoryPestFilter(e.target.value);
                    setHistoryPage(1);
                  }}
                >
                  <option value="ALL">All Pest Types</option>
                  {Object.entries(PEST_META).map(([k, m]) => (
                    <option key={k} value={k}>
                      {m.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter History by Area"
                  className="select-input"
                  value={historyAreaFilter}
                  onChange={(e) => {
                    setHistoryAreaFilter(e.target.value);
                    setHistoryPage(1);
                  }}
                >
                  <option value="ALL">All Store Areas</option>
                  {availableStoreAreas.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter History by Time Period"
                  className="select-input"
                  value={historyDateFilter}
                  onChange={(e) => {
                    setHistoryDateFilter(e.target.value);
                    setHistoryPage(1);
                  }}
                >
                  <option value="today">Today</option>
                  <option value="yesterday">Yesterday</option>
                  <option value="7">Last 7 Days</option>
                  <option value="30">Last 30 Days</option>
                  <option value="90">Last 90 Days</option>
                  <option value="all">All Time</option>
                  <option value="custom">Custom Date Range</option>
                </select>

                {historyDateFilter === 'custom' && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <input
                      type="date"
                      aria-label="Custom Start Date"
                      className="text-input"
                      style={{ padding: '6px 8px', fontSize: '13px' }}
                      value={historyCustomRange.start}
                      onChange={(e) => {
                        setHistoryCustomRange((prev) => ({ ...prev, start: e.target.value }));
                        setHistoryPage(1);
                      }}
                    />
                    <span style={{ fontSize: '12.5px', color: 'var(--text-muted)' }}>to</span>
                    <input
                      type="date"
                      aria-label="Custom End Date"
                      className="text-input"
                      style={{ padding: '6px 8px', fontSize: '13px' }}
                      value={historyCustomRange.end}
                      onChange={(e) => {
                        setHistoryCustomRange((prev) => ({ ...prev, end: e.target.value }));
                        setHistoryPage(1);
                      }}
                    />
                  </div>
                )}

                <select
                  aria-label="Filter History by Inspection Status"
                  className="select-input"
                  value={historyStatusFilter}
                  onChange={(e) => {
                    setHistoryStatusFilter(e.target.value);
                    setHistoryPage(1);
                  }}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="NEEDS_CHECK">Needs Checking (New + To Check)</option>
                  <option value="New">New</option>
                  <option value="To Check">To Check</option>
                  <option value="Checked">Checked</option>
                  <option value="Incorrect Detection">Incorrect Detection</option>
                </select>
              </div>

              {hasActiveHistoryFilters && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={clearHistoryFilters}
                >
                  <X size={14} />
                  Clear Filters
                </button>
              )}
            </div>

            {hasActiveHistoryFilters && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border-light)' }}>
                <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', alignSelf: 'center' }}>
                  Active filters:
                </span>
                {historyPestFilter !== 'ALL' && (
                  <button
                    type="button"
                    className="filter-chip"
                    onClick={() => {
                      setHistoryPestFilter('ALL');
                      setHistoryPage(1);
                    }}
                  >
                    Pest: {PEST_META[historyPestFilter]?.label || historyPestFilter} <X size={12} />
                  </button>
                )}
                {historyAreaFilter !== 'ALL' && (
                  <button
                    type="button"
                    className="filter-chip"
                    onClick={() => {
                      setHistoryAreaFilter('ALL');
                      setHistoryPage(1);
                    }}
                  >
                    Area: {historyAreaFilter} <X size={12} />
                  </button>
                )}
                {historyHourFilter !== null && (
                  <button
                    type="button"
                    className="filter-chip"
                    onClick={() => {
                      setHistoryHourFilter(null);
                      setHistoryPage(1);
                    }}
                  >
                    <Clock size={12} /> Time: {formatHourWindow(historyHourFilter)} <X size={12} />
                  </button>
                )}
                {historyDateFilter !== '7' && (
                  <button
                    type="button"
                    className="filter-chip"
                    onClick={() => {
                      setHistoryDateFilter('7');
                      setHistoryCustomRange({ start: '', end: '' });
                      setHistoryPage(1);
                    }}
                  >
                    Period:{' '}
                    {historyDateFilter === 'today'
                      ? 'Today'
                      : historyDateFilter === 'yesterday'
                        ? 'Yesterday'
                        : historyDateFilter === '30'
                          ? 'Last 30 Days'
                          : historyDateFilter === '90'
                            ? 'Last 90 Days'
                            : historyDateFilter === 'all'
                              ? 'All Time'
                              : 'Custom Range'}{' '}
                    <X size={12} />
                  </button>
                )}
                {historyStatusFilter !== 'ALL' && (
                  <button
                    type="button"
                    className="filter-chip"
                    onClick={() => {
                      setHistoryStatusFilter('ALL');
                      setHistoryPage(1);
                    }}
                  >
                    Status: {historyStatusFilter === 'NEEDS_CHECK' ? 'Needs Checking' : historyStatusFilter} <X size={12} />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 3. COLLAPSIBLE GRAPH SECTION (LEFT: PESTS FOUND DOUGHNUT · RIGHT: HOURLY PEST ACTIVITY LINE) */}
          {showHistoryGraphs && (
            <div className="history-charts-grid">
              {/* LEFT SIDE: PESTS FOUND DOUGHNUT CHART */}
              <div className="card history-chart-card">
                <div className="card-header" style={{ marginBottom: '10px' }}>
                  <div>
                    <div className="card-title">Pests Found</div>
                    <div className="card-desc">Click any pest type to filter records</div>
                  </div>
                  {historyPestFilter !== 'ALL' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setHistoryPestFilter('ALL');
                        setHistoryPage(1);
                      }}
                    >
                      Show All
                    </button>
                  )}
                </div>

                {pestDistribution.total === 0 ? (
                  <div className="history-chart-empty">
                    No confirmed pest sightings in this period.
                  </div>
                ) : (
                  <div className="doughnut-layout">
                    <div className="doughnut-wrap">
                      <ResponsiveContainer>
                        <PieChart>
                          <Pie
                            data={pestDistribution.items}
                            dataKey="count"
                            nameKey="label"
                            cx="50%"
                            cy="50%"
                            innerRadius={56}
                            outerRadius={84}
                            paddingAngle={2}
                            stroke="#ffffff"
                            strokeWidth={2}
                            isAnimationActive
                            onClick={(entry) => {
                              if (!entry?.key) return;
                              setHistoryPestFilter((prev) =>
                                prev === entry.key ? 'ALL' : entry.key
                              );
                              setHistoryPage(1);
                            }}
                            style={{ cursor: 'pointer' }}
                          >
                            {pestDistribution.items.map((item) => {
                              const isSelected =
                                historyPestFilter === 'ALL' || historyPestFilter === item.key;
                              return (
                                <Cell
                                  key={item.key}
                                  fill={item.color}
                                  fillOpacity={isSelected ? 1 : 0.25}
                                />
                              );
                            })}
                          </Pie>
                          <Tooltip
                            formatter={(value, _name, props) => {
                              const pct = props?.payload?.pct ?? 0;
                              return [`${value} sightings (${pct}%)`, props?.payload?.label || 'Pest'];
                            }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                      <div className="doughnut-center" aria-hidden="true">
                        <div className="doughnut-center-num">{pestDistribution.total}</div>
                        <div className="doughnut-center-label">Sightings</div>
                      </div>
                    </div>

                    <div className="doughnut-legend">
                      {pestDistribution.items.map((item) => {
                        const isSelected = historyPestFilter === item.key;
                        const isDimmed = historyPestFilter !== 'ALL' && !isSelected;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            className={`doughnut-legend-row ${item.isTop ? 'is-top' : ''} ${isSelected ? 'is-selected' : ''}`}
                            style={{ opacity: isDimmed ? 0.5 : 1 }}
                            onClick={() => {
                              setHistoryPestFilter((prev) =>
                                prev === item.key ? 'ALL' : item.key
                              );
                              setHistoryPage(1);
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                              <span
                                style={{
                                  width: '10px',
                                  height: '10px',
                                  borderRadius: '999px',
                                  background: item.color,
                                  flexShrink: 0,
                                }}
                              />
                              <span style={{ fontSize: '16px' }}>{item.emoji}</span>
                              <span style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--text-primary)' }}>
                                {item.label}
                              </span>
                              {item.isTop && (
                                <span
                                  style={{
                                    fontSize: '10px',
                                    fontWeight: 700,
                                    padding: '1px 6px',
                                    borderRadius: '999px',
                                    background: '#fef2f2',
                                    color: '#dc2626',
                                  }}
                                >
                                  Top
                                </span>
                              )}
                            </span>
                            <span style={{ fontWeight: 700, fontSize: '13px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                              {item.count} ({item.pct}%)
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="history-insight-box">
                  {pestDistribution.insight}
                </div>
              </div>

              {/* RIGHT SIDE: HOURLY PEST ACTIVITY LINE CHART */}
              <div className="card history-chart-card">
                <div className="card-header" style={{ marginBottom: '10px' }}>
                  <div>
                    <div className="card-title">What Time Are Pests Most Active?</div>
                    <div className="card-desc">
                      Hourly activity in IST · Orange highlights peak hour (click a point to filter)
                    </div>
                  </div>
                  {historyHourFilter !== null && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setHistoryHourFilter(null);
                        setHistoryPage(1);
                      }}
                    >
                      Clear Hour
                    </button>
                  )}
                </div>

                <div style={{ width: '100%', height: 225 }}>
                  <ResponsiveContainer>
                    <AreaChart
                      data={hourlyActivity.series}
                      margin={{ top: 12, right: 16, left: 20, bottom: 28 }}
                      onClick={(state) => {
                        const pt = state?.activePayload?.[0]?.payload;
                        if (pt && typeof pt.hour === 'number') {
                          setHistoryHourFilter((prev) =>
                            prev === pt.hour ? null : pt.hour
                          );
                          setHistoryPage(1);
                        }
                      }}
                    >
                      <defs>
                        <linearGradient id="hourlyActivityFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#22c55e" stopOpacity={0.32} />
                          <stop offset="95%" stopColor="#22c55e" stopOpacity={0.04} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e5ece8" />
                      <XAxis
                        dataKey="label"
                        interval={isSmallScreen ? 3 : 2}
                        tick={{ fontSize: 11.5, fill: '#334155' }}
                        label={{
                          value: 'Time of Day',
                          position: 'insideBottom',
                          offset: -18,
                          style: { textAnchor: 'middle' },
                          fontSize: 12.5,
                          fontWeight: 600,
                          fill: '#334155',
                        }}
                      />
                      <YAxis
                        width={50}
                        allowDecimals={false}
                        tick={{ fontSize: 12, fill: '#334155' }}
                        label={{
                          value: 'Number of Sightings',
                          angle: -90,
                          position: 'insideLeft',
                          offset: -4,
                          style: { textAnchor: 'middle' },
                          fontSize: 12.5,
                          fontWeight: 600,
                          fill: '#334155',
                        }}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || !payload.length) return null;
                          const pt = payload[0].payload;
                          return (
                            <div
                              style={{
                                background: '#ffffff',
                                border: '1px solid var(--border-strong)',
                                borderRadius: '10px',
                                padding: '10px 12px',
                                fontSize: '12.5px',
                                boxShadow: 'var(--shadow-md)',
                                minWidth: '175px',
                              }}
                            >
                              <div style={{ fontWeight: 700, marginBottom: '4px', color: 'var(--text-primary)' }}>
                                Time: {pt.windowLabel}
                              </div>
                              <div style={{ marginBottom: pt.pestCounts.length > 0 ? '6px' : 0 }}>
                                Total sightings:{' '}
                                <strong>
                                  {pt.count === null ? 'No monitoring data' : pt.count}
                                </strong>
                              </div>
                              {pt.pestCounts.map((pc) => (
                                <div key={pc.label} style={{ color: 'var(--text-secondary)' }}>
                                  {pc.label}: <strong>{pc.count}</strong>
                                </div>
                              ))}
                              {pt.topArea && (
                                <div style={{ marginTop: '6px', paddingTop: '5px', borderTop: '1px solid var(--border-light)', color: '#0f4630', fontWeight: 600 }}>
                                  Most affected area: {pt.topArea}
                                </div>
                              )}
                            </div>
                          );
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="count"
                        stroke="#0f4630"
                        strokeWidth={2.5}
                        fill="url(#hourlyActivityFill)"
                        connectNulls={false}
                        dot={(dotProps) => {
                          const { cx, cy, payload } = dotProps;
                          if (cx == null || cy == null || payload?.count === null) return null;
                          const isSelectedHour = historyHourFilter === payload.hour;
                          const isPeak = payload.isPeak;
                          return (
                            <circle
                              key={`dot-${payload.hour}`}
                              cx={cx}
                              cy={cy}
                              r={isSelectedHour ? 7 : isPeak ? 6 : 3}
                              fill={isPeak ? '#f97316' : isSelectedHour ? '#2563eb' : '#0f4630'}
                              stroke="#ffffff"
                              strokeWidth={isPeak || isSelectedHour ? 2 : 1}
                              style={{ cursor: 'pointer' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setHistoryHourFilter((prev) =>
                                  prev === payload.hour ? null : payload.hour
                                );
                                setHistoryPage(1);
                              }}
                            />
                          );
                        }}
                        activeDot={{ r: 6, fill: '#f97316', stroke: '#ffffff', strokeWidth: 2 }}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>

                <div className="history-insight-box">
                  {hourlyActivity.insight}
                </div>
              </div>
            </div>
          )}

          {/* 4. INSPECTION PROGRESS BAR (Below both graphs) */}
          <div className="card" style={{ padding: '16px 20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div className="card-title" style={{ fontSize: '16px' }}>Inspection Progress</div>
                <span className="badge badge-neutral">{inspectionProgress.total} Total Sightings</span>
              </div>
              <span
                style={{
                  fontSize: '13.5px',
                  fontWeight: 700,
                  color: inspectionProgress.pendingCount > 0 ? '#d97706' : '#15803d',
                }}
              >
                {inspectionProgress.pendingCount > 0
                  ? `${inspectionProgress.pendingCount} ${inspectionProgress.pendingCount === 1 ? 'sighting needs' : 'sightings need'} your attention`
                  : inspectionProgress.total > 0
                    ? 'All sightings in this view have been reviewed'
                    : 'No sightings in selected filters'}
              </span>
            </div>

            <div className="progress-track" role="group" aria-label="Inspection Progress Breakdown">
              {inspectionProgress.total === 0 ? (
                <div style={{ width: '100%', height: '100%', background: '#e2e8f0' }} />
              ) : (
                inspectionProgress.segments
                  .filter((seg) => seg.count > 0)
                  .map((seg) => {
                    const widthPct = (seg.count / inspectionProgress.total) * 100;
                    const active = historyStatusFilter === seg.key;
                    return (
                      <button
                        key={seg.key}
                        type="button"
                        title={`${seg.label}: ${seg.count} (${seg.pct}%) — Click to filter`}
                        onClick={() => {
                          setHistoryStatusFilter((prev) => (prev === seg.key ? 'ALL' : seg.key));
                          setHistoryPage(1);
                        }}
                        style={{
                          width: `${widthPct}%`,
                          height: '100%',
                          background: seg.color,
                          border: 'none',
                          cursor: 'pointer',
                          opacity: historyStatusFilter === 'ALL' || active ? 1 : 0.35,
                          transition: 'width 0.25s ease, opacity 0.2s ease',
                        }}
                      />
                    );
                  })
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px' }}>
              {inspectionProgress.segments.map((seg) => {
                const active = historyStatusFilter === seg.key;
                return (
                  <button
                    key={seg.key}
                    type="button"
                    onClick={() => {
                      setHistoryStatusFilter((prev) => (prev === seg.key ? 'ALL' : seg.key));
                      setHistoryPage(1);
                    }}
                    className={`progress-pill ${active ? 'active' : ''}`}
                    style={{
                      background: seg.bg,
                      borderColor: active ? seg.color : seg.border,
                      color: '#0f172a',
                    }}
                  >
                    <span
                      style={{
                        width: '10px',
                        height: '10px',
                        borderRadius: '999px',
                        background: seg.color,
                        flexShrink: 0,
                      }}
                    />
                    <strong>{seg.count}</strong> {seg.count === 1 ? seg.label : seg.plural} ({seg.pct}%)
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5. VIEW TOGGLE + FILTERED SIGHTING RECORDS + PAGINATION */}
          <div className="card">
            <div className="card-header" style={{ alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <div className="card-title">
                  Sighting Records ({filteredSightingHistory.length})
                </div>
                <div className="card-desc">
                  {filteredSightingHistory.length > 0
                    ? `Showing ${(currentHistoryPage - 1) * HISTORY_PAGE_SIZE + 1}–${Math.min(
                        currentHistoryPage * HISTORY_PAGE_SIZE,
                        filteredSightingHistory.length
                      )} of ${filteredSightingHistory.length} records`
                    : 'No sightings match the selected filters'}
                </div>
              </div>

              <div className="view-toggle-group" role="tablist" aria-label="Sighting History View Mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyViewMode === 'list'}
                  className={`view-toggle-btn ${historyViewMode === 'list' ? 'active' : ''}`}
                  onClick={() => setHistoryViewMode('list')}
                >
                  <List size={15} />
                  List View
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={historyViewMode === 'photo'}
                  className={`view-toggle-btn ${historyViewMode === 'photo' ? 'active' : ''}`}
                  onClick={() => setHistoryViewMode('photo')}
                >
                  <LayoutGrid size={15} />
                  Photo View
                </button>
              </div>
            </div>

            {filteredSightingHistory.length === 0 ? (
              <div
                style={{
                  padding: '28px 20px',
                  textAlign: 'center',
                  borderRadius: '12px',
                  background: 'var(--bg-subtle)',
                  border: '1px dashed var(--border-strong)',
                }}
              >
                <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
                  No pest sightings found for the selected filters
                </div>
                <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)', margin: '6px 0 14px' }}>
                  {historyDateFilter === '7' && historySightings.length > 0
                    ? 'There are no records in the Last 7 Days for this selection. You can switch to All Time or clear filters.'
                    : 'Try expanding the Time Period or clearing active filters.'}
                </p>
                <div style={{ display: 'inline-flex', gap: '8px', flexWrap: 'wrap' }}>
                  {historyDateFilter !== 'all' && historySightings.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setHistoryDateFilter('all');
                        setHistoryPage(1);
                      }}
                    >
                      Show All Time
                    </button>
                  )}
                  {hasActiveHistoryFilters && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={clearHistoryFilters}
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
              </div>
            ) : historyViewMode === 'list' ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Time (IST)</th>
                      <th>Store Area</th>
                      <th>Pest Type</th>
                      <th>Photo</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedSightings.map((ev) => {
                      const sp = ev.pest_type ? PEST_META[ev.pest_type] : PEST_META.OTHER;
                      const isChecked = ev.review_status === 'Checked';
                      return (
                        <tr
                          key={ev.event_id}
                          style={{ background: isChecked ? '#f0fdf4' : undefined }}
                        >
                          <td style={{ whiteSpace: 'nowrap' }}>{formatIstDateTime(ev.observed_at)}</td>
                          <td style={{ fontWeight: 600 }}>{ev.location}</td>
                          <td>
                            <span style={{ fontWeight: 700 }}>
                              {sp.emoji} {sp.label}
                            </span>
                            {ev.suppressed_by_fault && <div><FaultNotice event={ev} /></div>}
                            {ev.is_test_record && (
                              <span className="badge badge-sim" style={{ marginLeft: '6px' }}>
                                Test
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => handleOpenSightingModal(ev, filteredSightingHistory)}
                              style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer' }}
                            >
                              <NightVisionSnapshot event={ev} thumb />
                            </button>
                          </td>
                          <td>
                            <span className={`badge ${getReviewBadgeClass(ev.review_status)}`}>
                              {ev.review_status}
                            </span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => handleOpenSightingModal(ev, filteredSightingHistory)}
                              >
                                <Eye size={13} />
                                Inspect
                              </button>
                              {ev.review_status === 'New' && (
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => updateEventReview(ev.event_id, 'To Check')}
                                >
                                  To Check
                                </button>
                              )}
                              {ev.review_status !== 'Checked' && (
                                <button
                                  type="button"
                                  className="btn btn-success btn-sm"
                                  onClick={() => updateEventReview(ev.event_id, 'Checked')}
                                >
                                  Checked
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="photo-view-grid">
                {paginatedSightings.map((ev) => {
                  const sp = ev.pest_type ? PEST_META[ev.pest_type] : PEST_META.OTHER;
                  return (
                    <div
                      key={`photo-${ev.event_id}`}
                      onClick={() => handleOpenSightingModal(ev, filteredSightingHistory)}
                      className="photo-view-card"
                    >
                      <NightVisionSnapshot event={ev} compact showProvenance />
                      <FaultNotice event={ev} />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                        <span style={{ fontSize: '14.5px', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {sp.emoji} {sp.label}
                        </span>
                        <span className={`badge ${getReviewBadgeClass(ev.review_status)}`}>
                          {ev.review_status}
                        </span>
                      </div>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {ev.location}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                        {formatIstDateTime(ev.observed_at)} IST
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* PAGINATION (10 RECORDS PER PAGE) */}
            {filteredSightingHistory.length > HISTORY_PAGE_SIZE && (
              <div className="pagination-bar">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={currentHistoryPage <= 1}
                  onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} />
                  Prev
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  {Array.from({ length: totalHistoryPages }, (_, i) => i + 1)
                    .filter(
                      (pageNum) =>
                        pageNum === 1 ||
                        pageNum === totalHistoryPages ||
                        Math.abs(pageNum - currentHistoryPage) <= 1
                    )
                    .map((pageNum, idx, arr) => (
                      <React.Fragment key={pageNum}>
                        {idx > 0 && pageNum - arr[idx - 1] > 1 && (
                          <span style={{ fontSize: '13px', color: 'var(--text-muted)', padding: '0 2px' }}>…</span>
                        )}
                        <button
                          type="button"
                          className={`btn btn-sm ${pageNum === currentHistoryPage ? 'btn-primary' : 'btn-secondary'}`}
                          onClick={() => setHistoryPage(pageNum)}
                        >
                          {pageNum}
                        </button>
                      </React.Fragment>
                    ))}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={currentHistoryPage >= totalHistoryPages}
                  onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
                >
                  Next
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 3: EQUIPMENT STATUS (5 interactive clickable cards + plain shopkeeper fault notices + modal) */}
      {!isInitialLoading && activeTab === 'equipment' && (
        <div className="card">
          <div className="card-header">
            <div>
              <div className="card-title">
                Equipment Status ({workingDevicesCount} of {currentShop.devices.length} devices working)
              </div>
              <div className="card-desc">
                If any store unit stops working properly, our technician is automatically emailed to fix it. You can also request help manually.
              </div>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => setFaultModalOpen(true)}>
              <PlusCircle size={15} />
              Request Technician
            </button>
          </div>

          {activeShopFaults.length > 0 && (
            <div className="fault-banner" style={{ marginBottom: '16px' }}>
              <div className="fault-banner-left">
                <div className="fault-banner-icon">
                  <AlertTriangle size={22} />
                </div>
                <div>
                  <h3>
                    {activeShopFaults[0].formal_area} monitor needs repair
                  </h3>
                  <p>
                    {activeShopFaults[0].description || 'This unit needs a technician check.'}{' '}
                    Status:{' '}
                    <span className="badge badge-warning">
                      {activeShopFaults[0].status === 'Open'
                        ? 'Needs Repair · Technician Emailed'
                        : activeShopFaults[0].status === 'Investigating'
                          ? 'Technician Assigned'
                          : 'Being Repaired'}
                    </span>
                  </p>
                </div>
              </div>
              <span className="badge badge-success" style={{ whiteSpace: 'nowrap' }}>
                Auto-Email Active
              </span>
            </div>
          )}

          <div className="grid-3">
            {currentShop.devices.map((dev) => {
              const Icon = getEquipmentIcon(dev.id);
              const badgeStyle = getEquipmentBadgeStyle(dev.status);
              return (
                <button
                  key={dev.id}
                  type="button"
                  onClick={() => setSelectedEquipment(dev)}
                  className="unit-tile"
                  style={{
                    background: '#ffffff',
                    borderColor: badgeStyle.border,
                    minHeight: '148px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                    <div
                      style={{
                        width: '40px',
                        height: '40px',
                        borderRadius: '10px',
                        background: badgeStyle.bg,
                        color: badgeStyle.color,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Icon size={20} />
                    </div>
                    <span
                      className="badge"
                      style={{
                        background: badgeStyle.bg,
                        color: badgeStyle.color,
                        borderColor: badgeStyle.border,
                      }}
                    >
                      {dev.status}
                    </span>
                  </div>
                  <div style={{ fontSize: '15.5px', fontWeight: 800, color: 'var(--text-primary)', marginTop: '4px' }}>
                    {dev.type}
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>{dev.area}</div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: 'auto' }}>
                    Last active: {dev.lastCheck}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* DETAILED SIGHTING INSPECTION MODAL (with Prev / Next gallery navigation) */}
      {selectedEvent && (
        <div className="modal-backdrop" onClick={() => setSelectedEvent(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <div>
                <div className="card-title">
                  {selectedEvent.pest_type
                    ? `${PEST_META[selectedEvent.pest_type]?.emoji || '🐾'} ${PEST_META[selectedEvent.pest_type]?.label || 'Pest'} Detected`
                    : 'Sighting Details'}
                </div>
                <div className="card-desc">
                  {selectedEvent.location} · {formatIstDateTime(selectedEvent.observed_at)} IST
                </div>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedEvent(null)}>
                Close
              </button>
            </div>

            <div className="card-desc" style={{ marginBottom: '8px' }}>
              {selectedEvent.event_id} · {selectedEvent.detection_mode}
              {selectedEvent.suppressed_by_fault && (
                <div>
                  <FaultNotice event={selectedEvent} /> An open device fault overlaps this capture.
                  Review the image before relying on the detection.
                </div>
              )}
            </div>
            <NightVisionSnapshot event={selectedEvent} showProvenance />

            <div
              className="grid-2"
              style={{
                marginTop: '14px',
                padding: '12px 14px',
                borderRadius: '10px',
                background: 'var(--bg-subtle)',
                fontSize: '13.5px',
              }}
            >
              <div>
                <strong>Store Area:</strong> {selectedEvent.location}
              </div>
              <div>
                <strong>Status:</strong>{' '}
                <span className={`badge ${getReviewBadgeClass(selectedEvent.review_status)}`}>
                  {selectedEvent.review_status}
                </span>
              </div>
              <div>
                <strong>Date &amp; Time:</strong> {formatIstDateTime(selectedEvent.observed_at)} IST
              </div>
              <div>
                <strong>Record Type:</strong>{' '}
                {selectedEvent.is_test_record ? 'Test Record' : 'Store Observation'}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    updateEventReview(selectedEvent.event_id, 'To Check');
                    setSelectedEvent({ ...selectedEvent, review_status: 'To Check' });
                  }}
                >
                  To Check
                </button>
                <button
                  type="button"
                  className="btn btn-success"
                  onClick={() => {
                    updateEventReview(selectedEvent.event_id, 'Checked');
                    setSelectedEvent({ ...selectedEvent, review_status: 'Checked' });
                  }}
                >
                  <CheckCircle2 size={15} />
                  Checked
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    updateEventReview(selectedEvent.event_id, 'Incorrect Detection');
                    setSelectedEvent({ ...selectedEvent, review_status: 'Incorrect Detection' });
                  }}
                >
                  Incorrect Detection
                </button>
              </div>

              {galleryModalList && galleryModalList.length > 1 && galleryIndex >= 0 && (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={galleryIndex === 0}
                    onClick={() => handleOpenSightingModal(galleryModalList[galleryIndex - 1], galleryModalList)}
                  >
                    <ChevronLeft size={15} />
                    Prev
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={galleryIndex >= galleryModalList.length - 1}
                    onClick={() => handleOpenSightingModal(galleryModalList[galleryIndex + 1], galleryModalList)}
                  >
                    Next
                    <ChevronRight size={15} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* EQUIPMENT DETAILS MODAL */}
      {selectedEquipment && (
        <div className="modal-backdrop" onClick={() => setSelectedEquipment(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <div>
                <div className="card-title">{selectedEquipment.type}</div>
                <div className="card-desc">{selectedEquipment.area}</div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSelectedEquipment(null)}
              >
                Close
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                background: 'var(--bg-subtle)',
                padding: '16px',
                borderRadius: '12px',
                fontSize: '14px',
              }}
            >
              <div>
                <strong>Equipment Name:</strong> {selectedEquipment.type}
              </div>
              <div>
                <strong>Location:</strong> {selectedEquipment.area}
              </div>
              <div>
                <strong>Current Condition:</strong> {selectedEquipment.status}
              </div>
              <div>
                <strong>Last Active Time:</strong> {selectedEquipment.lastCheck}
              </div>
              <div>
                <strong>Recent Activity:</strong>{' '}
                {
                  verifiedPestSightings.filter((ev) =>
                    selectedEquipment.id === 'CAM-01'
                      ? ev.trigger_source !== 'PIR'
                      : ev.normalized_area === selectedEquipment.area
                  ).length
                }{' '}
                sightings recorded
              </div>
              {selectedEquipment.faultTitle && (
                <div style={{ color: '#dc2626' }}>
                  <strong>Fault Details:</strong> {selectedEquipment.faultTitle}
                </div>
              )}
              <div>
                <strong>Technician Service Status:</strong>{' '}
                {selectedEquipment.ticketStatus || 'No active service request'}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const id = selectedEquipment.id;
                  setSelectedEquipment(null);
                  setFaultForm((f) => ({ ...f, device_id: id }));
                  setFaultModalOpen(true);
                }}
              >
                <Wrench size={15} />
                Request Technician
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REQUEST TECHNICIAN MODAL */}
      {faultModalOpen && (
        <div className="modal-backdrop" onClick={() => setFaultModalOpen(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleReportIssue}>
            <div className="card-header">
              <div>
                <div className="card-title">Request Technician</div>
                <div className="card-desc">Send a service request for a store monitoring unit</div>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                  Equipment
                </label>
                <select
                  className="select-input"
                  style={{ width: '100%' }}
                  value={faultForm.device_id}
                  onChange={(e) => setFaultForm({ ...faultForm, device_id: e.target.value })}
                >
                  {STORE_MONITORING_UNITS.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.formalName} ({u.area})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                  Issue
                </label>
                <input
                  className="text-input"
                  style={{ width: '100%' }}
                  placeholder="Describe the issue briefly"
                  value={faultForm.title}
                  onChange={(e) => setFaultForm({ ...faultForm, title: e.target.value })}
                  required
                />
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 700, display: 'block', marginBottom: '4px' }}>
                  Notes (optional)
                </label>
                <textarea
                  className="text-input"
                  rows={3}
                  style={{ width: '100%', resize: 'vertical' }}
                  placeholder="Any helpful details..."
                  value={faultForm.description}
                  onChange={(e) => setFaultForm({ ...faultForm, description: e.target.value })}
                />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setFaultModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Send Request
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
