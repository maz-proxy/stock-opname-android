const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const appAssets = path.join(root, "assets");
const assetNames = [
  "about-character.png",
  "about-workspace-logo.png",
  "apple-touch-icon.png",
  "favicon-burgundy-dark-32.png",
  "favicon-burgundy-dark.ico",
  "favicon-burgundy-light-32.png",
  "favicon-burgundy-light.ico",
  "favicon-green-dark-32.png",
  "favicon-green-dark.ico",
  "favicon-green-light-32.png",
  "favicon-green-light.ico",
  "icon-gudang.png",
  "login-background.jpeg",
  "refresh.png",
  "Logo.svg",
  "buble.mp3",
  "scan-match.mp3",
  "ting.mp3",
  "warning-duplicate.mp3",
  "chat-emojis/cry.gif",
  "chat-emojis/laugh.gif",
  "chat-emojis/love.gif",
  "chat-emojis/sad.gif",
  "chat-emojis/smile.gif",
];
const optimizedAssetSources = {
  "about-character.png": "apps-script/about-character.webp",
  "about-workspace-logo.png": "apps-script/about-workspace-logo.webp",
  "chat-emojis/cry.gif": "apps-script/chat-emojis/cry.webp",
  "chat-emojis/laugh.gif": "apps-script/chat-emojis/laugh.webp",
  "chat-emojis/love.gif": "apps-script/chat-emojis/love.webp",
  "chat-emojis/sad.gif": "apps-script/chat-emojis/sad.webp",
  "chat-emojis/smile.gif": "apps-script/chat-emojis/smile.webp",
  "login-background.jpeg": "apps-script/login-background.webp",
  "ting.mp3": "apps-script/ting.mp3",
};
const mimeTypes = {
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function dataUri(fileName) {
  const sourceName = optimizedAssetSources[fileName] || fileName;
  const filePath = path.join(appAssets, sourceName);
  if (!fs.existsSync(filePath)) throw new Error(`Apps Script asset is missing: ${filePath}`);
  const mimeType = mimeTypes[path.extname(sourceName).toLowerCase()];
  if (!mimeType) throw new Error(`Unknown asset MIME type: ${fileName}`);
  return `data:${mimeType};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

function embedAppScriptInChunks(source) {
  const chunkSize = 180000;
  const chunks = [];
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    const chunk = JSON.stringify(source.slice(offset, offset + chunkSize))
      .replace(/</g, "\\u003c")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
    chunks.push(`<script type="application/json" data-gas-app-script>${chunk}</script>`);
  }
  return `${chunks.join("\n")}
  <script>
    (() => {
      const chunks = Array.from(document.querySelectorAll("script[data-gas-app-script]"));
      const source = chunks.map((chunk) => JSON.parse(chunk.textContent)).join("");
      chunks.forEach((chunk) => chunk.remove());
      const appScript = document.createElement("script");
      appScript.textContent = source;
      document.body.appendChild(appScript);
    })();
  </script>`;
}

const assets = Object.fromEntries(assetNames.map((fileName) => [fileName, dataUri(fileName)]));
const exportTemplatePath = path.join(appAssets, "stock-opname-export-template.xlsx");
if (!fs.existsSync(exportTemplatePath)) {
  throw new Error(`Stock Opname export template is missing: ${exportTemplatePath}`);
}
const runtimeAssetNames = assetNames.filter((fileName) =>
  fileName.indexOf("chat-emojis/") === 0 || fileName.indexOf("favicon-") === 0
);
const runtimeAssets = Object.fromEntries(runtimeAssetNames.map((fileName) => [fileName, assets[fileName]]));
let html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const client = fs.readFileSync(path.join(root, "local-backend-client.js"), "utf8");

html = html.replace(/^\s*<link rel="manifest"[^>]*>\r?\n/m, "");
const translationBlock = html.match(/const LANGUAGE_TRANSLATIONS = Object\.freeze\(\{\r?\n([\s\S]*?)\r?\n    \}\);/);
if (!translationBlock) throw new Error("Could not locate the language translations for Apps Script output.");
html = html.replace(
  translationBlock[0],
  `const LANGUAGE_TRANSLATIONS = Object.freeze({${translationBlock[1].replace(/\r?\n\s*/g, "")}});`,
);
const cssVariables = [
  ["Logo.svg", "--gas-asset-logo"],
  ["login-background.jpeg", "--gas-asset-login-background"],
];
const cssAssetStyle = `<style>:root{${cssVariables.map(([fileName, variable]) => `${variable}:url("${assets[fileName]}")`).join(";")}}</style>`;
html = html.replace("</title>", `</title>\n  ${cssAssetStyle}`);
html = html.replace(
  '<script src="./local-backend-client.js"></script>',
  `<script>window.stockOpnameGasAssets = ${JSON.stringify(runtimeAssets)};</script>\n  <script>\n${client}\n  </script>`,
);
html = html.replace(/url\((["']?)\.\/assets\/(Logo\.svg|login-background\.jpeg)\1\)/g, (_match, _quote, fileName) => {
  const variable = cssVariables.find(([assetName]) => assetName === fileName)[1];
  return `var(${variable})`;
});
html = html.replaceAll("./assets/chat-emojis/${asset}", '${window.stockOpnameGasAssets[`chat-emojis/${asset}`]}');
html = html.replace('`./assets/${variant}-32.png?v=1`', 'window.stockOpnameGasAssets[`${variant}-32.png`]');
html = html.replace('`./assets/${variant}.ico?v=1`', 'window.stockOpnameGasAssets[`${variant}.ico`]');
html = html.replace(
  'new URL("./assets/Logo.svg", window.location.href).href',
  'getEmbeddedAssetUrl("--gas-asset-logo")',
);
for (const [fileName, uri] of Object.entries(assets)) {
  if (fileName === "Logo.svg") continue;
  html = html.replaceAll(`./assets/${fileName}?v=1`, uri);
  html = html.replaceAll(`./assets/${fileName}`, uri);
}
const appScriptTag = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .reverse()
  .find((match) => !/\bsrc\s*=/.test(match[1]) && match[2].includes("const LEGACY_STORAGE_KEY"));
if (!appScriptTag) throw new Error("Could not locate the main Stock Opname script for Apps Script output.");
html = html.replace(appScriptTag[0], () => embedAppScriptInChunks(appScriptTag[2]));
html = `<!-- Generated by node apps-script/build-html.js. Do not edit this file directly. -->\n${html}`;
fs.writeFileSync(path.join(__dirname, "Index.html"), html);
const exportTemplateBase64 = fs.readFileSync(exportTemplatePath).toString("base64");
const warehouseLogoBase64 = fs.readFileSync(path.join(appAssets, "icon-gudang.png")).toString("base64");
fs.writeFileSync(
  path.join(__dirname, "ExportTemplate.gs"),
  `// Generated by node apps-script/build-html.js. Do not edit this file directly.\nfunction getStockOpnameExportTemplate() {\n  return ${JSON.stringify({ templateBase64: exportTemplateBase64, warehouseLogoBase64 })};\n}\n\nfunction getStockOpnameExportBrandLogo(domain) {\n  var normalizedDomain = String(domain || "").trim();\n  if (!/^[a-z0-9.-]+$/i.test(normalizedDomain) || normalizedDomain.indexOf(".") === -1) {\n    throw new Error("Domain logo brand tidak valid.");\n  }\n  var response = UrlFetchApp.fetch("https://www.google.com/s2/favicons?domain=" + encodeURIComponent(normalizedDomain) + "&sz=128");\n  if (response.getResponseCode() !== 200 || response.getBlob().getContentType() !== "image/png") {\n    throw new Error("Logo brand tidak dapat diunduh sebagai PNG.");\n  }\n  return Utilities.base64Encode(response.getBlob().getBytes());\n}\n`,
);
console.log(`Generated apps-script/Index.html (${Buffer.byteLength(html)} bytes).`);
