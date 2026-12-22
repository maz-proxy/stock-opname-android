const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { gzipSync, gunzipSync } = require("node:zlib");
const test = require("node:test");

function createHarness() {
  const properties = new Map();
  const spreadsheets = new Map();
  const folders = new Map();
  const driveFiles = new Map();
  const fetchCalls = [];
  let uuidCounter = 0;
  let fileCounter = 0;
  let activeGoogleEmail = "";

  class FakeSheet {
    constructor(name) {
      this.name = name;
      this.data = [[]];
    }
    setName(name) { this.name = name; return this; }
    setFrozenRows() {}
    getLastRow() {
      for (let i = this.data.length - 1; i >= 0; i--) {
        if (this.data[i] && this.data[i].some((value) => value !== "" && value !== null && value !== undefined)) return i + 1;
      }
      return 0;
    }
    getMaxRows() { return this.data.length; }
    getRange(row, column, rowCount = 1, columnCount = 1) {
      const sheet = this;
      return {
        getValues() {
          const result = [];
          for (let r = row - 1; r < row - 1 + rowCount; r++) {
            const values = sheet.data[r] || [];
            result.push(Array.from({ length: columnCount }, (_, c) => values[column - 1 + c] ?? ""));
          }
          return result;
        },
        setValues(matrix) {
          matrix.forEach((values, r) => {
            const target = row - 1 + r;
            while (sheet.data.length <= target) sheet.data.push([]);
            for (let c = 0; c < columnCount; c++) sheet.data[target][column - 1 + c] = values[c];
          });
          return this;
        },
        clearContent() {
          for (let r = row - 1; r < row - 1 + rowCount; r++) {
            while (sheet.data.length <= r) sheet.data.push([]);
            for (let c = column - 1; c < column - 1 + columnCount; c++) sheet.data[r][c] = "";
          }
          return this;
        }
      };
    }
    appendRow(row) { this.data.push(row.slice()); }
    deleteRow(row) { this.data.splice(row - 1, 1); }
    insertRowsAfter(row, count) {
      for (let index = 0; index < count; index++) this.data.splice(row, 0, []);
    }
  }

  class FakeSpreadsheet {
    constructor(id) {
      this.id = id;
      this.sheets = [new FakeSheet("Sheet1")];
      this.editors = [];
    }
    getId() { return this.id; }
    addEditor(email) { this.editors.push(email); }
    getSheets() { return this.sheets; }
    getSheetByName(name) { return this.sheets.find((sheet) => sheet.name === name) || null; }
    insertSheet(name) {
      const sheet = new FakeSheet(name);
      this.sheets.push(sheet);
      return sheet;
    }
  }

  const utilities = {
    getUuid() {
      uuidCounter++;
      return `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, "0")}`;
    },
    computeDigest(_algorithm, value) {
      return Array.from(crypto.createHash("sha256").update(String(value)).digest());
    },
    computeHmacSha256Signature(value, key) {
      if (typeof value !== "string" || typeof key !== "string") {
        throw new TypeError("HMAC input and key must be strings.");
      }
      const body = Buffer.from(value);
      return Array.from(crypto.createHmac("sha256", String(key)).update(body).digest());
    },
    base64Encode(value) {
      return Buffer.from(value).toString("base64");
    },
    base64EncodeWebSafe(value) {
      return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    },
    base64Decode(value) {
      return Array.from(Buffer.from(String(value), "base64"));
    },
    newBlob(bytes, contentType, name) {
      const blob = {
        bytes: Buffer.from(bytes),
        contentType,
        name,
        getBytes() { return Array.from(this.bytes); },
        getDataAsString(encoding = "UTF-8") { return this.bytes.toString(encoding); }
      };
      return blob;
    },
    gzip(blob) {
      return utilities.newBlob(gzipSync(blob.bytes), "application/gzip", blob.name);
    },
    ungzip(blob) {
      return utilities.newBlob(gunzipSync(blob.bytes), "application/json", blob.name);
    },
    DigestAlgorithm: { SHA_256: "SHA_256" }
  };

  const context = {
    console,
    Date,
    JSON,
    Math,
    Object,
    Array,
    Number,
    String,
    RegExp,
    isFinite,
    Utilities: utilities,
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput(content) {
        return { content, setMimeType() { return this; }, getContent() { return this.content; } };
      }
    },
    HtmlService: {
      createHtmlOutputFromFile(fileName) {
        return {
          fileName,
          content: '<a href="?page=Dashboard">',
          getContent() { return this.content; },
          setContent(content) { this.content = content; return this; },
          setTitle(title) { this.title = title; return this; }
        };
      }
    },
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty: (key) => properties.get(key) || null,
          setProperty(key, value) { properties.set(key, String(value)); return this; },
          deleteProperty(key) { properties.delete(key); }
        };
      }
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Session: {
      getActiveUser() {
        return { getEmail: () => activeGoogleEmail };
      }
    },
    SpreadsheetApp: {
      create() {
        const spreadsheet = new FakeSpreadsheet(`sheet-${spreadsheets.size + 1}`);
        spreadsheets.set(spreadsheet.id, spreadsheet);
        return spreadsheet;
      },
      openById(id) { return spreadsheets.get(id); }
    },
    DriveApp: {
      createFolder(name) {
        const folder = makeFolder(name);
        folders.set(folder.id, folder);
        return folder;
      },
      getFolderById(id) { return folders.get(id); },
      getFileById(id) { return driveFiles.get(id); }
    },
    ScriptApp: {
      getOAuthToken: () => "test-oauth-token",
      getService: () => ({ getUrl: () => "https://script.google.com/macros/s/test-deployment/exec" })
    },
    UrlFetchApp: {
      fetch(url, options = {}) {
        fetchCalls.push({ url, options });
        if (String(url).indexOf("uploadType=resumable") >= 0 && options.method === "post") {
          return {
            getResponseCode: () => 200,
            getAllHeaders: () => ({ Location: "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=test-session" })
          };
        }
        if (String(url).indexOf("alt=media") >= 0) {
          const fileId = String(url).match(/\/files\/([^?]+)/)[1];
          const match = String(options.headers.Range).match(/^bytes=(\d+)-(\d+)$/);
          const rangeFile = driveFiles.get(decodeURIComponent(fileId));
          const bytes = rangeFile.blob.bytes;
          const start = Number(match[1]);
          const end = Number(match[2]) + 1;
          return {
            getResponseCode: () => 206,
            getContent: () => Array.from(bytes.subarray(start, end))
          };
        }
        const range = String(options.headers["Content-Range"]).match(/bytes (\d+)-(\d+)\/(\d+)$/);
        const final = Number(range[2]) + 1 === Number(range[3]);
        if (final) {
          driveFiles.set("resumable-file", {
            id: "resumable-file",
            trashed: false,
            getId() { return this.id; },
            setTrashed(value) { this.trashed = value; return this; }
          });
        }
        return {
          getResponseCode: () => final ? 201 : 308,
          getContentText: () => JSON.stringify({ id: "resumable-file" })
        };
      }
    },
    Logger: { log() {} }
  };

  function makeFolder(name) {
    const id = `folder-${folders.size + 1}`;
    const folder = {
      id,
      name,
      editors: [],
      getId() { return this.id; },
      addEditor(email) { this.editors.push(email); },
      createFolder(childName) {
        const child = makeFolder(childName);
        folders.set(child.id, child);
        return child;
      },
      createFile(blob) {
        fileCounter++;
        const fileId = `file-${fileCounter}`;
        const file = {
          id: fileId,
          blob,
          trashed: false,
          getId() { return this.id; },
          setName(fileName) { this.blob.name = fileName; return this; },
          setTrashed(value) { this.trashed = value; return this; },
          getBlob() {
            return {
              getBytes: () => Array.from(this.blob.bytes),
              getContentType: () => this.blob.contentType,
              getName: () => this.blob.name
            };
          }
        };
        driveFiles.set(fileId, file);
        return file;
      }
    };
    return folder;
  }

  const source = fs.readFileSync(path.join(__dirname, "..", "Code.gs"), "utf8");
  vm.createContext(context);
  vm.runInContext(source, context, { filename: "Code.gs" });
  const credentials = context.setupBootstrap_("indra");

  function call(method, route, { token, headers = {}, body = {} } = {}) {
    const proxyHeaders = { ...headers };
    if (token) proxyHeaders.authorization = `Bearer ${token}`;
    const output = context.doPost({
      postData: {
        contents: JSON.stringify({ method, path: route, headers: proxyHeaders, body })
      }
    });
    return JSON.parse(output.getContent());
  }

  return {
    context,
    credentials,
    call,
    driveFiles,
    properties,
    fetchCalls,
    setActiveGoogleEmail(email) { activeGoogleEmail = email; },
    spreadsheets
  };
}

test("bootstrap can resume resource creation when owner creation previously failed", () => {
  const backend = createHarness();
  const users = backend.context.sheet_("users");
  users.deleteRow(2);
  const resumed = backend.context.setupBootstrap_("indra");
  assert.equal(resumed.spreadsheetId, backend.credentials.spreadsheetId);
  assert.equal(resumed.driveFolderId, backend.credentials.driveFolderId);
  assert.equal(backend.context.rows_("users").filter((row) => row.role === "owner").length, 1);
  assert.throws(() => backend.context.setupBootstrap_("indra"), /Owner account already exists/);
});

test("owner password reset invalidates sessions and requires a password change", () => {
  const backend = createHarness();
  const previousLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  assert.equal(previousLogin.body.user.id.length > 0, true);
  assert.equal(previousLogin.body.expires_at > Math.floor(Date.now() / 1000), true);
  const reset = backend.context.resetOwnerPasswordFromEditor_();
  assert.equal(reset.username, backend.credentials.username);
  assert.notEqual(reset.temporaryPassword, backend.credentials.password);
  assert.equal(backend.call("POST", "/api/functions/admin-users", {
    token: previousLogin.body.access_token,
    body: { action: "list" }
  }).status, 401);
  assert.equal(backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: reset.username, password: reset.temporaryPassword }
  }).body.requires_password_change, true);
  const changed = backend.call("POST", "/api/functions/login-with-username", {
    body: {
      action: "change-initial-password",
      username: reset.username,
      temporaryPassword: reset.temporaryPassword,
      password: "owner-new-password-123"
    }
  });

  assert.equal(changed.status, 200);
  assert.equal(backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: reset.username, password: "owner-new-password-123" }
  }).status, 200);
});

test("staff password reset uses the configured shared temporary password", () => {
  const backend = createHarness();
  const ownerLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const ownerToken = ownerLogin.body.access_token;
  const created = backend.call("POST", "/api/functions/admin-users", {
    token: ownerToken,
    body: { action: "create", username: "staf" }
  });
  const unconfiguredReset = backend.call("POST", "/api/functions/admin-users", {
    token: ownerToken,
    body: { action: "reset-password", username: "staf" }
  });
  assert.equal(unconfiguredReset.status, 503);
  backend.properties.set("STOCK_OPNAME_STAFF_RESET_PASSWORD", "shared-temp-pass-123");

  const reset = backend.call("POST", "/api/functions/admin-users", {
    token: ownerToken,
    body: { action: "reset-password", username: "staf" }
  });
  assert.equal(reset.body.temporaryPassword, "shared-temp-pass-123");
  assert.notEqual(created.body.temporaryPassword, reset.body.temporaryPassword);
  const firstLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staf", password: reset.body.temporaryPassword }
  });
  assert.equal(firstLogin.body.requires_password_change, true);

  const changed = backend.call("POST", "/api/functions/login-with-username", {
    body: {
      action: "change-initial-password",
      username: "staf",
      temporaryPassword: reset.body.temporaryPassword,
      password: "staff-new-password-123"
    }
  });
  assert.equal(changed.status, 200);
  assert.equal(backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staf", password: "staff-new-password-123" }
  }).status, 200);

  const staffLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staf", password: "staff-new-password-123" }
  });
  const signOut = backend.call("POST", "/api/functions/admin-users", {
    token: ownerToken,
    body: { action: "sign-out-user", username: "staf" }
  });
  assert.equal(signOut.status, 200);
  assert.match(signOut.body.message, /semua sesi akun staf telah diakhiri/i);
  assert.equal(backend.context.rows_("users").find((user) => user.username === "staf").disabled, false);
  assert.equal(backend.call("POST", "/api/auth/session", {
    body: { access_token: staffLogin.body.access_token }
  }).status, 401);
});

test("Apps Script web app serves the UI and exposes API calls to the browser bridge", () => {
  const backend = createHarness();
  backend.context.sheet_("users").getRange(1, 9).setValues([[""]]);
  const html = backend.context.doGet({ parameter: {} });
  assert.equal(html.fileName, "Index");
  assert.equal(html.title, "STOCK OPNAME");
  assert.match(html.content, /href="https:\/\/script\.google\.com\/macros\/s\/test-deployment\/exec\?page=Dashboard"/);
  assert.equal(typeof backend.context.setupBootstrap, "undefined");
  assert.equal(typeof backend.context.resetOwnerPasswordFromEditor, "undefined");
  const result = backend.context.clientApiCall({
    method: "GET",
    path: "/api/health",
    headers: {},
    body: {}
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.provider, "apps-script");
  assert.equal(result.body.authMode, "password");
  assert.equal(backend.context.sheet_("users").getRange(1, 9).getValues()[0][0], "email");
  const directHealth = JSON.parse(backend.context.doGet({ parameter: { path: "/api/health" } }).getContent());
  assert.equal(directHealth.body.provider, "apps-script");
  assert.equal(directHealth.body.authMode, "password");
});

test("Google allowlist issues identity-bound sessions and disables password login", () => {
  const backend = createHarness();
  backend.properties.set("STOCK_OPNAME_GOOGLE_USERS", JSON.stringify({
    "owner@example.com": "indra",
    "staff@example.com": "staff1"
  }));
  assert.equal(backend.call("GET", "/api/health").body.authMode, "google");
  backend.setActiveGoogleEmail("owner@example.com");
  const ownerSession = backend.call("POST", "/api/auth/google-session");
  assert.equal(ownerSession.status, 200);
  assert.equal(ownerSession.body.data.session.user.user_metadata.username, "indra");

  const refreshed = backend.call("POST", "/api/auth/session", {
    body: { access_token: ownerSession.body.data.session.access_token }
  });
  assert.equal(refreshed.status, 200);

  backend.setActiveGoogleEmail("staff@example.com");
  const staffSession = backend.call("POST", "/api/auth/google-session");
  assert.equal(staffSession.status, 200);
  const staff = backend.context.rows_("users").find((user) => user.username === "staff1");
  assert.equal(staff.role, "staff");
  assert.equal(staffSession.body.data.session.user.user_metadata.must_change_password, false);

  const identityMismatch = backend.call("POST", "/api/auth/session", {
    body: { access_token: ownerSession.body.data.session.access_token }
  });
  assert.equal(identityMismatch.status, 403);
  assert.equal(identityMismatch.body.code, "GOOGLE_IDENTITY_MISMATCH");

  const deniedPasswordLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "indra", password: backend.credentials.password }
  });
  assert.equal(deniedPasswordLogin.status, 403);
  assert.equal(deniedPasswordLogin.body.code, "GOOGLE_AUTH_ONLY");

  backend.setActiveGoogleEmail("outsider@example.com");
  const notInvited = backend.call("POST", "/api/auth/google-session");
  assert.equal(notInvited.status, 403);
  assert.equal(notInvited.body.code, "GOOGLE_ACCOUNT_NOT_INVITED");
});

test("invited Google users receive editor access to the shared database files", () => {
  const backend = createHarness();
  backend.properties.set("STOCK_OPNAME_GOOGLE_USERS", JSON.stringify({
    "owner@example.com": "indra",
    "staff@example.com": "staff1"
  }));
  const shared = backend.context.shareGoogleDatabaseWithInvites_();
  assert.deepEqual(shared.sharedEmails, ["owner@example.com", "staff@example.com"]);
  const spreadsheet = backend.spreadsheets.get(backend.credentials.spreadsheetId);
  const folder = backend.context.DriveApp.getFolderById(backend.credentials.driveFolderId);
  assert.deepEqual(spreadsheet.editors, shared.sharedEmails);
  assert.deepEqual(folder.editors, shared.sharedEmails);
});

test("proxy wrapper returns health fields and explicit status/error envelopes", () => {
  const backend = createHarness();
  assert.deepEqual(backend.call("GET", "/api/health"), {
    status: 200,
    body: { status: "ok", provider: "apps-script", chunkedFiles: true, pollingRealtime: true, authMode: "password" }
  });
  assert.deepEqual(backend.call("GET", "/api/not-a-route"), {
    status: 404,
    body: { status: 404, code: "NOT_FOUND", message: "Rute API tidak ditemukan." }
  });
});

test("switching authentication modes revokes sessions from the previous mode", () => {
  const backend = createHarness();
  backend.properties.set("STOCK_OPNAME_GOOGLE_USERS", JSON.stringify({ "owner@example.com": "indra" }));
  backend.setActiveGoogleEmail("owner@example.com");
  const session = backend.call("POST", "/api/auth/google-session");
  assert.equal(session.status, 200);

  backend.properties.delete("STOCK_OPNAME_GOOGLE_USERS");
  assert.equal(backend.call("GET", "/api/health").body.authMode, "password");
  assert.equal(backend.call("POST", "/api/auth/session", {
    body: { access_token: session.body.data.session.access_token }
  }).status, 401);
});

test("authenticates, enforces owner permissions, and checks state versions under lock", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  assert.equal(login.status, 200);
  const ownerToken = login.body.access_token;
  const created = backend.call("POST", "/api/functions/admin-users", {
    token: ownerToken,
    body: { action: "create", username: "staf" }
  });
  assert.equal(created.status, 201);
  assert.ok(created.body.temporaryPassword);
  const initial = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staf", password: created.body.temporaryPassword }
  });
  assert.equal(initial.body.requires_password_change, true);
  const changed = backend.call("POST", "/api/functions/login-with-username", {
    body: {
      action: "change-initial-password",
      username: "staf",
      temporaryPassword: created.body.temporaryPassword,
      password: "staff-pass-123"
    }
  });
  assert.equal(changed.status, 200);
  const deniedAdmin = backend.call("POST", "/api/functions/admin-users", {
    token: changed.body.access_token,
    body: { action: "list" }
  });
  assert.equal(deniedAdmin.status, 403);

  const initialState = { resources: { brands: [], picNames: [], androidApp: null }, workspaces: [], sessions: [] };
  assert.equal(backend.call("POST", "/api/table", {
    token: ownerToken,
    body: { table: "stock_opname_state", action: "insert", values: { id: "stock-opname-team", data: initialState } }
  }).body.data.version, 1);
  const update = backend.call("POST", "/api/table", {
    token: ownerToken,
    body: {
      table: "stock_opname_state", action: "update",
      values: { data: { ...initialState, resources: { ...initialState.resources, brands: ["Brand"] } } },
      filters: [{ field: "id", op: "eq", value: "stock-opname-team" }, { field: "version", op: "eq", value: 1 }]
    }
  });
  assert.equal(update.body.data.version, 2);
  const stale = backend.call("POST", "/api/table", {
    token: ownerToken,
    body: {
      table: "stock_opname_state", action: "update", values: { data: initialState },
      filters: [{ field: "id", op: "eq", value: "stock-opname-team" }, { field: "version", op: "eq", value: 1 }]
    }
  });
  assert.deepEqual(stale.body, { data: null, count: 0 });
});

test("staff can delete their own active session only before session work or uploads exist", () => {
  const backend = createHarness();
  const ownerLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const created = backend.call("POST", "/api/functions/admin-users", {
    token: ownerLogin.body.access_token,
    body: { action: "create", username: "staf" }
  });
  const initialLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staf", password: created.body.temporaryPassword }
  });
  const staffLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: {
      action: "change-initial-password",
      username: "staf",
      temporaryPassword: created.body.temporaryPassword,
      password: "staff-pass-123"
    }
  });
  assert.equal(initialLogin.body.requires_password_change, true);
  const staffId = backend.context.findRow_("users", "username", "staf").id;
  const makeWorkspace = (id, ownerId, extraData = {}, started = true) => ({
    id,
    name: id,
    startedAt: started ? "2026-12-18T10:00:00.000Z" : "",
    scheduleOwnerUserId: ownerId,
    data: {
      activeSession: { id: "session-" + id, status: started ? "active" : "scheduled", createdByUserId: ownerId },
      products: [],
      serialMaster: {},
      scanEvents: [],
      manualEntries: [],
      pjEntries: [],
      inboundEntries: [],
      workbookFiles: [],
      importFile: "",
      importMessage: "",
      importDownloadedAt: "",
      importUploadedAt: "",
      layoutQuantities: {},
      layoutNumbers: {},
      ...extraData
    }
  });
  const state = {
    resources: { brands: [], picNames: [], androidApp: null },
    workspaces: [
      makeWorkspace("staff-empty", staffId),
      makeWorkspace("owner-empty", backend.context.findRow_("users", "username", backend.credentials.username).id),
      makeWorkspace("staff-scheduled", staffId, {}, false),
      makeWorkspace("owner-scheduled", backend.context.findRow_("users", "username", backend.credentials.username).id, {}, false),
      makeWorkspace("staff-scan", staffId, { scanEvents: [{ id: "scan-1" }] }),
      makeWorkspace("staff-manual", staffId, { manualEntries: [{ id: "manual-1" }] }),
      makeWorkspace("staff-upload", staffId, { importFile: "master.xlsx" })
    ],
    sessions: []
  };
  const inserted = backend.call("POST", "/api/table", {
    token: ownerLogin.body.access_token,
    body: { table: "stock_opname_state", action: "insert", values: { id: "stock-opname-team", data: state } }
  });
  assert.equal(inserted.status, 200);
  const updateState = (data, version) => backend.call("POST", "/api/table", {
    token: staffLogin.body.access_token,
    body: {
      table: "stock_opname_state",
      action: "update",
      values: { data },
      filters: [
        { field: "id", op: "eq", value: "stock-opname-team" },
        { field: "version", op: "eq", value: version }
      ]
    }
  });
  const afterOwnDelete = {
    ...state,
    workspaces: state.workspaces.filter((workspace) => !["staff-empty", "staff-scheduled"].includes(workspace.id))
  };
  assert.equal(updateState(afterOwnDelete, 1).status, 200);
  for (const workspaceId of ["owner-empty", "owner-scheduled", "staff-scan", "staff-manual", "staff-upload"]) {
    const attemptedDelete = {
      ...afterOwnDelete,
      workspaces: afterOwnDelete.workspaces.filter((workspace) => workspace.id !== workspaceId)
    };
    assert.equal(updateState(attemptedDelete, 2).status, 403, `${workspaceId} should not be deletable by this staff account`);
  }
});

test("chat session returns a short-lived Supabase JWT for the authenticated Apps Script user", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const user = backend.context.findRow_("users", "username", backend.credentials.username);
  const signingSecret = "test-chat-signing-secret-with-enough-entropy";
  backend.properties.set("STOCK_OPNAME_CHAT_SUPABASE_URL", "https://chat-project.supabase.co");
  backend.properties.set("STOCK_OPNAME_CHAT_SUPABASE_ANON_KEY", "public-anon-key");
  backend.properties.set("STOCK_OPNAME_CHAT_JWT_SECRET", signingSecret);
  backend.properties.set("STOCK_OPNAME_CHAT_JWT_KEY_ID", "hs256-signing-key-id");

  const result = backend.call("POST", "/api/chat/session", { token: login.body.access_token });
  assert.equal(result.status, 200);
  assert.equal(result.body.url, "https://chat-project.supabase.co");
  assert.equal(result.body.anonKey, "public-anon-key");
  assert.equal(result.body.legacyMigrationComplete, false);
  const [header, payload, signature] = result.body.accessToken.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString("utf8")), {
    alg: "HS256",
    typ: "JWT",
    kid: "hs256-signing-key-id"
  });
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  assert.equal(claims.sub, user.id);
  assert.equal(claims.aud, "authenticated");
  assert.equal(claims.role, "authenticated");
  assert.equal(claims.app_role, "owner");
  assert.equal(claims.chat_sender_name, backend.credentials.username.toUpperCase());
  const expectedSignature = crypto.createHmac("sha256", signingSecret)
    .update(`${header}.${payload}`)
    .digest("base64url");
  assert.equal(signature, expectedSignature);
  assert.equal(Object.values(result.body).includes(signingSecret), false);

  const completed = backend.call("POST", "/api/chat/migration-complete", { token: login.body.access_token });
  assert.equal(completed.status, 200);
  assert.equal(completed.body.complete, true);
  assert.equal(backend.properties.get("STOCK_OPNAME_CHAT_MIGRATION_COMPLETE"), "true");
  assert.equal(backend.call("POST", "/api/chat/session", { token: login.body.access_token })
    .body.legacyMigrationComplete, true);
  assert.doesNotThrow(() => backend.context.validateState_({
    chatMessages: [],
    chatArchiveMessages: [],
    chatReadAt: {}
  }));
  assert.throws(
    () => backend.context.validateState_({ chatMessages: [{ id: "legacy" }] }),
    (error) => error.code === "CHAT_MOVED_TO_SUPABASE",
  );
});

test("chat session explains when Supabase chat settings have not been configured", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const result = backend.call("POST", "/api/chat/session", { token: login.body.access_token });
  assert.equal(result.status, 503);
  assert.equal(result.body.code, "CHAT_NOT_CONFIGURED");
});

test("state rewrites trim stale chunks and imported audit events are retained", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const events = Array.from({ length: 5 }, (_, index) => ({
    id: `archive-event-${index}`,
    createdAt: new Date().toISOString(),
    type: "Archive imported",
    changes: []
  }));
  const largeState = {
    resources: {},
    workspaces: [],
    sessions: [{ id: "archive-session", snapshot: { historyEvents: events } }],
    padding: crypto.randomBytes(45000).toString("base64")
  };
  const inserted = backend.call("POST", "/api/table", {
    token,
    body: { table: "stock_opname_state", action: "insert", values: { id: "stock-opname-team", data: largeState } }
  });
  assert.equal(inserted.body.data.version, 1);
  assert.equal(backend.context.rows_("state").filter((row) => row.kind === "chunk").length, 2);
  assert.equal(backend.context.rows_("audit").length, events.length);

  const smallState = { resources: {}, workspaces: [], sessions: [] };
  const updated = backend.call("POST", "/api/table", {
    token,
    body: {
      table: "stock_opname_state",
      action: "update",
      values: { data: smallState },
      filters: [{ field: "id", op: "eq", value: "stock-opname-team" }, { field: "version", op: "eq", value: 1 }]
    }
  });
  assert.equal(updated.body.data.version, 2);
  assert.deepEqual(backend.context.readState_().data, smallState);
  assert.equal(backend.context.rows_("state").filter((row) => row.kind === "chunk").length, 1);
});

test("compressed state transport saves and reads workspaces larger than one megabyte", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const largeValue = "archive-snapshot-".repeat(70000);
  const state = {
    resources: {},
    workspaces: [],
    sessions: [{ id: "archive-session", snapshot: { data: largeValue } }]
  };
  const values = { id: "stock-opname-team", data: state, updated_by: "owner" };
  const inserted = backend.call("POST", "/api/state", {
    token,
    body: {
      action: "insert",
      valuesGzipBase64: gzipSync(Buffer.from(JSON.stringify(values))).toString("base64")
    }
  });

  assert.equal(inserted.status, 200);
  assert.equal(inserted.body.encoding, "gzip-base64-json");
  const decodedInsert = JSON.parse(gunzipSync(Buffer.from(inserted.body.payload, "base64")).toString("utf8"));
  assert.equal(decodedInsert.data.data.sessions[0].snapshot.data.length, largeValue.length);
  assert.ok(JSON.stringify(state).length > 1000000);
  assert.equal(backend.context.rows_("state").find((row) => row.kind === "meta").payload, "gzip-base64");
  assert.equal(JSON.parse(backend.context.rows_("changes")[0].payload).payload.new.data, undefined);

  const selected = backend.call("POST", "/api/state", { token, body: { action: "select" } });
  const decodedSelect = JSON.parse(gunzipSync(Buffer.from(selected.body.payload, "base64")).toString("utf8"));
  assert.deepEqual(decodedSelect.data.data, state);
});

test("legacy uncompressed workspace rows remain readable", () => {
  const backend = createHarness();
  const state = { resources: {}, workspaces: [], sessions: [{ id: "legacy-session" }] };
  backend.context.replaceRows_("state", [
    {
      kind: "meta",
      id: "stock-opname-team",
      chunk_index: "",
      payload: "",
      version: 4,
      updated_at: "2026-01-01T00:00:00.000Z",
      updated_by: "owner"
    },
    {
      kind: "chunk",
      id: "stock-opname-team",
      chunk_index: 0,
      payload: JSON.stringify(state)
    }
  ]);

  assert.deepEqual(backend.context.readState_().data, state);
});

test("password login accepts a registered email as well as a username", () => {
  const backend = createHarness();
  const ownerLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const ownerEmail = backend.call("POST", "/api/functions/admin-users", {
    token: ownerLogin.body.access_token,
    body: { action: "set-email", username: "indra", email: "owner@example.com" }
  });
  assert.equal(ownerEmail.status, 200);
  assert.equal(backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "OWNER@example.com", password: backend.credentials.password }
  }).status, 200);

  const created = backend.call("POST", "/api/functions/admin-users", {
    token: ownerLogin.body.access_token,
    body: { action: "create", username: "emailstaff", email: "Staff@Example.com" }
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.email, "staff@example.com");

  const firstLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: " STAFF@example.com ", password: created.body.temporaryPassword }
  });
  assert.equal(firstLogin.body.requires_password_change, true);

  const changed = backend.call("POST", "/api/functions/login-with-username", {
    body: {
      action: "change-initial-password",
      username: "staff@example.com",
      temporaryPassword: created.body.temporaryPassword,
      password: "staff-email-pass-123"
    }
  });
  assert.equal(changed.status, 200);

  const emailLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staff@example.com", password: "staff-email-pass-123" }
  });
  assert.equal(emailLogin.status, 200);
  assert.equal(emailLogin.body.access_token.length > 0, true);

  const duplicateEmail = backend.call("POST", "/api/functions/admin-users", {
    token: ownerLogin.body.access_token,
    body: { action: "create", username: "emailstaff2", email: "staff@example.com" }
  });
  assert.equal(duplicateEmail.status, 409);
  assert.equal(duplicateEmail.body.code, "EMAIL_EXISTS");
});

test("Apps Script authentication bundles the compressed initial workspace state", () => {
  const backend = createHarness();
  const state = { resources: {}, workspaces: [{ id: "workspace-1" }], sessions: [] };
  backend.context.saveState_(state, 4, "owner-1");

  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.initial_state.encoding, "gzip-base64-json");
  const loginState = JSON.parse(gunzipSync(Buffer.from(login.body.initial_state.payload, "base64")).toString("utf8"));
  assert.deepEqual(loginState.data.data, state);

  const restored = backend.call("POST", "/api/auth/session", {
    body: { access_token: login.body.access_token }
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.data.initial_state.encoding, "gzip-base64-json");
  const restoredState = JSON.parse(gunzipSync(Buffer.from(restored.body.data.initial_state.payload, "base64")).toString("utf8"));
  assert.deepEqual(restoredState.data.data, state);
});

test("password verification runs outside the global Apps Script lock", () => {
  const backend = createHarness();
  let lockDepth = 0;
  let passwordHashesWhileLocked = 0;
  const originalHmac = backend.context.Utilities.computeHmacSha256Signature;
  backend.context.LockService = {
    getScriptLock: () => ({
      tryLock() { lockDepth++; return true; },
      releaseLock() { lockDepth--; }
    })
  };
  backend.context.Utilities.computeHmacSha256Signature = function(value, key) {
    if (lockDepth > 0) passwordHashesWhileLocked++;
    return originalHmac(value, key);
  };

  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });

  assert.equal(login.status, 200);
  assert.equal(passwordHashesWhileLocked, 0);
  assert.equal(lockDepth, 0);
});

test("legacy password hashes migrate to the faster 3000-round format after successful login", () => {
  const backend = createHarness();
  const user = backend.context.rows_("users").find((row) => row.username === backend.credentials.username);
  const expectedFastHash = backend.context.passwordHashRounds_(
    backend.credentials.password,
    user.password_salt,
    backend.context.APP_CONFIG.PASSWORD_HASH_ITERATIONS,
    0
  ).hash;
  const legacyHash = backend.context.passwordHashRounds_(
    backend.credentials.password,
    user.password_salt,
    backend.context.APP_CONFIG.LEGACY_PASSWORD_HASH_ITERATIONS,
    0
  ).hash;
  user.password_hash = legacyHash;
  backend.context.updateRow_("users", user.__row, user);
  let hashCalls = 0;
  const originalHmac = backend.context.Utilities.computeHmacSha256Signature;
  backend.context.Utilities.computeHmacSha256Signature = function(value, key) {
    hashCalls++;
    return originalHmac(value, key);
  };

  const migratedLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  assert.equal(migratedLogin.status, 200);
  assert.equal(hashCalls, backend.context.APP_CONFIG.LEGACY_PASSWORD_HASH_ITERATIONS);
  assert.equal(
    backend.context.rows_("users").find((row) => row.id === user.id).password_hash,
    `v2$${backend.context.APP_CONFIG.PASSWORD_HASH_ITERATIONS}$${expectedFastHash}`
  );

  hashCalls = 0;
  const nextLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  assert.equal(nextLogin.status, 200);
  assert.equal(hashCalls, backend.context.APP_CONFIG.PASSWORD_HASH_ITERATIONS);
});

test("versioned password hashes accept Base64 padding from Apps Script Utilities", () => {
  const backend = createHarness();
  const user = backend.context.rows_("users").find((row) => row.username === backend.credentials.username);
  user.password_hash += "=";
  backend.context.updateRow_("users", user.__row, user);

  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });

  assert.equal(login.status, 200);
});

test("staff can only create chat messages as their authenticated user", () => {
  const backend = createHarness();
  const ownerLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const ownerToken = ownerLogin.body.access_token;
  const created = backend.call("POST", "/api/functions/admin-users", {
    token: ownerToken,
    body: { action: "create", username: "staf-chat" }
  });
  backend.call("POST", "/api/functions/login-with-username", {
    body: {
      action: "change-initial-password",
      username: "staf-chat",
      temporaryPassword: created.body.temporaryPassword,
      password: "staff-chat-pass-123"
    }
  });
  const staffLogin = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: "staf-chat", password: "staff-chat-pass-123" }
  });
  const staffSession = backend.call("POST", "/api/auth/session", {
    body: { access_token: staffLogin.body.access_token }
  });
  const state = {
    resources: { brands: [], picNames: [], androidApp: null },
    workspaces: [],
    sessions: [],
    chatMessages: []
  };
  backend.call("POST", "/api/table", {
    token: ownerToken,
    body: { table: "stock_opname_state", action: "insert", values: { id: "stock-opname-team", data: state } }
  });
  const update = (message) => backend.call("POST", "/api/table", {
    token: staffLogin.body.access_token,
    body: {
      table: "stock_opname_state",
      action: "update",
      values: { data: { ...state, chatMessages: [message] } },
      filters: [{ field: "id", op: "eq", value: "stock-opname-team" }, { field: "version", op: "eq", value: 1 }]
    }
  });
  const now = new Date().toISOString();
  assert.equal(update({ id: "forged", senderId: "another-user", createdAt: now }).status, 403);
  assert.equal(update({ id: "own", senderId: staffSession.body.data.session.user.id, createdAt: now }).status, 200);
});

test("chunked upload can complete a 131 KB single proxy chunk", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const contents = Buffer.from(Array.from({ length: 131481 }, (_, index) => index % 251));
  const init = backend.call("POST", "/api/storage/upload/init?bucket=stock-opname-workbooks&path=workspace/archive.xlsx", {
    token,
    body: { totalChunks: 1, chunkSize: 1024 * 1024, size: contents.length, contentType: "application/octet-stream", upsert: true }
  });
  assert.equal(init.status, 200);
  const uploadId = init.body.data.uploadId;
  assert.equal(backend.call("POST", `/api/storage/upload/chunk?uploadId=${uploadId}&index=0`, {
    token, body: { base64: contents.toString("base64") }
  }).status, 200);

  const complete = backend.call("POST", `/api/storage/upload/complete?uploadId=${uploadId}`, { token });
  assert.equal(complete.status, 200);
  assert.deepEqual([...backend.driveFiles.values()][0].blob.bytes, contents);
});

test("chunked upload/download use private Drive files and proxy-safe base64 responses", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const contents = Buffer.from(Array.from({ length: 65000 }, (_, index) => index % 251));
  const init = backend.call("POST", "/api/storage/upload/init?bucket=stock-opname-workbooks&path=workspace/data.bin", {
    token,
    body: { totalChunks: 2, size: contents.length, contentType: "application/octet-stream", upsert: false }
  });
  assert.equal(init.status, 200);
  const uploadId = init.body.data.uploadId;
  const first = contents.subarray(0, 32768);
  const second = contents.subarray(32768);
  assert.equal(backend.call("POST", `/api/storage/upload/chunk?uploadId=${uploadId}&index=0`, {
    token, body: { base64: first.toString("base64") }
  }).status, 200);
  assert.equal(backend.call("POST", `/api/storage/upload/chunk?uploadId=${uploadId}&index=1`, {
    token, body: { base64: second.toString("base64") }
  }).status, 200);
  const complete = backend.call("POST", `/api/storage/upload/complete?uploadId=${uploadId}`, { token });
  assert.deepEqual(complete.body.data, { path: "workspace/data.bin", fullPath: "stock-opname-workbooks/workspace/data.bin" });
  assert.equal([...backend.driveFiles.values()][0].trashed, false);

  const meta = backend.call("GET", "/api/storage/download-authenticated?bucket=stock-opname-workbooks&path=workspace%2Fdata.bin&meta=1", { token });
  assert.deepEqual(meta.body, {
    size: contents.length,
    chunkSize: 1048576,
    contentType: "application/octet-stream"
  });
  const downloaded = backend.call("GET", "/api/storage/download-authenticated?bucket=stock-opname-workbooks&path=workspace%2Fdata.bin&offset=0", { token });
  assert.equal(downloaded.status, 206);
  assert.equal(downloaded.headers.contentType, "application/octet-stream");
  assert.deepEqual(Buffer.from(downloaded.body.base64, "base64"), contents);
});

test("Apps Script storage removal reads the bucket from the query string", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const owner = backend.context.findRow_("users", "username", backend.credentials.username);
  const folderId = backend.properties.get("STOCK_OPNAME_FOLDER_stock-opname-workbooks");
  const file = backend.context.DriveApp.getFolderById(folderId).createFile(
    backend.context.Utilities.newBlob([1, 2, 3], "application/octet-stream", "archive.xlsx")
  );
  backend.context.appendRow_("files", {
    bucket: "stock-opname-workbooks",
    object_path: "archive.xlsx",
    drive_id: file.getId(),
    content_type: "application/octet-stream",
    size: 3,
    created_by: owner.id,
    updated_at: new Date().toISOString()
  });

  const result = backend.call("POST", "/api/storage/remove?bucket=stock-opname-workbooks", {
    token: login.body.access_token,
    body: { paths: ["archive.xlsx"] }
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data, ["archive.xlsx"]);
  assert.equal(file.trashed, true);
  assert.equal(backend.context.findFile_("stock-opname-workbooks", "archive.xlsx"), null);
});

test("large files use resumable Drive uploads without assembling the full file in Sheets", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const totalSize = 6 * 1024 * 1024;
  const chunkSize = 1024 * 1024;
  const totalChunks = totalSize / chunkSize;
  const init = backend.call("POST", "/api/storage/upload/init?bucket=stock-opname-workbooks&path=workspace/large.bin", {
    token,
    body: { totalChunks, chunkSize, size: totalSize, contentType: "application/octet-stream", upsert: false }
  });
  assert.equal(init.status, 200);
  const uploadId = init.body.data.uploadId;
  for (let index = 0; index < totalChunks; index++) {
    const bytes = Buffer.alloc(chunkSize, index);
    const result = backend.call("POST", `/api/storage/upload/chunk?uploadId=${uploadId}&index=${index}`, {
      token,
      body: { base64: bytes.toString("base64") }
    });
    assert.equal(result.status, 200, JSON.stringify({
      index,
      result: result.body,
      fetch: backend.fetchCalls.map((call) => ({ url: call.url, method: call.options.method, range: call.options.headers && call.options.headers["Content-Range"] }))
    }));
  }
  const complete = backend.call("POST", `/api/storage/upload/complete?uploadId=${uploadId}`, { token });
  assert.equal(complete.status, 200);
  assert.equal(complete.body.data.path, "workspace/large.bin");
  assert.equal(backend.fetchCalls.filter((call) => String(call.url).indexOf("uploadType=resumable") >= 0
    && call.options.method === "post").length, 1);
  assert.equal(backend.fetchCalls.filter((call) => call.options.method === "put").length, totalChunks);
  assert.equal([...backend.driveFiles.values()].some((file) => file.id === "resumable-file"), true);
  const fileRow = backend.context.rows_("files").find((file) => file.object_path === "workspace/large.bin");
  assert.equal(fileRow.size, totalSize);
  const metadata = backend.call("GET", "/api/storage/download-authenticated?bucket=stock-opname-workbooks&path=workspace%2Flarge.bin&meta=1", { token });
  assert.equal(metadata.body.size, totalSize);
});

test("poll ticket returns polling mode and versioned events without SSE", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const initialState = { resources: {}, workspaces: [], sessions: [] };
  backend.call("POST", "/api/table", {
    token,
    body: { table: "stock_opname_state", action: "insert", values: { id: "stock-opname-team", data: initialState } }
  });
  const ticket = backend.call("POST", "/api/realtime/ticket", {
    token,
    body: { channel: "stock-opname-state:stock-opname-team" }
  });
  assert.equal(ticket.body.mode, "poll");
  const poll = backend.call("GET", `/api/realtime/poll?channel=stock-opname-state%3Astock-opname-team&version=0&ticket=${ticket.body.ticket}`);
  assert.equal(poll.status, 200);
  assert.equal(poll.body.version, 1);
  assert.equal(poll.body.events.length, 1);
});

test("presence heartbeats prune stale users and publish only roster changes", () => {
  const backend = createHarness();
  const login = backend.call("POST", "/api/functions/login-with-username", {
    body: { action: "sign-in", username: backend.credentials.username, password: backend.credentials.password }
  });
  const token = login.body.access_token;
  const presence = (method = "POST") => backend.call(method, "/api/realtime/presence", {
    token,
    body: { username: backend.credentials.username, name: "Owner" }
  });

  assert.equal(presence().status, 200);
  const initialChangeCount = backend.context.rows_("changes")
    .filter((row) => row.channel === "online-users:stock-opname-team").length;
  backend.context.appendRow_("presence", {
    user_id: "offline-user",
    username: "offline",
    name: "Offline",
    last_seen: new Date(Date.now() - backend.context.APP_CONFIG.PRESENCE_TIMEOUT_MS - 1).toISOString()
  });

  assert.equal(presence().status, 200);
  const ownerId = backend.context.findRow_("users", "username", backend.credentials.username).id;
  assert.deepEqual(backend.context.rows_("presence").map((row) => row.user_id), [ownerId]);
  const presenceChanges = backend.context.rows_("changes")
    .filter((row) => row.channel === "online-users:stock-opname-team");
  assert.equal(presenceChanges.length, initialChangeCount + 1);
  assert.deepEqual(
    JSON.parse(presenceChanges[presenceChanges.length - 1].payload).payload.users.map((user) => user.username),
    [backend.credentials.username]
  );

  backend.context.appendRow_("presence", {
    user_id: "peer-user",
    username: "staff",
    name: "Staff",
    last_seen: new Date().toISOString()
  });
  const ticket = backend.call("POST", "/api/realtime/ticket", {
    token,
    body: { channel: "online-users:stock-opname-team" }
  });
  const initialRoster = backend.call(
    "GET",
    `/api/realtime/poll?channel=online-users%3Astock-opname-team&version=0&ticket=${ticket.body.ticket}`
  );
  assert.deepEqual(initialRoster.body.events, [{
    type: "presence",
    payload: {
      event: "sync",
      users: [
        { username: backend.credentials.username, name: "Owner", userId: ownerId },
        { username: "staff", name: "Staff", userId: "peer-user" }
      ]
    }
  }]);

  assert.equal(presence().status, 200);
  assert.equal(backend.context.rows_("changes")
    .filter((row) => row.channel === "online-users:stock-opname-team").length, presenceChanges.length);
  assert.equal(presence("DELETE").status, 200);
  assert.deepEqual(backend.context.rows_("presence").map((row) => row.user_id), ["peer-user"]);
});
