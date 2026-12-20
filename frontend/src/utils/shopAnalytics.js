import { FALSE_DETECTION, matchesReview, reviewLabels } from './sighting.js';
import { CONFIGURED_STORE_AREAS, PEST_META } from '../data/mockGrobotData.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function toIstDate(isoOrMs) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : new Date(isoOrMs).getTime();
  if (Number.isNaN(ms)) return null;
  // Shift by +5:30 so UTC getters yield IST calendar fields deterministically
  return new Date(ms + IST_OFFSET_MS);
}

export function formatIstDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

const DAY = 86400000;
const HOUR = 3600000;
export const PERIODS = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['7', 'Last 7 days'], ['20', 'Last 20 days'],
  ['30', 'Last 30 Days'], ['90', 'Last 90 Days'], ['12m', 'Last 12 Months'],
  ['all', 'All Time'], ['custom', 'Custom Date Range'],
];

const midnight = ms => Math.floor((ms + IST_OFFSET_MS) / DAY) * DAY - IST_OFFSET_MS;
const dateStart = value => Date.parse(value + 'T00:00:00+05:30');

// Calendar boundaries in IST, with an exclusive end. The same boundaries
// drive the headline, charts, history, and previous-period comparison.
export function periodWindow(key, now, custom = {}) {
  const today = midnight(now);
  let start = -Infinity;
  let end = today + DAY;
  if (key === 'today') start = today;
  if (key === 'yesterday') {
    start = today - DAY;
    end = today;
  }
  if (['7', '20', '30', '90'].includes(key)) start = end - Number(key) * DAY;
  if (key === '12m') {
    const local = toIstDate(now);
    start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 11, 1) - IST_OFFSET_MS;
  }
  if (key === 'custom') {
    if (custom.start) start = dateStart(custom.start);
    if (custom.end) end = dateStart(custom.end) + DAY;
  }
  return { key, start, end, now, compare: Number.isFinite(start) && start < end };
}

// The demand API expects inclusive IST dates. The shared chart range ends
// just before midnight, and open-start ranges include all available sales.
export function demandDates({ start, end, now }) {
  const iso = ms => toIstDate(ms).toISOString().slice(0, 10);
  return {
    ...(Number.isFinite(start) ? { start: iso(start) } : {}),
    end: iso(Math.min(end - 1, now)),
  };
}

export function filterByPeriod(items, { start, end, now }) {
  return items.filter(ev => {
    const t = Date.parse(ev.observed_at);
    return t >= start && t < end && t <= now;
  });
}

function firstObservation(events, now) {
  return events.reduce((min, ev) => {
    const time = Date.parse(ev.observed_at);
    return time < min ? time : min;
  }, now);
}

function summarizePestBreakdown(evList) {
  const byType = {};
  evList.forEach((ev) => {
    const label = ev.pest_type && PEST_META[ev.pest_type] ? PEST_META[ev.pest_type].label : 'Other';
    byType[label] = (byType[label] || 0) + 1;
  });
  return Object.entries(byType).map(([name, count]) => `${name}: ${count}`);
}

// Align comparison buckets with the selected calendar window. For All Time
// and open-start ranges, there is no equivalent earlier period.
export function buildPestTrendsSeries(pestEvents, allShopEvents, range) {
  const { key, end, now, compare } = range;
  const earliest = firstObservation(allShopEvents, now);
  const start = Number.isFinite(range.start) ? range.start : midnight(earliest);
  if (start >= end) return [];
  const duration = end - start;
  const hourly = duration === DAY;
  const buckets = [];
  const valid = pestEvents.map(event => ({ event, time: Date.parse(event.observed_at) }))
    .filter(row => row.time <= now);
  const count = (a, b) => valid.filter(row => row.time >= a && row.time < b).map(row => row.event);
  const monitored = (a, b) => b > earliest && a <= now;
  const date = ms => toIstDate(ms).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
  });
  function add(a, b, label, title, prevStart = a - duration, prevEnd = b - duration) {
    const current = count(a, b);
    buckets.push({
      label, tooltipTitle: title,
      current: monitored(a, b) ? current.length : null,
      previous: compare && monitored(prevStart, prevEnd) ? count(prevStart, prevEnd).length : null,
      pestDetails: summarizePestBreakdown(current),
    });
  }

  if (key === '12m') {
    const local = toIstDate(start);
    const month = i => Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + i, 1) - IST_OFFSET_MS;
    for (let i = 0; i < 12; i++) {
      const label = toIstDate(month(i)).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
      add(month(i), Math.min(end, month(i + 1)), label, label + ' ' + toIstDate(month(i)).getUTCFullYear(),
        month(i - 12), month(i - 11));
    }
  } else {
    // Bound chart density for long histories, without dropping partial days.
    const step = hourly ? HOUR : Math.ceil(duration / DAY / 14) * DAY;
    for (let a = start; a < end; a += step) {
      const b = Math.min(a + step, end);
      const label = hourly ? formatHourShort((a - start) / HOUR) : date(a);
      const title = hourly ? date(a) + ' · ' + label + ' IST'
        : b - a > DAY ? date(a) + ' – ' + date(b - 1) : label;
      add(a, b, label, title);
    }
  }
  return buckets;
}

/**
 * Assigns priority colors to sorted area bars so equal detection counts share identical colors.
 */
export function buildAffectedAreasData(filtered, hasLoaded) {
  const countsMap = new Map();

  if (hasLoaded) {
    CONFIGURED_STORE_AREAS.forEach((area) => countsMap.set(area, 0));
  }

  filtered.forEach((ev) => {
    const area = ev.normalized_area;
    if (!area || area === 'camera_patrol') return;
    countsMap.set(area, (countsMap.get(area) || 0) + 1);
  });

  const sorted = Array.from(countsMap.entries())
    .map(([area, count]) => ({ area, count }))
    .sort((a, b) => b.count - a.count || a.area.localeCompare(b.area));

  // Distinct descending non-zero counts determine priority tier
  const uniqueNonZeroCounts = Array.from(
    new Set(sorted.filter((x) => x.count > 0).map((x) => x.count))
  ).sort((a, b) => b - a);

  const tierColors = ['#dc2626', '#d97706', '#2563eb', '#16a34a'];

  return sorted.map((item) => {
    if (item.count === 0) {
      return { ...item, fill: '#16a34a' };
    }
    const rankIdx = uniqueNonZeroCounts.indexOf(item.count);
    const fill = tierColors[Math.min(rankIdx, tierColors.length - 1)];
    return { ...item, fill };
  });
}

function formatHourShort(h) {
  if (h === 0) return '12 AM';
  if (h < 12) return `${h} AM`;
  if (h === 12) return '12 PM';
  return `${h - 12} PM`;
}

export function formatHourWindow(h) {
  return `${formatHourShort(h)} – ${formatHourShort((h + 1) % 24)}`;
}

export function getIstHour(iso) {
  const dIst = toIstDate(iso);
  return dIst ? dIst.getUTCHours() : null;
}

const PEST_PLURAL = {
  RAT: 'Rats',
  COCKROACH: 'Cockroaches',
  LIZARD: 'Lizards',
  SNAKE: 'Snakes',
  CAT: 'Cats',
  OTHER: 'Other pests',
};

/**
 * Builds sorted species distribution and a dynamic plain-English insight for the Sighting History doughnut chart.
 */
export function buildPestDistributionData(confirmedEvents) {
  const counts = {};
  Object.keys(PEST_META).forEach((k) => {
    counts[k] = 0;
  });

  confirmedEvents.forEach((ev) => {
    const key = ev.pest_type && PEST_META[ev.pest_type] ? ev.pest_type : 'OTHER';
    counts[key] += 1;
  });

  const total = confirmedEvents.length;
  const items = Object.entries(PEST_META)
    .map(([key, meta]) => {
      const count = counts[key] || 0;
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      return {
        key,
        label: meta.label,
        pluralLabel: PEST_PLURAL[key] || meta.label,
        emoji: meta.emoji,
        color: meta.color,
        bg: meta.bg,
        count,
        pct,
        isTop: false,
      };
    })
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  if (items.length > 0) {
    const maxCount = items[0].count;
    items.forEach((it) => {
      if (it.count === maxCount) it.isTop = true;
    });
  }

  let insight = 'No confirmed pest sightings match the current filters.';
  if (total > 0 && items.length > 0) {
    const topItems = items.filter((i) => i.isTop);
    if (topItems.length === 1) {
      const top = topItems[0];
      insight = `${top.pluralLabel} accounted for ${top.pct}% of sightings.`;
    } else {
      const names = topItems.map((t) => t.pluralLabel).join(' & ');
      insight = `${names} tied with the highest share (${topItems[0].pct}% each).`;
    }
  }

  return { total, items, insight };
}

/**
 * Aggregates confirmed pest sightings across all 24 IST hours (0..23),
 * highlighting peak hour(s) and marking hours without monitoring coverage as null.
 */
export function buildHourlyActivitySeries(confirmedEvents, allShopEvents, range) {
  const { start, end, now } = range;
  const earliest = firstObservation(allShopEvents, now);

  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: formatHourShort(hour),
    windowLabel: formatHourWindow(hour),
    items: [],
  }));

  confirmedEvents.forEach((ev) => {
    const h = getIstHour(ev.observed_at);
    if (h !== null && buckets[h]) {
      buckets[h].items.push(ev);
    }
  });

  // Determine per-hour monitoring coverage
  const isHourMonitored = (hour) => {
    if (!allShopEvents.length || end <= earliest || start > now) return false;
    if (end - start === DAY) {
      const hStart = start + hour * HOUR;
      return hStart + HOUR > earliest && hStart <= now;
    }
    return true;
  };

  let maxCount = 0;
  buckets.forEach((b) => {
    if (isHourMonitored(b.hour) && b.items.length > maxCount) {
      maxCount = b.items.length;
    }
  });

  const series = buckets.map((b) => {
    const monitored = isHourMonitored(b.hour);
    const total = monitored ? b.items.length : null;
    const isPeak = monitored && maxCount > 0 && b.items.length === maxCount;

    const pestCounts = [];
    if (b.items.length > 0) {
      const pMap = new Map();
      const aMap = new Map();
      b.items.forEach((ev) => {
        const key = ev.pest_type && PEST_META[ev.pest_type] ? ev.pest_type : 'OTHER';
        const label = PEST_META[key].label;
        pMap.set(label, (pMap.get(label) || 0) + 1);
        const area = ev.normalized_area && ev.normalized_area !== 'camera_patrol' ? ev.normalized_area : ev.location;
        if (area) aMap.set(area, (aMap.get(area) || 0) + 1);
      });
      pMap.forEach((cnt, lbl) => pestCounts.push({ label: lbl, count: cnt }));
      pestCounts.sort((x, y) => y.count - x.count);

      const topAreaEntry = Array.from(aMap.entries()).sort((x, y) => y[1] - x[1])[0];
      return {
        hour: b.hour,
        label: b.label,
        windowLabel: b.windowLabel,
        count: total,
        isPeak,
        pestCounts,
        topArea: topAreaEntry ? topAreaEntry[0] : 'Store Floor',
        monitored,
      };
    }

    return {
      hour: b.hour,
      label: b.label,
      windowLabel: b.windowLabel,
      count: total,
      isPeak: false,
      pestCounts: [],
      topArea: null,
      monitored,
    };
  });

  const peakHours = series.filter((pt) => pt.isPeak);
  let insight = 'No confirmed pest activity recorded across monitored hours in this period.';
  if (peakHours.length === 1) {
    const pk = peakHours[0];
    insight = `Most pest activity occurred between ${formatHourShort(pk.hour)} and ${formatHourShort((pk.hour + 1) % 24)}.`;
  } else if (peakHours.length > 1) {
    const shown = peakHours.slice(0, 2).map((pk) => pk.windowLabel).join(' and ');
    const moreText = peakHours.length > 2 ? ` (+${peakHours.length - 2} more)` : '';
    insight = `Peak pest activity tied between ${shown}${moreText} (${maxCount} sightings each).`;
  }

  return { series, maxCount, peakHours, insight };
}

// A false detection remains searchable in history, outside the review workload.
export function computeInspectionProgress(eventsList) {
  const rows = eventsList.filter(event => event.review_status !== FALSE_DETECTION);
  const total = rows.length;
  const segments = [
    { key: 'New', color: '#d97706', bg: '#fffbeb', border: '#fde68a' },
    { key: 'Checked', color: '#16a34a', bg: '#f0fdf4', border: '#bbf7d0' },
  ].map(def => {
    const count = rows.filter(event => matchesReview(event, def.key)).length;
    return { ...def, label: reviewLabels[def.key], count, pct: total ? Math.round(count / total * 100) : 0 };
  });
  return { total, segments, pendingCount: segments[0].count };
}
