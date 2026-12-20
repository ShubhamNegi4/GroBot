# GroBot shop rollout

This branch pairs the dashboard and authenticated API. The changes must ship together. Test on a private preview with a separate test database before enabling the production site. If using a standalone Express service, deploy the matching backend there too. Confirm VITE_BACKEND_URL points to that service, or leave it unset for same-origin Vercel functions.

## Data flow

- SHOP-001 accepts ESP32-CAM PIR captures after the rail controller signals arrival. Bind device publishing to its own AWS IoT topic. Keep old test records identifiable as historical samples.
- SHOP-002 through SHOP-008 share one metadata-only CSV and simulated grocery-store JPEGs. Never accept caller-supplied detection results. Limit simulation publishing to these seven shops.
- Both routes use V3 inference. Only confirmed detections become sightings. Check that the events API returns event_id, shop_id, observed_at, trigger_source, location, status, pest_type, detection_mode, data_source, model_version and confidence. The images route must return event_id and image_url. The UI accepts ML confidence as a fraction from 0 to 1. An individual confidence score cannot establish model accuracy.
- The separate private pilot package contains the processor and device integration. This branch does not modify AWS or issue passwords.

## Activate accounts

Set MONGODB_URI and the existing MONGODB_DB in a trusted administrator shell. On the backend, also configure a stable high-entropy AUTH_JWT_SECRET and the server-only GROBOT_API_TOKEN. Never expose these in frontend variables. Verify an existing administrator and technician can sign in with individual passwords. Legacy staff accounts without hashes need activation by the database administrator. No default password is assigned.

From the repository root, with dependencies installed, run the checks and review account actions.

```sh
node backend/test-shops.mjs
node frontend/test-shop.mjs
npm --prefix frontend run build
node backend/provision.mjs
```

The first two commands use mock data. Provisioning without --apply only reads the target users. Resolve any review rows first. An administrator can run `node backend/provision.mjs --apply` to add missing shops' logins and activate uninitialized accounts. Existing passwords are preserved. A keep result does not guarantee a unique password. Review `node backend/provision.mjs --rotate-seeded` separately. Combining it with --apply invalidates sessions and changes every matching standard shop account, including customized passwords. Obtain owner approval before rotating. Require unique passwords before enabling access.

The administrator receives a private file in their home directory. Secure it, check the saved IDs, and give each shopkeeper only their own login through a private channel. Never commit or post the file.

## Preview checks

1. Check zero cloud data requests before sign-in. Sign in as two different shopkeepers and verify each sees only their own photos, history, reviews and equipment. Try a different shop in the query and expect denial.
2. Check reload, session expiry, network failure, manual refresh and logout. Check old image inspection and an ML score from the source record. Verify fault-marked and incorrect records stay out of charts.
3. Verify administrator and technician workflows including notifications, snapshot sync and equipment reports. Measure live response times separately from local test counts.
4. Roll out the matching builds together. If needed, roll both back together and keep the previous deployment private until access controls have been checked. Do not restore shared passwords.

## Temporary shop demo

Keep this preview behind access controls. Anyone who knows the ID pattern can use any of the eight demo accounts. Use an isolated MongoDB database, a separate session secret and demo data only. Keep real customer and Shop 1 camera data out of this environment. The server rejects demo users in production and when the flag is off.

1. Configure the administrator shell and private demo backend with GROBOT_SHOP_DEMO=1, MONGODB_DB=grobot_shop_demo and a demo-only MONGODB_URI. Set a separate AUTH_JWT_SECRET on that backend. Use a local development server or access-restricted Vercel preview.
2. Run `node backend/demo-shops.mjs` to inspect the plan. Run `node backend/demo-shops.mjs --apply` to create missing demo logins. Existing accounts are preserved. The normal provisioning utility is for the separate regular database.
3. The shop sign-in request must include role shopkeeper, the selected shop_id (SHOP-001 through SHOP-008), identifier and password. Each numbered store uses its short lowercase ID for both fields. Staff continue to use their own accounts.
4. Disable GROBOT_SHOP_DEMO after the demonstration and restart the backend. The next authenticated request rejects a previous demo session. Do not reuse demo passwords for real accounts.
