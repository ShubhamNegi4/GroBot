import { MongoClient } from 'mongodb';


export const DEFAULT_SHOPS = [
  { shop_id: 'SHOP-001', name: 'Lakshmi Kirana & General Store', owner: 'Ramesh Nair', area: 'Indiranagar Cluster' },
  { shop_id: 'SHOP-002', name: 'Annapurna Provision Mart', owner: 'Suresh Gupta', area: 'Koramangala Cluster' },
  { shop_id: 'SHOP-003', name: 'Ganesh Super Bazar', owner: 'Mahesh Kulkarni', area: 'Jayanagar Cluster' },
  { shop_id: 'SHOP-004', name: 'Kaveri Mini Mart', owner: 'Deepak Hegde', area: 'Indiranagar Cluster' },
  { shop_id: 'SHOP-005', name: 'Balaji Grain & Grocery', owner: 'Vikram Sharma', area: 'Malleshwaram Cluster' },
  { shop_id: 'SHOP-006', name: 'Shree Sai Daily Needs', owner: 'Prakash Joshi', area: 'Koramangala Cluster' },
  { shop_id: 'SHOP-007', name: 'Narmada Kirana House', owner: 'Anita Deshmukh', area: 'Jayanagar Cluster' },
  { shop_id: 'SHOP-008', name: 'Metro Corner Groceries', owner: 'Arjun Verma', area: 'Malleshwaram Cluster' },
];

let cachedClient = globalThis.__grobotMongoClient || null;
let indexesEnsured = false;

export async function getDb() {
  if (process.env.GROBOT_AWS_CONFIG) {
    const { getAwsStore } = await import('./aws-store.js');
    return getAwsStore();
  }
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('Missing MONGODB_URI environment variable.');
  }

  if (!cachedClient) {
    cachedClient = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000,
    });
    await cachedClient.connect();
    globalThis.__grobotMongoClient = cachedClient;
  }

  const dbName = process.env.MONGODB_DB || 'grobot_db';
  const db = cachedClient.db(dbName);

  if (!indexesEnsured) {
    indexesEnsured = true;
    await Promise.all([
      db.collection('shops').createIndex({ shop_id: 1 }, { unique: true }),
      db.collection('users').createIndex({ username: 1 }, { unique: true }),
      db.collection('users').createIndex({ email: 1 }, { unique: true, sparse: true }),
      db.collection('revoked_tokens').createIndex({ jti: 1 }, { unique: true }),
      db.collection('event_reviews').createIndex({ event_id: 1 }, { unique: true }),
      db.collection('fault_tickets').createIndex({ ticket_id: 1 }, { unique: true }),
      db.collection('pest_events').createIndex({ event_id: 1 }, { unique: true }),
      db.collection('pest_events').createIndex({ shop_id: 1, observed_at: -1 }),
    ]).catch(() => {
      indexesEnsured = false;
    });

    // Seed default 8 shop profiles if empty
    const shopCount = await db.collection('shops').countDocuments();
    if (shopCount === 0) {
      await db
        .collection('shops')
        .insertMany(DEFAULT_SHOPS.map((s) => ({ ...s, updated_at: new Date().toISOString() })))
        .catch(() => {});
    }

    // Accounts are provisioned explicitly with individual credentials.
  }

  return db;
}
