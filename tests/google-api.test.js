const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const store = require("../lib/vercel/google-firestore-store");
const drive = require("../lib/vercel/google-drive-storage");

const environment = {
  GOOGLE_OAUTH_CLIENT_ID: "client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
  GOOGLE_OAUTH_REFRESH_TOKEN: "refresh-token",
  GOOGLE_BACKEND_PROJECT_ID: "project-id",
  GOOGLE_BACKEND_DRIVE_FOLDER_ID: "folder-id"
};

function withEnvironment(callback) {
  const saved = new Map(Object.keys(environment).map((name) => [name, process.env[name]]));
  Object.assign(process.env, environment);
  return Promise.resolve().then(callback).finally(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

test("Firestore snapshots persist rows atomically and reject stale revisions", async () => {
  await withEnvironment(async () => {
    const previousFetch = global.fetch;
    const rootName = "projects/project-id/databases/(default)/documents/_meta/state";
    const documents = new Map();
    let revision = 1;
    documents.set(rootName, {
      name: rootName,
      fields: { version: { integerValue: "0" } },
      updateTime: `revision-${revision}`
    });

    function storeDocument(document) {
      revision++;
      documents.set(document.name, { ...document, updateTime: `revision-${revision}` });
    }

    global.fetch = async (input, options = {}) => {
      const url = String(input);
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "access-token", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("/documents:commit")) {
        const body = JSON.parse(options.body);
        for (const write of body.writes) {
          const existing = documents.get(write.update?.name || write.delete);
          if (write.currentDocument?.updateTime
            && write.currentDocument.updateTime !== existing?.updateTime) {
            return new Response(JSON.stringify({ error: { status: "ABORTED" } }), { status: 409 });
          }
        }
        for (const write of body.writes) {
          if (write.update) storeDocument(write.update);
          if (write.delete) documents.delete(write.delete);
        }
        return new Response(JSON.stringify({ commitTime: `revision-${revision}` }), { status: 200 });
      }
      const requestUrl = new URL(url);
      if (requestUrl.pathname.endsWith("/_meta/state")) {
        const document = documents.get(rootName);
        return document
          ? new Response(JSON.stringify(document), { status: 200 })
          : new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
      }
      if (requestUrl.pathname.includes("/documents/")) {
        const collection = requestUrl.pathname.split("/documents/")[1].split("/")[0];
        const collectionDocuments = [...documents.values()]
          .filter((document) => document.name.includes(`/documents/${collection}/`));
        return new Response(JSON.stringify({ documents: collectionDocuments }), { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    };

    try {
      const loaded = await store.loadSnapshot();
      assert.equal(loaded.revision, "revision-1");
      assert.equal(loaded.snapshot.users.length, 0);
      assert.deepEqual(loaded.snapshot.stored_files, []);

      const snapshot = Object.fromEntries(store.TABLES.map((name) => [name, []]));
      snapshot.users.push({
        id: "user-1",
        username: "staff",
        disabled: 0,
        password_hash: "hash"
      });
      snapshot.app_state.push({
        id: "state-1",
        data: crypto.randomBytes(800_000).toString("base64")
      });
      await store.saveSnapshot(snapshot, loaded.revision, loaded.version, loaded.snapshot, ["users", "app_state"]);
      const reloaded = await store.loadSnapshot();
      assert.deepEqual(reloaded.snapshot.users, snapshot.users);
      assert.deepEqual(reloaded.snapshot.app_state, snapshot.app_state);
      assert.ok([...documents.keys()].filter((name) => name.includes("/documents/app_state/")).length > 1);
      assert.equal(reloaded.version, 1);
      await assert.rejects(
        store.saveSnapshot(snapshot, loaded.revision, loaded.version, loaded.snapshot, ["users"]),
        (error) => error.status === 409 && error.code === "BACKEND_CONFLICT"
      );
    } finally {
      global.fetch = previousFetch;
    }
  });
});

test("Google Drive resumable upload sends bounded chunks and returns the created file ID", async () => {
  await withEnvironment(async () => {
    const previousFetch = global.fetch;
    const calls = [];
    global.fetch = async (input, options = {}) => {
      const url = String(input);
      calls.push({ url, options });
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "access-token", expires_in: 3600 }), { status: 200 });
      }
      if (url.includes("uploadType=resumable")) {
        return new Response("", {
          status: 200,
          headers: { Location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=session-token" }
        });
      }
      if (url.includes("upload_id=session-token")) {
        assert.equal(options.method, "PUT");
        assert.equal(options.headers["Content-Range"], "bytes 0-3/4");
        return new Response(JSON.stringify({ id: "drive-file-id" }), { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    };
    try {
      const session = await drive.startUpload({
        bucket: "stock-opname-workbooks",
        objectPath: "workspace/workbook.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size: 4
      });
      const result = await drive.uploadChunk({
        url: session.url,
        start: 0,
        totalSize: 4,
        contents: Buffer.from([1, 2, 3, 4])
      });
      assert.equal(result.fileId, "drive-file-id");
      assert.equal(calls.filter((call) => call.url.includes("/upload/drive/")).length, 2);
    } finally {
      global.fetch = previousFetch;
    }
  });
});
