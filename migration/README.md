# Move the eight existing GroBot shops to AWS

Run during a quiet window. Sign out and pause all dashboard updates, reviews, logins, ticket edits and admin sync until activation completes. Camera ingestion into the original AWS tables can continue. The migration checks that the source is stable through the final snapshot. There is no ongoing replication.

## Before applying

- Check the AWS billing console for the account and any shared organization allowances. This script checks provisioned throughput and approximate storage in Sydney only. Reserve 5 read and 5 write units, room for the small dataset, and eight Cognito Lite monthly users. It cannot guarantee a zero bill. Existing traffic, cross-region use, other projects and future usage still count. No auto scaling, SMS, paid Cognito features or backup options are enabled by the script.
- Keep the existing MongoDB credentials in Vercel until rollback is no longer needed. The Atlas IP rule must still allow both the migration and any rollback. Keep the original shop login file private. Use a trusted Mac without clipboard history or sharing when transferring the compact JSON. Clear the clipboard after pasting. Never paste credentials at a shell prompt.
- Confirm the Vercel production project grobot uses the team issuer for shubhamnegi4s-projects and the default team audience. The script sets up a federated IAM role for only that production project. It creates an IAM OIDC provider if missing, then grants GetItem, Query and PutItem on the new table and AdminInitiateAuth on the dedicated pool. Run as the AWS owner or an operator allowed to create those resources. No AWS keys are added to Vercel.
- A new user pool and table are created in ap-southeast-2. Keep names GroBotStoresV1 and GroBotDashboardV1 reserved for this project. The script expects only the eight existing active shop accounts. It stops on unknown collections, mixed accounts, or a conflicting table. It imports app records using their business keys, including review, audit, session revocation and fault history. It excludes MongoDB internal IDs and password hashes. The current app keeps signing and checking its own session tokens. Cognito verifies passwords. Adding more users requires separate Cognito and profile provisioning. Admin signup is disabled in AWS mode.

## In CloudShell

Use a dedicated Python environment with boto3 and pymongo including dnspython. Run python migration/move.py --account YOUR_ACCOUNT first, then repeat with --apply after checking capacity. The two hidden prompts during apply are the Atlas database password and the compact array from the private JSON file. Existing Cognito passwords are never reset on confirmed accounts. A partial import can leave staging resources. A repeat accepts identical imported rows and stops before overwriting a changed destination. If you see a mismatch, leave the deployment on Atlas and reconcile changes before proceeding.

## Activate and verify

On the Mac run bash migration/activate.sh followed by the absolute path of the original login file. Enter the final configuration JSON from CloudShell. The script adds one production environment variable, redeploys and tests all eight logins, session restore, isolated reads, logout and a sample AWS feed request. It attempts to roll back the switch if verification fails. For manual rollback use bash migration/activate.sh --rollback from the repository root. This requires continued Atlas access. If users have edited data on AWS, first preserve and reconcile those changes. Rollback changes the connection only. It does not backfill writes to Atlas.

Check a previously reviewed photo, mark a pending item checked and refresh. Confirm the change persists. Check the other stores before retiring Atlas. Leave the original S3 bucket and alert table intact. Keep the short-lived Atlas allowlist entry temporary.
