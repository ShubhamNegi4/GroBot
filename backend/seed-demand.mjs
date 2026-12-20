// One-time production import using GroBot's existing Vercel role. No user input.
import { getAwsStore } from './aws-store.js';
import { loadSales, simulateDay, summarise } from './demand.js';

export async function seed(db, today) {
  const rows = await loadSales(db, today);
  if (rows.length < 90 || rows.at(-1).date !== today ||
      rows.some(({date,units}) => !Buffer.from(units).equals(simulateDay(date)))) {
    throw Error('Simulated category sales read-back check failed');
  }
  for (let i=0; i<8; i++) {
    for (const n of [7,20,rows.length]) {
      const result = summarise(rows,i,rows.at(-n).date,today);
      if (result.top.length !== 3 || !result.top[0].share) throw Error('Missing category summary');
    }
  }
  console.log('Verified category sales for 8 shops through', today, rows.length, 'days');
}

if (process.argv[2] === '--production') {
  if (process.env.VERCEL_ENV !== 'production' ||
      JSON.parse(process.env.GROBOT_AWS_CONFIG || '{}').table !== 'GroBotDashboardV1') {
    throw Error('Requires GroBot production environment');
  }
  await seed(getAwsStore(), new Date(Date.now() + 19800000).toISOString().slice(0,10));
}
