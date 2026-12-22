import React, { useState, useEffect } from 'react';
import { PEST_META } from '../data/mockGrobotData';

import { mlScore, confidenceText } from '../utils/sighting';

export function hasDetectionBox(event) {
  const b = event?.bbox_xyxy;
  return mlScore(event) != null && Array.isArray(b) && b.length === 4 &&
    b.every(n => Number.isFinite(n) && n >= 0 && n <= 1) && b[2] > b[0] && b[3] > b[1];
}

// Match object-fit: contain with an SVG viewBox in the oriented photo's
// pixel coordinates. The box stays aligned through letterboxing and resizes.
export function DetectionPhoto({ event, alt, onError, showBox = true }) {
  const [size, setSize] = useState(null);
  const box = showBox && size && hasDetectionBox(event) ? event.bbox_xyxy : null;
  const region = box && {
    x: box[0] * size.w, y: box[1] * size.h,
    width: (box[2] - box[0]) * size.w, height: (box[3] - box[1]) * size.h,
    fill: 'none', vectorEffect: 'non-scaling-stroke',
  };
  return (
    <span style={{ position: 'relative', display: 'block', width: '100%', height: '100%', minHeight: 0, minWidth: 0 }}>
      <img src={event.image_url} alt={alt} referrerPolicy="no-referrer"
        style={{ width: '100%', height: '100%', display: 'block', objectFit: 'contain' }}
        onLoad={({ currentTarget: img }) => setSize({ w: img.naturalWidth, h: img.naturalHeight })}
        onError={onError} />
      {region && (
        <svg viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="xMidYMid meet"
          role="img" aria-label={`Model box for ${event.pest_type} at ${confidenceText(event)} confidence`}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
          <rect {...region} stroke="#06261e" strokeOpacity=".86" strokeWidth="4" />
          <rect {...region} stroke="#57ffd4" strokeWidth="2" />
        </svg>
      )}
    </span>
  );
}

export default function NightVisionSnapshot({
  event,
  compact = false,
  thumb = false,
  showProvenance = false,
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [event?.image_url]);

  const isPestDetected = event?.status === 'PEST_DETECTED';
  const liveUrl = isPestDetected && event?.image_url && !imgError ? event.image_url : null;
  const pestMeta = event?.pest_type ? PEST_META[event.pest_type] : null;
  const label = isPestDetected ? (pestMeta?.label || 'Possible pest') : 'No pest detected';
  const pestEmoji = pestMeta ? pestMeta.emoji : '📷';

  const timestampLabel = event?.observed_at
    ? new Date(event.observed_at).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Kolkata',
      })
    : '';

  if (thumb) {
    if (liveUrl) {
      return (
        <img
          loading="lazy"
          src={liveUrl}
          alt={label}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          style={{
            width: '68px',
            height: '48px',
            objectFit: 'cover',
            borderRadius: '8px',
            border: '1px solid #cbd5e1',
            display: 'block',
          }}
        />
      );
    }

    return (
      <div
        style={{
          width: '68px',
          height: '48px',
          borderRadius: '8px',
          background: 'linear-gradient(135deg, #0b1b14 0%, #143627 100%)',
          border: '1px solid #1d4d38',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span style={{ fontSize: '18px' }}>{pestEmoji}</span>
      </div>
    );
  }

  return (
    <div
      style={{
        background: 'var(--ir-bg)',
        borderRadius: '10px',
        overflow: 'hidden',
        border: '1px solid #1d3b2d',
        color: '#a7f3d0',
      }}
    >
      {liveUrl ? (
        <div style={{ position: 'relative', height: compact ? '160px' : '260px', background: '#050e0a' }}>
          <DetectionPhoto key={liveUrl} event={event} alt={label} onError={() => setImgError(true)} />
          {showProvenance && event?.is_test_record && (
            <div
              style={{
                position: 'absolute',
                top: '8px',
                right: '10px',
                fontSize: '11px',
                fontWeight: 700,
                background: 'rgba(37, 99, 235, 0.88)',
                color: '#ffffff',
                padding: '3px 8px',
                borderRadius: '999px',
              }}
            >
              Simulated capture
            </div>
          )}
        </div>
      ) : (
        <div
          style={{
            height: compact ? '140px' : '200px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            background: 'radial-gradient(circle, rgba(20,54,39,0.9) 0%, rgba(7,19,13,1) 100%)',
            padding: '16px',
            textAlign: 'center',
          }}
        >
          <span style={{ fontSize: compact ? '28px' : '36px' }}>{pestEmoji}</span>
          <div style={{ fontSize: '13.5px', fontWeight: 600, color: '#d1fae5' }}>
            {label}
          </div>
          <div style={{ fontSize: '11.5px', color: '#6ee7b7' }}>
            {!isPestDetected
              ? 'No pest detected — no photo saved'
              : imgError
                ? 'Photo unavailable for this record'
                : 'No photo attached'}
          </div>
        </div>
      )}

      <div
        style={{
          padding: '8px 12px',
          fontSize: '12px',
          background: '#050e0a',
          borderTop: '1px solid #163024',
          color: '#86efac',
          display: 'flex',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {event?.location || 'Store Area'} · {timestampLabel} IST
        </span>
        <span style={{ color: '#6ee7b7', flexShrink: 0, fontWeight: 600 }}>
          {mlScore(event) != null ? `ML ${confidenceText(event)}` : liveUrl ? 'Captured Photo' : 'Record'}
        </span>
      </div>
    </div>
  );
}
