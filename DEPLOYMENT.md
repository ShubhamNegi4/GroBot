# GroBot deployment and Shop 1 through Shop 8 sign-in

## Restore the existing dashboard

The existing deployment uses a separate frontend and backend. Sign-in returned HTTP 503 with `querySrv ENOTFOUND` before checking credentials. The backend health endpoint can still return 200 in this state.

1. In [MongoDB Atlas](https://cloud.mongodb.com/), select the existing project and open **Database → Clusters**. Confirm the original cluster exists. Resume it if paused and wait until it is running. If missing, check the project and backups before creating anything. A new cluster will not contain previous accounts, reviews or service tickets.
2. Open **Connect → Drivers → Node.js**. Compare the hostname in the new connection string with the hostname in the backend's production `MONGODB_URI`. Use the complete current URI with the Atlas **database user** and URL-encoded password. Remove any placeholder brackets. Preserve the existing database name in `MONGODB_DB`. The code defaults to `grobot_db`.
3. In a terminal, replace HOST_FROM_ATLAS with only the cluster hostname and run `nslookup -type=SRV _mongodb._tcp.HOST_FROM_ATLAS`. Expect SRV records. If the lookup fails, verify the hostname, cluster status and DNS before changing account passwords. Separately check Atlas Database Access for read/write privileges on the application database and Network Access for the provisioning computer and backend egress. Avoid opening Atlas to the entire internet.
4. In the Vercel team that owns **grobot-co4l-backend**, open **Settings → Environment Variables**. Check the Production values below. Preserve working secrets. Save any changes and redeploy the backend from the latest main commit under **Deployments**. Keep the existing **grobott** frontend pointed at `https://grobot-co4l-backend.vercel.app` via `VITE_BACKEND_URL`. Redeploy the frontend if that URL changes.
5. Run the account setup below against this same database. Verify on [the current dashboard](https://grobott-six.vercel.app/).

## Server environment

| Variable | Production value |
| --- | --- |
| `MONGODB_URI` | Complete private Atlas driver URI, including database credentials |
| `MONGODB_DB` | Existing application database name, or `grobot_db` for a fresh instance |
| `AUTH_JWT_SECRET` | Stable private random secret. For a new deployment generate one locally with `openssl rand -hex 32`. Changing it invalidates existing sessions. |
| `GROBOT_API_TOKEN` | GroBot dashboard API bearer token for the AWS data feed, without the Bearer prefix. An IAM access key will not work. |
| `GROBOT_API_BASE` | Optional. The existing AWS base URL is already the default. |
| `GROBOT_SHOP_DEMO` | Leave unset in production. |

Never put server secrets in Git, screenshots, chat or variables starting with VITE_. Use a different JWT secret on each independent deployment.

## Activate all eight shop accounts

Use a trusted computer with Git, Node.js 22 or later and npm. These commands work in Bash on macOS or Linux and Git Bash on Windows. Use a fresh directory. The first command starts Bash if the current shell is fish.

```sh
bash
```

Run the remaining commands in Bash. For the existing deployment use the repository below. For the independent deployment substitute `ShubhamNegi4/GroBot` for `ASHWINKUMAR2903/GroBot`.

```bash
git clone --branch main https://github.com/ASHWINKUMAR2903/GroBot.git grobot-accounts
cd grobot-accounts
npm --prefix backend install
read -r -s -p 'Atlas URI (input hidden): ' MONGODB_URI
echo
export MONGODB_URI
read -r -p 'Exact production database name: ' MONGODB_DB
export MONGODB_DB
test -n "$MONGODB_DB" && node backend/provision.mjs
```

Check that the plan lists exactly SHOP-001 through SHOP-008. Stop on a connection error, an empty database name or any **review** row. Inspect conflicting shop IDs, usernames and disabled or duplicate users with the database owner. Preserve existing accounts and records.

- **create** adds a missing account.
- **activate** assigns a password to a matching account without one.
- **keep** preserves the existing password. It cannot recover an unknown password.

After checking the database and plan, run in the same terminal.

```bash
test -n "$MONGODB_DB" && node backend/provision.mjs --apply && node backend/provision.mjs
unset MONGODB_URI MONGODB_DB
```

The final plan should show eight **keep** rows. If accounts were created or activated, the script prints the path to a private `grobot-private-*.json` file in the administrator's home folder. Match each password to the shop ID printed as saved. Distribute each shop's password separately through a private channel. Store the file securely. If every row was already **keep**, there is no new password file. Do not use the bulk rotation flag for a single missing password.

Production IDs are `shop-001` through `shop-008`. Select Shop 1 and enter `shop-001` with its assigned password. Repeat for each store. Verify the correct store opens, refresh keeps the session, sign-out clears it and a mismatched store is rejected. Check the AWS events and photos after login. The short matching ID/password pairs only work in a private demo. This script does not create admin or technician accounts.

## Independent deployment under Shubham's accounts

1. Use [ShubhamNegi4/GroBot](https://github.com/ShubhamNegi4/GroBot), production branch **main**. Import it into the intended Vercel team as one project with repository root **./**. Keep the root vercel.json build and rewrites. Leave `VITE_BACKEND_URL` unset so the browser calls the same project's /db-api and /cloud-api routes.
2. Use a separate Atlas project and database user with access only to GroBot. If preserving existing data, arrange a private authorized backup and restore into an empty target first. Verify records and shop mappings before activating accounts. A fresh database leaves prior MongoDB history behind. AWS events and photos remain in AWS.
3. Set the server variables above on this project with the independent Atlas URI, credentials and JWT secret. Use the authorized AWS dashboard token. Configure separate email settings if using technician email notifications. Deploy, provision and verify all eight shops as described above.
4. Verify the new URL, a real sighting photo and session restore before directing users to it. Leave the original deployment intact during testing. A custom domain transfer or retirement of the original project is separate.

[Atlas connection troubleshooting](https://www.mongodb.com/docs/atlas/troubleshoot-connection/) · [Atlas driver setup](https://www.mongodb.com/docs/atlas/driver-connection/) · [Vercel environment settings](https://vercel.com/docs/environment-variables/managing-environment-variables)
