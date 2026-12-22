const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body exceeds the 2 MB chunk limit."), { status: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function jsonResponse(response, status, body) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(body));
}

async function handler(request, response) {
  if (!ALLOWED_METHODS.has(request.method)) {
    jsonResponse(response, 405, { message: "HTTP method is not supported.", code: "METHOD_NOT_ALLOWED" });
    return;
  }

  const scriptUrl = process.env.APPS_SCRIPT_WEB_APP_URL;
  if (!scriptUrl) {
    jsonResponse(response, 503, { message: "Apps Script backend is not configured.", code: "BACKEND_NOT_CONFIGURED" });
    return;
  }

  let endpoint;
  try {
    endpoint = new URL(scriptUrl);
  } catch {
    jsonResponse(response, 500, { message: "Apps Script deployment URL is invalid.", code: "BACKEND_CONFIGURATION_ERROR" });
    return;
  }
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "script.google.com"
    || !endpoint.pathname.match(/^\/macros\/s\/[^/]+\/exec\/?$/)) {
    jsonResponse(response, 500, { message: "Apps Script deployment URL must be a Google Web App /exec URL.", code: "BACKEND_CONFIGURATION_ERROR" });
    return;
  }

  let body = {};
  try {
    const raw = await readRequestBody(request);
    if (raw.length) {
      const contentType = String(request.headers["content-type"] || "").toLowerCase();
      if (contentType.includes("application/json") || contentType.startsWith("text/")) {
        try {
          body = JSON.parse(raw.toString("utf8"));
        } catch {
          body = raw.toString("utf8");
        }
      } else {
        body = { base64: raw.toString("base64") };
      }
    }
  } catch (error) {
    jsonResponse(response, error.status || 400, {
      message: error.status === 413 ? error.message : "Request body could not be read.",
      code: error.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_REQUEST"
    });
    return;
  }

  const envelope = {
    method: request.method,
    path: request.url,
    headers: {
      authorization: String(request.headers.authorization || ""),
      contentType: String(request.headers["content-type"] || ""),
      xStorageUpsert: String(request.headers["x-storage-upsert"] || "")
    },
    body
  };

  try {
    const upstream = await fetch(endpoint.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
      redirect: "follow"
    });
    if (!upstream.ok) {
      jsonResponse(response, 502, { message: `Apps Script transport returned HTTP ${upstream.status}.`, code: "BACKEND_TRANSPORT_ERROR" });
      return;
    }

    let result;
    try {
      result = await upstream.json();
    } catch {
      jsonResponse(response, 502, { message: "Apps Script returned an invalid response.", code: "BACKEND_RESPONSE_INVALID" });
      return;
    }
    const status = Number(result?.status);
    if (!Number.isInteger(status) || status < 100 || status > 599 || !Object.prototype.hasOwnProperty.call(result, "body")) {
      jsonResponse(response, 502, { message: "Apps Script response is missing a valid status or body.", code: "BACKEND_RESPONSE_INVALID" });
      return;
    }

    response.statusCode = status;
    response.setHeader("Cache-Control", "no-store");
    const headers = result.headers || {};
    if (typeof headers.contentType === "string") response.setHeader("Content-Type", headers.contentType);
    if (typeof headers.contentDisposition === "string") response.setHeader("Content-Disposition", headers.contentDisposition);
    if (typeof headers.acceptRanges === "string") response.setHeader("Accept-Ranges", headers.acceptRanges);
    if (typeof headers.contentRange === "string") response.setHeader("Content-Range", headers.contentRange);

    if (result.body && typeof result.body.base64 === "string") {
      const binary = Buffer.from(result.body.base64, "base64");
      if (binary.length > MAX_BODY_BYTES) {
        jsonResponse(response, 502, { message: "Apps Script returned an oversized file chunk.", code: "BACKEND_RESPONSE_TOO_LARGE" });
        return;
      }
      response.end(binary);
      return;
    }
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(result.body));
  } catch (error) {
    console.error("Apps Script proxy request failed:", error);
    jsonResponse(response, 502, { message: "Apps Script backend could not be reached.", code: "BACKEND_UNAVAILABLE" });
  }
}

module.exports = handler;
module.exports.config = { api: { bodyParser: false } };
