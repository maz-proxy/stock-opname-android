const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const handler = require("../api/index.js");

function makeRequest(url = "/api/health") {
  const request = Readable.from([]);
  request.method = "GET";
  request.url = url;
  request.headers = { host: "example.vercel.app" };
  return request;
}

function makeResponse() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; }
  };
}

test("all API URLs are served by one Vercel function", () => {
  const apiRoot = path.join(__dirname, "..", "api");
  const functionFiles = [];
  function collectRoutes(directory) {
    fs.readdirSync(directory, { withFileTypes: true }).forEach((entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) collectRoutes(entryPath);
      else functionFiles.push(path.relative(apiRoot, entryPath));
    });
  }
  collectRoutes(apiRoot);
  assert.deepEqual(functionFiles, ["index.js"]);
  assert.equal(typeof handler, "function");
  assert.equal(handler.config?.api?.bodyParser, false);
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8"));
  assert.deepEqual(config.rewrites, [{
    source: "/api/:path*",
    destination: "/api/index?__vercel_api_path=:path*"
  }]);
});

test("Vercel rewrite dispatches nested paths and preserves application query parameters", async () => {
  const previousSetupKey = process.env.GOOGLE_BACKEND_SETUP_KEY;
  delete process.env.GOOGLE_BACKEND_SETUP_KEY;
  try {
    const request = makeRequest("/api/index?__vercel_api_path=setup%2Fbootstrap&path=workspace%2Fmain");
    request.method = "POST";
    const response = makeResponse();
    await handler(request, response);
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).code, "SETUP_NOT_CONFIGURED");
    assert.equal(new URL(request.url, "https://example.vercel.app").pathname, "/api/setup/bootstrap");
    assert.equal(new URL(request.url, "https://example.vercel.app").searchParams.get("path"), "workspace/main");
  } finally {
    if (previousSetupKey === undefined) delete process.env.GOOGLE_BACKEND_SETUP_KEY;
    else process.env.GOOGLE_BACKEND_SETUP_KEY = previousSetupKey;
  }
});

test("Vercel health reports missing Google API configuration explicitly", async () => {
  const names = [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "GOOGLE_OAUTH_REFRESH_TOKEN",
    "GOOGLE_BACKEND_PROJECT_ID",
    "GOOGLE_BACKEND_DRIVE_FOLDER_ID"
  ];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  names.forEach((name) => { delete process.env[name]; });
  try {
    const response = makeResponse();
    await handler(makeRequest(), response);
    assert.equal(response.statusCode, 503);
    const body = JSON.parse(response.body);
    assert.equal(body.code, "BACKEND_NOT_CONFIGURED");
    assert.match(body.message, /GOOGLE_OAUTH_CLIENT_ID/);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("backend bootstrap is disabled without its one-time setup key", async () => {
  const previous = process.env.GOOGLE_BACKEND_SETUP_KEY;
  delete process.env.GOOGLE_BACKEND_SETUP_KEY;
  try {
    const request = makeRequest("/api/setup/bootstrap");
    request.method = "POST";
    const response = makeResponse();
    await handler(request, response);
    assert.equal(response.statusCode, 503);
    assert.equal(JSON.parse(response.body).code, "SETUP_NOT_CONFIGURED");
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_BACKEND_SETUP_KEY;
    else process.env.GOOGLE_BACKEND_SETUP_KEY = previous;
  }
});

test("Vercel health confirms Firestore and Drive are the configured data backends", async () => {
  const variables = {
    GOOGLE_OAUTH_CLIENT_ID: "client-id",
    GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
    GOOGLE_OAUTH_REFRESH_TOKEN: "refresh-token",
    GOOGLE_BACKEND_PROJECT_ID: "project-id",
    GOOGLE_BACKEND_DRIVE_FOLDER_ID: "folder-id"
  };
  const saved = new Map(Object.keys(variables).map((name) => [name, process.env[name]]));
  Object.assign(process.env, variables);
  const previousFetch = global.fetch;
  const documents = new Map();
  const rootName = "projects/project-id/databases/(default)/documents/_meta/state";
  let timestamp = Date.parse("2025-01-01T00:00:00.000Z");
  function nextUpdateTime() {
    timestamp += 1;
    return new Date(timestamp).toISOString();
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
        const precondition = write.currentDocument;
        if (precondition?.exists === false && existing) {
          return new Response(JSON.stringify({ error: { status: "ALREADY_EXISTS" } }), { status: 409 });
        }
        if (precondition?.updateTime && precondition.updateTime !== existing?.updateTime) {
          return new Response(JSON.stringify({ error: { status: "ABORTED" } }), { status: 409 });
        }
      }
      for (const write of body.writes) {
        if (write.update) documents.set(write.update.name, { ...write.update, updateTime: nextUpdateTime() });
        else if (write.delete) documents.delete(write.delete);
      }
      return new Response(JSON.stringify({ commitTime: nextUpdateTime() }), { status: 200 });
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
      const listed = [...documents.values()]
        .filter((document) => document.name.includes(`/documents/${collection}/`));
      return new Response(JSON.stringify({ documents: listed }), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  try {
    const response = makeResponse();
    await handler(makeRequest(), response);
    assert.equal(response.statusCode, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.databaseBackend, "google-firestore");
    assert.equal(body.fileBackend, "google-drive");
    assert.equal(body.chatBackend, "supabase");
    assert.equal(body.authMode, "password");
  } finally {
    global.fetch = previousFetch;
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("first-time setup creates and authenticates the Owner through Firestore", async () => {
  const variables = {
    GOOGLE_OAUTH_CLIENT_ID: "client-id",
    GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
    GOOGLE_OAUTH_REFRESH_TOKEN: "refresh-token",
    GOOGLE_BACKEND_PROJECT_ID: "project-id",
    GOOGLE_BACKEND_DRIVE_FOLDER_ID: "folder-id",
    GOOGLE_BACKEND_SETUP_KEY: "a-secure-one-time-setup-key-with-32-chars"
  };
  const saved = new Map(Object.keys(variables).map((name) => [name, process.env[name]]));
  Object.assign(process.env, variables);
  const previousFetch = global.fetch;
  const documents = new Map();
  const rootName = "projects/project-id/databases/(default)/documents/_meta/state";
  let timestamp = Date.parse("2025-01-01T00:00:00.000Z");
  function nextUpdateTime() {
    timestamp += 1;
    return new Date(timestamp).toISOString();
  }
  global.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      return new Response(JSON.stringify({ access_token: "access-token", expires_in: 3600 }), { status: 200 });
    }
    if (url.includes("/drive/v3/files/folder-id?")) {
      return new Response(JSON.stringify({
        id: "folder-id",
        mimeType: "application/vnd.google-apps.folder",
        trashed: false
      }), { status: 200 });
    }
    if (url.includes("/documents:commit")) {
      const body = JSON.parse(options.body);
      for (const write of body.writes) {
        const existing = documents.get(write.update?.name || write.delete);
        const precondition = write.currentDocument;
        if (precondition?.exists === false && existing) {
          return new Response(JSON.stringify({ error: { status: "ALREADY_EXISTS" } }), { status: 409 });
        }
        if (precondition?.updateTime && precondition.updateTime !== existing?.updateTime) {
          return new Response(JSON.stringify({ error: { status: "ABORTED" } }), { status: 409 });
        }
      }
      for (const write of body.writes) {
        if (write.update) documents.set(write.update.name, { ...write.update, updateTime: nextUpdateTime() });
        else if (write.delete) documents.delete(write.delete);
      }
      return new Response(JSON.stringify({ commitTime: nextUpdateTime() }), { status: 200 });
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
      const listed = [...documents.values()]
        .filter((document) => document.name.includes(`/documents/${collection}/`));
      return new Response(JSON.stringify({ documents: listed }), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };

  async function invoke(url, method, body, headers = {}) {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    request.method = method;
    request.url = url;
    request.socket = { remoteAddress: "127.0.0.1" };
    request.headers = {
      host: "example.vercel.app",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers
    };
    const response = makeResponse();
    await handler(request, response);
    return { status: response.statusCode, data: JSON.parse(response.body) };
  }

  try {
    const setup = await invoke("/api/setup/bootstrap", "POST", {}, {
      "x-backend-setup-key": variables.GOOGLE_BACKEND_SETUP_KEY
    });
    assert.equal(setup.status, 201);
    assert.equal(setup.data.username, "indra");
    assert.ok(setup.data.temporaryPassword);
    const health = await invoke("/api/health", "GET");
    assert.equal(health.status, 200);
    assert.equal(health.data.ownerConfigured, true);
    const login = await invoke("/api/functions/login-with-username", "POST", {
      action: "sign-in",
      username: "indra",
      password: setup.data.temporaryPassword
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.requires_password_change, true);
  } finally {
    global.fetch = previousFetch;
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
