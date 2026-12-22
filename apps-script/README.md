# Google Apps Script deployment

The Apps Script Web App serves the existing Stock Opname interface and its API
from one `/exec` URL. The UI is built from the root `index.html` and
`local-backend-client.js`; local images, audio, and icons are embedded into the
generated Apps Script HTML. App data is stored in a private Google spreadsheet,
and uploaded files are stored in private Google Drive folders.

This is an optional Apps Script-hosted deployment for the separate Android
Apps Script APK. The regular GitHub/Vercel deployment uses Vercel API functions
with Google Firestore and Drive APIs directly and does not use Apps Script; see
the root [`README.md`](../README.md) for that setup.

## 1. Prepare the Apps Script HTML

From the repository root, run:

```powershell
node apps-script/build-html.js
```

This creates `apps-script/Index.html` and `apps-script/ExportTemplate.gs`.
Re-run it whenever the root UI, `local-backend-client.js`, export template, or
a referenced asset changes.
The build uses smaller WebP variants under `assets/apps-script/` and splits the
main script into safe chunks so HtmlService does not truncate the page. Copy
the newly generated HTML after each build.

## 2. Create and configure the Apps Script project

1. Sign in to the Google account that will own the data, then open
   [script.google.com](https://script.google.com) and create a project.
2. Replace `Code.gs` with [`Code.gs`](./Code.gs) from this repository.
3. Add an HTML file named `Index` and copy in the generated
   [`Index.html`](./Index.html).
4. Add a script file named `ExportTemplate` and copy in the generated
   [`ExportTemplate.gs`](./ExportTemplate.gs).
5. Enable **Show "appsscript.json" manifest file in editor** in Project
   Settings, then replace the manifest with [`appsscript.json`](./appsscript.json).
6. Save the project.

## 3. Create the private database and Owner account

1. The bootstrap helper ends in `_` intentionally, so it is not exposed to the
   web app and may not appear in the editor function selector. Temporarily add
   this wrapper at the end of `Code.gs`:

   ```javascript
   function runBootstrapFromEditor() {
     setupBootstrap_();
   }
   ```

2. Save, select `runBootstrapFromEditor` in the Apps Script editor, and click
   **Run**. Review and approve the requested Google Sheets, Drive, and external
   request permissions.
3. Store the generated Owner username (`indra`) and password securely. The
   password is used when username/password mode is enabled.
4. Delete the temporary `runBootstrapFromEditor` wrapper and save the project
   before deploying. Do not deploy while the wrapper exists because public
   functions can be called through the web app bridge.

Bootstrap creates the spreadsheet tabs, private Drive folders, and the Owner
account. Do not share the spreadsheet or Drive folders publicly, and do not
run bootstrap again after an Owner has been created.

Do not run bootstrap again after an Owner account has been created.

## 4. Choose the sign-in mode

- **Username/password:** remove `STOCK_OPNAME_GOOGLE_USERS` from **Project
   Settings → Script properties**. Users sign in with an app username or the
   optional email address assigned to that account, plus its password. The
   Owner can assign email addresses when creating or editing accounts in
   **Kelola Akun Staf**.
- **Shared temporary password for staff resets (required):** set
  `STOCK_OPNAME_STAFF_RESET_PASSWORD` in **Project Settings → Script
  properties** to the approved default, with 8-256 characters. Every staff
  password reset returns this same temporary password, and the staff member
  must change it at the next login. Resets fail with a configuration error if
  the property is missing or invalid; new account creation always uses a random
  password. Restrict Apps Script project editor access and share this password
  privately.
- **Google account:** set `STOCK_OPNAME_GOOGLE_USERS` to a JSON object mapping
   invited Google addresses to unique app usernames. Map the Owner's account
   to `indra`; staff usernames that do not yet exist are created automatically
   with the staff role on first access. For example:

   ```json
   {"owner@gmail.com":"indra","staff@gmail.com":"staff1"}
   ```

   In Google-account mode, temporarily add this wrapper to `Code.gs`, run it
   once from the editor, and approve the Drive and Sheets permissions. It gives
   each listed account editor access to the shared spreadsheet and Drive data
   folder:

   ```javascript
   function shareInvitedUsersFromEditor() {
     return shareGoogleDatabaseWithInvites_();
   }
   ```

  Delete the temporary wrapper and save the project before deployment. Keep
  the allowlist up to date; removing an address blocks the account on its next
  API request. Invitees must authorize the script using their Google accounts.

Switching modes revokes existing app sessions automatically, so users must
sign in again. When switching to username/password mode, remove old invitees'
Editor access to the spreadsheet and Drive folder if they should no longer
have direct access to those files. Passwords for users auto-created in Google
mode are random; reset them from the Owner's user-management screen before
they use password mode. Existing user rows are upgraded to include the optional
email field automatically; no database reset is needed.

If the Owner password is unknown, reset it from the Apps Script editor by
temporarily adding and running this wrapper, then retrieve the one-time
temporary password from the execution log and remove the wrapper:

```javascript
function resetOwnerPasswordFromEditor() {
  return resetOwnerPasswordFromEditor_();
}
```

The Owner must change the temporary password at the next login. Never leave
the wrapper in the deployed project.

## 5. Configure and deploy the application

### Configure realtime chat

Chat keeps the existing Apps Script login, while Supabase stores chat messages,
read status, and realtime events. Other workspace data remains in Google Sheets;
chat attachments continue to use private Google Drive storage.

Create a **new Supabase project for this repository**. Do not reuse or change the
Supabase project used by the running application. In the new project:

1. Apply
   [`20261209000100_stock_opname_chat_realtime.sql`](../supabase/migrations/20261209000100_stock_opname_chat_realtime.sql)
   to the Supabase project using its SQL Editor.
2. In the new Apps Script project's **Project Settings → Script properties**, add:
   - `STOCK_OPNAME_CHAT_SUPABASE_URL`: the project URL
     (`https://<project-ref>.supabase.co`).
   - `STOCK_OPNAME_CHAT_SUPABASE_ANON_KEY`: the project's public anon key.
   - `STOCK_OPNAME_CHAT_JWT_SECRET`: the secret for the active Supabase HS256
     signing key. Keep it only in Script Properties; never put it in the HTML,
     repository, or chat. Do not use the `service_role` key.
   - `STOCK_OPNAME_CHAT_JWT_KEY_ID`: optional `kid` for the signing key, when
     Supabase provides one. It can be left unset for an HS256 shared-secret key
     when no key ID is exposed.
3. Keep the existing chat history intact until the first Owner login completes
   migration; other users' chat history stays available until then.

### Deploy

1. In a new Apps Script project owned by the new Google account, select
   **Deploy → New deployment → Web app**.
2. Set **Execute as** according to the selected sign-in mode:
   - **Username/password:** **Me (Owner)**. App accounts control access to
     data; users do not need Editor access to the spreadsheet or Drive folder.
   - **Google account:** **User accessing the web app**. Every invited user
     needs Editor access to the spreadsheet and Drive folder.
3. Set access to **Anyone with a Google account** (not anonymous access).
   In username/password mode, users still need a Google account to open the
   web app, then sign in using their app username and password. In Google mode,
   invited accounts sign in automatically and the server checks the Google
   identity against `STOCK_OPNAME_GOOGLE_USERS` on protected requests.
4. Deploy, approve access, then copy the `/exec` URL.
5. Open that `/exec` URL to use the optional Apps Script-hosted version. This
   deployment is separate from the GitHub/Vercel hosted project and is not its
   backend.

When code changes, edit the existing deployment and deploy a new version.
The `/exec` URL normally remains the same.
The presence of `STOCK_OPNAME_GOOGLE_USERS` selects Google-account mode; remove
that property to use username/password mode. Do not edit the internal
`STOCK_OPNAME_AUTH_MODE` property, which tracks mode changes and revokes old
sessions.

## Storage and operational notes

- Structured app state, accounts, sessions, audit events, and file metadata
  live in Google Sheets. Binary uploads live in private Google Drive folders.
- Shared workspace state is gzip-compressed in the browser for Apps Script
  requests and stored as compressed chunks in Sheets. Existing uncompressed
  state remains readable and is converted the next time it is saved. The
  expanded workspace limit is 20 million JSON characters.
- Files up to 50 MiB are supported, using chunked upload and download through
  `google.script.run`.
- Apps Script uses polling rather than persistent SSE connections.
- Google Apps Script, Sheets, Drive, and `UrlFetchApp` quotas apply. Keep
  independent backups of the spreadsheet and Drive files.
- The new backend does not automatically migrate existing SQLite data, user
  accounts, uploaded files, or archives.
- Only accounts in the Script Properties allowlist can use the app. Each
  invitee receives editor access to the spreadsheet and Drive folder so Apps
  Script can read and write shared data while executing as that user.
- Do not deploy as the owner with anonymous access. That would run data
  operations with the Owner's authority and is not the invite-only model.

## Local tests

From the repository root:

```powershell
node apps-script/build-html.js
node --test apps-script/tests/backend.test.js tests/apps-script-client.test.js
```

Local mocks do not validate Google permissions, quotas, or real deployment
behavior. Verify login, shared updates, uploads, downloads, and polling using
the deployed `/exec` URL and the intended Google account.
