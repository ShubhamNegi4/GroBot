// Each byte is the simulated unit count for one category in one store on one IST date.
// Index order in v1 is day, SHOP-001 through SHOP-008, then the categories below.
import { getDb } from './db.js';

const categories = ['Milk', 'Dry fruits', 'Rice & grains', 'Snacks', 'Utensils', 'Pulses', 'Bread', 'Cooking oil'];
const first = '2026-09-22';
const DAY = 86400000;
const dateKey = ms => new Date(ms).toISOString().slice(0, 10);
const istDate = ms => dateKey(ms + 19800000);
const width = 8 * categories.length;

export function simulateDay(date) {
  const day = Date.parse(date) / DAY;
  // Consistent history across deployments. Demand rotates every few weeks.
  let seed = day + 487;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const phase = ((day - Date.parse('2026-12-14') / DAY) % 42 + 42) % 42;
  const focus = phase < 10 ? 1 : phase < 20 ? 3 : phase < 28 ? 2 : 0;
  const base = [38, 14, 32, 28, 9, 23, 26, 13];
  const weekend = [0, 6].includes(new Date(date).getUTCDay());
  const units = [];
  for (let shop = 0; shop < 8; shop++) {
    const traffic = [.88,1.04,.76,1.21,.98,.83,1.12,1.18][shop] * (weekend ? 1.18 : 1);
    base.forEach((normal, category) => {
      const boost = category === focus ? [40,49,31,32][focus] : 0;
      units.push(Math.round((normal + boost) * traffic * (.76 + .48 * random()) * (shop === category ? 1.2 : 1)));
    });
  }
  return Uint8Array.from(units);
}

// Bounded monthly writes, conditional on the number of days already present.
// Request parameters cannot choose a store, generate dates or submit sales.
export async function loadSales(db, today) {
  const result = [];
  for (let start = first; start <= today;) {
    const month = start.slice(0, 7);
    let next = start;
    const dates = [];
    do {
      dates.push(next);
      next = dateKey(Date.parse(next) + DAY);
    } while (next <= today && next.startsWith(month));

    let units = await db.readDemandMonth(month);
    for (let attempt = 0; units.length < dates.length * width && attempt < 2; attempt++) {
      if (units.length % width) throw Error('Incomplete category data');
      const missing = dates.slice(units.length / width).map(simulateDay);
      await db.extendDemandMonth(month, units, Buffer.concat([units, ...missing]));
      units = await db.readDemandMonth(month);
    }
    if (units.length < dates.length * width || units.length % width) throw Error('Sales unavailable');
    dates.forEach((date, i) => result.push({date, units:units.subarray(i * width, (i+1) * width)}));
    start = next;
  }
  return result;
}

let cached;
async function snapshot(today) {
  if (cached?.date !== today) {
    const promise = getDb().then(db => loadSales(db, today));
    cached = {date:today, promise};
    promise.catch(() => { if (cached?.promise === promise) cached = undefined; });
  }
  return cached.promise;
}

export function summarise(rows, own, start, end) {
  const totals = categories.map(() => 0);
  let from, to;
  for (const {date, units} of rows) {
    if (date < start || date > end) continue;
    from ??= date;
    to = date;
    if (units.length !== width) throw Error('Missing store data');
    for (let i = 0; i < width; i++) {
      if (Math.floor(i / categories.length) !== own) totals[i % categories.length] += units[i];
    }
  }
  const total = totals.reduce((a,b) => a+b, 0);
  const top = total ? categories.map((category, i) => ({ category, count:totals[i] }))
    .sort((a,b) => b.count - a.count).slice(0,3)
    .map(({category, count}) => ({category, share:Math.round(100 * count / total)})) : [];
  return { ok:true, simulated:true, neighbours:7, from:from ?? null, to:to ?? null, top };
}

function valid(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && dateKey(Date.parse(value)) === value;
}
export async function handleDemand(viewer, body, now = Date.now(), load = snapshot) {
  if (viewer?.role !== 'shopkeeper' || typeof viewer.shop_id !== 'string' || !/^SHOP-00[1-8]$/.test(viewer.shop_id)) {
    return {status:403, body:{ok:false}};
  }
  const today = istDate(now);
  const {start = '0001-01-01', end = today} = body || {};
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(k => !['start','end'].includes(k)) ||
      !valid(start) || !valid(end) || start > end) return {status:400,body:{ok:false}};
  try {
    if (!process.env.GROBOT_AWS_CONFIG) throw Error('AWS required');
    const rows = await load(today);
    return {status:200,body:summarise(rows, Number(viewer.shop_id.slice(-1))-1, start, end)};
  } catch {
    return {status:503,body:{ok:false,error:'Neighbourhood demand is unavailable.'}};
  }
}
