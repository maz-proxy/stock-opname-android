const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const proxy = require("../api/[...path].js");

function makeRequest({ method = "POST", url = "/api/table", headers = {}, body = "" } = {}) {
  const request = Readable.from(body ? [Buffer.from(body)] : []);
  request.method = method;
  request.url = url;
  request.headers = headers;
  return request;
}

function makeResponse() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; },
  };
}

test("nested Vercel API routes re-export the proxy handler", () => {
  const apiRoot = path.join(__dirname, "..", "api");
  const routeFiles = [];
  function collectRoutes(directory) {
    fs.readdirSync(directory, { withFileTypes: true }).forEach((entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) collectRoutes(entryPath);
      else if (entry.name !== "[...path].js") routeFiles.push(entryPath);
    });
  }
  collectRoutes(apiRoot);
  assert.ok(routeFiles.length > 0);
  routeFiles.forEach((routeFile) => {
    const handler = require(routeFile);
    assert.equal(typeof handler, "function", routeFile);
    assert.equal(handler.config?.api?.bodyParser, false, routeFile);
  });
});

test("Apps Script proxy forwards API path, auth header, and JSON body", async () => {
  const previousUrl = process.env.APPS_SCRIPT_WEB_APP_URL;
  const previousFetch = global.fetch;
  process.env.APPS_SCRIPT_WEB_APP_URL = "https://script.google.com/macros/s/test-deployment/exec";
  let envelope;
  global.fetch = async (_url, options) => {
    envelope = JSON.parse(options.body);
    return new Response(JSON.stringify({ status: 201, body: { created: true } }), { status: 200 });
  };

  try {
    const response = makeResponse();
    await proxy(makeRequest({
      url: "/api/functions/admin-users?source=ui",
      headers: { authorization: "Bearer session-token", "content-type": "application/json" },
      body: JSON.stringify({ action: "create" }),
    }), response);
    assert.equal(envelope.method, "POST");
    assert.equal(envelope.path, "/api/functions/admin-users?source=ui");
    assert.equal(envelope.headers.authorization, "Bearer session-token");
    assert.deepEqual(envelope.body, { action: "create" });
    assert.equal(response.statusCode, 201);
    assert.deepEqual(JSON.parse(response.body), { created: true });
  } finally {
    global.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.APPS_SCRIPT_WEB_APP_URL;
    else process.env.APPS_SCRIPT_WEB_APP_URL = previousUrl;
  }
});

test("Apps Script proxy base64-encodes binary upload chunks", async () => {
  const previousUrl = process.env.APPS_SCRIPT_WEB_APP_URL;
  const previousFetch = global.fetch;
  process.env.APPS_SCRIPT_WEB_APP_URL = "https://script.google.com/macros/s/test-deployment/exec";
  let envelope;
  global.fetch = async (_url, options) => {
    envelope = JSON.parse(options.body);
    return new Response(JSON.stringify({ status: 200, body: { data: { path: "part" } } }), { status: 200 });
  };

  try {
    const bytes = Buffer.from([0, 1, 2, 255]);
    const response = makeResponse();
    await proxy(makeRequest({
      url: "/api/storage/upload?bucket=workbooks&chunk=0",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
    }), response);
    assert.equal(envelope.body.base64, bytes.toString("base64"));
    assert.equal(response.statusCode, 200);
  } finally {
    global.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.APPS_SCRIPT_WEB_APP_URL;
    else process.env.APPS_SCRIPT_WEB_APP_URL = previousUrl;
  }
});

test("Apps Script proxy rejects payloads larger than the chunk limit", async () => {
  const previousUrl = process.env.APPS_SCRIPT_WEB_APP_URL;
  process.env.APPS_SCRIPT_WEB_APP_URL = "https://script.google.com/macros/s/test-deployment/exec";
  const response = makeResponse();
  await proxy(makeRequest({ body: Buffer.alloc(2 * 1024 * 1024 + 1) }), response);
  assert.equal(response.statusCode, 413);
  assert.equal(JSON.parse(response.body).code, "PAYLOAD_TOO_LARGE");
  if (previousUrl === undefined) delete process.env.APPS_SCRIPT_WEB_APP_URL;
  else process.env.APPS_SCRIPT_WEB_APP_URL = previousUrl;
});

test("Apps Script proxy returns an actionable configuration error without a deployment URL", async () => {
  const previousUrl = process.env.APPS_SCRIPT_WEB_APP_URL;
  delete process.env.APPS_SCRIPT_WEB_APP_URL;
  const response = makeResponse();
  await proxy(makeRequest(), response);
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).code, "BACKEND_NOT_CONFIGURED");
  if (previousUrl !== undefined) process.env.APPS_SCRIPT_WEB_APP_URL = previousUrl;
});
