import { CONFIGURED_STORE_AREAS, PEST_META } from '../data/mockGrobotData';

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

export function formatDayMonth(dateIso) {
  if (!dateIso) return '';
  const d = new Date(`${dateIso}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return dateIso;
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

export function getReferenceAnchorMs(events) {
  const times = events
    .map((e) => new Date(e.observed_at).getTime())
    .filter((t) => !Number.isNaN(t));
  return times.length > 0 ? Math.max(Date.now(), Math.max(...times)) : Date.now();
}

export function filterByPeriod(items, periodKey, anchorMs, customRange = null) {
  if (!periodKey || periodKey === 'all') return items;

  if (periodKey === 'custom' && customRange) {
    const startStr = customRange.start || '';
    const endStr = customRange.end || '';
    const startMs = startStr ? new Date(`${startStr}T00:00:00+05:30`).getTime() : 0;
    const endMs = endStr ? new Date(`${endStr}T23:59:59.999+05:30`).getTime() : Infinity;
    return items.filter((ev) => {
      const t = new Date(ev.observed_at).getTime();
      return !Number.isNaN(t) && t >= startMs && t <= endMs;
    });
  }

  const anchorIst = toIstDate(anchorMs);
  if (!anchorIst) return items;

  const y = anchorIst.getUTCFullYear();
  const m = anchorIst.getUTCMonth();
  const d = anchorIst.getUTCDate();
  const startOfTodayIstUtc = Date.UTC(y, m, d) - IST_OFFSET_MS;

  let startMs = 0;
  let endMs = Infinity;

  if (periodKey === 'today' || periodKey === '24h') {
    startMs = periodKey === 'today' ? startOfTodayIstUtc : anchorMs - 24 * 3600 * 1000;
    endMs = anchorMs + 1;
  } else if (periodKey === 'yesterday') {
    startMs = startOfTodayIstUtc - 24 * 3600 * 1000;
    endMs = startOfTodayIstUtc;
  } else if (periodKey === '7' || periodKey === '7d') {
    startMs = startOfTodayIstUtc - 6 * 24 * 3600 * 1000;
  } else if (periodKey === '30' || periodKey === '30d') {
    startMs = startOfTodayIstUtc - 29 * 24 * 3600 * 1000;
  } else if (periodKey === '90') {
    startMs = startOfTodayIstUtc - 89 * 24 * 3600 * 1000;
  } else if (periodKey === '12m') {
    startMs = Date.UTC(y - 1, m, d) - IST_OFFSET_MS;
  }

  return items.filter((ev) => {
    const t = new Date(ev.observed_at).getTime();
    return !Number.isNaN(t) && t >= startMs && t < endMs;
  });
}

export function computeSightingsComparison(pestEvents, mode, anchorMs) {
  const hours = mode === 'daily' ? 24 : mode === 'weekly' ? 7 * 24 : 30 * 24;
  const windowMs = hours * 3600 * 1000;
  const curStart = anchorMs - windowMs;
  const prevStart = curStart - windowMs;

  const currentItems = [];
  const prevItems = [];

  pestEvents.forEach((ev) => {
    const t = new Date(ev.observed_at).getTime();
    if (Number.isNaN(t)) return;
    if (t >= curStart && t <= anchorMs) currentItems.push(ev);
    else if (t >= prevStart && t < curStart) prevItems.push(ev);
  });

  const curCount = currentItems.length;
  const prevCount = prevItems.length;
  const periodLabel =
    mode === 'daily' ? 'previous 24 hours' : mode === 'weekly' ? 'last week' : 'last month';

  let direction = 'same';
  let pctText = `No change compared with ${periodLabel}`;
  let pctValue = 0;

  if (prevCount === 0 && curCount === 0) {
    direction = 'same';
    pctText = `No sightings in ${periodLabel} or current period`;
  } else if (prevCount === 0 && curCount > 0) {
    direction = 'up';
    pctText = `${curCount} new (0 in ${periodLabel})`;
  } else {
    const pct = Math.round(((curCount - prevCount) / prevCount) * 100);
    pctValue = Math.abs(pct);
    if (pct > 0) {
      direction = 'up';
      pctText = `↑ ${pctValue}% compared with ${periodLabel}`;
    } else if (pct < 0) {
      direction = 'down';
      pctText = `↓ ${pctValue}% compared with ${periodLabel}`;
    } else {
      direction = 'same';
      pctText = `Unchanged compared with ${periodLabel}`;
    }
  }

  // Mini sparkline across 6 sub-buckets inside the current window
  const bucketSize = windowMs / 6;
  const sparkline = Array.from({ length: 6 }, (_, idx) => {
    const bStart = curStart + idx * bucketSize;
    const bEnd = bStart + bucketSize;
    const c = currentItems.filter((ev) => {
      const t = new Date(ev.observed_at).getTime();
      return t >= bStart && t < bEnd;
    }).length;
    return { idx: idx + 1, count: c };
  });

  return {
    count: curCount,
    prevCount,
    direction,
    pctText,
    sparkline,
    windowPeriodKey: mode === 'daily' ? '24h' : mode === 'weekly' ? '7' : '30',
  };
}

function summarizePestBreakdown(evList) {
  const byType = {};
  evList.forEach((ev) => {
    const label = ev.pest_type && PEST_META[ev.pest_type] ? PEST_META[ev.pest_type].label : 'Other';
    byType[label] = (byType[label] || 0) + 1;
  });
  return Object.entries(byType).map(([name, count]) => `${name}: ${count}`);
}

/**
 * Builds current & previous equivalent period series in IST,
 * distinguishing confirmed zero-detection monitored buckets (0) from unmonitored periods (null).
 */
export function buildPestTrendsSeries(pestEvents, allShopEvents, mode, anchorMs) {
  const allTimes = allShopEvents
    .map((e) => new Date(e.observed_at).getTime())
    .filter((t) => !Number.isNaN(t));
  const earliestMonitorMs = allTimes.length > 0 ? Math.min(...allTimes) : anchorMs;

  const anchorIst = toIstDate(anchorMs) || new Date();
  const y = anchorIst.getUTCFullYear();
  const m = anchorIst.getUTCMonth();
  const d = anchorIst.getUTCDate();
  const todayMidnightMs = Date.UTC(y, m, d) - IST_OFFSET_MS;

  const isMonitored = (bucketEndMs, bucketStartMs) =>
    bucketEndMs >= earliestMonitorMs && bucketStartMs <= anchorMs;

  const countInBucket = (list, startMs, endMs) => {
    const matched = list.filter((ev) => {
      const t = new Date(ev.observed_at).getTime();
      return !Number.isNaN(t) && t >= startMs && t < endMs;
    });
    return matched;
  };

  const formatHour = (h) => {
    if (h === 0) return '12 AM';
    if (h < 12) return `${h} AM`;
    if (h === 12) return '12 PM';
    return `${h - 12} PM`;
  };

  if (mode === 'today' || mode === 'yesterday') {
    const curDayStart = mode === 'today' ? todayMidnightMs : todayMidnightMs - 24 * 3600 * 1000;
    const prevDayStart = curDayStart - 24 * 3600 * 1000;

    return Array.from({ length: 24 }, (_, h) => {
      const cStart = curDayStart + h * 3600 * 1000;
      const cEnd = cStart + 3600 * 1000;
      const pStart = prevDayStart + h * 3600 * 1000;
      const pEnd = pStart + 3600 * 1000;

      const curMatched = countInBucket(pestEvents, cStart, cEnd);
      const prevMatched = countInBucket(pestEvents, pStart, pEnd);
      const curMonitored = isMonitored(cEnd, cStart);
      const prevMonitored = isMonitored(pEnd, pStart);
      const dateText = formatDayMonth(new Date(cStart + IST_OFFSET_MS).toISOString().slice(0, 10));

      return {
        label: formatHour(h),
        tooltipTitle: `${dateText} · ${formatHour(h)} IST`,
        current: curMonitored ? curMatched.length : null,
        previous: prevMonitored ? prevMatched.length : null,
        pestDetails: summarizePestBreakdown(curMatched),
        monitored: curMonitored,
      };
    });
  }

  if (mode === '7d') {
    return Array.from({ length: 7 }, (_, i) => {
      const offsetDays = 6 - i;
      const cStart = todayMidnightMs - offsetDays * 24 * 3600 * 1000;
      const cEnd = cStart + 24 * 3600 * 1000;
      const pStart = cStart - 7 * 24 * 3600 * 1000;
      const pEnd = cEnd - 7 * 24 * 3600 * 1000;

      const curMatched = countInBucket(pestEvents, cStart, cEnd);
      const prevMatched = countInBucket(pestEvents, pStart, pEnd);
      const curMonitored = isMonitored(cEnd, cStart);
      const prevMonitored = isMonitored(pEnd, pStart);

      const dIst = new Date(cStart + IST_OFFSET_MS);
      const weekday = dIst.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });
      const dayMonth = dIst.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        timeZone: 'UTC',
      });

      return {
        label: `${weekday}, ${dayMonth}`,
        tooltipTitle: `${weekday}, ${dayMonth} (IST)`,
        current: curMonitored ? curMatched.length : null,
        previous: prevMonitored ? prevMatched.length : null,
        pestDetails: summarizePestBreakdown(curMatched),
        monitored: curMonitored,
      };
    });
  }

  if (mode === '30d') {
    const start30 = todayMidnightMs - 29 * 24 * 3600 * 1000;
    return Array.from({ length: 5 }, (_, w) => {
      const cStart = start30 + w * 6 * 24 * 3600 * 1000;
      const cEnd = w === 4 ? todayMidnightMs + 24 * 3600 * 1000 : cStart + 6 * 24 * 3600 * 1000;
      const pStart = cStart - 30 * 24 * 3600 * 1000;
      const pEnd = cEnd - 30 * 24 * 3600 * 1000;

      const curMatched = countInBucket(pestEvents, cStart, cEnd);
      const prevMatched = countInBucket(pestEvents, pStart, pEnd);
      const curMonitored = isMonitored(cEnd, cStart);
      const prevMonitored = isMonitored(pEnd, pStart);

      const sText = formatDayMonth(new Date(cStart + IST_OFFSET_MS).toISOString().slice(0, 10));
      const eText = formatDayMonth(new Date(cEnd - 1000 + IST_OFFSET_MS).toISOString().slice(0, 10));

      return {
        label: `Week ${w + 1}`,
        tooltipTitle: `Week ${w + 1} (${sText} – ${eText})`,
        current: curMonitored ? curMatched.length : null,
        previous: prevMonitored ? prevMatched.length : null,
        pestDetails: summarizePestBreakdown(curMatched),
        monitored: curMonitored,
      };
    });
  }

  if (mode === '12m') {
    return Array.from({ length: 12 }, (_, i) => {
      const monthIdx = 11 - i;
      const cStart = Date.UTC(y, m - monthIdx, 1) - IST_OFFSET_MS;
      const cEnd = Date.UTC(y, m - monthIdx + 1, 1) - IST_OFFSET_MS;
      const pStart = Date.UTC(y - 1, m - monthIdx, 1) - IST_OFFSET_MS;
      const pEnd = Date.UTC(y - 1, m - monthIdx + 1, 1) - IST_OFFSET_MS;

      const curMatched = countInBucket(pestEvents, cStart, cEnd);
      const prevMatched = countInBucket(pestEvents, pStart, pEnd);
      const curMonitored = isMonitored(cEnd, cStart);
      const prevMonitored = isMonitored(pEnd, pStart);

      const dIst = new Date(cStart + IST_OFFSET_MS);
      const monName = dIst.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });
      const yr = dIst.getUTCFullYear();

      return {
        label: monName,
        tooltipTitle: `${monName} ${yr}`,
        current: curMonitored ? curMatched.length : null,
        previous: prevMonitored ? prevMatched.length : null,
        pestDetails: summarizePestBreakdown(curMatched),
        monitored: curMonitored,
      };
    });
  }

  // All Time: dynamic Month + Year buckets covering earliest to latest record
  const monthMap = new Map();
  pestEvents.forEach((ev) => {
    const dIst = toIstDate(ev.observed_at);
    if (!dIst) return;
    const key = `${dIst.getUTCFullYear()}-${String(dIst.getUTCMonth() + 1).padStart(2, '0')}`;
    const cur = monthMap.get(key) || {
      key,
      label: dIst.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
      items: [],
    };
    cur.items.push(ev);
    monthMap.set(key, cur);
  });

  const sorted = Array.from(monthMap.values()).sort((a, b) => a.key.localeCompare(b.key));
  return sorted.map((bucket, idx) => ({
    label: bucket.label,
    tooltipTitle: bucket.label,
    current: bucket.items.length,
    previous: idx > 0 ? sorted[idx - 1].items.length : null,
    pestDetails: summarizePestBreakdown(bucket.items),
    monitored: true,
  }));
}

/**
 * Assigns priority colors to sorted area bars so equal detection counts share identical colors.
 */
export function buildAffectedAreasData(pestEvents, areaPeriod, anchorMs, hasLoaded) {
  const filtered = filterByPeriod(pestEvents, areaPeriod, anchorMs);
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
export function buildHourlyActivitySeries(confirmedEvents, allShopEvents, periodKey, customRange, anchorMs) {
  const allTimes = allShopEvents
    .map((e) => new Date(e.observed_at).getTime())
    .filter((t) => !Number.isNaN(t));
  const earliestMonitorMs = allTimes.length > 0 ? Math.min(...allTimes) : anchorMs;

  const anchorIst = toIstDate(anchorMs) || new Date();
  const y = anchorIst.getUTCFullYear();
  const m = anchorIst.getUTCMonth();
  const d = anchorIst.getUTCDate();
  const todayMidnightMs = Date.UTC(y, m, d) - IST_OFFSET_MS;

  // Determine active window [winStartMs, winEndMs] for monitoring checks
  let winStartMs = earliestMonitorMs;
  let winEndMs = anchorMs;
  if (periodKey === 'today') {
    winStartMs = todayMidnightMs;
    winEndMs = anchorMs;
  } else if (periodKey === 'yesterday') {
    winStartMs = todayMidnightMs - 24 * 3600 * 1000;
    winEndMs = todayMidnightMs;
  } else if (periodKey === '7' || periodKey === '7d') {
    winStartMs = todayMidnightMs - 6 * 24 * 3600 * 1000;
  } else if (periodKey === '30' || periodKey === '30d') {
    winStartMs = todayMidnightMs - 29 * 24 * 3600 * 1000;
  } else if (periodKey === '90') {
    winStartMs = todayMidnightMs - 89 * 24 * 3600 * 1000;
  } else if (periodKey === 'custom' && customRange) {
    winStartMs = customRange.start
      ? new Date(`${customRange.start}T00:00:00+05:30`).getTime()
      : earliestMonitorMs;
    winEndMs = customRange.end
      ? new Date(`${customRange.end}T23:59:59.999+05:30`).getTime()
      : anchorMs;
  }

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
    if (allTimes.length === 0) return false;
    if (winEndMs < earliestMonitorMs || winStartMs > anchorMs) return false;
    if (periodKey === 'today' || periodKey === 'yesterday') {
      const hStart = winStartMs + hour * 3600 * 1000;
      const hEnd = hStart + 3600 * 1000;
      return hEnd >= earliestMonitorMs && hStart <= anchorMs;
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

/**
 * Computes Inspection Progress counts and percentages across the 4 review statuses.
 */
export function computeInspectionProgress(eventsList) {
  const total = eventsList.length;
  const defs = [
    { key: 'New', label: 'Needs review', plural: 'Needs review', color: '#ef4444', bg: '#fef2f2', border: '#fecaca' },
    { key: 'To Check', label: 'To Check', plural: 'To Check', color: '#f59e0b', bg: '#fffbeb', border: '#fde68a' },
    { key: 'Checked', label: 'Checked', plural: 'Checked', color: '#16a34a', bg: '#f0fdf4', border: '#bbf7d0' },
    {
      key: 'Incorrect Detection',
      label: 'Incorrect Detection',
      plural: 'Incorrect Detections',
      color: '#64748b',
      bg: '#f1f5f9',
      border: '#cbd5e1',
    },
  ];

  const segments = defs.map((def) => {
    const count = eventsList.filter((ev) => ev.review_status === def.key).length;
    const pct = total > 0 ? Math.round((count / total) * 100) : 0;
    return { ...def, count, pct };
  });

  const pendingCount =
    (segments.find((s) => s.key === 'New')?.count || 0) +
    (segments.find((s) => s.key === 'To Check')?.count || 0);

  return { total, segments, pendingCount };
}
