(() => {
  const AUTH_STORAGE_KEY = "stock-opname-auth-session";
  const SERVER_URL_KEY = "stock-opname-server-url";
  const MAX_PROXY_CHUNK_BYTES = 1024 * 1024;
  const PRESENCE_HEARTBEAT_INTERVAL_MS = 15_000;
  const isAppsScript = typeof google !== "undefined" && Boolean(google.script?.run);
  const authListeners = new Set();
  let backendInfo = null;
  let backendInfoPromise = null;

  function getServerUrl() {
    if (isAppsScript) return location.origin;
    try {
      const configured = localStorage.getItem(SERVER_URL_KEY);
      return configured ? new URL(configured).origin : location.origin;
    } catch (error) {
      console.error("Alamat server lokal tersimpan tidak valid:", error);
      return location.origin;
    }
  }

  function apiUrl(path) {
    if (isAppsScript) return path;
    return `${getServerUrl()}${path}`;
  }

  function setServerUrl(value) {
    if (isAppsScript) throw new Error("Alamat server tidak dapat diubah pada deployment Apps Script.");
    const url = new URL(String(value || "").trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.search || url.hash || url.pathname !== "/") {
      throw new Error("Masukkan alamat server tanpa path, query, atau kredensial.");
    }
    localStorage.setItem(SERVER_URL_KEY, url.origin);
    backendInfo = null;
    return url.origin;
  }

  async function getBackendInfo() {
    if (backendInfo) return backendInfo;
    if (!backendInfoPromise) {
      backendInfoPromise = requestApi("GET", "/api/health", { cache: "no-store" }).then(async (response) => {
        const text = await response.text();
        let data = {};
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            throw new Error("Respons pemeriksaan backend tidak valid.");
          }
        }
        if (!response.ok) throw new Error(data.message || `Backend mengembalikan HTTP ${response.status}.`);
        backendInfo = data;
        if (typeof CustomEvent === "function" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(new CustomEvent("stockopname-backend-info", { detail: backendInfo }));
        }
        return backendInfo;
      }).finally(() => {
        backendInfoPromise = null;
      });
    }
    return backendInfoPromise;
  }

  function readSession(storage) {
    try {
      const raw = storage.getItem(AUTH_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      console.error("Sesi lokal tidak dapat dibaca:", error);
      return null;
    }
  }

  function saveSession(storage, session) {
    try {
      if (session) storage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
      else storage.removeItem(AUTH_STORAGE_KEY);
    } catch (error) {
      console.error("Sesi lokal tidak dapat disimpan:", error);
      throw error;
    }
  }

  async function fetchJson(path, options = {}, token = "") {
    if (path !== "/api/health") await getBackendInfo();
    const headers = new Headers(options.headers || {});
    if (options.body && !(options.body instanceof Blob) && typeof options.body !== "string") {
      headers.set("Content-Type", "application/json");
      options.body = JSON.stringify(options.body);
    }
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const response = await requestApi(options.method || "GET", path, { ...options, headers, cache: "no-store" });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
    }
    if (!response.ok) {
      const error = new Error(data?.message || `Local server returned HTTP ${response.status}`);
      error.status = response.status;
      error.code = data?.code || "LOCAL_API_ERROR";
      error.responseData = data;
      throw error;
    }
    return data;
  }

  async function getGoogleSession(storage) {
    try {
      const result = await fetchJson("/api/auth/google-session", {
        method: "POST",
        body: {}
      });
      const data = await decodeInitialState(result.data);
      saveSession(storage, data.session);
      return { data, error: null };
    } catch (error) {
      return { data: { session: null }, error: resultError(error) };
    }
  }

  async function getAuthMode() {
    if (!isAppsScript) return "password";
    const info = await getBackendInfo();
    return info.authMode === "password" ? "password" : "google";
  }

  function blobToBase64(blob) {
    return blob.arrayBuffer().then((buffer) => {
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)));
      }
      return btoa(binary);
    });
  }

  async function gzipBase64(text) {
    if (typeof CompressionStream !== "function" || typeof Response !== "function") {
      throw new Error("Peramban ini belum mendukung sinkronisasi data terkompresi. Perbarui Chrome lalu coba lagi.");
    }
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)));
    }
    return btoa(binary);
  }

  async function ungzipBase64(encoded) {
    if (typeof DecompressionStream !== "function" || typeof Response !== "function") {
      throw new Error("Peramban ini belum mendukung pembacaan data terkompresi. Perbarui Chrome lalu coba lagi.");
    }
    const binary = atob(encoded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }

  async function decodeInitialState(data) {
    if (!data || !Object.prototype.hasOwnProperty.call(data, "initial_state")) return data;
    const snapshot = data.initial_state;
    if (snapshot?.encoding !== "gzip-base64-json" || typeof snapshot.payload !== "string") {
      throw new Error("Data workspace awal dari Apps Script tidak valid.");
    }
    let decoded;
    try {
      decoded = JSON.parse(await ungzipBase64(snapshot.payload));
    } catch (error) {
      throw new Error(`Data workspace awal terkompresi tidak dapat dibaca: ${error.message}`);
    }
    if (!decoded || typeof decoded !== "object" || !Object.prototype.hasOwnProperty.call(decoded, "data")) {
      throw new Error("Data workspace awal dari Apps Script tidak memiliki format yang valid.");
    }
    return { ...data, initial_state: decoded.data };
  }

  function appsScriptResponse(result) {
    const status = Number(result?.status) || 500;
    const body = result?.body;
    let binary = null;
    if (typeof body?.base64 === "string") {
      const decoded = atob(body.base64);
      binary = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    }
    const text = binary
      ? () => Promise.resolve(new TextDecoder().decode(binary))
      : () => Promise.resolve(JSON.stringify(body));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ "Content-Type": binary ? "application/octet-stream" : "application/json" }),
      text,
      json: () => binary ? Promise.reject(new Error("Respons API berisi data biner.")) : Promise.resolve(body),
      arrayBuffer: () => Promise.resolve(binary ? binary.slice().buffer : new TextEncoder().encode(JSON.stringify(body)).buffer),
      blob: () => Promise.resolve(new Blob([binary || JSON.stringify(body)]))
    };
  }

  async function requestApi(method, path, options = {}) {
    if (!isAppsScript) return fetch(apiUrl(path), { ...options, method, cache: "no-store" });

    const headers = new Headers(options.headers || {});
    let body = options.body;
    if (body instanceof Blob) {
      body = { base64: await blobToBase64(body), contentType: headers.get("Content-Type") || body.type || "application/octet-stream" };
    } else if (typeof body === "string" && body) {
      try {
        body = JSON.parse(body);
      } catch {
        body = { value: body };
      }
    }
    if (body && typeof body === "object") body = JSON.parse(JSON.stringify(body));
    const serializedHeaders = {};
    headers.forEach((value, key) => { serializedHeaders[key] = value; });
    return new Promise((resolve, reject) => {
      google.script.run
        .withSuccessHandler((result) => resolve(appsScriptResponse(result)))
        .withFailureHandler((error) => reject(new Error(error?.message || "Apps Script API call failed.")))
        .clientApiCall({ method, path, headers: serializedHeaders, body: body === undefined ? {} : body });
    });
  }

  function resultError(error) {
    return error ? { message: error.message, code: error.code, status: error.status } : null;
  }

  class LocalQuery {
    constructor(client, table) {
      this.client = client;
      this.table = table;
      this.action = "select";
      this.values = null;
      this.columns = "*";
      this.withCount = false;
      this.singleResult = false;
      this.filters = [];
      this.orders = [];
      this.start = 0;
      this.end = 49;
      this.signal = null;
      this.promise = null;
    }

    select(columns = "*", options = {}) {
      this.columns = columns;
      this.withCount = options.count === "exact";
      return this;
    }

    insert(values) {
      this.action = "insert";
      this.values = values;
      return this;
    }

    update(values) {
      this.action = "update";
      this.values = values;
      return this;
    }

    eq(field, value) { return this.addFilter(field, "eq", value); }
    neq(field, value) { return this.addFilter(field, "neq", value); }
    ilike(field, value) { return this.addFilter(field, "ilike", value); }
    gte(field, value) { return this.addFilter(field, "gte", value); }
    lt(field, value) { return this.addFilter(field, "lt", value); }

    addFilter(field, op, value) {
      this.filters.push({ field, op, value });
      return this;
    }

    order(field, options = {}) {
      this.orders.push({ field, ascending: options.ascending !== false });
      return this;
    }

    range(start, end) {
      this.start = start;
      this.end = end;
      return this;
    }

    abortSignal(signal) {
      this.signal = signal;
      return this;
    }

    single() {
      this.singleResult = true;
      return this.execute();
    }

    maybeSingle() {
      this.singleResult = true;
      return this.execute();
    }

    then(resolve, reject) {
      return this.execute().then(resolve, reject);
    }

    execute() {
      if (this.promise) return this.promise;
      this.promise = this.run();
      return this.promise;
    }

    async run() {
      const current = this.client.currentSession();
      if (!current?.access_token) {
        return { data: null, error: { message: "Sesi login tidak berlaku.", status: 401, code: "AUTH_REQUIRED" }, count: null };
      }
      try {
        let result;
        const info = await getBackendInfo();
        if (this.table === "stock_opname_state"
          && (isAppsScript || info.stateTransport === "gzip-base64-json")) {
          const compressedState = await fetchJson("/api/state", {
            method: "POST",
            body: {
              action: this.action,
              filters: this.filters,
              valuesGzipBase64: this.action === "select" ? "" : await gzipBase64(JSON.stringify(this.values || {}))
            },
            signal: this.signal
          }, current.access_token);
          if (compressedState?.encoding !== "gzip-base64-json" || typeof compressedState.payload !== "string") {
            throw new Error("Respons sinkronisasi data terkompresi dari backend tidak valid.");
          }
          try {
            result = JSON.parse(await ungzipBase64(compressedState.payload));
          } catch (error) {
            throw new Error(`Respons data terkompresi tidak dapat dibaca: ${error.message}`);
          }
        } else {
          result = await fetchJson("/api/table", {
            method: "POST",
            body: {
              table: this.table,
              action: this.action,
              values: this.values,
              columns: this.columns,
              withCount: this.withCount,
              single: this.singleResult,
              filters: this.filters,
              orders: this.orders,
              start: this.start,
              end: this.end
            },
            signal: this.signal
          }, current.access_token);
        }
        let data = result.data;
        if (this.singleResult && Array.isArray(data)) data = data[0] || null;
        return { data, error: null, count: this.withCount ? result.count : null };
      } catch (error) {
        return { data: null, error: resultError(error), count: null };
      }
    }
  }

  class LocalStorageBucket {
    constructor(client, bucket) {
      this.client = client;
      this.bucket = bucket;
    }

    async upload(objectPath, file, options = {}) {
      try {
        const session = this.client.currentSession();
        if (!session?.access_token) throw new Error("Sesi login tidak berlaku.");
        const contentType = options.contentType || file.type || "application/octet-stream";
        const info = await getBackendInfo();
        if (info.chunkedFiles) {
          if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error("File kosong atau ukurannya tidak valid.");
          const totalChunks = Math.ceil(file.size / MAX_PROXY_CHUNK_BYTES);
          const encodedPath = `?bucket=${encodeURIComponent(this.bucket)}&path=${encodeURIComponent(objectPath)}`;
          const initialized = await fetchJson(`/api/storage/upload/init${encodedPath}`, {
            method: "POST",
            body: {
              totalChunks,
              chunkSize: MAX_PROXY_CHUNK_BYTES,
              size: file.size,
              contentType,
              upsert: Boolean(options.upsert)
            }
          }, session.access_token);
          const uploadId = initialized?.data?.uploadId;
          if (typeof uploadId !== "string" || !uploadId) throw new Error("Backend tidak mengembalikan ID upload yang valid.");
          for (let index = 0; index < totalChunks; index++) {
            const start = index * MAX_PROXY_CHUNK_BYTES;
            const chunk = file.slice(start, Math.min(file.size, start + MAX_PROXY_CHUNK_BYTES));
            await fetchJson(`/api/storage/upload/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${index}`, {
              method: "POST",
              body: chunk,
              headers: { "Content-Type": "application/octet-stream" }
            }, session.access_token);
            options.onUploadProgress?.(Math.min(file.size, start + chunk.size) / file.size);
          }
          const completed = await fetchJson(`/api/storage/upload/complete?uploadId=${encodeURIComponent(uploadId)}`, {
            method: "POST",
            body: {}
          }, session.access_token);
          return completed;
        }
        const result = await fetchJson(`/api/storage/upload?bucket=${encodeURIComponent(this.bucket)}&path=${encodeURIComponent(objectPath)}`, {
          method: "POST",
          body: file,
          headers: {
            "Content-Type": contentType,
            "X-Storage-Upsert": options.upsert ? "true" : "false"
          }
        }, session.access_token);
        return result;
      } catch (error) {
        return { data: null, error: resultError(error) };
      }
    }

    async remove(paths) {
      try {
        const session = this.client.currentSession();
        const result = await fetchJson(`/api/storage/remove?bucket=${encodeURIComponent(this.bucket)}`, {
          method: "POST",
          body: { paths }
        }, session?.access_token || "");
        return { data: result.data, error: null };
      } catch (error) {
        return { data: null, error: resultError(error) };
      }
    }

    async createSignedUrl(objectPath, expiresIn = 60, options = {}) {
      try {
        const session = this.client.currentSession();
        const info = await getBackendInfo();
        if (info.chunkedFiles) {
          const downloaded = await this.download(objectPath);
          if (downloaded.error) throw new Error(downloaded.error.message);
          const signedUrl = URL.createObjectURL(downloaded.data);
          const previousUrl = this.client.downloadObjectUrls.get(`${this.bucket}/${objectPath}`);
          if (previousUrl) URL.revokeObjectURL(previousUrl);
          this.client.downloadObjectUrls.set(`${this.bucket}/${objectPath}`, signedUrl);
          return { data: { signedUrl }, error: null };
        }
        const result = await fetchJson("/api/storage/signed-url", {
          method: "POST",
          body: { bucket: this.bucket, path: objectPath, expiresIn, download: options.download || "" }
        }, session?.access_token || "");
        if (result.data?.signedUrl?.startsWith("/")) result.data.signedUrl = apiUrl(result.data.signedUrl);
        return result;
      } catch (error) {
        return { data: null, error: resultError(error) };
      }
    }

    async download(objectPath, options = {}) {
      try {
        const session = this.client.currentSession();
        const info = await getBackendInfo();
        if (info.chunkedFiles) {
          const query = `bucket=${encodeURIComponent(this.bucket)}&path=${encodeURIComponent(objectPath)}`;
          return {
            data: await fetchChunkedStorageBlob(
              `/api/storage/download-authenticated?${query}`,
              session?.access_token || "",
              options.onDownloadProgress
            ),
            error: null
          };
        }
        const response = await requestApi("GET", `/api/storage/download-authenticated?bucket=${encodeURIComponent(this.bucket)}&path=${encodeURIComponent(objectPath)}`, {
          headers: { Authorization: `Bearer ${session?.access_token || ""}` },
          cache: "no-store"
        });
        if (!response.ok) {
          const errorBody = await response.json().catch(() => ({}));
          throw Object.assign(new Error(errorBody.message || `Local server returned HTTP ${response.status}`), {
            status: response.status,
            code: errorBody.code || "LOCAL_API_ERROR"
          });
        }
        const blob = await response.blob();
        options.onDownloadProgress?.(1);
        return { data: blob, error: null };
      } catch (error) {
        return { data: null, error: resultError(error) };
      }
    }

    async downloadToBrowser(objectPath, downloadName = "") {
      const { data, error } = await this.download(objectPath);
      if (error) throw new Error(error.message || "File tidak dapat diunduh.");
      const url = URL.createObjectURL(data);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = downloadName || objectPath.split("/").pop() || "download";
      anchor.hidden = true;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }

  async function fetchChunkedStorageBlob(basePath, token = "", onProgress) {
    const metaUrl = new URL(`${getServerUrl()}${basePath}`, location.href);
    metaUrl.searchParams.set("meta", "1");
    const metaResponse = await requestApi("GET", `${metaUrl.pathname}${metaUrl.search}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store"
    });
    const metaText = await metaResponse.text();
    let meta;
    try {
      meta = metaText ? JSON.parse(metaText) : {};
    } catch {
      throw new Error("Metadata file dari backend tidak valid.");
    }
    if (!metaResponse.ok) throw new Error(meta.message || `Backend mengembalikan HTTP ${metaResponse.status}.`);
    const metadata = meta.data || meta;
    const size = Number(metadata.size);
    const chunkSize = Number(metadata.chunkSize);
    if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(chunkSize)
      || chunkSize < 1 || chunkSize > MAX_PROXY_CHUNK_BYTES) {
      throw new Error("Ukuran file atau ukuran bagian unduhan dari backend tidak valid.");
    }
    if (size === 0) onProgress?.(1);
    const chunks = [];
    for (let offset = 0; offset < size; offset += chunkSize) {
      const chunkUrl = new URL(`${getServerUrl()}${basePath}`, location.href);
      chunkUrl.searchParams.set("offset", String(offset));
      const response = await requestApi("GET", `${chunkUrl.pathname}${chunkUrl.search}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store"
      });
      if (!response.ok) {
        const text = await response.text();
        let message = `Backend mengembalikan HTTP ${response.status}.`;
        try {
          message = JSON.parse(text).message || message;
        } catch {
          if (text) message = text;
        }
        throw new Error(message);
      }
      const chunk = await response.arrayBuffer();
      const expectedSize = Math.min(chunkSize, size - offset);
      if (chunk.byteLength !== expectedSize) throw new Error("Bagian file yang diunduh tidak lengkap.");
      chunks.push(chunk);
      onProgress?.(Math.min(1, (offset + chunk.byteLength) / size));
    }
    return new Blob(chunks, { type: metadata.contentType || "application/octet-stream" });
  }

  async function downloadPublicFile(bucket, objectPath, downloadName = "") {
    const info = await getBackendInfo();
    const query = `bucket=${encodeURIComponent(bucket)}&path=${encodeURIComponent(objectPath)}`;
    if (!info.chunkedFiles) {
      window.location.assign(apiUrl(`/api/storage/public?${query}&download=${encodeURIComponent(downloadName)}`));
      return;
    }
    const blob = await fetchChunkedStorageBlob(`/api/storage/public?${query}`);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = downloadName || objectPath.split("/").pop() || "download";
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  class LocalChannel {
    constructor(client, name, config = {}) {
      this.client = client;
      this.name = name;
      this.config = config;
      this.handlers = [];
      this.source = null;
      this.pollTimer = null;
      this.pollVersion = 0;
      this.pollInProgress = false;
      this.presence = {};
      this.presenceTimer = null;
      this.presencePayload = null;
      this.presenceInProgress = false;
      this.subscribed = false;
      this.reconnectTimer = null;
      this.reconnectAttempts = 0;
      this.statusCallback = null;
      this.closed = false;
    }

    on(type, filter, callback) {
      this.handlers.push({ type, filter: filter || {}, callback });
      return this;
    }

    presenceState() {
      return this.presence;
    }

    async track(payload) {
      if (this.closed) return "error";
      this.presencePayload = { username: payload.username, name: payload.name };
      if (this.name === "online-users:stock-opname-team" && !this.presenceTimer) {
        this.presenceTimer = setInterval(() => {
          return this.refreshPresence();
        }, PRESENCE_HEARTBEAT_INTERVAL_MS);
      }
      return this.refreshPresence();
    }

    async refreshPresence() {
      if (this.closed || !this.presencePayload || this.presenceInProgress) return "ok";
      this.presenceInProgress = true;
      const session = this.client.currentSession();
      try {
        await fetchJson("/api/realtime/presence", {
          method: "POST",
          body: this.presencePayload
        }, session?.access_token || "");
        return "ok";
      } catch (error) {
        try {
          if (this.client.invalidateSession(session?.access_token, error)) return "error";
        } catch (sessionError) {
          console.error("Sesi lokal yang dicabut tidak dapat dihapus:", sessionError);
        }
        console.error("Presence lokal gagal diperbarui:", error);
        return "error";
      } finally {
        this.presenceInProgress = false;
      }
    }

    async subscribe(callback) {
      this.closed = false;
      this.statusCallback = callback;
      try {
        await this.connect();
      } catch (error) {
        callback?.("CHANNEL_ERROR", error);
        this.scheduleReconnect();
      }
      return this;
    }

    async connect() {
      if (this.closed) return;
      const session = this.client.currentSession();
      const ticketData = await fetchJson("/api/realtime/ticket", {
        method: "POST",
        body: { channel: this.name }
      }, session?.access_token || "");
      if (this.closed) return;
      if (ticketData.mode === "poll") {
        this.pollVersion = Number(ticketData.version || 0);
        this.subscribed = true;
        this.reconnectAttempts = 0;
        this.statusCallback?.("SUBSCRIBED");
        await this.poll();
        return;
      }
      const source = new EventSource(apiUrl(`/api/realtime/events?ticket=${encodeURIComponent(ticketData.ticket)}`));
      this.source = source;
      source.addEventListener("ready", () => {
        if (this.closed || this.source !== source) return;
        this.subscribed = true;
        this.reconnectAttempts = 0;
        this.statusCallback?.("SUBSCRIBED");
      });
      source.addEventListener("postgres_changes", (message) => {
        if (this.closed || this.source !== source) return;
        this.dispatchEvent("postgres_changes", JSON.parse(message.data));
      });
      source.addEventListener("presence", (message) => {
        if (this.closed || this.source !== source) return;
        this.dispatchEvent("presence", JSON.parse(message.data));
      });
      source.onerror = () => {
        if (this.closed || this.source !== source) return;
        source.close();
        this.source = null;
        this.subscribed = false;
        this.statusCallback?.("CHANNEL_ERROR", new Error("Koneksi realtime lokal gagal."));
        this.scheduleReconnect();
      };
    }

    dispatchEvent(type, payload) {
      if (type === "postgres_changes") {
        for (const handler of this.handlers) {
          if (handler.type !== type) continue;
          const filter = handler.filter || {};
          if (filter.table && payload.new?.table && payload.new.table !== filter.table) continue;
          if (filter.filter && payload.new?.id !== filter.filter.split("eq.")[1]) continue;
          handler.callback(payload);
        }
        return;
      }
      if (type === "presence") {
        const users = Array.isArray(payload.users) ? payload.users : [];
        this.presence = Object.fromEntries(users.map((user) => [user.userId || user.username, [user]]));
        for (const handler of this.handlers) {
          if (handler.type === type && (!handler.filter?.event || handler.filter.event === payload.event)) {
            handler.callback();
          }
        }
      }
    }

    async poll() {
      if (this.closed || this.pollInProgress) return;
      this.pollInProgress = true;
      try {
        const session = this.client.currentSession();
        const result = await fetchJson(`/api/realtime/poll?channel=${encodeURIComponent(this.name)}&version=${encodeURIComponent(this.pollVersion)}`, {}, session?.access_token || "");
        for (const event of Array.isArray(result.events) ? result.events : []) {
          if (event && typeof event.type === "string") this.dispatchEvent(event.type, event.payload || {});
          else if (this.name === "online-users:stock-opname-team" && event?.event === "sync") {
            this.dispatchEvent("presence", event);
          }
        }
        if (Number.isSafeInteger(Number(result.version))) this.pollVersion = Number(result.version);
      } catch (error) {
        this.subscribed = false;
        this.statusCallback?.("CHANNEL_ERROR", error);
        this.scheduleReconnect();
        return;
      } finally {
        this.pollInProgress = false;
      }
      if (!this.closed) this.pollTimer = setTimeout(() => {
        this.pollTimer = null;
        void this.poll();
      }, 2500);
    }

    scheduleReconnect() {
      if (this.closed || this.reconnectTimer) return;
      const delay = Math.min(10_000, 1000 * (2 ** Math.min(this.reconnectAttempts, 4)));
      this.reconnectAttempts += 1;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect().catch((error) => {
          this.statusCallback?.("CHANNEL_ERROR", error);
          this.scheduleReconnect();
        });
      }, delay);
    }

    async unsubscribe() {
      this.closed = true;
      this.statusCallback = null;
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.pollTimer);
      clearInterval(this.presenceTimer);
      this.reconnectTimer = null;
      this.pollTimer = null;
      this.presenceTimer = null;
      this.presencePayload = null;
      this.source?.close();
      this.source = null;
      this.subscribed = false;
      if (this.name === "online-users:stock-opname-team") {
        const session = this.client.currentSession();
        try {
          await fetchJson("/api/realtime/presence", {
            method: "DELETE",
            body: {}
          }, session?.access_token || "");
        } catch (error) {
          console.warn("Presence lokal gagal ditutup:", error);
        }
      }
      return "ok";
    }
  }

  class LocalBackendClient {
    constructor(options = {}) {
      this.authStorage = options.auth?.storage || window.localStorage;
      this.downloadObjectUrls = new Map();
      this.listeners = authListeners;
      this.auth = {
        getSession: async () => {
          const current = readSession(this.authStorage);
          if (!current?.access_token) {
            if (!isAppsScript) return { data: { session: null }, error: null };
            try {
              const authMode = await getAuthMode();
              return authMode === "google"
                ? getGoogleSession(this.authStorage)
                : { data: { session: null }, error: null };
            } catch (error) {
              return { data: { session: null }, error: resultError(error) };
            }
          }
          try {
            const result = await fetchJson("/api/auth/session", {
              method: "POST",
              body: { access_token: current.access_token }
            });
            const data = await decodeInitialState(result.data);
            saveSession(this.authStorage, data.session);
            return { data, error: null };
          } catch (error) {
            saveSession(this.authStorage, null);
            if (isAppsScript) {
              try {
                const authMode = await getAuthMode();
                return authMode === "google"
                  ? getGoogleSession(this.authStorage)
                  : { data: { session: null }, error: null };
              } catch (modeError) {
                return { data: { session: null }, error: resultError(modeError) };
              }
            }
            return { data: { session: null }, error: resultError(error) };
          }
        },
        setSession: async ({ access_token, refresh_token, expires_at, user }) => {
          if (isAppsScript && typeof access_token === "string" && access_token
            && typeof user?.id === "string" && Number.isFinite(Number(expires_at))) {
            const session = {
              access_token,
              refresh_token: typeof refresh_token === "string" && refresh_token ? refresh_token : access_token,
              expires_at: Number(expires_at),
              user
            };
            try {
              saveSession(this.authStorage, session);
              this.emitAuth("SIGNED_IN", session);
              return { data: { session }, error: null };
            } catch (error) {
              return { data: { session: null }, error: resultError(error) };
            }
          }
          try {
            const result = await fetchJson("/api/auth/session", {
              method: "POST",
              body: { access_token }
            });
            saveSession(this.authStorage, result.data.session);
            this.emitAuth("SIGNED_IN", result.data.session);
            return { data: result.data, error: null };
          } catch (error) {
            return { data: { session: null }, error: resultError(error) };
          }
        },
        signOut: async () => {
          const current = this.currentSession();
          try {
            if (current?.access_token) {
              await fetchJson("/api/auth/sign-out", { method: "POST", body: {} }, current.access_token);
            }
            saveSession(this.authStorage, null);
            this.emitAuth("SIGNED_OUT", null);
            return { error: null };
          } catch (error) {
            return { error: resultError(error) };
          }
        },
        updateUser: async ({ password }) => {
          const current = this.currentSession();
          try {
            const result = await fetchJson("/api/auth/password", {
              method: "PATCH",
              body: { password }
            }, current?.access_token || "");
            const session = { ...current, user: result.data.user };
            saveSession(this.authStorage, session);
            return { data: { user: result.data.user }, error: null };
          } catch (error) {
            return { data: { user: null }, error: resultError(error) };
          }
        },
        onAuthStateChange: (callback) => {
          this.listeners.add(callback);
          return { data: { subscription: { unsubscribe: () => this.listeners.delete(callback) } } };
        }
      };
      this.functions = {
        invoke: async (name, options = {}) => {
          const current = this.currentSession();
          try {
            const result = await fetchJson(`/api/functions/${encodeURIComponent(name)}`, {
              method: "POST",
              body: options.body || {}
            }, current?.access_token || "");
            const data = await decodeInitialState(result);
            return { data, error: null };
          } catch (error) {
            if (!Number.isInteger(error.status)) {
              return {
                data: { error: error.message },
                error: { name: "FunctionsFetchError", message: error.message, context: null }
              };
            }
            const response = new Response(JSON.stringify({ error: error.responseData?.message || error.message }), {
              status: error.status,
              headers: { "Content-Type": "application/json" }
            });
            return {
              data: error.responseData || { error: error.message },
              error: { name: "FunctionsHttpError", message: error.message, context: response }
            };
          }
        }
      };
      this.storage = {
        from: (bucket) => new LocalStorageBucket(this, bucket)
      };
    }

    currentSession() {
      return readSession(this.authStorage);
    }

    invalidateSession(accessToken, error) {
      if (error?.status !== 401 && error?.code !== "AUTH_REQUIRED" && error?.code !== "GOOGLE_IDENTITY_MISMATCH") return false;
      const current = this.currentSession();
      if (!current?.access_token || current.access_token !== accessToken) return false;
      saveSession(this.authStorage, null);
      this.emitAuth("SIGNED_OUT", null);
      return true;
    }

    emitAuth(event, session) {
      for (const listener of this.listeners) {
        try {
          listener(event, session);
        } catch (error) {
          console.error("Local auth listener failed:", error);
        }
      }
    }

    from(table) {
      return new LocalQuery(this, table);
    }

    rpc(name, args = {}) {
      return (async () => {
        try {
          const session = this.currentSession();
          const result = await fetchJson(`/api/rpc/${encodeURIComponent(name)}`, {
            method: "POST",
            body: args
          }, session?.access_token || "");
          return { data: result.data, error: null };
        } catch (error) {
          return { data: null, error: resultError(error) };
        }
      })();
    }

    channel(name, config) {
      return new LocalChannel(this, name, config);
    }

    async removeChannel(channel) {
      return channel.unsubscribe();
    }

  }

  window.stockOpnameBackend = {
    createClient: (options) => new LocalBackendClient(options),
    apiUrl,
    isAppsScript: () => isAppsScript,
    request: requestApi,
    getBackendInfo,
    getAuthMode,
    downloadPublicFile,
    getServerUrl,
    setServerUrl
  };
})();
