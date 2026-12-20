import React, { useEffect, useState } from 'react';
import { Store } from 'lucide-react';
import { fetchDemand } from '../services/grobotApi';
import { demandDates } from '../utils/shopAnalytics';
import '../styles/demand.css';

const tips = {
  'Dry fruits': 'Check your stock of dry fruits before placing your next order.',
  Milk: 'Check daily milk deliveries against your recent sales to avoid overstocking.',
  'Rice & grains': 'Check rice and grain supplies against your sales before the next delivery.',
  Snacks: 'Check which snack shelves need refilling before your busiest hours.',
  Utensils: 'Check your own utensil sales before setting aside more shelf space.',
  Pulses: 'Check which pulses are running low before reordering.',
  Bread: 'Compare daily bread sales with unsold loaves before increasing your order.',
  'Cooking oil': 'Check how much cooking oil you have left before your next delivery.',
};

const dates = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});

export default function NeighbourhoodDemand({ range }) {
  const { start, end } = demandDates(range);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState(null);
  const key = [start, end, retry].join('/');
  const current = result?.key === key ? result : null;
  const empty = start > end || current?.data?.top.length === 0;
  const data = current?.data;
  const leader = data?.top[0];

  useEffect(() => {
    if (start > end) return;
    const controller = new AbortController();
    let active = true;
    const timeout = setTimeout(() => controller.abort(), 15000);
    fetchDemand({ start, end }, controller.signal).then(summary => {
      if (!active) return;
      if (summary.top.some(row => !Object.hasOwn(tips, row.category)) ||
          (summary.top.length && !(Date.parse(summary.from) <= Date.parse(summary.to)))) {
        throw new Error('Unexpected sales summary');
      }
      setResult({ key, data: summary });
    }).catch(() => {
      if (active) setResult({ key, failed: true });
    }).finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [key, start, end]);

  return (
    <section className="card" aria-labelledby="demand-title">
      <div className="demand-heading">
        <h2 className="card-title demand-title" id="demand-title">
          <Store size={21} aria-hidden="true" /> Neighbourhood demand
        </h2>
        <div className="demand-meta">
          {leader && <span>{dates.formatRange(new Date(data.from), new Date(data.to))} · {data.neighbours} nearby shops</span>}
          <span className="demand-demo">Simulated sales</span>
        </div>
      </div>
      <div aria-live="polite">
        {empty ? (
          <p className="demand-info">No neighbourhood sales for these dates. Try another period.</p>
        ) : current?.failed ? (
          <div className="demand-info">Sales data is temporarily unavailable.{' '}
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => setRetry(n => n + 1)}>Retry</button>
          </div>
        ) : !leader ? (
          <p className="demand-info">Loading neighbourhood sales…</p>
        ) : (
          <div className="demand-body">
            <div className="demand-lead">
              <small>TOP SELLING CATEGORY</small>
              <h3>{leader.category}</h3>
              <p>{tips[leader.category]}</p>
            </div>
            <div className="demand-rank">
              <strong>Share of units sold</strong>
              {data.top.map(({ category, share }) => (
                <div className="demand-row" key={category}>
                  {category}
                  <span aria-hidden="true"><i style={{ width: (100 * share / Math.max(1, leader.share)) + '%' }} /></span>
                  <b>{share}%</b>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
