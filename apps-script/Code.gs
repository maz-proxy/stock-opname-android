/**
 * Stock Opname Apps Script application and backend.
 *
 * Deploy as a Web app executing as the owner. The deployment serves the
 * application and its API; app data is stored in private Sheets and Drive.
 *
 * Run setupBootstrap_() once from the Apps Script editor. It creates private
 * Sheets/Drive resources and returns the owner password exactly once. Save the
 * credential securely; it is not stored in plaintext.
 *
 * Browser calls use google.script.run. Uploads and downloads are chunked
 * because Apps Script cannot stream binary responses or provide SSE.
 */
var APP_CONFIG = {
  SESSION_TTL_MS: 12 * 60 * 60 * 1000,
  LOGIN_WINDOW_MS: 15 * 60 * 1000,
  LOGIN_MAX_ATTEMPTS: 10,
  PASSWORD_HASH_ITERATIONS: 3000,
  LEGACY_PASSWORD_HASH_ITERATIONS: 12000,
  MAX_JSON_CHARS: 1500000,
  MAX_PROXY_BODY_CHARS: 1900000,
  MAX_PROXY_BINARY_RESPONSE_BYTES: 1800000,
  MAX_STATE_CHARS: 20000000,
  MAX_STATE_TRANSPORT_CHARS: 28000000,
  STATE_ENCODING: "gzip-base64",
  STATE_CELL_CHARS: 40000,
  MAX_FILE_BYTES: 50 * 1024 * 1024,
  RESUMABLE_UPLOAD_THRESHOLD_BYTES: 5 * 1024 * 1024,
  UPLOAD_CHUNK_BYTES: 32768,
  UPLOAD_PART_CHARS: 40000,
  PROXY_UPLOAD_CHUNK_BASE64_CHARS: 1800000,
  PROXY_BINARY_CHUNK_BYTES: 1024 * 1024,
  DOWNLOAD_CHUNK_BYTES: 1048576,
  DOWNLOAD_CHUNK_CHARS: 32768,
  MAX_AUDIT_PAGE: 500,
  CHANGE_RETENTION: 500,
  PRESENCE_TIMEOUT_MS: 60 * 1000,
  STATE_ROW_ID: "stock-opname-team",
  STATE_CHANNEL: "stock-opname-state:stock-opname-team",
  PRESENCE_CHANNEL: "online-users:stock-opname-team",
  BUCKETS: ["stock-opname-workbooks", "stock-opname-chat-attachments", "stock-opname-app-downloads"],
  SHEETS: {
    state: ["kind", "id", "chunk_index", "payload", "version", "updated_at", "updated_by"],
    users: ["id", "username", "password_salt", "password_hash", "role", "disabled", "must_change_password", "created_at", "email"],
    sessions: ["token_hash", "user_id", "expires_at", "created_at"],
    audit: ["event_id", "actor_user_id", "actor_username", "actor_verified", "workspace_id", "workspace_name", "session_id", "event_type", "entity_type", "entity_id", "description", "changes", "occurred_at", "recorded_at"],
    files: ["bucket", "object_path", "drive_id", "content_type", "size", "created_by", "updated_at"],
    uploads: ["upload_id", "user_id", "bucket", "object_path", "content_type", "expected_size", "chunk_count", "chunk_size", "upsert", "drive_upload_url", "drive_file_id", "created_at"],
    upload_chunks: ["upload_id", "chunk_index", "part_index", "payload"],
    downloads: ["download_id", "user_id", "bucket", "object_path", "expires_at"],
    changes: ["cursor", "channel", "version", "payload", "created_at"],
    presence: ["user_id", "username", "name", "last_seen"]
  }
};

var APP_ERROR = function(status, code, message) {
  this.status = status;
  this.code = code;
  this.message = message;
};

function apiError(status, code, message) {
  throw new APP_ERROR(status, code, message);
}

function doGet(e) {
  var parameters = e && e.parameter || {};
  if (parameters.path || parameters.apiPath || String(e && e.pathInfo || "").indexOf("/api/") === 0) {
    return dispatchApi_("GET", e || {});
  }
  var output = HtmlService.createHtmlOutputFromFile("Index");
  var appUrl = ScriptApp.getService().getUrl();
  if (appUrl) {
    output.setContent(output.getContent().replace(/href="\?page=/g, 'href="' + appUrl + "?page="));
  }
  return output.setTitle("STOCK OPNAME");
}

function clientApiCall(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)
    || typeof envelope.method !== "string" || typeof envelope.path !== "string") {
    apiError(400, "INVALID_REQUEST", "Permintaan API tidak valid.");
  }
  var response = dispatchProxyRequest_(envelope);
  return JSON.parse(response.getContent());
}

function doPost(e) {
  var outer = e && e.postData && e.postData.contents || "";
  if (outer.length > APP_CONFIG.MAX_PROXY_BODY_CHARS) {
    return proxyOutput_(413, { code: "REQUEST_TOO_LARGE", message: "Ukuran permintaan melewati batas." });
  }
  try {
    var envelope = JSON.parse(outer || "{}");
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)
      || typeof envelope.method !== "string" || typeof envelope.path !== "string") {
      return proxyOutput_(400, { code: "INVALID_PROXY_REQUEST", message: "Proxy request harus berisi method, path, headers, dan body." });
    }
    return dispatchProxyRequest_(envelope);
  } catch (error) {
    if (error && error.status) {
      return proxyOutput_(Number(error.status), { code: String(error.code || "INVALID_PROXY_REQUEST"), message: String(error.message || "Permintaan gagal.") });
    }
    return proxyOutput_(400, { code: "INVALID_PROXY_REQUEST", message: "Format proxy request tidak valid." });
  }
}

function dispatchApi_(method, e) {
  try {
    var path = requestPath_(e);
    var input = method === "POST" ? requestJson_(e) : {};
    var result = routeApi_(method, path, e, input);
    if (result && result.__proxyResponse === true) return proxyOutput_(result.status, result.body, result.headers);
    return proxyOutput_(200, result);
  } catch (error) {
    var status = Number(error && error.status) || 500;
    var code = String(error && error.code || "INTERNAL_ERROR");
    var message = status === 500 ? "Backend mengalami kesalahan." : String(error.message || "Permintaan gagal.");
    if (status === 500 && typeof console !== "undefined" && console.error) console.error(error);
    return proxyOutput_(status, { status: status, code: code, message: message });
  }
}

function dispatchProxyRequest_(envelope) {
  var method = String(envelope.method).toUpperCase();
  if (["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].indexOf(method) < 0) {
    return proxyOutput_(405, { status: 405, code: "METHOD_NOT_ALLOWED", message: "Method tidak diizinkan." });
  }
  var headers = {};
  Object.keys(envelope.headers || {}).forEach(function(key) {
    headers[String(key).toLowerCase()] = String(envelope.headers[key]);
  });
  if (typeof envelope.body === "string" && envelope.body.length > APP_CONFIG.MAX_JSON_CHARS) {
    return proxyOutput_(413, { status: 413, code: "REQUEST_TOO_LARGE", message: "Ukuran permintaan melewati batas." });
  }
  var path = String(envelope.path);
  var queryAt = path.indexOf("?");
  var pathOnly = queryAt < 0 ? path : path.substring(0, queryAt);
  var parameters = parseQuery_(queryAt < 0 ? "" : path.substring(queryAt + 1));
  var body = envelope.body === undefined || envelope.body === null ? {} : envelope.body;
  if (typeof body === "string" && body) {
    try { body = JSON.parse(body); } catch (ignored) {}
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    if (body === "") body = {};
    else return proxyOutput_(400, { status: 400, code: "INVALID_JSON", message: "Body proxy harus berupa objek JSON." });
  }
  var contentTypeHeader = headers.contenttype || headers["content-type"];
  if (contentTypeHeader && body.contentType === undefined && body.base64 !== undefined) body.contentType = contentTypeHeader;
  var upsertHeader = headers.xstorageupsert || headers["x-storage-upsert"];
  if (upsertHeader !== undefined && body.upsert === undefined) {
    body.upsert = String(upsertHeader).toLowerCase() === "true";
  }
  var event = {
    proxyPath: pathOnly,
    parameter: parameters,
    headers: headers,
    postData: { contents: JSON.stringify(body) }
  };
  try {
    var result = routeApi_(method, pathOnly, event, method === "GET" || method === "HEAD" ? {} : body);
    if (result && result.__proxyResponse === true) return proxyOutput_(result.status, result.body, result.headers);
    return proxyOutput_(200, result);
  } catch (error) {
    var status = Number(error && error.status) || 500;
    var code = String(error && error.code || "INTERNAL_ERROR");
    var message = status === 500 ? "Backend mengalami kesalahan." : String(error.message || "Permintaan gagal.");
    if (status === 500 && typeof console !== "undefined" && console.error) console.error(error);
    return proxyOutput_(status, { status: status, code: code, message: message });
  }
}

function parseQuery_(query) {
  var result = {};
  String(query || "").split("&").forEach(function(part) {
    if (!part) return;
    var separator = part.indexOf("=");
    var key = separator < 0 ? part : part.substring(0, separator);
    var value = separator < 0 ? "" : part.substring(separator + 1);
    try {
      result[decodeURIComponent(key.replace(/\+/g, " "))] = decodeURIComponent(value.replace(/\+/g, " "));
    } catch (error) {
      apiError(400, "INVALID_PATH", "Query string tidak valid.");
    }
  });
  return result;
}

function proxyResponse_(status, body, headers) {
  return { __proxyResponse: true, status: status, headers: headers || {}, body: body };
}

function proxyOutput_(status, body, headers) {
  var output = { status: status, body: body };
  if (headers && Object.keys(headers).length) output.headers = headers;
  return ContentService.createTextOutput(JSON.stringify(output)).setMimeType(ContentService.MimeType.JSON);
}

function routeApi_(method, path, e, input) {
  ensureAuthMode_();
  ensureUserEmailColumn_();
  if (path === "/api/health" && method === "GET") {
    return {
      status: "ok", provider: "apps-script", chunkedFiles: true, pollingRealtime: true,
      authMode: authMode_()
    };
  }
  if (path === "/api/auth/google-session" && method === "POST") return googleSession_();
  if (googleAccessEnabled_()) {
    requireCurrentGoogleUser_(false);
    if (path === "/api/functions/login-with-username") {
      apiError(403, "GOOGLE_AUTH_ONLY", "Gunakan akun Google yang telah diundang.");
    }
  }
  if (path === "/api/functions/login-with-username" && method === "POST") return login_(e, input);
  if (path === "/api/auth/session" && method === "POST") return getSession_(input);
  if (path === "/api/auth/sign-out" && method === "POST") return signOut_(e);
  if (path === "/api/auth/password" && method === "PATCH") return updatePassword_(e, input);
  if (path === "/api/chat/session" && method === "POST") return chatSupabaseSession_(e);
  if (path === "/api/chat/migration-complete" && method === "POST") return markChatMigrationComplete_(e);
  if (path === "/api/state" && method === "POST") return compressedStateRequest_(e, input);
  if (path === "/api/table" && method === "POST") return tableRequest_(e, input);
  if (path.indexOf("/api/functions/") === 0 && method === "POST") {
    return functionRequest_(e, path.substring("/api/functions/".length), input);
  }
  if (path.indexOf("/api/rpc/") === 0 && method === "POST") {
    return rpcRequest_(e, path.substring("/api/rpc/".length), input);
  }
  if (path.indexOf("/api/storage/") === 0) return storageRequest_(method, path, e, input);
  if (path === "/api/realtime/ticket" && method === "POST") return realtimeTicket_(e, input);
  if (path === "/api/realtime/poll" && method === "GET") return pollChanges_(e);
  if (path === "/api/realtime/presence" && (method === "POST" || method === "DELETE")) {
    return presenceRequest_(method, e, input);
  }
  apiError(404, "NOT_FOUND", "Rute API tidak ditemukan.");
}

function requestPath_(e) {
  var path = e.proxyPath || e.parameter && (e.parameter.apiPath || e.parameter.path) || e.pathInfo || "";
  path = String(path);
  if (!path) apiError(400, "INVALID_PATH", "Path API tidak ditemukan.");
  path = path.split("?")[0];
  if (path.charAt(0) !== "/") path = "/" + path;
  if (path.length > 300 || /[\u0000-\u001f]/.test(path)) apiError(400, "INVALID_PATH", "Path API tidak valid.");
  return path;
}

function requestJson_(e) {
  var content = e.postData && e.postData.contents || "";
  var path = String(e.proxyPath || e.parameter && (e.parameter.apiPath || e.parameter.path) || e.pathInfo || "").split("?")[0];
  var maxChars = path === "/api/state" ? APP_CONFIG.MAX_STATE_TRANSPORT_CHARS : APP_CONFIG.MAX_JSON_CHARS;
  if (content.length > maxChars) apiError(413, "REQUEST_TOO_LARGE", "Ukuran permintaan melewati batas.");
  if (!content) return {};
  try {
    var parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) apiError(400, "INVALID_JSON", "Format JSON tidak valid.");
    return parsed;
  } catch (error) {
    if (error && error.status) throw error;
    apiError(400, "INVALID_JSON", "Format JSON tidak valid.");
  }
}

function getProperties_() {
  return PropertiesService.getScriptProperties();
}

function spreadsheet_() {
  var id = getProperties_().getProperty("STOCK_OPNAME_SPREADSHEET_ID");
  if (!id) apiError(503, "NOT_CONFIGURED", "Backend belum di-bootstrap oleh administrator.");
  try {
    return SpreadsheetApp.openById(id);
  } catch (error) {
    apiError(503, "STORAGE_UNAVAILABLE", "Spreadsheet backend tidak dapat dibuka.");
  }
}

function sheet_(key) {
  var name = Object.keys(APP_CONFIG.SHEETS).filter(function(item) { return item === key; })[0];
  if (!name) apiError(500, "CONFIGURATION_ERROR", "Sheet backend tidak dikenal.");
  var sheet = spreadsheet_().getSheetByName(name);
  if (!sheet) apiError(503, "NOT_CONFIGURED", "Sheet backend belum dibuat: " + name);
  return sheet;
}

function withLock_(callback) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) apiError(503, "BUSY", "Backend sedang sibuk. Coba lagi.");
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function rows_(key) {
  var sheet = sheet_(key);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, APP_CONFIG.SHEETS[key].length).getValues();
  return values.map(function(row, index) {
    var item = {};
    APP_CONFIG.SHEETS[key].forEach(function(header, column) { item[header] = row[column]; });
    item.__row = index + 2;
    return item;
  });
}

function rowAt_(key, rowNumber) {
  var headers = APP_CONFIG.SHEETS[key];
  var values = sheet_(key).getRange(rowNumber, 1, 1, headers.length).getValues()[0];
  var item = {};
  headers.forEach(function(header, column) { item[header] = values[column]; });
  item.__row = rowNumber;
  return item;
}

function appendRow_(key, value) {
  var row = APP_CONFIG.SHEETS[key].map(function(header) {
    return value[header] === undefined || value[header] === null ? "" : value[header];
  });
  sheet_(key).appendRow(row);
}

function replaceRows_(key, values) {
  var sheet = sheet_(key);
  var headers = APP_CONFIG.SHEETS[key];
  var existingRows = Math.max(0, sheet.getLastRow() - 1);
  if (values.length) {
    var rows = values.map(function(value) {
      return headers.map(function(header) {
        return value[header] === undefined || value[header] === null ? "" : value[header];
      });
    });
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
  var staleRows = existingRows - values.length;
  if (staleRows > 0) {
    sheet.getRange(2 + values.length, 1, staleRows, headers.length).clearContent();
  }
}

function findRow_(key, field, value) {
  var matches = rows_(key).filter(function(row) { return String(row[field]) === String(value); });
  return matches.length ? matches[0] : null;
}

function updateRow_(key, rowNumber, value) {
  var headers = APP_CONFIG.SHEETS[key];
  sheet_(key).getRange(rowNumber, 1, 1, headers.length).setValues([headers.map(function(header) {
    return value[header] === undefined || value[header] === null ? "" : value[header];
  })]);
}

function nowIso_() {
  return new Date().toISOString();
}

function uuid_() {
  return Utilities.getUuid();
}

function randomToken_() {
  return Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
}

function sha256_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text)));
}

function passwordHashRounds_(password, salt, iterations, captureIterations) {
  var key = String(salt) + ":" + String(password);
  var value = key;
  var captured = "";
  for (var i = 0; i < iterations; i++) {
    value = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(value, key));
    if (i + 1 === captureIterations) captured = value;
  }
  return { hash: value, captured: captured };
}

function passwordHash_(password, salt) {
  var result = passwordHashRounds_(password, salt, APP_CONFIG.PASSWORD_HASH_ITERATIONS, 0);
  return "v2$" + APP_CONFIG.PASSWORD_HASH_ITERATIONS + "$" + result.hash;
}

function verifyPassword_(password, salt, storedHash) {
  var stored = String(storedHash || "");
  var versioned = stored.match(/^v2\$(\d+)\$([A-Za-z0-9_-]{43}=?)$/);
  if (versioned) {
    var iterations = Number(versioned[1]);
    if (iterations !== APP_CONFIG.PASSWORD_HASH_ITERATIONS
      && iterations !== APP_CONFIG.LEGACY_PASSWORD_HASH_ITERATIONS) {
      return { valid: false, upgradedHash: "" };
    }
    return {
      valid: passwordHashRounds_(password, salt, iterations, 0).hash.replace(/=+$/g, "")
        === versioned[2].replace(/=+$/g, ""),
      upgradedHash: ""
    };
  }
  var legacy = passwordHashRounds_(
    password,
    salt,
    APP_CONFIG.LEGACY_PASSWORD_HASH_ITERATIONS,
    APP_CONFIG.PASSWORD_HASH_ITERATIONS
  );
  var valid = legacy.hash === stored;
  return {
    valid: valid,
    upgradedHash: valid
      ? "v2$" + APP_CONFIG.PASSWORD_HASH_ITERATIONS + "$" + legacy.captured
      : ""
  };
}

function validUsername_(username) {
  return /^[a-z0-9][a-z0-9._-]{2,29}$/.test(String(username || "").trim().toLowerCase());
}

function normalizeEmail_(email) {
  return String(email || "").trim().toLowerCase();
}

function validEmail_(email) {
  var normalized = normalizeEmail_(email);
  return normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

function findUserByLogin_(identifier) {
  var normalized = String(identifier || "").trim().toLowerCase();
  return rows_("users").filter(function(user) {
    return String(user.username).toLowerCase() === normalized
      || (normalized.indexOf("@") >= 0 && normalizeEmail_(user.email) === normalized);
  })[0];
}

function ensureUserEmailColumn_() {
  var properties = getProperties_();
  if (properties.getProperty("STOCK_OPNAME_USER_SCHEMA_VERSION") === "2") return;
  withLock_(function() {
    if (properties.getProperty("STOCK_OPNAME_USER_SCHEMA_VERSION") === "2") return;
    var emailColumn = APP_CONFIG.SHEETS.users.indexOf("email") + 1;
    var usersSheet = sheet_("users");
    var header = usersSheet.getRange(1, emailColumn).getValues()[0][0];
    if (String(header || "") !== "email") {
      usersSheet.getRange(1, emailColumn).setValues([["email"]]);
    }
    properties.setProperty("STOCK_OPNAME_USER_SCHEMA_VERSION", "2");
  });
}

function publicUser_(user) {
  var owner = user.role === "owner";
  return {
    id: String(user.id),
    email: normalizeEmail_(user.email) || String(user.username) + "@users.stock-opname.invalid",
    user_metadata: {
      username: String(user.username),
      must_change_password: !googleAccessEnabled_() && truthy_(user.must_change_password)
    },
    app_metadata: {
      username: String(user.username),
      role: owner ? "super_admin" : String(user.role),
      ...(owner ? { owner_username: String(user.username) } : {})
    }
  };
}

function googleAccessEnabled_() {
  return Boolean(getProperties_().getProperty("STOCK_OPNAME_GOOGLE_USERS"));
}

function authMode_() {
  return googleAccessEnabled_() ? "google" : "password";
}

function ensureAuthMode_() {
  var properties = getProperties_();
  var mode = authMode_();
  if (properties.getProperty("STOCK_OPNAME_AUTH_MODE") === mode) return mode;
  return withLock_(function() {
    if (properties.getProperty("STOCK_OPNAME_AUTH_MODE") !== mode) {
      var sessions = rows_("sessions").sort(function(a, b) { return b.__row - a.__row; });
      sessions.forEach(function(session) { sheet_("sessions").deleteRow(session.__row); });
      properties.setProperty("STOCK_OPNAME_AUTH_MODE", mode);
    }
    return mode;
  });
}

function googleUsers_() {
  var raw = getProperties_().getProperty("STOCK_OPNAME_GOOGLE_USERS");
  if (!raw) apiError(503, "GOOGLE_ACCESS_NOT_CONFIGURED", "Akses akun Google belum dikonfigurasi oleh Owner.");
  var users;
  try {
    users = JSON.parse(raw);
  } catch (error) {
    apiError(500, "GOOGLE_ACCESS_CONFIG_INVALID", "Daftar akses Google tidak valid. Hubungi Owner.");
  }
  if (!users || typeof users !== "object" || Array.isArray(users)) {
    apiError(500, "GOOGLE_ACCESS_CONFIG_INVALID", "Daftar akses Google harus berupa objek email dan username.");
  }
  var normalized = Object.create(null);
  var usernames = Object.create(null);
  Object.keys(users).forEach(function(email) {
    var normalizedEmail = String(email).trim().toLowerCase();
    var username = String(users[email] || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || !validUsername_(username)) {
      apiError(500, "GOOGLE_ACCESS_CONFIG_INVALID", "Setiap undangan harus berisi email Google dan username aplikasi yang valid.");
    }
    if (normalized[normalizedEmail] || usernames[username]) {
      apiError(500, "GOOGLE_ACCESS_CONFIG_INVALID", "Email dan username undangan tidak boleh duplikat.");
    }
    normalized[normalizedEmail] = username;
    usernames[username] = true;
  });
  if (!Object.keys(normalized).length) {
    apiError(503, "GOOGLE_ACCESS_NOT_CONFIGURED", "Belum ada akun Google yang diundang.");
  }
  return normalized;
}

function activeGoogleEmail_() {
  try {
    if (typeof Session === "undefined" || !Session.getActiveUser) return "";
    return String(Session.getActiveUser().getEmail() || "").trim().toLowerCase();
  } catch (error) {
    if (typeof console !== "undefined" && console.error) console.error("Google identity lookup failed.", error);
    apiError(503, "GOOGLE_IDENTITY_UNAVAILABLE", "Identitas akun Google tidak tersedia. Periksa deployment dan izin akun.");
  }
}

function googleUserForEmail_(email, createIfMissing) {
  var normalizedEmail = normalizeEmail_(email);
  var username = googleUsers_()[normalizedEmail];
  if (!username) apiError(403, "GOOGLE_ACCOUNT_NOT_INVITED", "Akun Google ini belum diundang. Hubungi Owner.");
  var user = findRow_("users", "username", username);
  if (!user && createIfMissing) {
    if (username === "indra") apiError(503, "GOOGLE_OWNER_NOT_CONFIGURED", "Username Owner belum tersedia di database.");
    var salt = uuid_();
    user = {
      id: uuid_(), username: username, password_salt: salt,
      password_hash: passwordHash_(randomToken_(), salt), email: normalizedEmail,
      role: "staff", disabled: false, must_change_password: false, created_at: nowIso_()
    };
    appendRow_("users", user);
    user = findRow_("users", "username", username);
  }
  if (!user) apiError(403, "GOOGLE_USER_NOT_PROVISIONED", "Akun Google diundang belum memiliki akun aplikasi. Hubungi Owner.");
  if (truthy_(user.disabled)) apiError(403, "GOOGLE_USER_DISABLED", "Akses akun Google ini dinonaktifkan. Hubungi Owner.");
  if (normalizeEmail_(user.email) !== normalizedEmail) {
    if (rows_("users").some(function(row) {
      return String(row.id) !== String(user.id) && normalizeEmail_(row.email) === normalizedEmail;
    })) apiError(409, "GOOGLE_EMAIL_ALREADY_ASSIGNED", "Alamat email Google ini sudah dikaitkan ke akun aplikasi lain.");
    user.email = normalizedEmail;
    updateRow_("users", user.__row, user);
    user = findRow_("users", "username", username);
  }
  return user;
}

function requireCurrentGoogleUser_(createIfMissing) {
  var email = activeGoogleEmail_();
  if (!email) apiError(401, "GOOGLE_ACCOUNT_REQUIRED", "Masuk ke akun Google yang diundang lalu buka aplikasi kembali.");
  return googleUserForEmail_(email, createIfMissing);
}

function googleSession_() {
  if (!googleAccessEnabled_()) {
    apiError(503, "GOOGLE_ACCESS_NOT_CONFIGURED", "Akses akun Google belum dikonfigurasi oleh Owner.");
  }
  var session = withLock_(function() {
    return makeSession_(normalizeUser_(requireCurrentGoogleUser_(true)));
  });
  return { data: { session: session, initial_state: compressedInitialState_() } };
}

function shareGoogleDatabaseWithInvites_() {
  var emails = Object.keys(googleUsers_());
  var properties = getProperties_();
  var spreadsheetId = properties.getProperty("STOCK_OPNAME_SPREADSHEET_ID");
  var folderId = properties.getProperty("STOCK_OPNAME_DRIVE_ROOT_ID");
  if (!spreadsheetId || !folderId) {
    apiError(503, "NOT_CONFIGURED", "Spreadsheet atau folder database belum di-bootstrap.");
  }
  var spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  var root = DriveApp.getFolderById(folderId);
  emails.forEach(function(email) {
    spreadsheet.addEditor(email);
    root.addEditor(email);
  });
  var result = { sharedEmails: emails };
  Logger.log("Database editor access shared with invited Google accounts: " + JSON.stringify(result));
  return result;
}

function activeUser_(e) {
  var authorization = String(e.headers && (e.headers.Authorization || e.headers.authorization) || "");
  var match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match || match[1].length > 256) apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku. Silakan login kembali.");
  var tokenHash = sha256_(match[1]);
  var session = findRow_("sessions", "token_hash", tokenHash);
  if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
    if (session) sheet_("sessions").deleteRow(session.__row);
    apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku. Silakan login kembali.");
  }
  var user = findRow_("users", "id", session.user_id);
  if (!user || truthy_(user.disabled)) {
    if (session) sheet_("sessions").deleteRow(session.__row);
    apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku. Silakan login kembali.");
  }
  if (googleAccessEnabled_()) {
    var googleUser = requireCurrentGoogleUser_(false);
    if (String(googleUser.id) !== String(user.id)) {
      apiError(403, "GOOGLE_IDENTITY_MISMATCH", "Sesi ini tidak cocok dengan akun Google yang sedang digunakan.");
    }
  }
  return { tokenHash: tokenHash, user: normalizeUser_(user), expires_at: session.expires_at };
}

function chatSupabaseSession_(e) {
  var user = activeUser_(e).user;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id)) {
    apiError(409, "CHAT_IDENTITY_INVALID", "ID akun tidak dapat digunakan untuk identitas chat.");
  }
  var properties = getProperties_();
  var supabaseUrl = String(properties.getProperty("STOCK_OPNAME_CHAT_SUPABASE_URL") || "").replace(/\/+$/, "");
  var anonKey = String(properties.getProperty("STOCK_OPNAME_CHAT_SUPABASE_ANON_KEY") || "");
  var signingSecret = String(properties.getProperty("STOCK_OPNAME_CHAT_JWT_SECRET") || "");
  var signingKeyId = String(properties.getProperty("STOCK_OPNAME_CHAT_JWT_KEY_ID") || "").trim();
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl)
    || !anonKey || signingSecret.length < 32) {
    apiError(503, "CHAT_NOT_CONFIGURED", "Koneksi chat Supabase belum dikonfigurasi oleh Owner.");
  }

  var now = Math.floor(Date.now() / 1000);
  var jwtHeader = { alg: "HS256", typ: "JWT" };
  if (signingKeyId) jwtHeader.kid = signingKeyId;
  var header = base64UrlEncode_(JSON.stringify(jwtHeader));
  var claims = {
    iss: "supabase",
    aud: "authenticated",
    sub: user.id,
    role: "authenticated",
    app_role: user.role,
    app_metadata: { provider: "stock-opname", app_role: user.role },
    user_metadata: { username: user.username, chat_sender_name: String(user.username).trim().toLocaleUpperCase() },
    chat_sender_name: String(user.username).trim().toLocaleUpperCase(),
    email: user.email,
    iat: now,
    exp: now + 600
  };
  var payload = base64UrlEncode_(JSON.stringify(claims));
  var signingInput = header + "." + payload;
  var signature = Utilities.computeHmacSha256Signature(signingInput, signingSecret);
  return {
    url: supabaseUrl,
    anonKey: anonKey,
    accessToken: signingInput + "." + base64UrlEncode_(signature),
    expiresAt: (now + 600) * 1000,
    legacyMigrationComplete: properties.getProperty("STOCK_OPNAME_CHAT_MIGRATION_COMPLETE") === "true"
  };
}

function markChatMigrationComplete_(e) {
  var user = activeUser_(e).user;
  requireOwner_(user);
  getProperties_().setProperty("STOCK_OPNAME_CHAT_MIGRATION_COMPLETE", "true");
  return { complete: true };
}

function base64UrlEncode_(value) {
  var bytes = typeof value === "string" ? Utilities.newBlob(value).getBytes() : value;
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/g, "");
}

function normalizeUser_(user) {
  return {
    id: String(user.id),
    username: String(user.username),
    email: normalizeEmail_(user.email),
    password_salt: String(user.password_salt),
    password_hash: String(user.password_hash),
    role: String(user.role),
    disabled: truthy_(user.disabled),
    must_change_password: truthy_(user.must_change_password),
    created_at: String(user.created_at)
  };
}

function truthy_(value) {
  return value === true || value === 1 || String(value).toUpperCase() === "TRUE";
}

function requireOwner_(user) {
  if (user.role !== "owner") apiError(403, "FORBIDDEN", "Aksi ini hanya untuk Owner.");
}

function requireResourceAdmin_(user) {
  if (user.role !== "owner" && user.role !== "resource_admin") apiError(403, "FORBIDDEN", "Aksi ini hanya untuk Owner atau Super Adm.");
}

function makeSession_(user) {
  var token = randomToken_();
  var expiresAt = new Date(Date.now() + APP_CONFIG.SESSION_TTL_MS).toISOString();
  appendRow_("sessions", {
    token_hash: sha256_(token),
    user_id: user.id,
    expires_at: expiresAt,
    created_at: nowIso_()
  });
  return {
    access_token: token,
    refresh_token: token,
    expires_at: Math.floor(new Date(expiresAt).getTime() / 1000),
    token_type: "bearer",
    user: publicUser_(user)
  };
}

function login_(e, input) {
  var identifier = String(input.username || "").trim().toLowerCase();
  var key = sha256_(String(e.headers && (e.headers["X-Forwarded-For"] || e.headers["x-forwarded-for"]) || "unknown") + ":" + identifier);
  withLock_(function() {
    var attempts = getProperties_();
    var property = "LOGIN_" + key;
    var now = Date.now();
    var recent = [];
    try {
      recent = JSON.parse(attempts.getProperty(property) || "[]").filter(function(time) {
        return now - Number(time) < APP_CONFIG.LOGIN_WINDOW_MS;
      });
    } catch (ignored) {}
    if (recent.length >= APP_CONFIG.LOGIN_MAX_ATTEMPTS) apiError(429, "RATE_LIMITED", "Terlalu banyak percobaan login. Coba lagi dalam 15 menit.");
    recent.push(now);
    attempts.setProperty(property, JSON.stringify(recent));
  });
  if (input.action === "reset-password") return { message: "Hubungi Owner untuk mengatur ulang password." };
  var user = findUserByLogin_(identifier);
  if (input.action === "change-initial-password") {
    if (!user || truthy_(user.disabled) || !truthy_(user.must_change_password)
      || typeof input.temporaryPassword !== "string"
      || typeof input.password !== "string" || input.password.length < 8) {
      apiError(401, "INVALID_CREDENTIALS", "Sesi penggantian password tidak berlaku. Silakan login ulang.");
    }
    if (!verifyPassword_(input.temporaryPassword, user.password_salt, user.password_hash).valid) {
      apiError(401, "INVALID_CREDENTIALS", "Sesi penggantian password tidak berlaku. Silakan login ulang.");
    }
    var previousPasswordHash = String(user.password_hash);
    var previousPasswordSalt = String(user.password_salt);
    var nextPasswordSalt = uuid_();
    var nextPasswordHash = passwordHash_(input.password, nextPasswordSalt);
    var changedSession = withLock_(function() {
      var latestUser = rowAt_("users", user.__row);
      if (!latestUser || truthy_(latestUser.disabled) || !truthy_(latestUser.must_change_password)
        || String(latestUser.id) !== String(user.id)
        || String(latestUser.password_hash) !== previousPasswordHash
        || String(latestUser.password_salt) !== previousPasswordSalt) {
        apiError(401, "INVALID_CREDENTIALS", "Sesi penggantian password tidak berlaku. Silakan login ulang.");
      }
      latestUser.password_salt = nextPasswordSalt;
      latestUser.password_hash = nextPasswordHash;
      latestUser.must_change_password = false;
      updateRow_("users", latestUser.__row, latestUser);
      return makeSession_(normalizeUser_(latestUser));
    });
    changedSession.initial_state = compressedInitialState_();
    return changedSession;
  }
  if (input.action !== "sign-in" || !user || truthy_(user.disabled) || typeof input.password !== "string") {
    apiError(401, "INVALID_CREDENTIALS", "Username atau password salah.");
  }
  var verification = verifyPassword_(input.password, user.password_salt, user.password_hash);
  if (!verification.valid) apiError(401, "INVALID_CREDENTIALS", "Username atau password salah.");
  if (truthy_(user.must_change_password)) return { requires_password_change: true };
  var session = withLock_(function() {
    var latestUser = rowAt_("users", user.__row);
    if (!latestUser || String(latestUser.id) !== String(user.id) || truthy_(latestUser.disabled)
      || String(latestUser.password_hash) !== String(user.password_hash)
      || String(latestUser.password_salt) !== String(user.password_salt)) {
      apiError(401, "INVALID_CREDENTIALS", "Username atau password salah.");
    }
    if (verification.upgradedHash) {
      latestUser.password_hash = verification.upgradedHash;
      updateRow_("users", latestUser.__row, latestUser);
    }
    return makeSession_(normalizeUser_(latestUser));
  });
  session.initial_state = compressedInitialState_();
  return session;
}

function getSession_(input) {
  var token = String(input.access_token || "");
  if (!token || token.length > 256) apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku.");
  var session = findRow_("sessions", "token_hash", sha256_(token));
  if (!session || new Date(session.expires_at).getTime() <= Date.now()) apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku.");
  var user = findRow_("users", "id", session.user_id);
  if (!user || truthy_(user.disabled)) apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku.");
  if (googleAccessEnabled_()) {
    var googleUser = requireCurrentGoogleUser_(false);
    if (String(googleUser.id) !== String(user.id)) {
      apiError(403, "GOOGLE_IDENTITY_MISMATCH", "Sesi ini tidak cocok dengan akun Google yang sedang digunakan.");
    }
  }
  var response = { session: {
    access_token: token,
    refresh_token: token,
    expires_at: Math.floor(new Date(session.expires_at).getTime() / 1000),
    user: publicUser_(normalizeUser_(user))
  } };
  if (!truthy_(user.must_change_password)) response.initial_state = compressedInitialState_();
  return { data: response };
}

function signOut_(e) {
  var auth = activeUser_(e);
  var row = findRow_("sessions", "token_hash", auth.tokenHash);
  if (row) sheet_("sessions").deleteRow(row.__row);
  return { error: null };
}

function updatePassword_(e, input) {
  var auth = activeUser_(e);
  if (typeof input.password !== "string" || input.password.length < 8 || input.password.length > 256) {
    apiError(400, "INVALID_PASSWORD", "Password harus terdiri dari minimal 8 karakter.");
  }
  return withLock_(function() {
    var row = findRow_("users", "id", auth.user.id);
    if (!row) apiError(401, "AUTH_REQUIRED", "Akun tidak ditemukan.");
    row.password_salt = uuid_();
    row.password_hash = passwordHash_(input.password, row.password_salt);
    row.must_change_password = false;
    updateRow_("users", row.__row, row);
    return { data: { user: publicUser_(normalizeUser_(row)) } };
  });
}

function functionRequest_(e, name, input) {
  var user = activeUser_(e).user;
  if (name === "admin-users") return adminUsers_(user, input);
  if (name === "admin-storage") return storageUsage_(user);
  if (name === "stock-opname-archives") return archiveRequest_(user, input);
  apiError(404, "NOT_FOUND", "Fungsi backend tidak ditemukan.");
}

function adminUsers_(user, input) {
  requireOwner_(user);
  var action = String(input.action || "");
  if (action === "list") {
    return { users: rows_("users").sort(function(a, b) { return String(a.username).localeCompare(String(b.username)); }).map(function(row) {
      return {
        username: String(row.username),
        email: normalizeEmail_(row.email),
        disabled: truthy_(row.disabled),
        superAdmin: String(row.role) === "owner",
        resourceAdmin: String(row.role) === "resource_admin"
      };
    }) };
  }
  var username = String(input.username || "").trim().toLowerCase();
  if (!validUsername_(username)) apiError(400, "INVALID_USERNAME", "Username tidak valid.");
  var email = normalizeEmail_(input.email);
  if (action === "create" && email && !validEmail_(email)) apiError(400, "INVALID_EMAIL", "Alamat email tidak valid.");
  return withLock_(function() {
    var target = rows_("users").filter(function(row) { return String(row.username).toLowerCase() === username; })[0];
    if (action === "create") {
      if (target) apiError(409, "USERNAME_EXISTS", "Username tersebut sudah digunakan.");
      if (email && rows_("users").some(function(row) { return normalizeEmail_(row.email) === email; })) {
        apiError(409, "EMAIL_EXISTS", "Alamat email tersebut sudah digunakan.");
      }
      var temporaryPassword = randomToken_();
      var salt = uuid_();
      appendRow_("users", {
        id: uuid_(), username: username, password_salt: salt,
        password_hash: passwordHash_(temporaryPassword, salt),
        role: "staff", disabled: false, must_change_password: true, created_at: nowIso_(), email: email
      });
      return proxyResponse_(201, { username: username, email: email, temporaryPassword: temporaryPassword, message: "Akun dibuat. Password sementara wajib diganti saat login pertama." });
    }
    if (!target) apiError(404, "USER_NOT_FOUND", "Akun tidak ditemukan.");
    if (action === "sign-out-user") {
      if (String(target.role) === "owner") apiError(403, "FORBIDDEN", "Akun Owner tidak dapat diubah.");
      revokeUserSessions_(target.id);
      return { username: username, message: "Semua sesi akun " + username + " telah diakhiri. Pengguna perlu login kembali." };
    }
    if (action === "set-email") {
      if (email && !validEmail_(email)) apiError(400, "INVALID_EMAIL", "Alamat email tidak valid.");
      if (email && rows_("users").some(function(row) {
        return String(row.id) !== String(target.id) && normalizeEmail_(row.email) === email;
      })) apiError(409, "EMAIL_EXISTS", "Alamat email tersebut sudah digunakan.");
      target.email = email;
      updateRow_("users", target.__row, target);
      return { username: username, email: email, message: "Alamat email akun diperbarui." };
    }
    if (String(target.role) === "owner") apiError(403, "FORBIDDEN", "Akun Owner tidak dapat diubah.");
    if (action === "set-role") {
      if (input.role !== "staff" && input.role !== "resource_admin") apiError(400, "INVALID_ROLE", "Peran yang dipilih tidak valid.");
      target.role = input.role;
      updateRow_("users", target.__row, target);
      revokeUserSessions_(target.id);
      return { username: username, role: input.role, message: "Peran diperbarui. Pengguna perlu login kembali." };
    }
    if (action === "reset-password") {
      var resetPassword = staffResetPassword_();
      target.password_salt = uuid_();
      target.password_hash = passwordHash_(resetPassword, target.password_salt);
      target.must_change_password = true;
      updateRow_("users", target.__row, target);
      revokeUserSessions_(target.id);
      return { username: username, temporaryPassword: resetPassword, message: "Password sementara dibuat dan wajib diganti saat login berikutnya." };
    }
    if (action === "set-disabled") {
      if (typeof input.disabled !== "boolean") apiError(400, "INVALID_STATUS", "Status akun tidak valid.");
      target.disabled = input.disabled;
      updateRow_("users", target.__row, target);
      if (input.disabled) revokeUserSessions_(target.id);
      return { username: username, disabled: input.disabled };
    }
    apiError(400, "INVALID_ACTION", "Aksi admin tidak dikenal.");
  });
}

function staffResetPassword_() {
  var password = getProperties_().getProperty("STOCK_OPNAME_STAFF_RESET_PASSWORD");
  if (password === null || password === "" || password.length < 8 || password.length > 256) {
    apiError(503, "INVALID_RESET_PASSWORD_CONFIG", "Script Property password reset staf harus berisi 8-256 karakter.");
  }
  return password;
}

function revokeUserSessions_(userId) {
  var sessionSheet = sheet_("sessions");
  rows_("sessions").filter(function(row) { return String(row.user_id) === String(userId); })
    .sort(function(a, b) { return b.__row - a.__row; })
    .forEach(function(row) { sessionSheet.deleteRow(row.__row); });
}

function tableRequest_(e, input) {
  var user = activeUser_(e).user;
  if (input.table === "stock_opname_state") return stateTable_(user, input);
  if (input.table === "stock_opname_audit_log" && input.action === "select") {
    return auditQuery_(user, input);
  }
  apiError(404, "PGRST205", "Tabel backend tidak ditemukan.");
}

function compressedInitialState_() {
  var current = readState_();
  return {
    encoding: "gzip-base64-json",
    payload: gzipJsonBase64_(JSON.stringify({ data: current, count: current ? 1 : 0 }))
  };
}

function compressedStateRequest_(e, input) {
  var user = activeUser_(e).user;
  var action = String(input.action || "");
  if (["select", "insert", "update"].indexOf(action) < 0) {
    apiError(400, "INVALID_ACTION", "Operasi workspace tidak dikenal.");
  }
  var request = {
    table: "stock_opname_state",
    action: action,
    filters: Array.isArray(input.filters) ? input.filters : []
  };
  if (action !== "select") {
    var valuesJson = ungzipStateJson_(input.valuesGzipBase64);
    try { request.values = JSON.parse(valuesJson); } catch (error) {
      apiError(400, "INVALID_STATE", "Data workspace terkompresi tidak valid.");
    }
  }
  var result = stateTable_(user, request);
  return {
    encoding: "gzip-base64-json",
    payload: gzipJsonBase64_(JSON.stringify(result))
  };
}

function readState_() {
  var values = rows_("state");
  var meta = values.filter(function(row) { return String(row.kind) === "meta" && String(row.id) === APP_CONFIG.STATE_ROW_ID; })[0];
  if (!meta) return null;
  var chunks = values.filter(function(row) { return String(row.kind) === "chunk"; })
    .sort(function(a, b) { return Number(a.chunk_index) - Number(b.chunk_index); });
  var stored = chunks.map(function(row) { return String(row.payload); }).join("");
  var json = String(meta.payload || "") === APP_CONFIG.STATE_ENCODING
    ? ungzipStateJson_(stored)
    : stored;
  var data;
  try { data = JSON.parse(json); } catch (error) { apiError(500, "STATE_CORRUPT", "Data workspace tersimpan tidak dapat dibaca."); }
  return {
    id: APP_CONFIG.STATE_ROW_ID,
    data: data,
    updated_at: String(meta.updated_at),
    version: Number(meta.version),
    updated_by: String(meta.updated_by)
  };
}

function readStateVersion_() {
  var stateSheet = sheet_("state");
  if (stateSheet.getLastRow() < 2) return 0;
  var meta = stateSheet.getRange(2, 1, 1, APP_CONFIG.SHEETS.state.length).getValues()[0];
  return String(meta[0]) === "meta" && String(meta[1]) === APP_CONFIG.STATE_ROW_ID
    ? Number(meta[4]) || 0
    : 0;
}

function stateTable_(user, input) {
  if (input.action === "select") {
    var current = readState_();
    return { data: current, count: current ? 1 : 0 };
  }
  if (input.action === "insert") {
    var initial = input.values;
    validateState_(initial && initial.data);
    if (initial.id !== APP_CONFIG.STATE_ROW_ID) apiError(400, "INVALID_STATE", "Data workspace tidak valid.");
    requireOwner_(user);
    return withLock_(function() {
      if (readState_()) apiError(409, "23505", "Data workspace sudah dibuat.");
      saveState_(initial.data, 1, user.id);
      recordAudit_(initial.data, null, user);
      appendChange_(APP_CONFIG.STATE_CHANNEL, 1, stateChangePayload_(1, user.id));
      return { data: readState_(), count: 1 };
    });
  }
  if (input.action === "update") {
    var filter = Array.isArray(input.filters) ? input.filters : [];
    var idFilter = filter.filter(function(item) { return item.field === "id" && item.op === "eq"; })[0];
    var versionFilter = filter.filter(function(item) { return item.field === "version" && item.op === "eq"; })[0];
    var nextData = input.values && input.values.data;
    validateState_(nextData);
    if (!idFilter || idFilter.value !== APP_CONFIG.STATE_ROW_ID || !versionFilter) return { data: null, count: 0 };
    return withLock_(function() {
      var current = readState_();
      if (!current || Number(current.version) !== Number(versionFilter.value)) return { data: null, count: 0 };
      assertStateTransition_(current.data, nextData, user);
      var nextVersion = current.version + 1;
      saveState_(nextData, nextVersion, user.id);
      recordAudit_(nextData, current.data, user);
      appendChange_(APP_CONFIG.STATE_CHANNEL, nextVersion, stateChangePayload_(nextVersion, user.id));
      return { data: { id: APP_CONFIG.STATE_ROW_ID, updated_at: nowIso_(), version: nextVersion }, count: 1 };
    });
  }
  apiError(400, "INVALID_ACTION", "Operasi workspace tidak dikenal.");
}

function validateState_(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) apiError(400, "INVALID_STATE", "Data workspace tidak valid.");
  if (getProperties_().getProperty("STOCK_OPNAME_CHAT_MIGRATION_COMPLETE") === "true"
    && ((Array.isArray(data.chatMessages) && data.chatMessages.length)
      || (Array.isArray(data.chatArchiveMessages) && data.chatArchiveMessages.length)
      || (data.chatReadAt && Object.keys(data.chatReadAt).length))) {
    apiError(409, "CHAT_MOVED_TO_SUPABASE", "Data chat sudah dipindahkan ke Supabase dan tidak boleh disimpan di workspace.");
  }
  var json;
  try { json = JSON.stringify(data); } catch (error) { apiError(400, "INVALID_STATE", "Data workspace tidak valid."); }
  if (!json || json.length > APP_CONFIG.MAX_STATE_CHARS) apiError(413, "STATE_TOO_LARGE", "Data workspace melebihi batas 20 MB.");
}

function saveState_(data, version, userId) {
  var json = JSON.stringify(data);
  var stored = gzipJsonBase64_(json);
  var fragments = [];
  for (var offset = 0; offset < stored.length; offset += APP_CONFIG.STATE_CELL_CHARS) {
    fragments.push(stored.substring(offset, offset + APP_CONFIG.STATE_CELL_CHARS));
  }
  var updated = nowIso_();
  var entries = [{
    kind: "meta", id: APP_CONFIG.STATE_ROW_ID, chunk_index: "", payload: APP_CONFIG.STATE_ENCODING,
    version: version, updated_at: updated, updated_by: userId
  }];
  fragments.forEach(function(fragment, index) {
    entries.push({ kind: "chunk", id: APP_CONFIG.STATE_ROW_ID, chunk_index: index, payload: fragment });
  });
  replaceRows_("state", entries);
}

function stateChangePayload_(version, userId) {
  return { type: "postgres_changes", payload: { new: {
    id: APP_CONFIG.STATE_ROW_ID,
    version: version,
    updated_at: nowIso_(),
    updated_by: userId
  } } };
}

function gzipJsonBase64_(json) {
  var compressed = Utilities.gzip(Utilities.newBlob(String(json), "application/json"));
  return Utilities.base64Encode(compressed.getBytes());
}

function ungzipStateJson_(encoded) {
  try {
    var compressed = Utilities.newBlob(Utilities.base64Decode(String(encoded)), "application/gzip");
    var json = Utilities.ungzip(compressed).getDataAsString("UTF-8");
    if (!json || json.length > APP_CONFIG.MAX_STATE_CHARS) {
      apiError(413, "STATE_TOO_LARGE", "Data workspace melebihi batas 20 MB.");
    }
    return json;
  } catch (error) {
    if (error && error.code) throw error;
    apiError(400, "INVALID_STATE", "Data workspace terkompresi tidak valid.");
  }
}

function assertStateTransition_(previous, next, user) {
  if (user.role === "owner") return;
  if (!previous || !next || typeof next !== "object") apiError(400, "INVALID_STATE", "Data workspace tidak valid.");
  var oldResources = previous.resources || {};
  var newResources = next.resources || {};
  if (!sameJson_(oldResources, newResources)) {
    if (user.role !== "resource_admin") apiError(403, "FORBIDDEN", "Hanya Owner atau Super Adm yang dapat mengubah Data Resource.");
    var oldWithoutResources = cloneWithout_(previous, ["resources"]);
    var newWithoutResources = cloneWithout_(next, ["resources"]);
    if (!sameJson_(oldWithoutResources, newWithoutResources)) apiError(403, "FORBIDDEN", "Super Adm hanya dapat mengubah Data Resource.");
    var allowed = { brands: true, picNames: true, androidApp: true, androidAppVersion: true };
    if (!sameJson_(cloneWithout_(oldResources, Object.keys(allowed)),
      cloneWithout_(newResources, Object.keys(allowed)))) {
      apiError(403, "FORBIDDEN", "Super Adm hanya dapat mengubah Nama Brand, Nama PIC, dan APK.");
    }
    return;
  }
  if (user.role === "resource_admin" && isMasterRowDeletion_(previous, next)) return;
  var oldWorkspaces = Array.isArray(previous.workspaces) ? previous.workspaces : [];
  var nextWorkspaces = Array.isArray(next.workspaces) ? next.workspaces : [];
  var oldById = {};
  var nextById = {};
  oldWorkspaces.forEach(function(item) { oldById[String(item.id)] = item; });
  nextWorkspaces.forEach(function(item) { nextById[String(item.id)] = item; });
  oldWorkspaces.forEach(function(oldItem) {
    var newer = nextById[String(oldItem.id)];
    if (sameJson_(oldItem, newer)) return;
    if (!newer) {
      if (oldItem.data && oldItem.data.activeSession && oldItem.data.activeSession.status === "active") {
        if (canDeleteEmptyActiveWorkspace_(oldItem, user)) return;
        apiError(403, "FORBIDDEN", "Sesi aktif hanya dapat dihapus oleh pemiliknya sebelum ada data.");
      }
      if (!workspaceHasStartedData_(oldItem)) {
        if (workspaceHasSessionWorkData_(oldItem)
          || user.role !== "owner" && !isWorkspaceSessionOwner_(oldItem, user)) {
          apiError(403, "FORBIDDEN", "Jadwal kosong hanya dapat dihapus oleh pembuatnya atau Owner.");
        }
        return;
      }
      var sessionId = oldItem.data && oldItem.data.activeSession && oldItem.data.activeSession.id;
      var archived = (Array.isArray(next.sessions) ? next.sessions : []).filter(function(session) {
        return session.id === sessionId && session.workspaceId === oldItem.id
          && session.status === "completed" && session.snapshot
          && session.snapshot.activeSession && session.snapshot.activeSession.id === sessionId
          && session.snapshot.activeSession.status === "completed";
      })[0];
      if (!archived || !isSessionOwnerOrPic_(oldItem, user)) {
        apiError(403, "FORBIDDEN", "Sesi aktif hanya dapat dihapus oleh pemiliknya atau saat diselesaikan dan diarsipkan.");
      }
      return;
    }
    var oldActive = oldItem.data && oldItem.data.activeSession || {};
    var newActive = newer.data && newer.data.activeSession || {};
    var oldData = oldItem.data || {};
    var newData = newer.data || {};
    var dataChanged = !sameJson_(oldData, newData);
    var scheduleKeys = ["name", "picNames", "month", "period", "startedAt", "scheduleCreatedAt", "scheduleOwnerUserId", "scheduleOwnerUsername", "schedulePlaceholder"];
    var scheduleChanged = scheduleKeys.some(function(key) { return !sameJson_(oldItem[key], newer[key]); });
    var oldOwnerId = oldActive.createdByUserId || oldItem.scheduleOwnerUserId || "";
    if (scheduleChanged && workspaceHasStartedData_(oldItem) && oldOwnerId !== user.id) {
      apiError(403, "FORBIDDEN", "Sesi aktif dimiliki pengguna lain.");
    }
    if ((oldItem.scheduleOwnerUserId !== newer.scheduleOwnerUserId
      || oldItem.scheduleOwnerUsername !== newer.scheduleOwnerUsername) && oldOwnerId !== user.id) {
      apiError(403, "FORBIDDEN", "Pemilik jadwal hanya dapat diubah oleh pemilik sesi atau Owner.");
    }
    if (!dataChanged && !scheduleChanged) return;
    if (oldActive.id !== newActive.id) {
      var previousOwnerId = oldActive.createdByUserId || oldItem.scheduleOwnerUserId || "";
      if (previousOwnerId !== user.id || newActive.createdByUserId !== user.id
        || (workspaceHasStartedData_(oldItem) && oldActive.createdByUserId !== user.id)) {
        apiError(403, "FORBIDDEN", "Hanya pemilik sesi yang dapat memulai ulang sesi.");
      }
    } else if (dataChanged && workspaceHasStartedData_(oldItem) && !isSessionOwnerOrPic_(oldItem, user)) {
      apiError(403, "FORBIDDEN", "Sesi aktif dimiliki pengguna lain.");
    }
    if ((oldActive.createdByUserId && newActive.createdByUserId !== oldActive.createdByUserId)
      || (oldActive.createdByUsername && newActive.createdByUsername !== oldActive.createdByUsername)) {
      apiError(403, "FORBIDDEN", "Pemilik sesi tidak dapat diganti.");
    }
    var startingOwnedWorkspace = !workspaceHasStartedData_(oldItem)
      && oldActive.status !== "active" && newActive.status === "active"
      && (oldActive.createdByUserId || oldItem.scheduleOwnerUserId) === user.id
      && newActive.createdByUserId === user.id;
    if ((oldActive.status !== newActive.status || oldActive.finishedAt !== newActive.finishedAt)
      && oldActive.createdByUserId !== user.id
      && !startingOwnedWorkspace
      && !(isSessionOwnerOrPic_(oldItem, user) && oldActive.status === "active" && newActive.status === "completed"
        && !oldActive.finishedAt && Boolean(newActive.finishedAt)
        && sameJson_(cloneWithout_(oldActive, ["status", "finishedAt"]), cloneWithout_(newActive, ["status", "finishedAt"])))) {
      apiError(403, "FORBIDDEN", "PIC hanya dapat menyelesaikan sesi aktif, bukan memulai ulang.");
    }
  });
  var archives = Array.isArray(next.sessions) ? next.sessions : [];
  var oldArchives = Array.isArray(previous.sessions) ? previous.sessions : [];
  var oldArchiveById = {};
  oldArchives.forEach(function(item) { oldArchiveById[String(item.id)] = item; });
  archives.forEach(function(archive) {
    var oldArchive = oldArchiveById[String(archive.id)];
    if (oldArchive && sameJson_(oldArchive, archive)) return;
    if (oldArchive && oldArchive.createdByUserId !== user.id) {
      apiError(403, "FORBIDDEN", "Hanya pemilik sesi yang dapat mengubah atau menghapus arsip.");
    }
    if (!oldArchive) {
      var source = oldById[String(archive.workspaceId)];
      var active = source && source.data && source.data.activeSession;
      if (!source || archive.status !== "completed" || archive.id !== (active && active.id)
        || active.status !== "active" || archive.createdByUserId !== active.createdByUserId
        || !archive.snapshot || !archive.snapshot.activeSession
        || archive.snapshot.activeSession.id !== archive.id
        || archive.snapshot.activeSession.status !== "completed"
        || !archive.snapshot.activeSession.finishedAt
        || !isSessionOwnerOrPic_(source, user)) {
        apiError(403, "FORBIDDEN", "Arsip harus berasal dari sesi aktif yang sah.");
      }
    }
  });
  oldArchives.forEach(function(archive) {
    if (!archives.some(function(item) { return String(item.id) === String(archive.id); })
      && archive.createdByUserId !== user.id) {
      apiError(403, "FORBIDDEN", "Hanya pemilik sesi yang dapat menghapus arsip.");
    }
  });
  if (getProperties_().getProperty("STOCK_OPNAME_CHAT_MIGRATION_COMPLETE") !== "true") {
    assertChatTransition_(previous, next, user);
    var previousRead = previous.chatReadAt || {};
    var nextRead = next.chatReadAt || {};
    Object.keys(Object.assign({}, previousRead, nextRead)).forEach(function(key) {
      if (previousRead[key] !== nextRead[key] && key !== user.id) {
        apiError(403, "FORBIDDEN", "Pengguna hanya dapat mengubah status baca chat miliknya.");
      }
    });
  }
}

function assertChatTransition_(previous, next, user) {
  var oldMessages = Array.isArray(previous.chatMessages) ? previous.chatMessages : [];
  var newMessages = Array.isArray(next.chatMessages) ? next.chatMessages : [];
  var oldArchive = Array.isArray(previous.chatArchiveMessages) ? previous.chatArchiveMessages : [];
  var newArchive = Array.isArray(next.chatArchiveMessages) ? next.chatArchiveMessages : [];
  var oldById = {};
  var newById = {};
  var oldArchiveById = {};
  var newArchiveById = {};
  oldMessages.forEach(function(item) { oldById[String(item.id)] = item; });
  newMessages.forEach(function(item) { newById[String(item.id)] = item; });
  oldArchive.forEach(function(item) { oldArchiveById[String(item.id)] = item; });
  newArchive.forEach(function(item) { newArchiveById[String(item.id)] = item; });
  var now = Date.now();
  oldMessages.forEach(function(oldMessage) {
    var id = String(oldMessage.id);
    var newMessage = newById[id];
    if (sameJson_(oldMessage, newMessage)) return;
    if (newMessage) {
      if (oldMessage.senderId !== user.id || newMessage.senderId !== user.id
        || oldMessage.createdAt !== newMessage.createdAt) {
        apiError(403, "FORBIDDEN", "Hanya pengirim atau Owner yang dapat mengubah pesan chat.");
      }
      return;
    }
    var archived = newArchiveById[id];
    var createdAt = Date.parse(oldMessage.createdAt || "");
    if (archived && sameJson_(archived, oldMessage) && now - createdAt >= 24 * 60 * 60 * 1000) return;
    if (oldMessage.senderId !== user.id || !isFinite(createdAt)
      || now - createdAt < 0 || now - createdAt > 60 * 60 * 1000) {
      apiError(403, "FORBIDDEN", "Pesan chat hanya dapat dihapus oleh pengirim dalam satu jam atau oleh Owner.");
    }
  });
  newMessages.forEach(function(message) {
    if (oldById[String(message.id)]) return;
    var createdAt = Date.parse(message.createdAt || "");
    if (message.senderId !== user.id || !isFinite(createdAt)
      || createdAt > now + 5 * 60 * 1000 || createdAt < now - 24 * 60 * 60 * 1000
      || oldArchiveById[String(message.id)]) {
      apiError(403, "FORBIDDEN", "Pesan baru harus dibuat oleh akun yang sedang login.");
    }
  });
  oldArchive.forEach(function(message) {
    if (!sameJson_(message, newArchiveById[String(message.id)])) {
      apiError(403, "FORBIDDEN", "Hanya Owner yang dapat mengubah arsip chat.");
    }
  });
  newArchive.forEach(function(message) {
    if (oldArchiveById[String(message.id)]) return;
    var original = oldById[String(message.id)];
    var createdAt = Date.parse(original && original.createdAt || "");
    if (!original || !sameJson_(message, original) || !isFinite(createdAt) || now - createdAt < 24 * 60 * 60 * 1000) {
      apiError(403, "FORBIDDEN", "Arsip chat hanya dapat berisi pesan lama yang tidak diubah.");
    }
  });
}

function canEditWorkspace_(workspace, user) {
  var active = workspace && workspace.data && workspace.data.activeSession || {};
  if (String(active.createdByUserId || "") === user.id) return true;
  var names = [user.username.toLowerCase(), (user.username + "@users.stock-opname.invalid").toLowerCase()];
  return (Array.isArray(workspace && workspace.picNames) ? workspace.picNames : []).some(function(name) {
    return names.indexOf(String(name || "").trim().toLowerCase()) >= 0;
  });
}

function isSessionOwnerOrPic_(workspace, user) {
  return canEditWorkspace_(workspace, user);
}

function workspaceHasStartedData_(workspace) {
  var data = workspace && workspace.data || {};
  return Boolean(workspace && workspace.startedAt
    || data.activeSession && data.activeSession.status === "completed"
    || Array.isArray(data.products) && data.products.length
    || Array.isArray(data.scanEvents) && data.scanEvents.length
    || Array.isArray(data.manualEntries) && data.manualEntries.length
    || Array.isArray(data.workbookFiles) && data.workbookFiles.length);
}

function workspaceHasSessionWorkData_(workspace) {
  var data = workspace && workspace.data || {};
  return Boolean(workspace && workspace.uploadActivityAt
    || Array.isArray(data.products) && data.products.length
    || Object.keys(data.serialMaster || {}).length
    || Array.isArray(data.scanEvents) && data.scanEvents.length
    || Array.isArray(data.manualEntries) && data.manualEntries.length
    || Array.isArray(data.pjEntries) && data.pjEntries.length
    || Array.isArray(data.inboundEntries) && data.inboundEntries.length
    || Array.isArray(data.workbookFiles) && data.workbookFiles.length
    || data.importFile || data.importMessage || data.importDownloadedAt || data.importUploadedAt
    || Object.keys(data.layoutQuantities || {}).length
    || Object.keys(data.layoutNumbers || {}).length);
}

function isWorkspaceSessionOwner_(workspace, user) {
  var active = workspace && workspace.data && workspace.data.activeSession || {};
  var ownerId = active.createdByUserId || workspace && workspace.scheduleOwnerUserId || "";
  if (ownerId) return String(ownerId) === String(user.id);
  var username = String(user.username || "").trim().toLowerCase();
  var names = [username, username + "@users.stock-opname.invalid"];
  return [active.createdByUsername, workspace && workspace.scheduleOwnerUsername].some(function(name) {
    return names.indexOf(String(name || "").trim().toLowerCase()) >= 0;
  });
}

function canDeleteEmptyActiveWorkspace_(workspace, user) {
  return Boolean(workspace && workspace.data && workspace.data.activeSession
    && workspace.data.activeSession.status === "active"
    && !workspaceHasSessionWorkData_(workspace)
    && (user.role === "owner" || isWorkspaceSessionOwner_(workspace, user)));
}

function normalizedSku_(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function isMasterRowDeletion_(oldState, newState) {
  var mirroredKeys = [
    "products", "serialMaster", "scanEvents", "manualEntries", "pjEntries",
    "inboundEntries", "historyEvents", "workbookFiles", "activeSession",
    "countMode", "importFile", "importMessage", "importDownloadedAt",
    "importUploadedAt", "layouts", "layoutQuantities", "layoutNumbers"
  ];
  if (oldState.currentWorkspaceId !== newState.currentWorkspaceId
    || !sameJson_(oldState.resources, newState.resources)) return false;
  var oldWorkspaces = Array.isArray(oldState.workspaces) ? oldState.workspaces : [];
  var newWorkspaces = Array.isArray(newState.workspaces) ? newState.workspaces : [];
  if (oldWorkspaces.length !== newWorkspaces.length) return false;
  var oldById = {};
  oldWorkspaces.forEach(function(workspace) { oldById[String(workspace.id)] = workspace; });
  var changed = [];
  for (var i = 0; i < newWorkspaces.length; i++) {
    var workspace = newWorkspaces[i];
    var previous = oldById[String(workspace.id)];
    if (!previous || !sameJson_(cloneWithout_(previous, ["data"]), cloneWithout_(workspace, ["data"]))) return false;
    if (!sameJson_(previous.data, workspace.data)) changed.push({ previous: previous, workspace: workspace });
  }
  if (changed.length !== 1) return false;
  var previous = changed[0].previous;
  var workspace = changed[0].workspace;
  var previousData = previous.data || {};
  var nextData = workspace.data || {};
  if (!previousData.activeSession || previousData.activeSession.status !== "active"
    || (previousData.workbookFiles || []).every(function(file) { return file.sessionId !== previousData.activeSession.id; })) return false;
  if (!sameJson_(cloneWithout_(previousData, [
    "products", "serialMaster", "scanEvents", "manualEntries", "pjEntries", "inboundEntries", "historyEvents"
  ]), cloneWithout_(nextData, [
    "products", "serialMaster", "scanEvents", "manualEntries", "pjEntries", "inboundEntries", "historyEvents"
  ]))) return false;
  var oldProducts = Array.isArray(previousData.products) ? previousData.products : [];
  var newProducts = Array.isArray(nextData.products) ? nextData.products : [];
  if (oldProducts.length !== newProducts.length + 1) return false;
  var newIds = {};
  newProducts.forEach(function(product) { newIds[String(product.id)] = true; });
  var removed = oldProducts.filter(function(product) { return !newIds[String(product.id)]; });
  if (removed.length !== 1 || newProducts.some(function(product) {
    var original = oldProducts.filter(function(candidate) { return candidate.id === product.id; })[0];
    return !original || !sameJson_(original, product);
  })) return false;
  var removedProduct = removed[0];
  var productId = String(removedProduct.id || "");
  var sku = normalizedSku_(removedProduct.sku);
  if (!productId || !sku) return false;
  var matchingSkuCount = oldProducts.filter(function(product) { return normalizedSku_(product.sku) === sku; }).length;
  var shouldKeep = function(entry) {
    return entry && entry.productId !== productId
      && !(entry.productId == null && matchingSkuCount === 1 && normalizedSku_(entry.sku) === sku);
  };
  var expectedSerials = {};
  Object.keys(previousData.serialMaster || {}).forEach(function(key) {
    if (shouldKeep(previousData.serialMaster[key])) expectedSerials[key] = previousData.serialMaster[key];
  });
  if (!sameJson_(expectedSerials, nextData.serialMaster || {})) return false;
  for (var keyIndex = 0; keyIndex < ["scanEvents", "manualEntries", "pjEntries", "inboundEntries"].length; keyIndex++) {
    var key = ["scanEvents", "manualEntries", "pjEntries", "inboundEntries"][keyIndex];
    var expected = (previousData[key] || []).filter(shouldKeep);
    if (!sameJson_(expected, nextData[key] || [])) return false;
  }
  var oldHistory = Array.isArray(previousData.historyEvents) ? previousData.historyEvents : [];
  var nextHistory = Array.isArray(nextData.historyEvents) ? nextData.historyEvents : [];
  if (nextHistory.length !== oldHistory.length + 1
    || oldHistory.some(function(event, index) { return !sameJson_(event, nextHistory[index]); })) return false;
  var activity = nextHistory[nextHistory.length - 1];
  if (!activity || activity.type !== "Master VEF item deleted" || activity.workspaceId !== workspace.id
    || activity.sessionId !== previousData.activeSession.id || activity.auditVersion !== 1
    || activity.entityType !== "master_item" || activity.entityId !== productId
    || !Array.isArray(activity.changes) || activity.changes.length !== 1
    || activity.changes[0].field !== "Item Master VEF dan data terkait"
    || !activity.changes[0].before || activity.changes[0].before.id !== productId
    || activity.changes[0].after !== null
    || Object.keys(activity).some(function(key) {
      return ["id", "type", "description", "workspaceId", "workspaceName", "sessionId",
        "auditVersion", "entityType", "entityId", "changes", "createdAt"].indexOf(key) < 0;
    })) return false;
  var oldNonWorkspace = cloneWithout_(oldState, ["workspaces"].concat(mirroredKeys));
  var newNonWorkspace = cloneWithout_(newState, ["workspaces"].concat(mirroredKeys));
  if (!sameJson_(oldNonWorkspace, newNonWorkspace)) return false;
  if (oldState.currentWorkspaceId === workspace.id) {
    return mirroredKeys.every(function(key) {
      return sameJson_(oldState[key], previousData[key]) && sameJson_(newState[key], nextData[key]);
    });
  }
  return mirroredKeys.every(function(key) { return sameJson_(oldState[key], newState[key]); });
}

function sameJson_(a, b) {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null || typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (!sameJson_(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === "object") {
    var aKeys = Object.keys(a).sort();
    var bKeys = Object.keys(b).sort();
    if (!sameJson_(aKeys, bKeys)) return false;
    return aKeys.every(function(key) { return sameJson_(a[key], b[key]); });
  }
  return false;
}

function cloneWithout_(value, excluded) {
  var result = {};
  Object.keys(value || {}).forEach(function(key) {
    if (excluded.indexOf(key) < 0) result[key] = value[key];
  });
  return result;
}

function collectEvents_(state) {
  var found = [];
  if (Array.isArray(state.historyEvents)) found = found.concat(state.historyEvents);
  (Array.isArray(state.workspaces) ? state.workspaces : []).forEach(function(workspace) {
    if (workspace && workspace.data && Array.isArray(workspace.data.historyEvents)) found = found.concat(workspace.data.historyEvents);
  });
  (Array.isArray(state.sessions) ? state.sessions : []).forEach(function(session) {
    if (session && session.snapshot && Array.isArray(session.snapshot.historyEvents)) found = found.concat(session.snapshot.historyEvents);
  });
  return found.filter(function(event) { return event && typeof event === "object"; });
}

function recordAudit_(state, previous, user) {
  var previousIds = {};
  collectEvents_(previous || {}).forEach(function(event) { previousIds[String(event.id || "")] = true; });
  var existingIds = {};
  rows_("audit").forEach(function(row) { existingIds[String(row.event_id)] = true; });
  var currentTime = Date.now();
  var pendingRows = [];
  var headers = APP_CONFIG.SHEETS.audit;
  collectEvents_(state).forEach(function(event) {
    var id = String(event.id || "");
    if (!id || existingIds[id]) return;
    var occurred = Date.parse(event.createdAt || "");
    var verified = !previousIds[id] && isFinite(occurred) && Math.abs(currentTime - occurred) <= 5 * 60 * 1000;
    var auditRow = {
      event_id: id,
      actor_user_id: verified ? user.id : "",
      actor_username: verified ? user.username : "",
      actor_verified: verified,
      workspace_id: String(event.workspaceId || ""),
      workspace_name: String(event.workspaceName || ""),
      session_id: String(event.sessionId || ""),
      event_type: String(event.type || ""),
      entity_type: String(event.entityType || ""),
      entity_id: String(event.entityId || ""),
      description: String(event.description || ""),
      changes: JSON.stringify(Array.isArray(event.changes) ? event.changes : []),
      occurred_at: new Date(isFinite(occurred) ? occurred : currentTime).toISOString(),
      recorded_at: nowIso_()
    };
    pendingRows.push(headers.map(function(header) {
      return auditRow[header] === undefined || auditRow[header] === null ? "" : auditRow[header];
    }));
    existingIds[id] = true;
  });
  if (pendingRows.length) {
    var auditSheet = sheet_("audit");
    var firstRow = Math.max(2, auditSheet.getLastRow() + 1);
    var finalRow = firstRow + pendingRows.length - 1;
    var maxRows = auditSheet.getMaxRows();
    if (finalRow > maxRows) auditSheet.insertRowsAfter(maxRows, finalRow - maxRows);
    auditSheet.getRange(firstRow, 1, pendingRows.length, headers.length).setValues(pendingRows);
  }
}

function auditQuery_(user, input) {
  var allowed = APP_CONFIG.SHEETS.audit;
  var filters = Array.isArray(input.filters) ? input.filters : [];
  var result = rows_("audit").filter(function(row) {
    return filters.every(function(filter) {
      if (!filter || allowed.indexOf(filter.field) < 0) return true;
      var actual = row[filter.field];
      var expected = filter.value;
      if (filter.op === "eq") return String(actual) === String(expected);
      if (filter.op === "neq") return String(actual) !== String(expected);
      if (filter.op === "gte") return String(actual) >= String(expected);
      if (filter.op === "lt") return String(actual) < String(expected);
      if (filter.op === "ilike") {
        var expression = String(expected || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
        return new RegExp(expression, "i").test(String(actual || ""));
      }
      return true;
    });
  });
  var count = result.length;
  var orders = Array.isArray(input.orders) ? input.orders.filter(function(order) { return allowed.indexOf(order.field) >= 0; }) : [];
  result.sort(function(a, b) {
    if (!orders.length) return String(b.occurred_at).localeCompare(String(a.occurred_at)) || String(b.recorded_at).localeCompare(String(a.recorded_at));
    for (var i = 0; i < orders.length; i++) {
      var comparison = String(a[orders[i].field]).localeCompare(String(b[orders[i].field]));
      if (comparison) return orders[i].ascending === false ? -comparison : comparison;
    }
    return 0;
  });
  var start = Number.isSafeInteger(input.start) ? Math.max(0, input.start) : 0;
  var end = Number.isSafeInteger(input.end) ? Math.max(start, input.end) : start + 49;
  var page = result.slice(start, start + Math.min(APP_CONFIG.MAX_AUDIT_PAGE, end - start + 1)).map(function(row) {
    delete row.__row;
    row.actor_verified = truthy_(row.actor_verified);
    try { row.changes = JSON.parse(String(row.changes || "[]")); } catch (error) { row.changes = []; }
    return row;
  });
  return { data: page, count: count };
}

function rpcRequest_(e, name, input) {
  var user = activeUser_(e).user;
  if (name === "list_stock_opname_chat_mentions") {
    return { data: rows_("users").filter(function(row) { return !truthy_(row.disabled); }).map(function(row) {
      return { username: String(row.username) };
    }).sort(function(a, b) { return a.username.localeCompare(b.username); }) };
  }
  if (name === "purge_stock_opname_session_audit") {
    requireResourceAdmin_(user);
    var sessionId = String(input.p_session_id || "").trim();
    if (!sessionId || sessionId.length > 200) apiError(400, "INVALID_SESSION_ID", "Session ID tidak valid.");
    return withLock_(function() {
      var auditSheet = sheet_("audit");
      var matches = rows_("audit").filter(function(row) { return String(row.session_id) === sessionId; }).sort(function(a, b) { return b.__row - a.__row; });
      matches.forEach(function(row) { auditSheet.deleteRow(row.__row); });
      return { data: matches.length };
    });
  }
  apiError(404, "NOT_FOUND", "RPC backend tidak ditemukan.");
}

function archiveRequest_(user, input) {
  var action = String(input.action || "");
  var state = readState_();
  var archives = state && Array.isArray(state.data.sessions) ? state.data.sessions : [];
  if (action === "list") {
    return {
      enabled: true,
      archives: archives.filter(function(session) { return session && session.id && session.finishedAt && session.snapshot; }).map(function(session) {
        return { id: session.id, workspaceName: session.workspaceName || "", finishedAt: session.finishedAt };
      }).sort(function(a, b) { return String(b.finishedAt).localeCompare(String(a.finishedAt)); })
    };
  }
  if (action === "restore") {
    requireOwner_(user);
    var id = String(input.id || "");
    var archive = archives.filter(function(item) { return String(item.id) === id; })[0];
    if (!archive) apiError(404, "ARCHIVE_NOT_FOUND", "Arsip tidak ditemukan.");
    return { restored: true, id: archive.id };
  }
  apiError(400, "INVALID_ACTION", "Aksi arsip tidak dikenal.");
}

function storageUsage_(user) {
  requireOwner_(user);
  var allFiles = rows_("files");
  var buckets = APP_CONFIG.BUCKETS.map(function(bucket) {
    var files = allFiles.filter(function(file) { return String(file.bucket) === bucket; });
    return { bucketId: bucket, objects: files.length, bytes: files.reduce(function(sum, file) { return sum + Number(file.size || 0); }, 0) };
  });
  var currentState = readState_();
  var stateBytes = currentState ? JSON.stringify(currentState.data).length : 0;
  var auditBytes = rows_("audit").reduce(function(sum, row) { return sum + JSON.stringify(row).length; }, 0);
  var archiveCount = currentState && Array.isArray(currentState.data.sessions) ? currentState.data.sessions.length : 0;
  return {
    databaseBytes: stateBytes + auditBytes,
    buckets: buckets,
    archives: { pending: 0, synced: archiveCount, failed: 0 },
    archiveSyncEnabled: true,
    tables: [
      { schema: "apps-script", table: "state", bytes: stateBytes },
      { schema: "apps-script", table: "audit", bytes: auditBytes },
      { schema: "apps-script", table: "archives", bytes: 0 }
    ],
    measuredAt: nowIso_()
  };
}

function storageRequest_(method, path, e, input) {
  if (path === "/api/storage/upload/init" && method === "POST" && e.parameter && (e.parameter.bucket || e.parameter.path)) {
    input.bucket = e.parameter.bucket || input.bucket;
    input.path = e.parameter.path || input.path;
  }
  if (path === "/api/storage/upload/chunk" && method === "POST") {
    input.uploadId = e.parameter && e.parameter.uploadId || input.uploadId;
    input.index = e.parameter && e.parameter.index !== undefined ? e.parameter.index : input.index;
  }
  if (path === "/api/storage/upload/complete" && method === "POST") {
    input.uploadId = e.parameter && e.parameter.uploadId || input.uploadId;
  }
  if (path === "/api/storage/remove" && method === "POST") {
    input.bucket = e.parameter && e.parameter.bucket || input.bucket;
  }
  if (path === "/api/storage/upload/init" && method === "POST") return uploadInit_(e, input);
  if (path === "/api/storage/upload/chunk" && method === "POST") return uploadChunk_(e, input);
  if (path === "/api/storage/upload/complete" && method === "POST") return uploadComplete_(e, input);
  if (path === "/api/storage/upload" && method === "POST") return smallUpload_(e, input);
  if (path === "/api/storage/download/init" && method === "POST") return downloadInit_(e, input);
  if (path === "/api/storage/download/chunk" && method === "POST") return downloadChunk_(e, input);
  if (path === "/api/storage/remove" && method === "POST") return removeFiles_(e, input);
  if (path === "/api/storage/signed-url" && method === "POST") return signedDownload_(e, input);
  if (path === "/api/storage/download-authenticated" && (method === "GET" || method === "HEAD")) return directDownload_(e, false, method === "HEAD");
  if (path === "/api/storage/download" && (method === "GET" || method === "HEAD")) return directDownload_(e, true, method === "HEAD");
  if (path === "/api/storage/public" && (method === "GET" || method === "HEAD")) return directDownload_(e, false, method === "HEAD", true);
  apiError(404, "NOT_FOUND", "Rute file backend tidak ditemukan.");
}

function validateBucketPath_(bucket, objectPath) {
  bucket = String(bucket || "");
  objectPath = String(objectPath || "");
  if (APP_CONFIG.BUCKETS.indexOf(bucket) < 0) apiError(400, "INVALID_BUCKET", "Bucket file tidak dikenal.");
  if (!objectPath || objectPath.length > 500 || objectPath.charAt(0) === "/"
    || objectPath.split("/").some(function(part) { return !part || part === "." || part === ".."; })
    || /[\u0000-\u001f\\]/.test(objectPath)) apiError(400, "INVALID_PATH", "Lokasi file tidak valid.");
  return { bucket: bucket, path: objectPath };
}

function authorizeBucketWrite_(user, bucket, objectPath) {
  if (bucket === "stock-opname-app-downloads") requireResourceAdmin_(user);
  if (bucket === "stock-opname-chat-attachments" && objectPath.indexOf(user.id + "/") !== 0) {
    apiError(403, "FORBIDDEN", "Lampiran chat hanya dapat diunggah untuk akun yang sedang login.");
  }
}

function uploadInit_(e, input) {
  var user = activeUser_(e).user;
  var target = validateBucketPath_(input.bucket, input.path);
  authorizeBucketWrite_(user, target.bucket, target.path);
  var size = Number(input.size);
  var chunkCount = Number(input.totalChunks === undefined ? input.chunkCount : input.totalChunks);
  var chunkSize = Number(input.chunkSize || APP_CONFIG.UPLOAD_CHUNK_BYTES);
  if (!Number.isSafeInteger(size) || size <= 0 || size > APP_CONFIG.MAX_FILE_BYTES
    || !Number.isSafeInteger(chunkCount) || chunkCount < 1 || chunkCount > Math.ceil(size)
    || chunkSize < 1 || chunkSize > APP_CONFIG.PROXY_BINARY_CHUNK_BYTES
    || chunkCount !== Math.ceil(size / chunkSize)) {
    apiError(400, "INVALID_UPLOAD", "Metadata upload tidak valid.");
  }
  var contentType = String(input.contentType || "application/octet-stream").slice(0, 200);
  var upsert = input.upsert === true;
  return withLock_(function() {
    var existing = findFile_(target.bucket, target.path);
    if (existing && !upsert) apiError(409, "FILE_EXISTS", "File dengan nama tersebut sudah ada.");
    if (existing && existing.created_by !== user.id && user.role !== "owner" && target.bucket !== "stock-opname-app-downloads") {
      apiError(403, "FORBIDDEN", "File milik pengguna lain tidak dapat diganti.");
    }
    var driveUploadUrl = size > APP_CONFIG.RESUMABLE_UPLOAD_THRESHOLD_BYTES
      ? startDriveResumableUpload_(target.bucket, target.path, contentType, size)
      : "";
    var uploadId = randomToken_();
    appendRow_("uploads", {
      upload_id: uploadId, user_id: user.id, bucket: target.bucket, object_path: target.path,
      content_type: contentType, expected_size: size, chunk_count: chunkCount, chunk_size: chunkSize,
      upsert: upsert, drive_upload_url: driveUploadUrl, drive_file_id: "", created_at: nowIso_()
    });
    return { data: { uploadId: uploadId } };
  });
}

function startDriveResumableUpload_(bucket, objectPath, contentType, size) {
  var folderId = getProperties_().getProperty("STOCK_OPNAME_FOLDER_" + bucket);
  if (!folderId) apiError(503, "NOT_CONFIGURED", "Folder Drive belum dibuat.");
  var name = objectPath.split("/").pop();
  var url = "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size";
  var response;
  try {
    response = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({ name: name, mimeType: contentType, parents: [folderId] }),
      headers: {
        Authorization: "Bearer " + ScriptApp.getOAuthToken(),
        "X-Upload-Content-Type": contentType,
        "X-Upload-Content-Length": String(size)
      },
      muteHttpExceptions: true
    });
  } catch (error) {
    apiError(502, "DRIVE_UPLOAD_INIT_FAILED", "Sesi upload Drive tidak dapat dibuat.");
  }
  var status = response.getResponseCode();
  var headers = response.getAllHeaders();
  var location = headers.Location || headers.location || "";
  if (status < 200 || status >= 300 || !/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?uploadType=resumable/.test(String(location))) {
    apiError(502, "DRIVE_UPLOAD_INIT_FAILED", "Drive tidak mengembalikan sesi upload yang valid.");
  }
  return String(location);
}

function uploadChunk_(e, input) {
  var user = activeUser_(e).user;
  var id = String(input.uploadId || "");
  var index = Number(input.index);
  var chunk = String(input.base64 || input.chunk || "");
  if (!id || !Number.isSafeInteger(index) || !chunk
    || chunk.length > APP_CONFIG.PROXY_UPLOAD_CHUNK_BASE64_CHARS
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(chunk)) {
    apiError(400, "INVALID_CHUNK", "Chunk upload tidak valid.");
  }
  return withLock_(function() {
    var upload = findRow_("uploads", "upload_id", id);
    if (!upload || String(upload.user_id) !== user.id) apiError(404, "UPLOAD_NOT_FOUND", "Sesi upload tidak ditemukan.");
    if (index < 0 || index >= Number(upload.chunk_count)) apiError(400, "INVALID_CHUNK", "Nomor chunk tidak valid.");
    var bytes;
    try { bytes = Utilities.base64Decode(chunk); } catch (error) { apiError(400, "INVALID_CHUNK", "Chunk upload non valido."); }
    if (!bytes.length || bytes.length > Math.ceil(APP_CONFIG.PROXY_UPLOAD_CHUNK_BASE64_CHARS * 3 / 4)) {
      apiError(400, "INVALID_CHUNK", "Dimensione chunk non valida.");
    }
    var existing = rows_("upload_chunks").filter(function(row) {
      return String(row.upload_id) === id && Number(row.chunk_index) === index;
    }).sort(function(a, b) { return b.__row - a.__row; });
    var expectedBytes = Math.min(Number(upload.chunk_size), Number(upload.expected_size) - index * Number(upload.chunk_size));
    if (bytes.length !== expectedBytes) apiError(400, "INVALID_CHUNK", "Ukuran chunk tidak sesuai metadata upload.");
    if (String(upload.drive_upload_url || "")) {
      if (existing.length) return { data: { uploadId: id, index: index, received: true } };
      var start = index * Number(upload.chunk_size);
      var end = start + bytes.length - 1;
      var uploadResponse;
      try {
        uploadResponse = UrlFetchApp.fetch(String(upload.drive_upload_url), {
          method: "put",
          contentType: String(upload.content_type || "application/octet-stream"),
          payload: bytes,
          headers: {
            Authorization: "Bearer " + ScriptApp.getOAuthToken(),
            "Content-Range": "bytes " + start + "-" + end + "/" + Number(upload.expected_size)
          },
          muteHttpExceptions: true
        });
      } catch (error) {
        apiError(502, "DRIVE_UPLOAD_FAILED", "Chunk tidak dapat dikirim ke Drive.");
      }
      var uploadStatus = uploadResponse.getResponseCode();
      var finalChunk = index === Number(upload.chunk_count) - 1;
      if ((finalChunk && uploadStatus !== 200 && uploadStatus !== 201)
        || (!finalChunk && uploadStatus !== 308)) {
        apiError(502, "DRIVE_UPLOAD_FAILED", "Drive gagal menerima chunk upload (HTTP " + uploadStatus + ").");
      }
      if (finalChunk) {
        var metadata;
        try { metadata = JSON.parse(uploadResponse.getContentText()); } catch (error) { metadata = null; }
        if (!metadata || !metadata.id) apiError(502, "DRIVE_UPLOAD_FAILED", "Drive tidak mengembalikan ID file.");
        upload.drive_file_id = String(metadata.id);
        updateRow_("uploads", upload.__row, upload);
      }
      appendRow_("upload_chunks", { upload_id: id, chunk_index: index, part_index: 0, payload: "" });
      return { data: { uploadId: id, index: index, received: true } };
    }
    existing.forEach(function(row) { sheet_("upload_chunks").deleteRow(row.__row); });
    var canonical = Utilities.base64Encode(bytes);
    for (var offset = 0, part = 0; offset < canonical.length; offset += APP_CONFIG.UPLOAD_PART_CHARS, part++) {
      appendRow_("upload_chunks", {
        upload_id: id, chunk_index: index, part_index: part,
        payload: canonical.substring(offset, offset + APP_CONFIG.UPLOAD_PART_CHARS)
      });
    }
    return { data: { uploadId: id, index: index, received: true } };
  });
}

function uploadComplete_(e, input) {
  var user = activeUser_(e).user;
  var id = String(input.uploadId || "");
  return withLock_(function() {
    var upload = findRow_("uploads", "upload_id", id);
    if (!upload || String(upload.user_id) !== user.id) apiError(404, "UPLOAD_NOT_FOUND", "Sesi upload tidak ditemukan.");
    var rows = rows_("upload_chunks").filter(function(row) { return String(row.upload_id) === id; })
      .sort(function(a, b) { return Number(a.chunk_index) - Number(b.chunk_index) || Number(a.part_index) - Number(b.part_index); });
    var chunks = [];
    for (var chunkIndex = 0; chunkIndex < Number(upload.chunk_count); chunkIndex++) {
      var parts = rows.filter(function(row) { return Number(row.chunk_index) === chunkIndex; });
      if (!parts.length) apiError(409, "UPLOAD_INCOMPLETE", "Belum semua chunk diterima.");
      if (String(upload.drive_upload_url || "")) {
        if (parts.length !== 1 || Number(parts[0].part_index) !== 0) apiError(409, "UPLOAD_INCOMPLETE", "Chunk upload Drive tidak valid.");
        continue;
      }
      var encodedPart = "";
      parts.forEach(function(row, partIndex) {
        if (Number(row.part_index) !== partIndex) apiError(409, "UPLOAD_INCOMPLETE", "Urutan chunk tidak lengkap.");
        encodedPart += String(row.payload);
      });
      try { chunks.push(Utilities.base64Decode(encodedPart)); } catch (error) {
        apiError(400, "INVALID_CHUNK", "Data chunk tidak valid.");
      }
    }
    var bytes = [];
    if (!String(upload.drive_upload_url || "")) {
      chunks.forEach(function(chunk) {
        for (var offset = 0; offset < chunk.length; offset += APP_CONFIG.UPLOAD_CHUNK_BYTES) {
          Array.prototype.push.apply(bytes, chunk.slice(offset, offset + APP_CONFIG.UPLOAD_CHUNK_BYTES));
        }
      });
      if (bytes.length !== Number(upload.expected_size)) apiError(400, "UPLOAD_SIZE_MISMATCH", "Ukuran file tidak cocok.");
      if (input.sha256 && sha256_(Utilities.base64Encode(bytes)) !== String(input.sha256)) {
        apiError(400, "UPLOAD_CHECKSUM_MISMATCH", "Checksum file tidak cocok.");
      }
    } else if (!String(upload.drive_file_id || "")) {
      apiError(409, "UPLOAD_INCOMPLETE", "Drive belum menyelesaikan seluruh chunk.");
    }
    var previous = findFile_(upload.bucket, upload.object_path);
    if (previous && !truthy_(upload.upsert)) apiError(409, "FILE_EXISTS", "File dengan nama tersebut sudah ada.");
    if (previous && previous.created_by !== user.id && user.role !== "owner" && upload.bucket !== "stock-opname-app-downloads") {
      apiError(403, "FORBIDDEN", "File milik pengguna lain tidak dapat diganti.");
    }
    var folderId = getProperties_().getProperty("STOCK_OPNAME_FOLDER_" + upload.bucket);
    if (!folderId) apiError(503, "NOT_CONFIGURED", "Folder Drive belum dibuat.");
    var name = upload.object_path.split("/").pop();
    var file;
    if (String(upload.drive_upload_url || "")) {
      try { file = DriveApp.getFileById(String(upload.drive_file_id)); } catch (error) {
        apiError(502, "DRIVE_UPLOAD_FAILED", "File hasil upload tidak ditemukan di Drive.");
      }
    } else {
      var blob = Utilities.newBlob(bytes, String(upload.content_type), name);
      file = DriveApp.getFolderById(folderId).createFile(blob);
      file.setName(name);
    }
    if (previous && truthy_(upload.upsert)) {
      try { DriveApp.getFileById(previous.drive_id).setTrashed(true); } catch (ignored) {}
      sheet_("files").deleteRow(previous.__row);
    }
    appendRow_("files", {
      bucket: upload.bucket, object_path: upload.object_path, drive_id: file.getId(),
      content_type: upload.content_type, size: Number(upload.expected_size), created_by: user.id, updated_at: nowIso_()
    });
    cleanupUpload_(id);
    return { data: { path: upload.object_path, fullPath: upload.bucket + "/" + upload.object_path } };
  });
}

function smallUpload_(e, input) {
  if (typeof input.base64 !== "string") apiError(400, "CHUNKED_UPLOAD_REQUIRED", "Gunakan upload/init, upload/chunk, dan upload/complete.");
  var bytes;
  try { bytes = Utilities.base64Decode(input.base64); } catch (error) { apiError(400, "INVALID_FILE", "Data file tidak valid."); }
  if (bytes.length > APP_CONFIG.UPLOAD_CHUNK_BYTES) apiError(413, "CHUNKED_UPLOAD_REQUIRED", "File melebihi batas upload langsung; gunakan endpoint chunked.");
  var user = activeUser_(e).user;
  var target = validateBucketPath_(input.bucket, input.path);
  authorizeBucketWrite_(user, target.bucket, target.path);
  var session = uploadInit_(e, {
    bucket: target.bucket, path: target.path, size: bytes.length,
    chunkSize: APP_CONFIG.UPLOAD_CHUNK_BYTES, chunkCount: 1,
    contentType: input.contentType, upsert: input.upsert
  });
  uploadChunk_(e, { uploadId: session.data.uploadId, index: 0, base64: Utilities.base64Encode(bytes) });
  return uploadComplete_(e, { uploadId: session.data.uploadId });
}

function cleanupUpload_(uploadId) {
  var chunkSheet = sheet_("upload_chunks");
  rows_("upload_chunks").filter(function(row) { return String(row.upload_id) === uploadId; })
    .sort(function(a, b) { return b.__row - a.__row; }).forEach(function(row) { chunkSheet.deleteRow(row.__row); });
  var upload = findRow_("uploads", "upload_id", uploadId);
  if (upload) sheet_("uploads").deleteRow(upload.__row);
}

function findFile_(bucket, path) {
  return rows_("files").filter(function(row) {
    return String(row.bucket) === String(bucket) && String(row.object_path) === String(path);
  })[0] || null;
}

function downloadInit_(e, input) {
  var user = activeUser_(e).user;
  var target = validateBucketPath_(input.bucket, input.path);
  var file = findFile_(target.bucket, target.path);
  if (!file) apiError(404, "FILE_NOT_FOUND", "File tidak ditemukan.");
  var downloadId = randomToken_();
  var expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  appendRow_("downloads", {
    download_id: downloadId, user_id: user.id, bucket: target.bucket, object_path: target.path, expires_at: expires
  });
  return { data: {
    downloadId: downloadId,
    size: Number(file.size),
    contentType: String(file.content_type || "application/octet-stream"),
    fileName: target.path.split("/").pop(),
    chunkSize: APP_CONFIG.DOWNLOAD_CHUNK_CHARS,
    chunkCount: Math.ceil((4 * Math.ceil(Number(file.size) / 3)) / APP_CONFIG.DOWNLOAD_CHUNK_CHARS)
  } };
}

function downloadChunk_(e, input) {
  var user = activeUser_(e).user;
  var id = String(input.downloadId || "");
  var index = Number(input.index);
  var ticket = findRow_("downloads", "download_id", id);
  if (!ticket || String(ticket.user_id) !== user.id || new Date(ticket.expires_at).getTime() <= Date.now()) {
    apiError(403, "DOWNLOAD_EXPIRED", "Tautan file sudah kedaluwarsa.");
  }
  var file = findFile_(ticket.bucket, ticket.object_path);
  if (!file) apiError(404, "FILE_NOT_FOUND", "File tidak ditemukan.");
  var bytes;
  try { bytes = DriveApp.getFileById(String(file.drive_id)).getBlob().getBytes(); } catch (error) {
    apiError(502, "DRIVE_READ_FAILED", "File Drive tidak dapat dibaca.");
  }
  var encoded = Utilities.base64Encode(bytes);
  var count = Math.ceil(encoded.length / APP_CONFIG.DOWNLOAD_CHUNK_CHARS);
  if (!Number.isSafeInteger(index) || index < 0 || index >= count) apiError(400, "INVALID_CHUNK", "Nomor chunk tidak valid.");
  return { data: {
    downloadId: id,
    index: index,
    chunk: encoded.substring(index * APP_CONFIG.DOWNLOAD_CHUNK_CHARS, (index + 1) * APP_CONFIG.DOWNLOAD_CHUNK_CHARS),
    chunkCount: count,
    contentType: String(file.content_type || "application/octet-stream"),
    size: Number(file.size)
  } };
}

function removeFiles_(e, input) {
  var user = activeUser_(e).user;
  var bucket = String(input.bucket || "");
  if (APP_CONFIG.BUCKETS.indexOf(bucket) < 0) apiError(400, "INVALID_BUCKET", "Bucket file tidak dikenal.");
  if (bucket === "stock-opname-app-downloads") requireResourceAdmin_(user);
  var paths = Array.isArray(input.paths) ? input.paths : [];
  if (paths.length > 200) apiError(400, "INVALID_PATH", "Terlalu banyak file dalam satu permintaan.");
  return withLock_(function() {
    paths.forEach(function(path) {
      var target = validateBucketPath_(bucket, path);
      var file = findFile_(target.bucket, target.path);
      if (!file) return;
      var isChatOwner = bucket === "stock-opname-chat-attachments" && target.path.indexOf(user.id + "/") === 0;
      if (user.role !== "owner" && !isChatOwner && String(file.created_by) !== user.id) {
        apiError(403, "FORBIDDEN", "File milik pengguna lain tidak dapat dihapus.");
      }
      try { DriveApp.getFileById(String(file.drive_id)).setTrashed(true); } catch (error) {
        apiError(502, "DRIVE_DELETE_FAILED", "File Drive tidak dapat dihapus.");
      }
      sheet_("files").deleteRow(file.__row);
    });
    return { data: paths };
  });
}

function signedDownload_(e, input) {
  var result = downloadInit_(e, input);
  return { data: {
    signedUrl: "/api/storage/download?ticket=" + encodeURIComponent(result.data.downloadId),
    expiresIn: 600,
    downloadId: result.data.downloadId
  } };
}

function directDownload_(e, signed, headOnly, isPublic) {
  var ticket;
  var target;
  if (signed) {
    ticket = findRow_("downloads", "download_id", String(e.parameter && e.parameter.ticket || ""));
    if (!ticket || new Date(ticket.expires_at).getTime() <= Date.now()) {
      apiError(403, "DOWNLOAD_EXPIRED", "Tautan file sudah kedaluwarsa.");
    }
    target = { bucket: String(ticket.bucket), path: String(ticket.object_path) };
  } else if (isPublic) {
    target = validateBucketPath_(e.parameter && e.parameter.bucket, e.parameter && e.parameter.path);
    if (target.bucket !== "stock-opname-app-downloads" || target.path !== "latest.apk") {
      apiError(404, "FILE_NOT_FOUND", "File publik tidak ditemukan.");
    }
  } else {
    activeUser_(e);
    target = validateBucketPath_(e.parameter && e.parameter.bucket, e.parameter && e.parameter.path);
  }
  var file = findFile_(target.bucket, target.path);
  if (!file) apiError(404, "FILE_NOT_FOUND", "File tidak ditemukan.");
  if (!signed && String(e.parameter && e.parameter.meta || "") === "1") {
    return {
      size: Number(file.size),
      chunkSize: APP_CONFIG.DOWNLOAD_CHUNK_BYTES,
      contentType: String(file.content_type || "application/octet-stream")
    };
  }
  var headers = {
    contentType: String(file.content_type || "application/octet-stream"),
    contentDisposition: "attachment; filename=\"" + safeFileName_(target.path.split("/").pop()) + "\"",
    acceptRanges: "bytes",
    contentLength: Number(file.size)
  };
  if (headOnly) return proxyResponse_(200, { base64: "" }, headers);
  var offsetValue = e.parameter && e.parameter.offset;
  if (!signed && offsetValue !== undefined) {
    var offset = Number(offsetValue);
    var size = Number(file.size);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) {
      apiError(416, "INVALID_RANGE", "Offset download tidak valid.");
    }
    var length = Math.min(APP_CONFIG.DOWNLOAD_CHUNK_BYTES, size - offset);
    var chunk = readDriveRange_(String(file.drive_id), offset, length, size);
    if (chunk.length !== length) apiError(502, "DRIVE_READ_FAILED", "Chunk file Drive tidak lengkap.");
    headers.contentRange = "bytes " + offset + "-" + (offset + chunk.length - 1) + "/" + size;
    headers.contentLength = chunk.length;
    return proxyResponse_(206, { base64: Utilities.base64Encode(chunk) }, headers);
  }
  if (Number(file.size) > APP_CONFIG.MAX_PROXY_BINARY_RESPONSE_BYTES) {
    apiError(413, "CHUNKED_DOWNLOAD_REQUIRED", "File melebihi batas; gunakan unduhan chunked.");
  }
  var bytes;
  try { bytes = DriveApp.getFileById(String(file.drive_id)).getBlob().getBytes(); } catch (error) {
    apiError(502, "DRIVE_READ_FAILED", "File Drive tidak dapat dibaca.");
  }
  headers.contentLength = bytes.length;
  return proxyResponse_(200, { base64: Utilities.base64Encode(bytes) }, headers);
}

function readDriveRange_(fileId, offset, length, totalSize) {
  if (typeof UrlFetchApp === "undefined" || typeof ScriptApp === "undefined") {
    var fallback = DriveApp.getFileById(fileId).getBlob().getBytes();
    return fallback.slice(offset, offset + length);
  }
  var end = offset + length - 1;
  var response;
  try {
    response = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media", {
      method: "get",
      headers: {
        Authorization: "Bearer " + ScriptApp.getOAuthToken(),
        Range: "bytes=" + offset + "-" + end
      },
      muteHttpExceptions: true
    });
  } catch (error) {
    apiError(502, "DRIVE_READ_FAILED", "Chunk file Drive tidak dapat diunduh.");
  }
  var status = response.getResponseCode();
  var bytes = response.getContent();
  if (status !== 206 && !(status === 200 && bytes.length === totalSize)) {
    apiError(502, "DRIVE_READ_FAILED", "Drive tidak mengembalikan rentang file yang valid.");
  }
  return status === 200 ? bytes.slice(offset, offset + length) : bytes;
}

function safeFileName_(value) {
  return String(value || "download").replace(/[\r\n"]/g, "_").slice(0, 180);
}

function appendChange_(channel, version, payload) {
  var changeRows = rows_("changes");
  var cursor = changeRows.length ? Number(changeRows[changeRows.length - 1].cursor) + 1 : 1;
  appendRow_("changes", { cursor: cursor, channel: channel, version: version, payload: JSON.stringify(payload), created_at: nowIso_() });
  if (changeRows.length >= APP_CONFIG.CHANGE_RETENTION) {
    var trim = rows_("changes").sort(function(a, b) { return Number(a.cursor) - Number(b.cursor); });
    var changesSheet = sheet_("changes");
    trim.slice(0, trim.length - APP_CONFIG.CHANGE_RETENTION).reverse().forEach(function(row) { changesSheet.deleteRow(row.__row); });
  }
}

function pollChanges_(e) {
  var params = e.parameter || {};
  var channel = String(params.channel || APP_CONFIG.STATE_CHANNEL);
  var ticket = String(params.ticket || "");
  var user;
  if (ticket) {
    var poll = getProperties_().getProperty("POLL_" + sha256_(ticket));
    var details;
    try { details = JSON.parse(poll || "null"); } catch (ignored) { details = null; }
    if (!details || Number(details.expiresAt) <= Date.now() || details.channel !== channel) {
      apiError(401, "INVALID_TICKET", "Tiket polling tidak berlaku.");
    }
    var pollUser = findRow_("users", "id", details.userId);
    if (!pollUser || truthy_(pollUser.disabled)) apiError(401, "AUTH_REQUIRED", "Sesi login tidak berlaku.");
    user = normalizeUser_(pollUser);
  } else {
    user = activeUser_(e).user;
  }
  var since = Number(params.version === undefined ? params.since || 0 : params.version);
  if (!Number.isSafeInteger(since) || since < 0) apiError(400, "INVALID_CURSOR", "Cursor polling tidak valid.");
  if (channel !== APP_CONFIG.STATE_CHANNEL && channel !== APP_CONFIG.PRESENCE_CHANNEL) {
    apiError(400, "INVALID_CHANNEL", "Channel polling tidak dikenal.");
  }
  var all = rows_("changes").filter(function(row) {
    return String(row.channel) === channel
      && (channel === APP_CONFIG.PRESENCE_CHANNEL ? Number(row.cursor) > since : Number(row.version) > since);
  })
    .sort(function(a, b) { return Number(a.cursor) - Number(b.cursor); });
  var events = channel === APP_CONFIG.PRESENCE_CHANNEL && since === 0
    ? [presenceSyncEvent_()]
    : all.slice(0, 100).map(function(row) {
      return JSON.parse(String(row.payload));
    });
  var version = channel === APP_CONFIG.STATE_CHANNEL ? readStateVersion_() : 0;
  if (channel === APP_CONFIG.PRESENCE_CHANNEL) {
    var presenceRows = rows_("changes").filter(function(row) { return String(row.channel) === channel; });
    version = presenceRows.reduce(function(max, row) { return Math.max(max, Number(row.cursor)); }, since);
  }
  return { events: events, version: version };
}

function realtimeTicket_(e, input) {
  var user = activeUser_(e).user;
  var channel = String(input.channel || "");
  if (channel !== APP_CONFIG.STATE_CHANNEL && channel !== APP_CONFIG.PRESENCE_CHANNEL) {
    apiError(400, "INVALID_CHANNEL", "Channel realtime tidak dikenal.");
  }
  var ticket = randomToken_();
  getProperties_().setProperty("POLL_" + sha256_(ticket), JSON.stringify({
    userId: user.id, channel: channel, expiresAt: Date.now() + 30 * 60 * 1000
  }));
  return { ticket: ticket, mode: "poll" };
}

function presenceRequest_(method, e, input) {
  var user = activeUser_(e).user;
  if (method === "POST") {
    var username = String(input.username || user.username).slice(0, 60);
    var name = String(input.name || user.username).slice(0, 60);
    return withLock_(function() {
      var row = findRow_("presence", "user_id", user.id);
      var wasActive = row && new Date(row.last_seen).getTime() >= Date.now() - APP_CONFIG.PRESENCE_TIMEOUT_MS;
      var identityChanged = row && (String(row.username) !== username || String(row.name) !== name);
      var value = { user_id: user.id, username: username, name: name, last_seen: nowIso_() };
      if (row) updateRow_("presence", row.__row, value);
      else appendRow_("presence", value);
      var removedStalePresence = pruneStalePresence_();
      if (!wasActive || identityChanged || removedStalePresence) {
        appendChange_(APP_CONFIG.PRESENCE_CHANNEL, 0, presenceSyncEvent_());
      }
      return { status: "ok" };
    });
  }
  return withLock_(function() {
    var row = findRow_("presence", "user_id", user.id);
    if (row) sheet_("presence").deleteRow(row.__row);
    var removedStalePresence = pruneStalePresence_();
    if (row || removedStalePresence) {
      appendChange_(APP_CONFIG.PRESENCE_CHANNEL, 0, presenceSyncEvent_());
    }
    return { status: "ok" };
  });
}

function pruneStalePresence_() {
  var cutoff = Date.now() - APP_CONFIG.PRESENCE_TIMEOUT_MS;
  var stale = rows_("presence").filter(function(row) {
    var lastSeen = new Date(row.last_seen).getTime();
    return !Number.isFinite(lastSeen) || lastSeen < cutoff;
  }).sort(function(a, b) { return b.__row - a.__row; });
  stale.forEach(function(row) { sheet_("presence").deleteRow(row.__row); });
  return stale.length > 0;
}

function activePresence_() {
  var cutoff = Date.now() - APP_CONFIG.PRESENCE_TIMEOUT_MS;
  return rows_("presence").filter(function(row) { return new Date(row.last_seen).getTime() >= cutoff; }).map(function(row) {
    return { username: String(row.username), name: String(row.name), userId: String(row.user_id) };
  });
}

function presenceSyncEvent_() {
  return { type: "presence", payload: { event: "sync", users: activePresence_() } };
}

/**
 * Creates all private Google resources and prints a one-time owner credential.
 * Apps Script editor execution only; the underscore keeps this off the web bridge.
 */
function setupBootstrap_(ownerUsername) {
  var properties = getProperties_();
  var username = String(ownerUsername || "indra").trim().toLowerCase();
  if (!validUsername_(username)) throw new Error("Owner username must be 3-30 valid lowercase characters.");
  var spreadsheetId = properties.getProperty("STOCK_OPNAME_SPREADSHEET_ID");
  var spreadsheet;
  if (spreadsheetId) {
    spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  } else {
    spreadsheet = SpreadsheetApp.create("Stock Opname Backend Data");
    properties.setProperty("STOCK_OPNAME_SPREADSHEET_ID", spreadsheet.getId());
  }
  var initialSheet = spreadsheet.getSheetByName("state");
  if (!initialSheet) {
    var sheets = spreadsheet.getSheets();
    if (sheets.length === 1 && sheets[0].getLastRow() === 0) {
      initialSheet = sheets[0].setName("state");
    } else {
      initialSheet = spreadsheet.insertSheet("state");
    }
  }
  Object.keys(APP_CONFIG.SHEETS).forEach(function(key) {
    var sheet = key === "state" ? initialSheet : spreadsheet.getSheetByName(key);
    if (!sheet) sheet = spreadsheet.insertSheet(key);
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, APP_CONFIG.SHEETS[key].length).setValues([APP_CONFIG.SHEETS[key]]);
      sheet.setFrozenRows(1);
    }
  });
  var rootId = properties.getProperty("STOCK_OPNAME_DRIVE_ROOT_ID");
  var root;
  if (rootId) {
    root = DriveApp.getFolderById(rootId);
  } else {
    root = DriveApp.createFolder("Stock Opname Backend Files");
    properties.setProperty("STOCK_OPNAME_DRIVE_ROOT_ID", root.getId());
  }
  APP_CONFIG.BUCKETS.forEach(function(bucket) {
    if (!properties.getProperty("STOCK_OPNAME_FOLDER_" + bucket)) {
      var folder = root.createFolder(bucket);
      properties.setProperty("STOCK_OPNAME_FOLDER_" + bucket, folder.getId());
    }
  });
  if (rows_("users").some(function(row) { return String(row.role) === "owner"; })) {
    throw new Error("An Owner account already exists; bootstrap will not create another one.");
  }
  var password = randomToken_();
  var salt = uuid_();
  var owner = {
    id: uuid_(), username: username, password_salt: salt, password_hash: passwordHash_(password, salt),
    role: "owner", disabled: false, must_change_password: false, created_at: nowIso_()
  };
  appendRow_("users", owner);
  var credential = { username: username, password: password, spreadsheetId: spreadsheet.getId(), driveFolderId: root.getId() };
  Logger.log("ONE-TIME OWNER CREDENTIAL — store securely; it is not recoverable:\n" + JSON.stringify(credential));
  return credential;
}

/**
 * Resets the Owner password from the Apps Script editor and revokes sessions.
 * The underscore keeps this helper off the web bridge.
 */
function resetOwnerPasswordFromEditor_() {
  return withLock_(function() {
    var owners = rows_("users").filter(function(row) { return String(row.role) === "owner"; });
    if (owners.length !== 1) throw new Error("Expected exactly one Owner account; password was not changed.");
    var owner = owners[0];
    var password = randomToken_();
    owner.password_salt = uuid_();
    owner.password_hash = passwordHash_(password, owner.password_salt);
    owner.must_change_password = true;
    updateRow_("users", owner.__row, owner);
    revokeUserSessions_(owner.id);
    var credential = { username: String(owner.username), temporaryPassword: password };
    Logger.log("ONE-TIME OWNER PASSWORD RESET — change it at next login:\n" + JSON.stringify(credential));
    return credential;
  });
}
