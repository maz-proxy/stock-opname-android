const crypto = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const { googleEnvironment, googleJson } = require("./google-api");

const TABLES = [
  "users",
  "auth_sessions",
  "app_state",
  "audit_events",
  "local_archives",
  "archive_outbox",
  "stored_files",
  "upload_sessions",
  "realtime_events",
  "presence_users"
];
const META_PATH = "_meta/state";
const CHUNK_CHARS = 700_000;
const MAX_COMMIT_WRITES = 450;
const MAX_COMMIT_BYTES = 8 * 1024 * 1024;

function databasePath() {
  const { projectId } = googleEnvironment();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)`;
}

function databaseResourcePath() {
  const { projectId } = googleEnvironment();
  return `projects/${encodeURIComponent(projectId)}/databases/(default)`;
}

function documentsPath(path = "") {
  return `${databasePath()}/documents${path ? `/${path}` : ""}`;
}

function documentName(path) {
  return `${databaseResourcePath()}/documents/${path}`;
}

function recordKey(row) {
  if (row.id !== undefined) return String(row.id);
  if (row.token_hash !== undefined) return String(row.token_hash);
  if (row.event_id !== undefined) return String(row.event_id);
  if (row.archive_id !== undefined) return String(row.archive_id);
  if (row.version !== undefined) return String(row.version);
  if (row.user_id !== undefined) return String(row.user_id);
  if (row.bucket !== undefined && row.object_path !== undefined) return `${row.bucket}\u0000${row.object_path}`;
  if (row.upload_id !== undefined) return String(row.upload_id);
  throw new Error("Firestore snapshot encountered a row without a primary key.");
}

function rowId(key, index) {
  return crypto.createHash("sha256").update(`${key}\u0000${index}`).digest("hex");
}

function encodeRow(row) {
  const payload = gzipSync(Buffer.from(JSON.stringify(row))).toString("base64");
  const chunks = [];
  for (let offset = 0; offset < payload.length; offset += CHUNK_CHARS) {
    chunks.push(payload.slice(offset, offset + CHUNK_CHARS));
  }
  return chunks.length ? chunks : [""];
}

function decodeRows(documents) {
  const records = new Map();
  for (const document of documents) {
    const fields = document.fields || {};
    const key = fields.recordKey?.stringValue || "";
    const index = Number(fields.chunkIndex?.integerValue);
    const count = Number(fields.chunkCount?.integerValue);
    const chunk = fields.payload?.stringValue;
    if (!key || !Number.isSafeInteger(index) || index < 0
      || !Number.isSafeInteger(count) || count < 1 || typeof chunk !== "string") {
      throw new Error("Firestore contains an invalid database record.");
    }
    if (!records.has(key)) records.set(key, { count, chunks: new Map() });
    const record = records.get(key);
    if (record.count !== count || record.chunks.has(index) || index >= count) {
      throw new Error("Firestore contains duplicate or inconsistent database record chunks.");
    }
    record.chunks.set(index, chunk);
  }

  return [...records.entries()].map(([key, record]) => {
    if (record.chunks.size !== record.count) {
      throw new Error("Firestore contains an incomplete database record.");
    }
    const payload = Array.from({ length: record.count }, (_, index) => record.chunks.get(index)).join("");
    const row = JSON.parse(gunzipSync(Buffer.from(payload, "base64")).toString("utf8"));
    if (recordKey(row) !== key) throw new Error("Firestore database record key does not match its payload.");
    return row;
  });
}

function firestoreError(error) {
  if (error.upstreamStatus === 404) return null;
  throw error;
}

async function getDocument(path) {
  try {
    const { data } = await googleJson(documentsPath(path));
    return data;
  } catch (error) {
    return firestoreError(error);
  }
}

function metadataVersion(document) {
  const value = Number(document?.fields?.version?.integerValue || 0);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Firestore backend version is invalid.");
  return value;
}

async function initializeMetadata() {
  let metadata = await getDocument(META_PATH);
  if (metadata) return metadata;
  try {
    const name = documentName(META_PATH);
    await googleJson(`${databasePath()}/documents:commit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        writes: [{
          update: { name, fields: { version: { integerValue: "0" } } },
          currentDocument: { exists: false }
        }]
      })
    });
  } catch (error) {
    if (error.code !== "BACKEND_CONFLICT") throw error;
  }
  metadata = await getDocument(META_PATH);
  if (!metadata?.updateTime) throw new Error("Firestore backend metadata could not be initialized.");
  return metadata;
}

async function listCollection(collection) {
  const rows = [];
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: "1000" });
    if (pageToken) query.set("pageToken", pageToken);
    const { data } = await googleJson(`${documentsPath(collection)}?${query}`);
    rows.push(...(data.documents || []));
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return rows;
}

async function ensureSchema() {
  await initializeMetadata();
}

async function loadSnapshot() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await initializeMetadata();
    const collections = await Promise.all(TABLES.map((table) => listCollection(table)));
    const after = await getDocument(META_PATH);
    if (after?.updateTime !== before.updateTime) continue;

    const snapshot = {};
    TABLES.forEach((table, index) => {
      snapshot[table] = decodeRows(collections[index]);
    });
    return {
      snapshot,
      revision: before.updateTime,
      version: metadataVersion(before)
    };
  }
  const error = new Error("Firestore data changed repeatedly while being read. Try again.");
  error.status = 409;
  error.code = "BACKEND_CONFLICT";
  throw error;
}

function rowsByKey(rows, table) {
  if (!Array.isArray(rows)) throw new Error(`Database snapshot is missing table ${table}.`);
  const indexed = new Map();
  for (const row of rows) {
    const key = recordKey(row);
    if (indexed.has(key)) throw new Error(`Firestore snapshot contains duplicate keys in ${table}.`);
    indexed.set(key, row);
  }
  return indexed;
}

function chunkDocumentWrite(table, key, chunks, index) {
  const path = `${table}/${rowId(key, index)}`;
  return {
    update: {
      name: documentName(path),
      fields: {
        recordKey: { stringValue: key },
        chunkIndex: { integerValue: String(index) },
        chunkCount: { integerValue: String(chunks.length) },
        payload: { stringValue: chunks[index] }
      }
    }
  };
}

function collectTableWrites(previousRows, nextRows, table) {
  const previous = rowsByKey(previousRows, table);
  const next = rowsByKey(nextRows, table);
  const writes = [];

  for (const [key, row] of previous) {
    if (next.has(key)) continue;
    const oldChunks = encodeRow(row);
    for (let index = 0; index < oldChunks.length; index++) {
      writes.push({ delete: documentName(`${table}/${rowId(key, index)}`) });
    }
  }

  for (const [key, row] of next) {
    const oldRow = previous.get(key);
    if (oldRow && JSON.stringify(oldRow) === JSON.stringify(row)) continue;
    const oldChunks = oldRow ? encodeRow(oldRow) : [];
    const chunks = encodeRow(row);
    for (let index = 0; index < chunks.length; index++) {
      writes.push(chunkDocumentWrite(table, key, chunks, index));
    }
    for (let index = chunks.length; index < oldChunks.length; index++) {
      writes.push({ delete: documentName(`${table}/${rowId(key, index)}`) });
    }
  }
  return writes;
}

async function saveSnapshot(snapshot, revision, version, previousSnapshot, changedTables = TABLES) {
  if (!revision || !Number.isSafeInteger(version)) {
    const error = new Error("Firestore snapshot is missing its concurrency revision.");
    error.status = 409;
    error.code = "BACKEND_CONFLICT";
    throw error;
  }

  const writes = [];
  for (const table of changedTables) {
    if (!TABLES.includes(table)) throw new Error(`Unknown Firestore table ${table}.`);
    writes.push(...collectTableWrites(previousSnapshot[table], snapshot[table], table));
  }
  const nextVersion = version + 1;
  writes.push({
    update: {
      name: documentName(META_PATH),
      fields: { version: { integerValue: String(nextVersion) } }
    },
    currentDocument: { updateTime: revision }
  });

  const requestBody = JSON.stringify({ writes });
  if (writes.length > MAX_COMMIT_WRITES || Buffer.byteLength(requestBody) > MAX_COMMIT_BYTES) {
    const error = new Error("Perubahan terlalu besar untuk satu transaksi Firestore. Kurangi ukuran data atau bagi operasi.");
    error.status = 413;
    error.code = "FIRESTORE_COMMIT_TOO_LARGE";
    throw error;
  }

  await googleJson(`${databasePath()}/documents:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: requestBody
  });
}

module.exports = {
  TABLES,
  ensureSchema,
  loadSnapshot,
  saveSnapshot
};
