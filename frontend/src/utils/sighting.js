export function mlScore(event) {
  if (String(event?.detection_mode).toUpperCase() !== 'ML') return null;
  const raw = event.confidence;
  if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}
export function confidenceText(event) {
  const score = mlScore(event);
  return score == null ? 'Unavailable' : score.toLocaleString('en-IN', {
    style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
}
export function captureSource(event) {
  if (event?.data_source === 'ESP32') return 'ESP32 camera';
  if (event?.data_source === 'SIMULATED' || event?.is_test_record) return 'Simulated capture';
  return 'Source unrecorded';
}

// The history is newest first. A status filter only changes the records below the queue.
export function nextPending(rows) {
  return rows.find(row => matchesReview(row, 'New'));
}

// Retain the existing review API values so saved reviews need no migration.
export const FALSE_DETECTION = 'Incorrect Detection';
export const reviewLabels = {
  New: 'Unread',
  Checked: 'Reviewed',
  [FALSE_DETECTION]: 'False detection',
};

export function reviewKey(status) {
  return status === 'To Check' ? 'New' : status;
}

export function matchesReview(event, filter) {
  return filter === 'ALL' || reviewKey(event.review_status) === filter;
}

export function isChartSighting(event) {
  return event.status === 'PEST_DETECTED' && !event.suppressed_by_fault &&
    event.review_status !== FALSE_DETECTION;
}
