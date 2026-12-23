const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { googleApi, googleEnvironment } = require("../lib/vercel/google-api");
const driveStorage = require("../lib/vercel/google-drive-storage");
const firestoreStore = require("../lib/vercel/google-firestore-store");

process.env.STOCK_OPNAME_DATA_DIR = process.env.STOCK_OPNAME_DATA_DIR || path.join(os.tmpdir(), "stock-opname-vercel");
const localServer = require("../local-server");
localServer.setStorageAdapter({ ...driveStorage, remote: true });

let activeRequest = Promise.resolve();
const REALTIME_POLL_SNAPSHOT_CACHE_MS = 2_000;
let realtimePollSnapshotCache = null;

function normalizeRewrittenPath(request) {
  const url = new URL(request.url, `https://${request.headers.host || "localhost"}`);
  if (url.pathname !== "/api/index" || !url.searchParams.has("__vercel_api_path")) return;
  const apiPath = url.searchParams.get("__vercel_api_path");
  url.searchParams.delete("__vercel_api_path");
  url.pathname = `/api/${String(apiPath || "").replace(/^\/+/, "")}`;
  request.url = `${url.pathname}${url.search}`;
}

function jsonResponse(response, status, value) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(value));
}

function createBufferedResponse(request) {
  const headers = {};
  const chunks = [];
  return {
    req: request,
    statusCode: 200,
    headersSent: false,
    destroyed: false,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    getHeader(name) { return headers[name.toLowerCase()]; },
    writeHead(status, responseHeaders = {}) {
      this.statusCode = status;
      Object.entries(responseHeaders).forEach(([name, value]) => { headers[name.toLowerCase()] = value; });
      this.headersSent = true;
      return this;
    },
    write(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      this.body = Buffer.concat(chunks);
      this.ended = true;
      return this;
    },
    sendTo(response) {
      response.statusCode = this.statusCode;
      for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
      response.end(this.body || Buffer.alloc(0));
    }
  };
}

function changedTables(before, after) {
  return firestoreStore.TABLES.filter((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name]));
}

function bootstrapKeyMatches(request) {
  const expected = String(process.env.GOOGLE_BACKEND_SETUP_KEY || "");
  const supplied = String(request.headers["x-backend-setup-key"] || "")
    || String(request.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (expected.length < 32 || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

async function validateDriveFolder() {
  const { driveFolderId } = googleEnvironment();
  const folderResponse = await googleApi(`/drive/v3/files/${encodeURIComponent(driveFolderId)}?fields=id,mimeType,trashed`);
  let folder;
  try {
    folder = await folderResponse.json();
  } catch {
    throw new Error("Google Drive tidak mengembalikan metadata folder yang valid.");
  }
  if (!folderResponse.ok || folder.mimeType !== "application/vnd.google-apps.folder" || folder.trashed) {
    throw new Error("GOOGLE_BACKEND_DRIVE_FOLDER_ID harus menunjuk ke folder Google Drive yang aktif dan dapat diakses.");
  }
}

async function bootstrap(request, response) {
  if (!process.env.GOOGLE_BACKEND_SETUP_KEY) {
    jsonResponse(response, 503, { message: "GOOGLE_BACKEND_SETUP_KEY belum dikonfigurasi.", code: "SETUP_NOT_CONFIGURED" });
    return;
  }
  if (!bootstrapKeyMatches(request)) {
    jsonResponse(response, 403, { message: "Kunci setup backend tidak valid.", code: "SETUP_FORBIDDEN" });
    return;
  }
  await validateDriveFolder();
  await firestoreStore.ensureSchema();
  const stored = await firestoreStore.loadSnapshot();
  localServer.importDatabaseSnapshot(stored.snapshot);
  if (stored.snapshot.users.some((user) => user.role === "owner")) {
    jsonResponse(response, 409, { message: "Akun Owner sudah dibuat.", code: "OWNER_ALREADY_CONFIGURED" });
    return;
  }
  const owner = localServer.createInitialOwner();
  const nextSnapshot = localServer.exportDatabaseSnapshot();
  await firestoreStore.saveSnapshot(nextSnapshot, stored.revision, stored.version, stored.snapshot);
  realtimePollSnapshotCache = null;
  jsonResponse(response, 201, {
    username: owner.username,
    temporaryPassword: owner.temporaryPassword,
    message: "Simpan password sementara sekarang. Password hanya ditampilkan sekali."
  });
}

async function runWithDatabase(request, response) {
  const url = new URL(request.url, `https://${request.headers.host || "localhost"}`);
  const isRealtimePoll = request.method === "GET" && url.pathname === "/api/realtime/poll";
  if (!isRealtimePoll) realtimePollSnapshotCache = null;
  if (url.pathname === "/api/setup/bootstrap" && request.method === "POST") {
    await bootstrap(request, response);
    return;
  }

  let stored;
  if (isRealtimePoll && realtimePollSnapshotCache
    && Date.now() - realtimePollSnapshotCache.cachedAt < REALTIME_POLL_SNAPSHOT_CACHE_MS) {
    stored = realtimePollSnapshotCache.stored;
  } else {
    stored = await firestoreStore.loadSnapshot();
    if (isRealtimePoll) realtimePollSnapshotCache = { stored, cachedAt: Date.now() };
  }
  localServer.importDatabaseSnapshot(stored.snapshot);
  const before = stored.snapshot;
  const buffered = createBufferedResponse(request);
  await localServer.route(request, buffered);
  if (!buffered.ended) {
    jsonResponse(response, 500, { message: "Backend tidak mengembalikan respons.", code: "EMPTY_BACKEND_RESPONSE" });
    return;
  }

  const after = localServer.exportDatabaseSnapshot();
  const updates = changedTables(before, after);
  if (updates.length) {
    realtimePollSnapshotCache = null;
    try {
      await firestoreStore.saveSnapshot(after, stored.revision, stored.version, before, updates);
    } catch (error) {
      if (error.status === 409 || error.code === "BACKEND_CONFLICT") {
        jsonResponse(response, 409, {
          message: "Data berubah bersamaan dengan permintaan lain. Muat ulang data lalu coba lagi.",
          code: "BACKEND_CONFLICT"
        });
        return;
      }
      throw error;
    }
  }
  buffered.sendTo(response);
}

async function handler(request, response) {
  normalizeRewrittenPath(request);
  const url = new URL(request.url, `https://${request.headers.host || "localhost"}`);
  if (!url.pathname.startsWith("/api/")) {
    jsonResponse(response, 404, { message: "Route API tidak ditemukan.", code: "NOT_FOUND" });
    return;
  }
  if (request.method === "OPTIONS") {
    response.statusCode = 204;
    response.end();
    return;
  }

  const current = activeRequest.then(() => runWithDatabase(request, response));
  activeRequest = current.catch(() => {});
  try {
    await current;
  } catch (error) {
    console.error("Google backend request failed:", error);
    jsonResponse(response, Number.isInteger(error.status) ? error.status : 500, {
      message: error.message || "Google backend mengalami kesalahan.",
      code: error.code || "GOOGLE_BACKEND_ERROR"
    });
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
