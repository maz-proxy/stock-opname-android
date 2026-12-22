(() => {
  const channel = "stock-opname-native-camera-v1";
  const appsScriptHostOrigin = /^https:\/\/script\.google\.com$/i;
  const appsScriptFrameOrigin = /^https:\/\/(?:[a-z0-9-]+-)?script\.googleusercontent\.com$/i;
  const isAppsScriptOrigin = (origin) =>
    appsScriptHostOrigin.test(origin) || appsScriptFrameOrigin.test(origin);
  const webAppPath = /^\/macros\/(?:(?:u\/\d+\/)?s\/[^/]+\/exec|echo)\/?$/;
  const isWebAppHost = window.top === window
    && isAppsScriptOrigin(window.location.origin)
    && webAppPath.test(window.location.pathname);
  const isAppFrame = window.top !== window
    && appsScriptFrameOrigin.test(window.location.origin)
    && /\/userCodeAppPanel\/?$/.test(window.location.pathname);

  if (isWebAppHost) installNativeHost();
  else if (isAppFrame) installFrameProxy();

  function installNativeHost() {
    if (window.__stockOpnameNativeCameraHost) return;
    window.__stockOpnameNativeCameraHost = true;

    const eventNames = ["barcodeDetected", "barcodeMissed", "scannerClosed"];
    let activeFrame = null;
    let nativeListeners = [];
    let startPending = false;

    function send(frame, message) {
      try {
        frame.source.postMessage({ channel, ...message }, frame.origin);
      } catch (error) {
        console.warn("Native camera response could not reach the Apps Script frame:", error);
      }
    }

    async function removeNativeListeners() {
      const handles = nativeListeners.splice(0);
      for (const handle of handles) {
        try {
          await handle.remove();
        } catch (error) {
          console.error("Native camera listener could not be removed:", error);
        }
      }
    }

    function getScanner() {
      const scanner = window.Capacitor?.Plugins?.NativeBarcodeScanner;
      if (!scanner?.startScanner || !scanner?.addListener) {
        throw new Error("Capacitor native scanner plugin is unavailable.");
      }
      return scanner;
    }

    async function handleMessage(event) {
      const message = event.data;
      if (event.source === window || !appsScriptFrameOrigin.test(event.origin)
        || !message || message.channel !== channel || typeof message.requestId !== "string") return;

      const frame = { source: event.source, origin: event.origin };
      try {
        const scanner = getScanner();
        if (message.action === "start") {
          if (startPending) throw new Error("Native scanner is already starting.");
          if (activeFrame && activeFrame.source !== frame.source) {
            throw new Error("Another Apps Script frame is using the native scanner.");
          }
          startPending = true;
          activeFrame = frame;
          if (!nativeListeners.length) {
            nativeListeners = await Promise.all(eventNames.map((eventName) =>
              scanner.addListener(eventName, (payload) => {
                const target = activeFrame;
                if (!target) return;
                send(target, { type: "event", eventName, payload: payload || {} });
                if (eventName === "scannerClosed") {
                  activeFrame = null;
                  void removeNativeListeners();
                }
              })
            ));
          }
          await scanner.startScanner();
          send(frame, { type: "response", requestId: message.requestId, ok: true });
        } else if (message.action === "stop") {
          if (activeFrame && activeFrame.source !== frame.source) {
            throw new Error("This Apps Script frame does not own the active scanner.");
          }
          await scanner.stopScanner();
          send(frame, { type: "response", requestId: message.requestId, ok: true });
        } else if (message.action === "vibrate") {
          if (typeof scanner.vibrate !== "function") throw new Error("Native vibration is unavailable.");
          await scanner.vibrate();
          send(frame, { type: "response", requestId: message.requestId, ok: true });
        } else {
          throw new Error("Unsupported native scanner action.");
        }
      } catch (error) {
        if (message.action === "start") {
          activeFrame = null;
          await removeNativeListeners();
        }
        send(frame, {
          type: "response",
          requestId: message.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        });
      } finally {
        if (message.action === "start") startPending = false;
      }
    }

    window.addEventListener("message", (event) => {
      void handleMessage(event);
    });
  }

  function installFrameProxy() {
    if (window.__stockOpnameNativeCameraFrame) return;
    window.__stockOpnameNativeCameraFrame = true;

    const pending = new Map();
    const listeners = new Map();
    let requestSequence = 0;

    function sendRequest(action) {
      const requestId = `scanner-${Date.now()}-${++requestSequence}`;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error("Native scanner did not respond. Reopen the scanner and try again."));
        }, 120000);
        pending.set(requestId, { resolve, reject, timeout });
        window.top.postMessage({ channel, action, requestId }, "*");
      });
    }

    window.addEventListener("message", (event) => {
      if (event.source !== window.top || !appsScriptHostOrigin.test(event.origin)
        && !appsScriptFrameOrigin.test(event.origin)
        || !event.data || event.data.channel !== channel) return;
      if (event.data.type === "response") {
        const request = pending.get(event.data.requestId);
        if (!request) return;
        clearTimeout(request.timeout);
        pending.delete(event.data.requestId);
        if (event.data.ok) request.resolve();
        else request.reject(new Error(event.data.error || "Native scanner request failed."));
      } else if (event.data.type === "event") {
        const callbacks = listeners.get(event.data.eventName);
        if (callbacks) {
          for (const callback of [...callbacks.values()]) {
            try {
              callback(event.data.payload || {});
            } catch (error) {
              console.error("Native scanner event listener failed:", error);
            }
          }
        }
      }
    });

    const scanner = {
      addListener(eventName, callback) {
        if (typeof eventName !== "string" || typeof callback !== "function") {
          return Promise.reject(new Error("Native scanner listener arguments are invalid."));
        }
        const callbacks = listeners.get(eventName) || new Map();
        const listenerId = ++requestSequence;
        callbacks.set(listenerId, callback);
        listeners.set(eventName, callbacks);
        return Promise.resolve({
          remove: async () => {
            callbacks.delete(listenerId);
            if (!callbacks.size) listeners.delete(eventName);
          }
        });
      },
      startScanner() {
        return sendRequest("start");
      },
      stopScanner() {
        return sendRequest("stop");
      },
      vibrate() {
        return sendRequest("vibrate");
      }
    };

    window.Capacitor = window.Capacitor || {};
    window.Capacitor.Plugins = window.Capacitor.Plugins || {};
    window.Capacitor.Plugins.NativeBarcodeScanner = scanner;
    window.Capacitor.getPlatform = () => "android";
  }
})();
