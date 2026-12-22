const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const androidDir = path.join(root, "android");
const configJsonPath = path.join(root, "capacitor.config.json");
const configJsPath = path.join(root, "capacitor.config.js");
const apkPath = path.join(androidDir, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
const maxApkSize = 50 * 1024 * 1024;

function getAppsScriptUrl(value) {
  if (!value) {
    throw new Error("Set STOCK_OPNAME_APPS_SCRIPT_URL to the deployed Apps Script /exec URL.");
  }
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "script.google.com"
    || url.search || url.hash || !/^\/macros\/(?:u\/\d+\/)?s\/[^/]+\/exec\/?$/.test(url.pathname)) {
    throw new Error("STOCK_OPNAME_APPS_SCRIPT_URL must be an HTTPS Google Apps Script /macros/s/.../exec URL.");
  }
  url.pathname = url.pathname.replace(/^\/macros\/u\/\d+\//, "/macros/");
  url.pathname = url.pathname.replace(/\/$/, "");
  return url.href;
}

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    windowsHide: true
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} exited with status ${result.status}.`);
}

function main() {
  const appsScriptUrl = getAppsScriptUrl(process.env.STOCK_OPNAME_APPS_SCRIPT_URL);
  if (fs.existsSync(configJsPath)) {
    throw new Error("capacitor.config.js already exists; refusing to overwrite it.");
  }
  const baseConfig = JSON.parse(fs.readFileSync(configJsonPath, "utf8"));
  const config = {
    ...baseConfig,
    server: {
      url: appsScriptUrl,
      cleartext: false,
      allowNavigation: [
        "script.google.com",
        "script.googleusercontent.com",
        "*.script.googleusercontent.com",
        "accounts.google.com"
      ]
    }
  };
  let temporaryConfigCreated = false;
  try {
    fs.writeFileSync(configJsPath, `module.exports = ${JSON.stringify(config, null, 2)};\n`, { flag: "wx" });
    temporaryConfigCreated = true;
    run(process.execPath, [path.join(root, "scripts", "prepare-web.js")]);
    run(process.execPath, [path.join(root, "node_modules", "@capacitor", "cli", "bin", "capacitor"), "sync", "android"]);
    const java = process.env.JAVA_HOME
      ? path.join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java")
      : "java";
    run(java, [
      "-classpath",
      path.join(androidDir, "gradle", "wrapper", "gradle-wrapper.jar"),
      "org.gradle.wrapper.GradleWrapperMain",
      "assembleDebug"
    ], androidDir);
  } finally {
    if (temporaryConfigCreated) fs.rmSync(configJsPath);
  }
  const stat = fs.statSync(apkPath);
  if (stat.size > maxApkSize) {
    throw new Error(`Built APK exceeds the 50 MB Data Resource limit (${(stat.size / 1024 / 1024).toFixed(1)} MB).`);
  }
  console.log(`Built Apps Script APK: ${apkPath} (${(stat.size / 1024 / 1024).toFixed(1)} MB).`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
