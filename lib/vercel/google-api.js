const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_API_ROOT = "https://www.googleapis.com";

let cachedAccessToken = "";
let cachedAccessTokenExpiresAt = 0;
let refreshInProgress = null;

const OAUTH_FAILURES = {
  invalid_grant: {
    code: "GOOGLE_AUTH_INVALID_GRANT",
    message: "Google menolak Refresh Token (invalid_grant). Pastikan token belum dicabut atau kedaluwarsa dan dibuat menggunakan OAuth Client ID serta Client Secret yang sama."
  },
  invalid_client: {
    code: "GOOGLE_AUTH_INVALID_CLIENT",
    message: "Google menolak OAuth Client (invalid_client). Periksa Client ID dan Client Secret di environment Vercel; keduanya harus berasal dari OAuth Client yang sama."
  },
  unauthorized_client: {
    code: "GOOGLE_AUTH_UNAUTHORIZED_CLIENT",
    message: "OAuth Client tidak diizinkan memakai grant ini (unauthorized_client). Periksa jenis dan konfigurasi OAuth Client."
  },
  invalid_scope: {
    code: "GOOGLE_AUTH_INVALID_SCOPE",
    message: "Google menolak scope OAuth (invalid_scope). Otorisasi ulang dengan scope Firestore datastore dan Google Drive."
  }
};

class GoogleApiError extends Error {
  constructor(status, message, code = "GOOGLE_API_ERROR") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function googleEnvironment() {
  const required = [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "GOOGLE_OAUTH_REFRESH_TOKEN",
    "GOOGLE_BACKEND_PROJECT_ID",
    "GOOGLE_BACKEND_DRIVE_FOLDER_ID"
  ];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length) {
    throw new GoogleApiError(503, `Konfigurasi backend Google belum lengkap: ${missing.join(", ")}.`, "BACKEND_NOT_CONFIGURED");
  }
  return {
    clientId: process.env.GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    refreshToken: process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
    projectId: process.env.GOOGLE_BACKEND_PROJECT_ID,
    driveFolderId: process.env.GOOGLE_BACKEND_DRIVE_FOLDER_ID
  };
}

async function getAccessToken() {
  const now = Date.now();
  if (cachedAccessToken && cachedAccessTokenExpiresAt > now + 60_000) return cachedAccessToken;
  if (refreshInProgress) return refreshInProgress;

  refreshInProgress = (async () => {
    const config = googleEnvironment();
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token"
    });
    let response;
    try {
      response = await fetch(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      throw new GoogleApiError(502, `Google OAuth tidak dapat dihubungi: ${String(error.message || "koneksi gagal").slice(0, 160)}`);
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new GoogleApiError(502, "Google OAuth mengembalikan respons yang tidak valid.");
    }
    if (!response.ok || typeof result.access_token !== "string" || !Number.isFinite(Number(result.expires_in))) {
      const providerError = typeof result.error === "string" ? result.error : "";
      const knownFailure = OAUTH_FAILURES[providerError];
      const safeErrorCode = /^[a-z_]+$/.test(providerError) ? providerError : "";
      const failure = knownFailure || {
        code: "GOOGLE_AUTH_FAILED",
        message: `Google OAuth gagal memperbarui akses${safeErrorCode ? ` (${safeErrorCode})` : ""}. Periksa kredensial OAuth di environment Vercel.`
      };
      throw new GoogleApiError(502, failure.message, failure.code);
    }
    cachedAccessToken = result.access_token;
    cachedAccessTokenExpiresAt = now + Number(result.expires_in) * 1000;
    return cachedAccessToken;
  })().finally(() => {
    refreshInProgress = null;
  });

  return refreshInProgress;
}

async function googleApi(path, options = {}) {
  const token = await getAccessToken();
  const url = path.startsWith("https://") ? path : `${GOOGLE_API_ROOT}${path}`;
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      },
      signal: options.signal || AbortSignal.timeout(30_000)
    });
  } catch (error) {
    throw new GoogleApiError(502, `Google API tidak dapat dihubungi: ${String(error.message || "koneksi gagal").slice(0, 160)}`);
  }
  return response;
}

async function googleJson(path, options = {}) {
  const response = await googleApi(path, options);
  let result = null;
  const text = await response.text();
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      throw new GoogleApiError(502, "Google API mengembalikan respons JSON yang tidak valid.");
    }
  }
  if (!response.ok) {
    const revisionConflict = response.status === 409 || response.status === 412
      || ["ABORTED", "ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(result?.error?.status)
      || (response.status === 400 && result?.error?.errors?.some((item) => item.reason === "failedPrecondition"));
    const status = revisionConflict ? 409 : 502;
    const code = revisionConflict ? "BACKEND_CONFLICT" : "GOOGLE_API_ERROR";
    const message = revisionConflict
      ? "Data berubah bersamaan dengan permintaan lain. Muat ulang data lalu coba lagi."
      : `Google API menolak permintaan (HTTP ${response.status}).`;
    const error = new GoogleApiError(status, message, code);
    error.upstreamStatus = response.status;
    throw error;
  }
  return { data: result, headers: response.headers };
}

module.exports = {
  GoogleApiError,
  googleApi,
  googleEnvironment,
  googleJson
};
