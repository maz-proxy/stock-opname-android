const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const bridgeSource = fs.readFileSync(
  path.join(__dirname, "..", "android", "app", "src", "main", "assets", "native-camera-bridge.js"),
  "utf8"
);

function createWindow(url) {
  const listeners = new Map();
  return {
    location: new URL(url),
    top: null,
    addEventListener(type, callback) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(callback);
      listeners.set(type, callbacks);
    },
    dispatchMessage(event) {
      for (const callback of listeners.get("message") || []) callback(event);
    }
  };
}

function runBridge(window) {
  vm.runInNewContext(bridgeSource, {
    window,
    console,
    Map,
    Promise,
    Date,
    setTimeout,
    clearTimeout
  });
}

test("Apps Script iframe proxies native scanner calls and barcode events", async () => {
  const mainOrigin = "https://script.google.com";
  const frameOrigin = "https://n-pq4z6oz6e6x5uvpwistsheav3xrxnhueuzahfvy-0lu-script.googleusercontent.com";
  const mainWindow = createWindow(`${mainOrigin}/macros/s/deployment/exec`);
  const frameWindow = createWindow(`${frameOrigin}/userCodeAppPanel?page=About`);
  frameWindow.Capacitor = {
    getPlatform: () => "web",
    Plugins: {
      NativeBarcodeScanner: {
        startScanner() {
          throw new Error("The Apps Script frame must proxy native scanner calls.");
        }
      }
    }
  };
  const nativeListeners = new Map();
  const calls = { start: 0, stop: 0, vibrate: 0 };

  mainWindow.top = mainWindow;
  frameWindow.top = mainWindow;
  mainWindow.postMessage = (data, targetOrigin) => {
    assert.equal(targetOrigin, "*");
    mainWindow.dispatchMessage({ data, origin: frameOrigin, source: frameWindow });
  };
  frameWindow.postMessage = (data, targetOrigin) => {
    assert.equal(targetOrigin, frameOrigin);
    frameWindow.dispatchMessage({ data, origin: mainOrigin, source: mainWindow });
  };
  mainWindow.Capacitor = {
    Plugins: {
      NativeBarcodeScanner: {
        async addListener(eventName, callback) {
          nativeListeners.set(eventName, callback);
          return { remove: async () => nativeListeners.delete(eventName) };
        },
        async startScanner() {
          calls.start++;
        },
        async stopScanner() {
          calls.stop++;
        },
        async vibrate() {
          calls.vibrate++;
        }
      }
    }
  };

  runBridge(mainWindow);
  runBridge(frameWindow);

  const scanner = frameWindow.Capacitor.Plugins.NativeBarcodeScanner;
  assert.equal(frameWindow.Capacitor.getPlatform(), "android");
  const detected = [];
  await scanner.addListener("barcodeDetected", ({ value }) => detected.push(value));
  await scanner.startScanner();
  nativeListeners.get("barcodeDetected")({ value: "SN-123" });
  await scanner.stopScanner();
  await scanner.vibrate();

  assert.deepEqual(calls, { start: 1, stop: 1, vibrate: 1 });
  assert.deepEqual(detected, ["SN-123"]);
});

test("bridge supports Apps Script redirects to the script.googleusercontent.com echo host", () => {
  const mainWindow = createWindow("https://script.googleusercontent.com/macros/echo?user_content_key=test");
  const frameWindow = createWindow("https://n-pq4z6oz6e6x5uvpwistsheav3xrxnhueuzahfvy-0lu-script.googleusercontent.com/userCodeAppPanel?page=About");
  mainWindow.top = mainWindow;
  frameWindow.top = mainWindow;

  runBridge(mainWindow);
  runBridge(frameWindow);

  assert.equal(mainWindow.__stockOpnameNativeCameraHost, true);
  assert.equal(frameWindow.Capacitor.getPlatform(), "android");
});

test("bridge does not expose a native scanner outside Apps Script frames", () => {
  const window = createWindow("https://example.com/");
  window.top = window;

  runBridge(window);

  assert.equal(window.Capacitor, undefined);
});
