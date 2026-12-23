const assert = require("node:assert/strict");
const test = require("node:test");
const { googleApi } = require("../lib/vercel/google-api");

const variables = {
  GOOGLE_OAUTH_CLIENT_ID: "test-client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "test-client-secret",
  GOOGLE_OAUTH_REFRESH_TOKEN: "test-refresh-token",
  GOOGLE_BACKEND_PROJECT_ID: "test-project",
  GOOGLE_BACKEND_DRIVE_FOLDER_ID: "test-folder"
};

test("OAuth refresh failures identify safe provider error codes without exposing credentials", async () => {
  const savedEnvironment = new Map(Object.keys(variables).map((name) => [name, process.env[name]]));
  const previousFetch = global.fetch;
  Object.assign(process.env, variables);
  let providerError = "";
  global.fetch = async (input, options = {}) => {
    assert.equal(String(input), "https://oauth2.googleapis.com/token");
    assert.equal(options.method, "POST");
    return new Response(JSON.stringify({
      error: providerError,
      error_description: "do not expose provider response details"
    }), { status: 400 });
  };

  try {
    for (const [error, expectedCode] of [
      ["invalid_grant", "GOOGLE_AUTH_INVALID_GRANT"],
      ["invalid_client", "GOOGLE_AUTH_INVALID_CLIENT"],
      ["unrecognized_provider_error", "GOOGLE_AUTH_FAILED"]
    ]) {
      providerError = error;
      await assert.rejects(googleApi("/drive/v3/files"), (failure) => {
        assert.equal(failure.status, 502);
        assert.equal(failure.code, expectedCode);
        assert.doesNotMatch(failure.message, /test-client-secret|test-refresh-token|do not expose/);
        return true;
      });
    }
  } finally {
    global.fetch = previousFetch;
    for (const [name, value] of savedEnvironment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
