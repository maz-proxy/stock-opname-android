# Stock Opname Android

The project supports two separate deployments. Local development uses the laptop backend with SQLite and local files. The hosted GitHub/Vercel deployment uses Vercel API functions, Google Firestore for structured app data, Google Drive for uploaded files, and a separate Supabase project for chat.

This repository is a separate project. Use new Google, Supabase, and Vercel resources for it; do not change or reuse resources belonging to the running project.

In local mode, active data remains on the laptop. The optional completed-archive sync is disabled by default.

## Requirements

- Node.js 24 or newer
- PowerShell on Windows

## Run locally

From this folder:

```powershell
npm.cmd ci
Copy-Item .env.example .env
npm.cmd run setup:owner
npm.cmd run start:local
```

The one-time owner setup creates the `indra` account and prints a temporary password. Save it securely, sign in at `http://127.0.0.1:8080`, and replace it when prompted. For manual use, keep the server terminal open while using the app. By default, the server binds only to `127.0.0.1`; this deliberately limits access to the laptop.

## Start automatically on Windows sign-in

After configuring the local backend, install a per-user Windows Task Scheduler task:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-local-backend-autostart.ps1
```

The task starts `local-server.js` in the background when the Windows account that installed it signs in. It runs under that account with normal user permissions, uses the project's `.env`, and does not require opening a terminal each time. This is triggered by Windows sign-in, not by logging into the Owner account in the browser. The laptop must stay awake and the Windows user must remain signed in while staff use the backend.

Remove the task when it is no longer needed:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-local-backend-autostart.ps1 -Remove
```

## Use on the same Wi-Fi

The server can serve laptops and phones on the same trusted Wi-Fi using HTTPS. Do not use a guest Wi-Fi network with client isolation, and do not configure router port forwarding.

1. Reserve the laptop's Wi-Fi IPv4 address in the router so it does not change. Find the current address in PowerShell:

   ```powershell
   Get-NetIPAddress -InterfaceAlias "Wi-Fi" -AddressFamily IPv4
   ```

2. From this project folder, create a local HTTPS certificate for that private address. This installs the local root certificate into the current Windows user's trust store, creates an ignored `.env`, and prepares an Android network policy scoped to that server IP:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-local-lan.ps1 -IPAddress 192.168.1.25
   ```

   The temporary execution-policy setting applies only to that PowerShell process. Replace the example address with the laptop's actual reserved address. If that address changes later, rerun setup and reinstall the generated root certificate on connected devices.

3. Set the Wi-Fi network profile to **Private** in Windows **Settings → Network & Internet → Wi-Fi → [connected network]**. In an elevated PowerShell opened in this folder, create the firewall rule:

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\allow-private-lan.ps1
   ```

   The rule allows TCP port 8080 only from the local subnet on the Private profile.

4. Transfer only `local-backend-certs\stock-opname-local-root.cer` to each staff device over a trusted method. Never transfer the server `.pfx` file or its passphrase. Install the `.cer` as a trusted root/CA certificate on each device:
   - **Android:** Open **Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**. Names vary by Android version and manufacturer. Complete the confirmation, then restart Chrome.
   - **iPhone/iPad:** Open the `.cer` profile and install it from **Settings → Profile Downloaded** or **General → VPN & Device Management**. Then enable it under **Settings → General → About → Certificate Trust Settings → Enable Full Trust for Root Certificates**.
   - **Windows:** Run `certmgr.msc`, import the `.cer` under **Current User → Trusted Root Certification Authorities → Certificates**, then restart Chrome or Edge.
   - **macOS:** Import the `.cer` into **Keychain Access**. Open the certificate, expand **Trust**, and set **When using this certificate** to **Always Trust**; restart Safari or Chrome.

   This is a private local certificate authority. Install it only on devices you control. If the certificate or server IP changes, rerun the setup and install the new root certificate on every staff device.
5. If `data\` does not exist yet, create the Owner once with `npm.cmd run setup:owner`; save the printed temporary password securely. Then start the server with `npm.cmd run start:local`.
6. On another device connected to the same Wi-Fi, open `https://[laptop-ip]:8080` (for example `https://192.168.1.25:8080`). The Android debug APK can use the same URL in **Alamat server laptop**; its network policy trusts user-installed CA certificates only for this IP. Rebuild the APK after running the certificate setup.

Keep the server terminal open and prevent the laptop from sleeping during stock opname. A laptop restart requires starting the server again. HTTPS protects credentials and data in transit; local accounts and data still depend on securing the laptop and backing up `data\`.

## Local data and backups

The default data directory is `data\`, which is ignored by Git. It contains the SQLite database and uploaded files. Stop the server cleanly before backing up the whole directory, and store the backup somewhere access-controlled. Keep independent backup copies; this laptop is the active data host.

Completed sessions remain in the local database. The Owner can see local storage usage and the archive outbox status in **Kelola Akun → Pemakaian Storage**.

## Optional Supabase archive sync

Cloud sync is intentionally off. No Supabase connection or migration is performed by the default setup. Do not add production credentials or enable sync as part of routine local testing.

The sync code requires all of the following to be configured explicitly in the server's private `.env`:

- `ENABLE_SUPABASE_ARCHIVE_SYNC=true`
- `SUPABASE_ARCHIVE_URL` set to the intended Supabase project URL
- `SUPABASE_ARCHIVE_SERVICE_ROLE_KEY` set to that project's service-role key

The server uploads completed-session payloads and their source workbooks from its local outbox. The private Supabase bucket and archive table are provisioned by `supabase\migrations\20261204000100_stock_opname_archives.sql`; review that migration and apply it manually to the intended Supabase project before enabling sync. The Owner can list cloud archives in **Session SO** and import one to the local server, including its workbooks, before opening or restoring it. The service-role key remains server-side and must never be placed in browser code or committed. Treat archived stock data as sensitive operational data.

## Tests

```powershell
npm.cmd run test:local
```

The test uses a temporary SQLite directory and a loopback-only ephemeral port. Archive sync does not contact a live Supabase project.

## Android

Build the Android debug APK with `npm.cmd run android:apk` after local LAN HTTPS setup. The generated Android policy trusts user-installed certificates only for the configured laptop IP; other connections continue to use system certificates. Camera access and multi-device stock-opname flows still need a real-device acceptance test before live use or distribution.

To build a separate APK that opens the Apps Script deployment, set
`$env:STOCK_OPNAME_APPS_SCRIPT_URL` to its `/exec` URL, then run
`npm.cmd run android:apps-script:apk`. This build loads the web app from Google
at runtime; it does not use a laptop backend and requires an internet
connection. Test Google account sign-in on a real Android device before
distributing it, because embedded WebViews can have different Google sign-in
behavior from Chrome.

The Apps Script APK also bridges the existing CameraX/ML Kit scanner from the
native WebView host to the Apps Script HTML-service frame using origin-checked
`postMessage`. This requires Android System WebView support for document-start
scripts; other environments continue using the browser camera scanner.

## Publishing

Connect this GitHub repository to a **new Vercel project**. Vercel hosts the frontend and rewrites all API URLs to one serverless function, keeping the deployment within the Hobby plan's 12-function limit. That function calls the Google Firestore and Drive APIs directly. The hosted setup does **not** use Apps Script.

## Firestore and Drive backend

The Vercel backend stores structured app data and accounts in Google Firestore, uploaded files in a private Google Drive folder, and chat messages/realtime events in a **new Supabase project**. Chat attachments are stored in Drive. Keep the Firestore project and Drive folder owned by the new Google account; do not reuse the running project's resources.

### Prepare Google and Supabase

1. Using a **new Google account**, create a Google Cloud project, enable the Cloud Firestore API and Google Drive API, and create a Firestore database in Native mode.
2. Configure OAuth for that account with `https://www.googleapis.com/auth/datastore` and `https://www.googleapis.com/auth/drive` scopes. Generate a refresh token for the account and keep it private. OAuth consent-screen testing mode can expire refresh tokens; production use may require publishing and Google verification for the requested scopes.
3. Create a private Google Drive folder using the same account. Keep the Google Cloud project ID and folder ID for Vercel configuration.
4. Create a **new Supabase project** for chat only. Apply [`20261209000100_stock_opname_chat_realtime.sql`](./supabase/migrations/20261209000100_stock_opname_chat_realtime.sql) in its SQL Editor. Do not use the running project's Supabase credentials or data.

### Configure the new Vercel project

Set these environment variables in the new Vercel project (Production):

- `GOOGLE_OAUTH_CLIENT_ID`
- `GOOGLE_OAUTH_CLIENT_SECRET`
- `GOOGLE_OAUTH_REFRESH_TOKEN`
- `GOOGLE_BACKEND_PROJECT_ID`
- `GOOGLE_BACKEND_DRIVE_FOLDER_ID`
- `GOOGLE_BACKEND_SETUP_KEY` — a random value of at least 32 characters, needed only for initial setup.
- `STOCK_OPNAME_CHAT_SUPABASE_URL`
- `STOCK_OPNAME_CHAT_SUPABASE_ANON_KEY`
- `STOCK_OPNAME_CHAT_JWT_SECRET` — keep private; never put it in frontend code or GitHub.
- `STOCK_OPNAME_CHAT_JWT_KEY_ID` — optional.
- `STOCK_OPNAME_STAFF_RESET_PASSWORD` — temporary password used for staff resets.

After connecting the repo and setting the variables, redeploy. Run the one-time Owner setup from PowerShell, replacing the Vercel URL and key:

```powershell
$headers = @{ "x-backend-setup-key" = "YOUR_GOOGLE_BACKEND_SETUP_KEY" }
Invoke-RestMethod -Method Post -Uri "https://YOUR-NEW-VERCEL-DOMAIN/api/setup/bootstrap" -Headers $headers
```

Save the returned temporary Owner password securely, then remove `GOOGLE_BACKEND_SETUP_KEY` from the Vercel environment and redeploy. The setup endpoint initializes Firestore and creates the `indra` Owner account. This creates a fresh database and does not migrate local data, users, or files from another project.

Firestore documents are stored as compressed application records. Do not manually edit the backend collections. Writes use an atomic Firestore commit with a database revision precondition; conflicting writes are rejected for reload instead of silently overwriting one another. Each application commit is limited to 450 document writes and 8 MiB.

Vercel briefly reuses Firestore snapshots for realtime polling to reduce duplicate reads. Firestore's daily free read quota still applies and depends on active users and stored data; monitor the project's Cloud Firestore API quotas. If the quota is exhausted, backend requests can fail until it resets. Enabling billing can incur charges.

If OAuth fails, `GOOGLE_AUTH_INVALID_GRANT` means Google rejected the refresh token (often because it was revoked, expired, or issued for a different OAuth client); `GOOGLE_AUTH_INVALID_CLIENT` means the Client ID and Client Secret were rejected. After changing Vercel environment variables, redeploy before testing again.

The local laptop backend remains available for local use but is not used by the hosted Vercel deployment. Do not change the running project's GitHub, Vercel, Google, or Supabase resources. The `apps-script/` deployment guide is for the optional Apps Script Android build only, not this hosted backend.
