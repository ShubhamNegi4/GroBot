// Separate demo database only. Does not update or reset existing accounts.
import { pathToFileURL } from 'node:url';
import { DEFAULT_SHOPS } from './db.js';
import { demoEnabled, hashPassword } from './auth.js';

export async function demoShops(users, apply = false) {
  if (!demoEnabled()) throw new Error('Select the private shop demo environment first.');
  const existing = await users.find({}).toArray();
  const pending = [];
  for (const shop of DEFAULT_SHOPS) {
    const id = shop.shop_id;
    const username = 'shop' + Number(id.slice(-3));
    const user_id = 'DEMO-' + id;
    const conflicts = existing.filter(row => row.username === username || row.user_id === user_id ||
      (row.role === 'shopkeeper' && row.shop_id === id) || row.email === username);
    const row = conflicts[0];
    if (row && (conflicts.length !== 1 || !row.demo_only || row.username !== username ||
        row.user_id !== user_id || row.shop_id !== id || row.role !== 'shopkeeper' || !row.is_active)) {
      throw new Error('Account conflict for ' + id + '. Existing records were preserved.');
    }
    if (!row) pending.push({ username, user_id, shop_id: id, name: shop.owner });
    console.log(id, username, row ? 'already provisioned' : 'new demo user');
  }
  if (!apply || !pending.length) return;
  await users.createIndex({ username: 1 }, { unique: true });
  for (const account of pending) {
    const now = new Date().toISOString();
    await users.insertOne({
      ...account, role: 'shopkeeper', demo_only: true, is_active: true, session_version: 1,
      password_hash: hashPassword(account.username), created_at: now, updated_at: now,
    });
  }
}

async function main() {
  if (!demoEnabled() || !process.env.MONGODB_URI) {
    throw new Error('Set GROBOT_SHOP_DEMO=1, MONGODB_DB=grobot_shop_demo and a private demo MONGODB_URI.');
  }
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const apply = process.argv.includes('--apply');
    await demoShops(client.db('grobot_shop_demo').collection('users'), apply);
    console.log(apply ? 'Demo accounts ready.' : 'Dry run. No accounts changed.');
  } finally { await client.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Demo setup stopped.', error.code || (error.name === 'Error' ? error.message : 'Check database access.'));
    process.exitCode = 1;
  });
}
