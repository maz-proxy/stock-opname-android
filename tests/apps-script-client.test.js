const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { gzipSync, gunzipSync } = require("node:zlib");

const storage = {
  getItem() { return null; },
  setItem() {},
  removeItem() {},
};
global.localStorage = storage;
global.location = { origin: "https://stock-opname.example", href: "https://stock-opname.example/" };
global.crypto = crypto.webcrypto;
global.window = { localStorage: storage };
require("../local-backend-client.js");

function makeClient() {
  return window.stockOpnameBackend.createClient({
    auth: {
      storage: {
        getItem() {
          return JSON.stringify({ access_token: "test-token", user: { id: "staff-1" } });
        },
        setItem() {},
        removeItem() {},
      },
    },
  });
}

test("login screen is shown immediately when no stored auth session exists", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const script = html.match(/<script id="auth-session-boot">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "auth session boot script should exist");

  function run(storageValues, appsScript = false) {
    const removedClasses = [];
    const errors = [];
    const storage = {
      getItem(key) { return storageValues[key] || null; }
    };
    vm.runInNewContext(script, {
      window: {
        localStorage: storage,
        sessionStorage: storage,
        google: appsScript ? { script: { run: {} } } : undefined
      },
      document: { body: { classList: { remove: (name) => removedClasses.push(name) } } },
      console: { error: (...args) => errors.push(args) }
    });
    return { removedClasses, errors };
  }

  assert.deepEqual(run({}).removedClasses, ["auth-checking"]);
  assert.deepEqual(run({}, true).removedClasses, []);
  assert.deepEqual(
    run({ "stock-opname-auth-session": JSON.stringify({ access_token: "existing-token" }) }).removedClasses,
    []
  );
  const invalidSession = run({ "stock-opname-auth-session": "invalid-json" });
  assert.deepEqual(invalidSession.removedClasses, ["auth-checking"]);
  assert.equal(invalidSession.errors.length, 2);
});

test("login card hides the helper copy and enlarges the logo", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const cardStart = html.indexOf('<div class="auth-card">');
  const logoPosition = html.indexOf('<div class="auth-logo"');
  const contentPosition = html.indexOf('<div class="auth-content">', cardStart);
  const cardEnd = html.indexOf('<div class="app-shell', cardStart);
  assert.ok(
    cardStart >= 0 && logoPosition > cardStart && contentPosition > logoPosition && cardEnd > contentPosition,
    "logo and login form should share one card, with logo first",
  );
  const authCard = html.slice(cardStart, cardEnd);

  assert.doesNotMatch(authCard, /Login menggunakan username dan password dari admin/);
  assert.doesNotMatch(authCard, /Akun dibuat oleh admin/);
  assert.doesNotMatch(authCard, /class="brand-name">STOCK OPNAME/);
  assert.doesNotMatch(authCard, /class="auth-help"/);
  assert.match(authCard, /<h1>Masuk Akun<\/h1>/);
  assert.match(authCard, /<svg class="auth-card-waves" aria-hidden="true" viewBox="0 0 1000 600" preserveAspectRatio="none">/);
  assert.match(authCard, /class="brand-monogram" data-brand-emblem alt=""/);
  assert.match(authCard, /<span class="auth-card-watermark">© 2026 M-Maz<\/span>/);
  assert.match(authCard, /<p class="auth-description" hidden><\/p>/);
  assert.match(html, /\.auth-card h1 \{ color: #fff; font-size: 25px; margin: 0 0 22px; \}/);
  assert.match(html, /\.auth-card \{[^}]*background: var\(--auth-logo-area\); border: 0;/);
  assert.doesNotMatch(html, /\.auth-card \{[^}]*box-shadow:/);
  assert.doesNotMatch(html, /html\[data-theme="dark"\] \.auth-card \{[^}]*box-shadow:/);
  assert.doesNotMatch(html, /html\[data-accent="burgundy"\] \.auth-card \{[^}]*box-shadow:/);
  assert.doesNotMatch(html, /\.auth-card::after/);
  assert.match(html, /\.auth-logo \.brand-mark::after \{ display: none; \}/);
  assert.match(html, /\.brand-monogram \{ filter: drop-shadow/);
  assert.match(html, /\.auth-submit \{ box-shadow:/);
  assert.ok(
    html.includes("background: var(--auth-logo-area)")
      && html.includes("background: var(--auth-form-area)")
      && html.includes("preserveAspectRatio='none'")
      && html.includes("M0,600C41.667,600.133,83.333,598,125,573")
      && html.includes(".auth-card-waves .wave-seam-green, .auth-card-waves .wave-seam-burgundy { fill: none; stroke-linecap: round; stroke-width: .48; opacity: .78; }")
      && html.includes(".auth-card-waves .wave-boundary-flow { fill: none; stroke-linecap: round; stroke-width: .22; opacity: .72; }")
      && authCard.includes('class="wave-seam-green" transform="translate(0 -16)" d="M0 600 C41.667 600.133 83.333 598 125 573')
      && authCard.includes('class="wave-seam-burgundy" transform="translate(0 -14)" d="M0 600 C41.667 600.133 83.333 598 125 573')
      && (authCard.match(/<path class="wave-seam-(?:green|burgundy)"/g) || []).length === 16
      && !authCard.includes('class="wave-green-lines"')
      && !authCard.includes('class="wave-burgundy-lines"')
      && (authCard.match(/<path id="auth-card-wave-braid-\d+"/g) || []).length === 12
      && (authCard.match(/<use class="wave-boundary-flow wave-boundary-flow-(?:green|burgundy)" href="#auth-card-wave-braid-(?:[1-9]|1[0-2])"/g) || []).length === 204
      && new Set([...authCard.matchAll(/<use class="wave-boundary-flow wave-boundary-flow-(?:green|burgundy)" href="#auth-card-wave-braid-(?:[1-9]|1[0-2])" transform="([^"]+)"/g)].map(match => match[1])).size >= 190
      && !authCard.includes("auth-card-wave-boundary-crossings")
      && !authCard.includes("wave-color-blend")
      && !html.includes("clip-path: polygon(")
      && !html.includes("linear-gradient(125deg, var(--auth-logo-area)")
      && !html.includes("radial-gradient(ellipse at 12% 112%")
      && html.includes("--auth-logo-area: #4f1d30; --auth-form-area: #12463a;")
      && html.includes('--auth-logo-area: #12463a; --auth-form-area: #4f1d30;')
      && html.includes('brandEmblemSource.src = getEmbeddedAssetUrl("--gas-asset-logo", "./assets/Logo.svg");')
      && html.includes(".auth-card::before"),
    "the login card must reverse its logo-side gradient colors with the accent theme",
  );
  assert.match(html, /\.auth-card-watermark \{[^}]*position: absolute;[^}]*right: 12px; top: 8px;/);
  assert.match(html, /\.auth-logo \.brand-mark \{[^}]*height: 96px/);
  assert.match(
    html,
    /@media \(min-width: 760px\) \{\s*\.auth-screen \{ justify-content: flex-start; padding: 32px; padding-left: clamp\(32px, 8vw, 120px\); \}\s*\.auth-card \{ flex-direction: row; gap: clamp\(20px, 3vw, 28px\); max-width: 600px;/,
  );
});

test("workspace accent colors darken slightly in light mode only", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(
    html,
    /html:not\(\[data-theme="dark"\]\) \.app-shell \{\s*--green: #155f51;\s*--green-dark: #103f37;/,
  );
  assert.match(
    html,
    /html\[data-accent="burgundy"\]:not\(\[data-theme="dark"\]\) \.app-shell \{\s*--green: #762542;\s*--green-dark: #51182e;/,
  );
  assert.match(
    html,
    /html:not\(\[data-theme="dark"\]\) \.app-shell \.layout-page-head,[\s\S]*?background: linear-gradient\(112deg, var\(--workspace-header-start\)/,
  );
  assert.match(
    html,
    /@media \(max-width: 650px\) \{\s*html:not\(\[data-theme="dark"\]\) \.app-shell \.sidebar \{\s*background: linear-gradient\(100deg, var\(--workspace-sidebar-top\)/,
  );
});

test("workspace language flags display the M-Maz watermark beside them", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.workspace-watermark \{ color: var\(--muted\); font-size: 9px; font-weight: 600; margin-left: 4px; white-space: nowrap; \}/);
  const workspaceLanguageMarkup = html.slice(
    html.indexOf('<div class="language-options workspace-language-options"'),
    html.indexOf('<div class="crumb">', html.indexOf('<div class="language-options workspace-language-options"')),
  );
  assert.match(workspaceLanguageMarkup, /data-language-option="en"[\s\S]*?<span class="workspace-watermark">© 2026 M-Maz\. All rights reserved\.<\/span>/);
  assert.doesNotMatch(workspaceLanguageMarkup, /<span class="workspace-watermark">© 2026 M-Maz<\/span>/);
});

test("workspace banners sit closer to the top navigation on desktop and mobile", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /main \{ min-width: 0; padding: 20px 30px 52px; \}/);
  assert.match(html, /\.topline \{ align-items: center; display: flex; justify-content: space-between; margin-bottom: 18px; \}/);
  assert.match(html, /main \{ padding: 20px 14px 30px; \}\s*\.topline \{ margin-bottom: 14px; \}/);
});

test("dark-mode highlighted rack items use dark text matching the accent theme", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(
    html,
    /html\[data-theme="dark"\] \.layout-scan-row\.rack-item-navigation-target :is\(\.layout-scan-code, \.layout-scan-item-code, \.layout-scan-watermark, \.layout-scan-name, \.layout-scan-detail-body\),\s*html\[data-theme="dark"\] \.manual-item-details\.rack-item-navigation-target :is\(\.manual-item-sku, \.manual-item-name, \.manual-item-total, \.manual-item-entry\) \{ color: var\(--rack-item-navigation-text\) !important; \}/,
  );
  assert.match(html, /html\[data-theme="dark"\] \{\s*color-scheme: dark;\s*--ink: #e5efed;\s*--muted: #a5b7b3;\s*--rack-item-navigation-text: #124a41;/);
  assert.match(html, /html\[data-accent="burgundy"\]\[data-theme="dark"\] \{\s*--line: #523a43;\s*--canvas: #21171b;\s*--paper: #302127;\s*--green: #d786a0;\s*--green-dark: #f0b6c7;\s*--rack-item-navigation-text: #51182e;/);
});

test("scan rack highlight stays on the SN detail area, matching the manual highlight", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.layout-scan-row\.rack-item-navigation-target \{ animation: none !important; border-bottom-color: transparent !important; \}/);
  assert.match(html, /\.layout-scan-row\.rack-item-navigation-target \.layout-scan-detail \{ background: #8ffff8 !important; border-radius: 4px; box-shadow: inset 0 0 0 1px #178a00; color: #17320d !important; \}/);
  assert.match(html, /\.manual-item-details\.rack-item-navigation-target,\s*\.manual-item-details\.rack-item-navigation-target \.manual-item-summary \{ background: #8ffff8 !important; border-radius: 4px; box-shadow: inset 0 0 0 1px #178a00; color: #17320d !important; \}/);
});

test("rack navigation outline is red in light mode and aqua in dark mode", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.layout-card\.rack-navigation-target \{ --rack-navigation-rgb: 255, 0, 0; animation: rack-navigation-pulse/);
  assert.match(html, /html\[data-theme="dark"\] \.layout-card\.rack-navigation-target \{ --rack-navigation-rgb: 143, 255, 248; \}/);
  assert.match(html, /@keyframes rack-navigation-pulse \{\s*0%, 100% \{ background-color: transparent; box-shadow: 0 0 0 2px rgba\(var\(--rack-navigation-rgb\), \.72\)/);
});

test("completed-session sync badges align consistently down the table", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.completed-session-date-actions \{ align-items: center; column-gap: 12px; display: grid; grid-template-columns: minmax\(150px, 1fr\) 120px 170px; min-width: 476px; \}/);
  assert.match(html, /\.completed-session-date-actions \.completed-session-sync-status \{ font-size: 9px; grid-column: auto; justify-self: center; white-space: nowrap; \}/);
});

test("dashboard sync badges align before each progress bar across workspace rows", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.dashboard-chart-row \{ align-items: center; background: transparent; border: 0; border-radius: 8px; color: var\(--ink\); cursor: pointer; display: grid; font: inherit; gap: 9px; grid-template-columns: 38px minmax\(72px, \.62fr\) 128px minmax\(80px, 1\.6fr\) 150px;/);
  assert.match(html, /\.dashboard-chart-row \.dashboard-sync-status \{ grid-column: 3; justify-self: center; \}/);
  assert.match(html, /\.dashboard-chart-row \.dashboard-bar-track \{ grid-column: 4; width: 100%; \}/);
  assert.match(html, /\.dashboard-chart-row \.dashboard-chart-logo-placeholder \{ height: 36px; width: 38px; \}/);
  const chartRowsStart = html.indexOf("      const chartRows = workspaceStats.map(");
  const chartRowsEnd = html.indexOf("\n      }).join(\"\");", chartRowsStart);
  assert.ok(chartRowsStart >= 0 && chartRowsEnd > chartRowsStart, "dashboard progress rows should exist");
  const chartRows = html.slice(chartRowsStart, chartRowsEnd);
  assert.ok(chartRows.indexOf("dashboard-chart-logo-placeholder") < chartRows.indexOf("dashboard-sync-status"));
  assert.ok(chartRows.includes('return `<button class="dashboard-chart-row${brandIcon ? " has-brand-logo" : ""}" type="button" data-open-active-workspace="${escapeHtml(workspace.id)}"'));
  assert.match(chartRows, /aria-label="\$\{escapeHtml\(`Buka Scan & Manual untuk \$\{workspace\.name \|\| "sesi ini"\}`\)\}"/);
  assert.ok(chartRows.indexOf("dashboard-sync-status") < chartRows.indexOf("dashboard-bar-track"));
  assert.ok(chartRows.indexOf("dashboard-bar-track") < chartRows.indexOf("dashboard-chart-count"));
  assert.match(html, /switchWorkspace\(workspaceId, "layouts"\)/);
});

test("recent recorded dashboard brands show PIC names and stock opname progress", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.dashboard-recorded-brand \{[^}]*grid-template-columns: 38px minmax\(0, 1fr\) 150px 68px;/);
  assert.match(html, /@media \(max-width: 520px\) \{ \.dashboard-recorded-brand \{ gap: 5px; grid-template-columns: 38px minmax\(0, 1fr\) 100px 58px; \} \}/);
  assert.match(html, /\.dashboard-recorded-list\.has-two-columns \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(html, /recentRecordedBrands\.length === 10/);
  assert.match(html, /recentRecordedBrands\.slice\(0, 5\)/);
  assert.match(html, /recentRecordedBrands\.slice\(5, 10\)/);
  assert.match(html, /\.dashboard-recorded-brand-pics \{[^}]*overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
  assert.match(html, /const pics = \(Array\.isArray\(session\.picNames\) \? session\.picNames : \[\]\)\.map\(\(pic\) => String\(pic \|\| ""\)\.trim\(\)\)\.filter\(Boolean\);/);
  assert.match(html, /const progress = recordedSoProgress\(session\)\.completedPercent;/);
  assert.match(html, /data-open-recorded-session="\$\{escapeHtml\(session\.id\)\}"/);
  assert.match(html, /class="dashboard-recorded-brand-pics" title="\$\{escapeHtml\(picLabel\)\}" aria-label="\$\{escapeHtml\(picLabel\)\}"/);
  assert.match(html, /dashboard-panel-title">10 Brand Terbaru di SO Record<\/div>/);
  assert.match(html, /dashboard-panel-subtitle">Brand terakhir yang sudah direkam\.<\/div>/);
  assert.match(html, /"Brand terakhir yang sudah direkam\.": "Recently recorded brands\."/);
  assert.match(html, /class="dashboard-recorded-brand-progress" aria-label="Progres opname \$\{escapeHtml\(name\)\}: \$\{formatNumber\(progress\)\} persen"/);
});

test("clicking a recent SO Record brand opens its exact archive on Reconciliation", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const functionStart = html.indexOf("    function openRecentRecordedSession(sessionId)");
  const functionEnd = html.indexOf("\n    function renderRecordedSessionPage()", functionStart);
  assert.ok(functionStart >= 0 && functionEnd > functionStart, "direct SO Record navigation should exist");
  const harness = new Function(
    "state",
    "currentLanguage",
    "notify",
    "render",
    "window",
    `let selectedRecordedSessionId = "";
     let selectedRecordedSheet = "layouts";
     let recordedArchiveSearchTerm = "old search";
     let currentPage = "dashboard";
     ${html.slice(functionStart, functionEnd)}
     return { openRecentRecordedSession, get state() { return { selectedRecordedSessionId, selectedRecordedSheet, recordedArchiveSearchTerm, currentPage }; } };`
  )(
    { sessions: [{ id: "archive-42", snapshot: { products: [] } }] },
    "id",
    () => assert.fail("a valid recent archive should not emit an error"),
    () => {},
    { scrollTo() {} }
  );
  harness.openRecentRecordedSession("archive-42");
  assert.deepEqual(harness.state, {
    selectedRecordedSessionId: "archive-42",
    selectedRecordedSheet: "result",
    recordedArchiveSearchTerm: "",
    currentPage: "recorded-archive"
  });
});

test("recorded View button stays readable while disabled", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /#view-recorded-session \{\s*--recorded-view-background: linear-gradient\(135deg, #31744b, var\(--green\)\);\s*background: var\(--recorded-view-background\);\s*border-color: transparent;\s*color: #fff;\s*outline: 1px solid #fff;\s*outline-offset: 1px;\s*\}/);
  assert.match(html, /#view-recorded-session:hover:not\(:disabled\) \{\s*background: var\(--recorded-view-background\);\s*border-color: rgba\(255,255,255,\.9\);\s*color: #fff;\s*outline: 2px solid #fff;\s*outline-offset: 2px;\s*\}/);
  assert.match(html, /html\[data-accent="burgundy"\] #view-recorded-session \{ --recorded-view-background: linear-gradient\(135deg, #9a3b5e, #742542\); \}/);
  assert.match(html, /\.recorded-card \.recorded-period-view:disabled \{ opacity: \.85; \}/);
  assert.match(html, /class="button button-primary recorded-period-view" id="view-recorded-session" type="button" disabled>View<\/button>/);
});

test("Recorded Stock Opname filters archives by year, month, and week", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.doesNotMatch(html, /Buka kembali lembar Scan Layout, Result SO, dan Rekap Selisih dari sesi yang telah selesai\./);
  assert.match(html, /class="table-title">Arsip Stok Opname<\/div>/);
  assert.match(html, /\.dashboard-top-row \.recorded-card \.table-title \{ font-size: 18px;/);
  assert.match(html, /<span>Tahun<\/span>\$\{renderScheduleDropdown\("recorded-year-trigger", "Pilih tahun"[^]*?id="recorded-period-year"/);
  assert.match(html, /\.recorded-period-controls \{ display: grid; gap: 7px; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
  assert.match(html, /\.recorded-period-controls \.auth-field > span \{ color: #e2f3ec; font-size: 9px; font-weight: 800; letter-spacing: \.55px; text-align: center; text-transform: uppercase; \}/);
  assert.match(html, /\.recorded-period-controls \.recorded-period-view \{ grid-column: 1 \/ -1; justify-self: center;/);

  const yearHelperStart = html.indexOf("    function archivedSessionYear(session)");
  const yearHelperEnd = html.indexOf("\n    function archivedSessionWeek", yearHelperStart);
  assert.ok(yearHelperStart >= 0 && yearHelperEnd > yearHelperStart, "archive year helper should exist");
  const archivedSessionYear = vm.runInNewContext(
    `${html.slice(yearHelperStart, yearHelperEnd)}; archivedSessionYear;`,
    { Date },
  );
  assert.equal(archivedSessionYear({ finishedAt: "2025-03-01T10:00:00Z" }), "2025");
  assert.equal(archivedSessionYear({ snapshot: { activeSession: { finishedAt: "2024-12-01T10:00:00Z" } } }), "2024");

  const availabilityStart = html.indexOf("    function updateRecordedPeriodAvailability()");
  const showSessionStart = html.indexOf("    function showRecordedSession()", availabilityStart);
  const recordedPeriodActions = html.slice(availabilityStart, showSessionStart);
  assert.match(recordedPeriodActions, /archivedSessionYear\(session\) === year/);
  const showSessionEnd = html.indexOf("\n    function renderRecordedSessionPage", showSessionStart);
  assert.match(html.slice(showSessionStart, showSessionEnd), /archivedSessionYear\(item\) === year/);
});

test("login startup loads independent data in parallel and defers chat", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const startupStart = html.indexOf("    async function startAuthenticatedSession(");
  const startupEnd = html.indexOf("\n    async function saveSharedState", startupStart);
  assert.ok(startupStart >= 0 && startupEnd > startupStart, "authenticated startup should exist");
  const startup = html.slice(startupStart, startupEnd);

  assert.match(startup, /await Promise\.all\(\[\s*loadOfflineSyncCache\(session\.user\.id\),\s*initialStateResult \|\| readSharedState\(\)/);
  assert.match(startup, /await Promise\.all\(\[\s*restoreSegregationData\(session\.user\.id\),\s*restoreBrandSegregationData\(session\.user\.id\),\s*restoreSegregationSplitData\(session\.user\.id\)/);
  assert.match(startup, /currentPage = freshLogin \? "dashboard" : \(pageFromUrl\(\) \|\| restoreLastPage\(session\)\);/);
  const passwordSetupStart = html.indexOf("    async function saveNewPassword(");
  const passwordSetupEnd = html.indexOf("\n    async function signOut()", passwordSetupStart);
  assert.ok(passwordSetupStart >= 0 && passwordSetupEnd > passwordSetupStart, "password setup should finish login");
  assert.match(html.slice(passwordSetupStart, passwordSetupEnd), /startAuthenticatedSession\(authSession, true, initialStateResult\)/);
  assert.match(html, /startAuthenticatedSession\(data\.session, false, initialStateResult\)/);
  assert.doesNotMatch(startup, /await initializeSupabaseChat\(/);
  assert.match(startup, /unlockApp\(session\);\s*render\(\);\s*startSharedStateChannel\(\);\s*if \(isSupabaseChatBackend\) initializeSupabaseChatInBackground\(session\);/);
  assert.match(html, /function initializeSupabaseChatInBackground\(session\)/);
});

test("page banners and action buttons share theme-aware shadows", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.layout-page-head, \.result-page-head, \.archive-page-head, \.master-page-head, \.recap-page-head, \.dashboard-hero, \.schedule-overview, \.session-strip, \.result-session-strip, \.recorded-archive-head, \.recorded-card, \.about-intro \{\s*box-shadow: 0 3px 7px/);
  assert.match(html, /\.button:not\(:disabled\):not\(\.button-primary\):not\(\.finish-opname-button\) \{ box-shadow:/);
  assert.match(html, /html\[data-theme="dark"\] \.button:not\(:disabled\):not\(\.button-primary\):not\(\.finish-opname-button\) \{ box-shadow:/);
  assert.match(html, /html\[data-theme="dark"\] \.recorded-archive-head,[\s\S]*?html\[data-theme="dark"\] \.about-intro \{\s*box-shadow: 0 3px 7px/);
});

test("schedule sessions use two columns on wide screens and stack on narrow screens", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.schedule-grid \{ display: grid; gap: 10px; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
  assert.match(html, /@media \(max-width: 760px\) \{[\s\S]*?\.schedule-grid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

test("a revoked staff session is detected by the authenticated presence heartbeat", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const client = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  assert.match(client, /const PRESENCE_HEARTBEAT_INTERVAL_MS = 15_000;/);
  assert.match(client, /invalidateSession\(session\?\.access_token, error\)/);
  assert.match(html, /onlineUsersPresenceChannel\.refreshPresence\(\)/);
  assert.match(html, /if \(event === "SIGNED_OUT"\) \{[\s\S]*?lockApp\(\);/);
});

test("schedule card fields reflow when a card is narrow in a two-column grid", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.schedule-card \{[^}]*container-type: inline-size;/);
  assert.match(html, /@container \(max-width: 520px\) \{\s*\.schedule-brand-fields \{[^}]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\); \}\s*\.schedule-brand-field:first-child \{ grid-column: 1 \/ -1; \}/);
  assert.match(html, /@container \(max-width: 520px\) \{[\s\S]*?\.schedule-pics \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}\s*\.schedule-start-button \{ grid-column: 1 \/ -1; min-height: 52px; width: 100%; \}/);
});

test("the Schedule add-session button occupies the next grid slot", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const rendererStart = html.indexOf("    function renderWorkspaceSchedule()");
  const rendererEnd = html.indexOf("\n    function updateWorkspaceCountMode", rendererStart);
  const renderer = html.slice(rendererStart, rendererEnd);
  const gridStart = renderer.indexOf('<section class="schedule-grid"');
  const gridEnd = renderer.indexOf("</section>", gridStart);
  const addButtonSlot = renderer.indexOf('<div class="schedule-add-row">${addButton}</div>', gridStart);
  assert.ok(gridStart >= 0 && addButtonSlot > gridStart && addButtonSlot < gridEnd, "add-session button should be inside the schedule grid");
});

test("the Scan and Manual add-rack button occupies the next rack grid slot", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const rendererStart = html.indexOf("    function renderLayouts()");
  const rendererEnd = html.indexOf("\n    function addRack()", rendererStart);
  const renderer = html.slice(rendererStart, rendererEnd);
  assert.match(renderer, /`<section class="layout-grid">\$\{cards \|\|[\s\S]*?\}\$\{addRackSlot\}<\/section>`/);
  assert.match(renderer, /const addRackSlot = hasUploadedVef\s*\? `<div class="layout-add-rack-slot">\$\{addRackButton\}<\/div>`/);
  assert.match(html, /\.layout-add-rack-slot \{[^}]*display: flex;[^}]*min-height: 180px;/);
});

test("scan refresh keeps the workspace section navigation visible", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const refreshStart = html.indexOf("    function refreshCountEntryView()");
  const refreshEnd = html.indexOf("\n    function bindLayoutEntryActions", refreshStart);
  const refresh = html.slice(refreshStart, refreshEnd);
  const insertTabsPosition = refresh.indexOf("topline?.insertAdjacentHTML(\"afterend\", workspaceTabs)");
  const morphPosition = refresh.indexOf("morphDomChildren(main, template.content)");
  assert.ok(
    refresh.includes("const workspaceTabs = renderActiveWorkspaceTabs();")
      && insertTabsPosition >= 0
      && insertTabsPosition < morphPosition,
    "incremental scan and manual updates must render workspace tabs before morphing the page"
  );
});

test("the selected workspace tab shows a static round aqua LED without a decorative outline", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.workspace-section-tab\[aria-current="page"\]::after \{[\s\S]*?background: #8ffff8;[\s\S]*?border-radius: 50%;[\s\S]*?box-shadow: 0 0 5px 1px rgba\(143,255,248,\.75\);[\s\S]*?height: 7px;[\s\S]*?width: 7px;/);
  assert.doesNotMatch(html, /workspace-tab-led-pulse|\.workspace-section-tab\[aria-current="page"\]::after\s*\{[^}]*animation:/);
  assert.doesNotMatch(html, /\.workspace-section-tab\[aria-current="page"\] \{[^}]*outline:/);
  assert.match(html, /\.workspace-section-tabs \.workspace-section-tab:focus-visible \{ outline: 2px solid #fff;/);
});

test("active workspace tabs stay separated from the banner", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /\.workspace-section-tabs \.workspace-section-tab \{ border-radius: 12px; color: #fff;/);
  assert.match(html, /\.workspace-section-tab\[aria-current="page"\] \{ box-shadow: 0 7px 20px rgba\(12,56,43,\.25\); filter: brightness\(\.9\); position: relative; \}/);
  assert.match(html, /\.workspace-section-tabs \{[^}]*margin: 0 0 2px;[^}]*padding: 5px 0;/);
  assert.doesNotMatch(html, /workspace-section-tab-join|workspace-tab-banner|workspace-tab-surface|workspaceBannerStartColor|syncWorkspaceSectionTabsScrollState|has-workspace-section-tabs/);
});

test("maximized rack cards stay above the dimming overlay when quantity-matched", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const matchedCardRule = html.indexOf(".layout-card[data-layout-card].quantity-matched");
  const maximizedZIndexRule = html.indexOf(".layout-card.rack-card-maximized[data-layout-card]");
  assert.match(html, /html\.rack-card-maximized::before \{[^}]*z-index: 999;/);
  assert.match(html, /\.layout-card\.rack-card-maximized \{[^}]*position: fixed;[^}]*z-index: 1000;/);
  assert.match(html, /\.layout-card\.rack-card-maximized\[data-layout-card\],\s*\.layout-card\.rack-card-maximized\[data-recorded-layout\] \{ z-index: 1000; \}/);
  assert.ok(matchedCardRule >= 0 && maximizedZIndexRule > matchedCardRule, "the maximized-card stacking override must follow the quantity-match z-index rule");
});

test("Recap quantities open their VEF and transaction details", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const recapStart = html.indexOf("    function renderRecap()");
  const recapEnd = html.indexOf("\n    function auditFilterPattern", recapStart);
  assert.ok(recapStart >= 0 && recapEnd > recapStart, "Recap renderer should exist");
  const recap = html.slice(recapStart, recapEnd);

  assert.match(recap, /data-open-active-master="\$\{escapeHtml\(product\.id\)\}"/);
  assert.match(recap, /data-recorded-entry="scan" data-product-id="\$\{escapeHtml\(product\.id\)\}"/);
  assert.match(recap, /data-recorded-entry="manual" data-product-id="\$\{escapeHtml\(product\.id\)\}"/);
  assert.match(recap, /data-inbound-product="\$\{escapeHtml\(product\.id\)\}"/);
  assert.match(recap, /data-pj-product="\$\{escapeHtml\(product\.id\)\}"/);
  assert.match(html, /function openActiveMasterProduct\(productId\)/);
});

test("Recorded Reconciliation print shows rack breakdowns and transaction notes", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const printSheetStart = html.indexOf("    function renderRecordedSheet(session, sheet, printMode = false)");
  const printSheetEnd = html.indexOf("\n    function handleRecordedBrandChange", printSheetStart);
  assert.ok(printSheetStart >= 0 && printSheetEnd > printSheetStart, "Recorded sheet renderer should exist");
  const printSheet = html.slice(printSheetStart, printSheetEnd);

  assert.match(printSheet, /print-recorded-item-code/);
  assert.match(printSheet, /print-recorded-item-name/);
  assert.match(printSheet, /print-recorded-transaction-summary">Scan : \$\{renderRecordedPrintRackBreakdown\(scanSummary\)\}/);
  assert.match(printSheet, /print-recorded-transaction-summary">Manual : \$\{renderRecordedPrintRackBreakdown\(manualSummary\)\}/);
  assert.match(printSheet, /PJ\/\$\{escapeHtml\(entry\.invoiceNumber \|\| "-"\)\} : <strong class="print-recorded-quantity">\$\{formatNumber\(Number\(entry\.quantity \|\| 0\)\)\} Pcs<\/strong>/);
  assert.match(printSheet, /Inbound\/Retur\/\$\{escapeHtml\(entry\.referenceNumber \|\| "-"\)\} : <strong class="print-recorded-quantity">\$\{formatNumber\(Number\(entry\.quantity \|\| 0\)\)\} Pcs<\/strong>/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation \.print-recorded-item-code \{ color: #124a41 !important; font-size: 9px;/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation \.print-recorded-item-name \{ color: #17211d !important; font-size: 8px;/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation \.print-recorded-transaction-note \{ color: #742542 !important; display: block; font-size: 7px; font-weight: 400;/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation \.print-recorded-quantity \{ color: #742542 !important; font-weight: 700; \}/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation td:nth-child\(3\),\s*#print-session-root \.print-recorded-reconciliation td:nth-child\(n\+4\):nth-child\(-n\+10\) \{ font-size: 9px; \}/);
  assert.match(html, /body:not\(\.printing-session\):not\(\.auth-locked\) \.print-reconciliation-live-table \.product-sku \{ color: #124a41 !important; font-size: 9px; \}/);
  assert.match(html, /body:not\(\.printing-session\):not\(\.auth-locked\) \.print-reconciliation-live-table \.product-name \{ font-size: 8px; \}/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation \.print-recorded-item \{ column-gap: 14px; display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); min-width: 0; row-gap: 1px; \}/);
  assert.match(html, /#print-session-root \.print-recorded-reconciliation \.print-recorded-item-code,\s*#print-session-root \.print-recorded-reconciliation \.print-recorded-item-name \{ grid-column: 1 \/ -1; \}/);
});

test("printed rack breakdowns total quantities per numbered rack", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const helperStart = html.indexOf("    function recordedPrintRackBreakdown(");
  const helperEnd = html.indexOf("\n    function renderRecordedSheet", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "Rack breakdown helper should exist");
  const helpers = vm.runInNewContext(
    `${html.slice(helperStart, helperEnd)}; ({ recordedPrintRackBreakdown, renderRecordedPrintRackBreakdown });`,
    {
      escapeHtml: (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]),
      formatNumber: (value) => new Intl.NumberFormat("id-ID").format(value)
    },
  );
  const renderBreakdown = helpers.recordedPrintRackBreakdown;
  const snapshot = { layoutNumbers: { first: "1", third: "3" } };
  const scanEntries = [
    { layout: "third" },
    { layout: "first" },
    { layout: "third" },
    { layout: "third" },
    { layout: "third" },
    { layout: "third" },
    { layout: "first" },
  ];
  assert.equal(
    renderBreakdown(scanEntries, snapshot, () => 1),
    "Rack 1 (2 Pcs), Rack 3 (5 Pcs)",
  );
  assert.equal(
    renderBreakdown([{ layout: "third", quantity: 60 }], snapshot, (entry) => entry.quantity),
    "Rack 3 (60 Pcs)",
  );
  assert.equal(renderBreakdown([], snapshot, () => 1), "-");
  assert.equal(
    helpers.renderRecordedPrintRackBreakdown("Rack 1 (2 Pcs), Rack 3 (60 Pcs)"),
    'Rack 1 <strong class="print-recorded-quantity">(2 Pcs)</strong>, Rack 3 <strong class="print-recorded-quantity">(60 Pcs)</strong>',
  );
  assert.equal(
    helpers.renderRecordedPrintRackBreakdown("<img> (5 Pcs)"),
    '&lt;img&gt; <strong class="print-recorded-quantity">(5 Pcs)</strong>',
  );
});

test("English translations cover dialog and dynamic audit text", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const translations = html.match(/const LANGUAGE_TRANSLATIONS = Object\.freeze\((\{[\s\S]*?\})\);/)?.[1];
  const runtimeStart = html.indexOf("const languageTranslationEntries =");
  const runtimeEnd = html.indexOf("\n    function translateDocument", runtimeStart);
  assert.ok(translations, "language translations should exist");
  assert.ok(runtimeStart >= 0 && runtimeEnd > runtimeStart, "translation runtime should exist");

  const translationRuntime = html.slice(runtimeStart, runtimeEnd);
  const translator = vm.runInNewContext(`
    const LANGUAGE_TRANSLATIONS = (${translations});
    let currentLanguage = "en";
    ${translationRuntime}
    ({ translateText, setLanguage(language) { currentLanguage = language; } });
  `);

  assert.equal(translator.translateText("Selesaikan stock opname?"), "Finish Stock Opname?");
  assert.equal(translator.translateText("Masuk Akun"), "Login Account");
  assert.equal(translator.translateText("Arsip Stok Opname"), "Stock Opname Archive");
  assert.match(
    translator.translateText("Tambahkan kartu jadwal, lalu pilih Nama Brand dan PIC 1/PIC 2 dari Data Resource. Tentukan bulan, week, dan mode hitung laptop saja atau semua item; nama brand dan kedua PIC wajib diisi sebelum sesi dimulai. Pada layar lebar kartu tampil dua kolom dan pada layar sempit tersusun satu kolom. Tombol Tambah Sesi menempati slot berikutnya. Mulai Stock Opname membuka Master VEF; setelah sesi berjalan, tombol berubah menjadi Lihat Stok Opname dan membuka Scan & Manual. Staf dapat menghapus sesi miliknya sendiri jika belum ada scan, input manual, atau data unggahan. Setelah SO selesai, hasil diarsipkan dan kartu jadwal dihapus."),
    /select a brand \/ warehouse and PIC 1\/PIC 2 from Data Resources/
  );
  assert.match(
    translator.translateText("Gunakan Buka sesi untuk meninjau workbook sumber, rincian setiap rack, input manual, seluruh item Result SO, daftar invoice PJ, dan Rekap Selisih. Ekspor Excel mengikuti template tujuh sheet beserta format tabel; judul dan logo di Result SO mengikuti nama brand/gudang sesi. Print menyusun laporan untuk dicetak atau disimpan sebagai PDF. Arsip tetap tersedia setelah kartu jadwal dihapus seusai sesi selesai."),
    /Use Open session to review the source workbook/
  );
  assert.match(
    translator.translateText("Buat akun staf, reset password, aktifkan atau nonaktifkan akses, dan logout staf dari semua sesi aktif. Saat Owner memilih Logout, halaman staf yang sedang terbuka otomatis kembali ke layar login."),
    /sign staff out of all active sessions/
  );
  assert.equal(
    translator.translateText("Menampilkan 3 dari 9 catatan audit, pilih Muat lebih banyak untuk melanjutkan."),
    "Showing 3 of 9 audit records, select Load more to continue."
  );
  translator.setLanguage("id");
  assert.equal(translator.translateText("Selesaikan stock opname?"), "Selesaikan stock opname?");
});

test("active-session Schedule submenu stays visible in the mobile navigation drawer", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(
    html,
    /html\.mobile-drawer-enabled \.app-shell > \.sidebar \.active-session-submenu:not\(\[hidden\]\) \{ display: grid !important; \}/,
  );
});

test("Segregation is grouped under Tools between Workspace and Archive", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const workspaceNavStart = html.indexOf('<nav class="nav-list compact-sidebar-nav" aria-label="Navigasi utama">');
  const workspaceNavEnd = html.indexOf("</nav>", workspaceNavStart);
  const toolsLabel = html.indexOf('<div class="nav-label">Tools</div>');
  const toolsNavStart = html.indexOf('<nav class="nav-list compact-sidebar-nav" aria-label="Tools">');
  const toolsNavEnd = html.indexOf("</nav>", toolsNavStart);
  const archiveNavStart = html.indexOf('<nav class="nav-list compact-sidebar-nav" aria-label="Arsip stock opname">');
  const archiveNavEnd = html.indexOf("</nav>", archiveNavStart);
  const helpNavStart = html.indexOf('<nav class="nav-list compact-sidebar-nav" aria-label="Bantuan">');
  const helpNavEnd = html.indexOf("</nav>", helpNavStart);
  const workspaceNav = html.slice(workspaceNavStart, workspaceNavEnd);
  const toolsNav = html.slice(toolsNavStart, toolsNavEnd);
  const archiveNav = html.slice(archiveNavStart, archiveNavEnd);
  const helpNav = html.slice(helpNavStart, helpNavEnd);

  assert.ok(workspaceNavStart >= 0 && workspaceNavEnd > workspaceNavStart);
  assert.ok(toolsLabel > workspaceNavEnd && toolsNavStart > toolsLabel && toolsNavEnd > toolsNavStart);
  assert.ok(archiveNavStart > toolsNavEnd);
  assert.match(toolsNav, /data-page="segregation"/);
  assert.doesNotMatch(workspaceNav, /data-page="segregation"/);
  assert.match(archiveNav, /data-page="history"[\s\S]*data-page="completed-sessions"/);
  assert.doesNotMatch(archiveNav, /data-page="segregation"/);
  assert.ok(helpNavStart > archiveNavEnd);
  assert.match(helpNav, /data-page="about"[\s\S]*data-page="about-info"/);
});

test("Apps Script client automatically obtains and stores an invited Google session", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let successHandler;
  let storedSession = null;
  const session = {
    access_token: "google-session-token",
    user: { id: "staff-1", user_metadata: { username: "staff1" } }
  };
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      const body = envelope.path === "/api/health"
        ? { provider: "apps-script", chunkedFiles: true, pollingRealtime: true }
        : { data: { session } };
      successHandler({ status: 200, body });
    }
  };
  const storage = {
    getItem() { return storedSession; },
    setItem(_key, value) { storedSession = value; },
    removeItem() { storedSession = null; }
  };
  const context = {
    atob,
    btoa,
    Blob,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient();
  const result = await client.auth.getSession();
  assert.equal(result.error, null);
  assert.equal(result.data.session.access_token, "google-session-token");
  assert.deepEqual(requests.map((request) => request.path), ["/api/health", "/api/auth/google-session"]);
  assert.equal(JSON.parse(storedSession).access_token, "google-session-token");
});

test("Apps Script password login stores the returned session without a second API call", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let storedSession = null;
  const storage = {
    getItem() { return storedSession; },
    setItem(_key, value) { storedSession = value; },
    removeItem() { storedSession = null; }
  };
  const context = {
    atob,
    btoa,
    Blob,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: {
      withSuccessHandler() { return this; },
      withFailureHandler() { return this; },
      clientApiCall(envelope) { requests.push(envelope); }
    } } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient();
  const loginSession = {
    access_token: "password-session-token",
    refresh_token: "password-session-token",
    expires_at: 4_000_000_000,
    user: { id: "staff-1", app_metadata: { role: "staff" } }
  };
  const result = await client.auth.setSession(loginSession);

  assert.equal(result.error, null);
  assert.deepEqual(JSON.parse(storedSession), loginSession);
  assert.deepEqual(requests, []);
});

test("revoked staff sessions clear local auth when presence is rejected", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  const events = [];
  let successHandler;
  let storedSession = JSON.stringify({ access_token: "revoked-staff-token", user: { id: "staff-1" } });
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      if (envelope.path === "/api/health") {
        successHandler({ status: 200, body: { provider: "apps-script", authMode: "password" } });
      } else {
        successHandler({ status: 401, body: { code: "AUTH_REQUIRED", message: "Sesi login tidak berlaku." } });
      }
    }
  };
  const storage = {
    getItem() { return storedSession; },
    setItem(_key, value) { storedSession = value; },
    removeItem() { storedSession = null; }
  };
  const context = {
    atob,
    btoa,
    Blob,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient();
  client.auth.onAuthStateChange((event, session) => events.push({ event, session }));
  const result = await client.channel("test-presence").track({ username: "staff1", name: "Staff 1" });

  assert.equal(result, "error");
  assert.equal(storedSession, null);
  assert.deepEqual(events.map(({ event }) => event), ["SIGNED_OUT"]);
  assert.deepEqual(requests.map(({ path }) => path), ["/api/health", "/api/realtime/presence"]);
});

test("Apps Script password mode leaves the login form available without auto-signing in", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let successHandler;
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      successHandler({
        status: 200,
        body: envelope.path === "/api/health"
          ? { provider: "apps-script", authMode: "password" }
          : {}
      });
    }
  };
  const context = {
    atob,
    btoa,
    Blob,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient({
    auth: { storage: { getItem: () => null, setItem() {}, removeItem() {} } }
  });
  const result = await client.auth.getSession();
  assert.equal(result.error, null);
  assert.equal(result.data.session, null);
  assert.deepEqual(requests.map((request) => request.path), ["/api/health"]);
});

test("Apps Script shared-state requests gzip the payload and decode the response", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let successHandler;
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      if (envelope.path === "/api/health") {
        successHandler({ status: 200, body: { provider: "apps-script", chunkedFiles: true } });
        return;
      }
      const stateValues = JSON.parse(gunzipSync(Buffer.from(envelope.body.valuesGzipBase64, "base64")).toString("utf8"));
      assert.equal(stateValues.data.sessions[0].snapshot.payload.length, 1100000);
      const result = { data: { id: "stock-opname-team", version: 3 }, count: 1 };
      successHandler({
        status: 200,
        body: {
          encoding: "gzip-base64-json",
          payload: gzipSync(Buffer.from(JSON.stringify(result))).toString("base64")
        }
      });
    }
  };
  const context = {
    atob,
    btoa,
    Blob,
    CompressionStream,
    DecompressionStream,
    Response,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient({
    auth: { storage: { getItem: () => JSON.stringify({ access_token: "test-token" }), setItem() {}, removeItem() {} } }
  });
  const result = await client.from("stock_opname_state")
    .update({ data: { sessions: [{ id: "archive-session", snapshot: { payload: "x".repeat(1100000) } }] } })
    .eq("id", "stock-opname-team")
    .eq("version", 2)
    .maybeSingle();

  assert.equal(result.error, null);
  assert.equal(result.data.version, 3);
  assert.deepEqual(requests.map((request) => request.path), ["/api/health", "/api/state"]);
  assert.equal(requests[1].body.action, "update");
  assert.equal(requests[1].body.filters.length, 2);
});

test("Apps Script login decodes its bundled initial workspace state", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let successHandler;
  const initialState = { id: "stock-opname-team", data: { workspaces: [{ id: "workspace-1" }] }, version: 7 };
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      if (envelope.path === "/api/health") {
        successHandler({ status: 200, body: { provider: "apps-script", authMode: "password" } });
        return;
      }
      successHandler({
        status: 200,
        body: {
          access_token: "new-session-token",
          refresh_token: "new-session-token",
          expires_at: 4_000_000_000,
          user: { id: "owner-1" },
          initial_state: {
            encoding: "gzip-base64-json",
            payload: gzipSync(Buffer.from(JSON.stringify({ data: initialState, count: 1 }))).toString("base64")
          }
        }
      });
    }
  };
  const context = {
    atob,
    btoa,
    Blob,
    DecompressionStream,
    Response,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient({
    auth: { storage: { getItem: () => null, setItem() {}, removeItem() {} } }
  });
  const result = await client.functions.invoke("login-with-username", {
    body: { action: "sign-in", username: "owner", password: "password" }
  });

  assert.equal(result.error, null);
  assert.deepEqual(JSON.parse(JSON.stringify(result.data.initial_state)), initialState);
  assert.deepEqual(requests.map((request) => request.path), ["/api/health", "/api/functions/login-with-username"]);
});

test("Apps Script HTML stays within the payload limit and contains the complete auth startup", () => {
  const root = path.join(__dirname, "..");
  execFileSync(process.execPath, [path.join(root, "apps-script", "build-html.js")], {
    cwd: root,
    stdio: "ignore"
  });
  const html = fs.readFileSync(path.join(root, "apps-script", "Index.html"), "utf8");
  const exportTemplateScript = fs.readFileSync(path.join(root, "apps-script", "ExportTemplate.gs"), "utf8");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((match) => !/\bsrc\s*=/.test(match[1]));
  const appChunks = scripts
    .filter((match) => match[1].includes("data-gas-app-script"))
    .map((match) => JSON.parse(match[2]));
  const appScript = appChunks.join("");

  assert.ok(Buffer.byteLength(html) < 2 * 1024 * 1024, "generated Apps Script HTML must remain below 2 MiB");
  assert.match(exportTemplateScript, /function getStockOpnameExportTemplate\(\)/);
  assert.match(exportTemplateScript, /return \{"templateBase64":"[A-Za-z0-9+/=]+","warehouseLogoBase64":"[A-Za-z0-9+/=]+"\};/);
  assert.match(exportTemplateScript, /function getStockOpnameExportBrandLogo\(domain\)/);
  assert.ok(appScript.includes("supabaseClient.auth.getSession()"), "generated UI must include the final session bootstrap");
  assert.ok(appScript.includes(">↑ Unggah VEF</button>"), "the Master VEF upload button must use the VEF label");
  assert.ok(
    appScript.includes('"Hapus semua data master VEF?": "Delete all VEF Master data?"'),
    "generated UI must retain the English translation dictionary",
  );
  assert.ok(
    appScript.includes('button.classList.toggle("is-refreshing", appDataRefreshInProgress)')
      && appScript.includes('syncRefreshAppButton(main.querySelector("[data-refresh-app]"))')
      && appScript.includes("while (outcome === \"queued\")")
      && appScript.includes("await waitForSharedStateSyncIdle()"),
    "the refresh spinner must persist through renders and queued syncs"
  );
  assert.ok(
    html.includes('.refresh-app-button::before { background-color: var(--green);')
      && html.includes('-webkit-mask: url("data:image/png;base64,')
      && html.includes(".refresh-app-button.is-refreshing::before { animation: app-refresh-spin .8s linear infinite; }"),
    "Apps Script must tint the inlined refresh icon with the active theme and rotate it while refreshing"
  );
  assert.ok(
    html.includes(".refresh-app-button { align-items: center; background: transparent;")
      && html.includes(".refresh-app-button.is-refreshing { background: transparent;"),
    "the refresh icon must have no background when idle or spinning"
  );
  const renderProductsStart = appScript.indexOf("function renderProducts()");
  const renderProductsEnd = appScript.indexOf("function renderManualProductOptions", renderProductsStart);
  const renderProducts = appScript.slice(renderProductsStart, renderProductsEnd);
  const startScanButtonPosition = renderProducts.indexOf('class="button finish-opname-button master-start-scan-button"');
  const warehouseSummaryPosition = renderProducts.indexOf('class="master-warehouse-summary"');
  assert.ok(
    startScanButtonPosition >= 0 && warehouseSummaryPosition >= 0 && startScanButtonPosition < warehouseSummaryPosition,
    "the Master VEF scan button must appear in the banner before the warehouse summary"
  );
  assert.ok(
    renderProducts.includes("const canReplaceInvalidMaster = canReplaceInvalidActiveMaster();")
      && renderProducts.includes("hasUploadedMaster && !canReplaceInvalidMaster")
      && renderProducts.includes("hasReadyMaster ?"),
    "an uploaded workbook without serials must be replaceable but must not enable scanning"
  );
  const importWorkbookStart = appScript.indexOf("async function importWorkbook(event)");
  const importWorkbookEnd = appScript.indexOf("function openFinishDialog()", importWorkbookStart);
  const importWorkbook = appScript.slice(importWorkbookStart, importWorkbookEnd);
  const serialValidationPosition = importWorkbook.indexOf('if (!Object.keys(serialMaster).length)');
  const archiveUploadPosition = importWorkbook.indexOf("await uploadWorkbookArchive(file, newSession.id");
  assert.ok(
    serialValidationPosition >= 0 && serialValidationPosition < archiveUploadPosition,
    "a workbook without valid serial numbers must be rejected before its archive is uploaded"
  );
  assert.ok(
    importWorkbook.includes("if (!uploadDataValidated) return;")
      && !importWorkbook.includes("uploadWorkspace.uploadActivityAt = new Date().toISOString();")
      && importWorkbook.indexOf("activeWorkspace().scheduleOwnerUserId = authSession.user.id;") > archiveUploadPosition,
    "invalid workbook attempts must not reserve or mutate session ownership"
  );
  const ownershipStart = appScript.indexOf("function workspaceIsOwnedByCurrentUser(workspace)");
  const ownershipEnd = appScript.indexOf("function workspacePICNames(workspace)", ownershipStart);
  const isWorkspaceOwner = new Function(
    "authSession",
    `${appScript.slice(ownershipStart, ownershipEnd)}; return workspaceIsOwnedByCurrentUser;`
  )({ user: { id: "schedule-owner" } });
  assert.equal(
    isWorkspaceOwner({
      scheduleOwnerUserId: "schedule-owner",
      data: { activeSession: { createdByUserId: "failed-uploader" } }
    }),
    true,
    "the original schedule owner must retain access if a failed upload changed the session creator"
  );
  const workDataStart = appScript.indexOf("function workspaceHasSessionWorkData(workspace)");
  const workDataEnd = appScript.indexOf("function canDeleteEmptyActiveWorkspace(workspace)", workDataStart);
  const hasWorkspaceWorkData = new Function(
    "state",
    `${appScript.slice(workDataStart, workDataEnd)}; return workspaceHasSessionWorkData;`
  )({ workbookFiles: [] });
  assert.equal(
    hasWorkspaceWorkData({
      uploadActivityAt: "2026-12-21T00:00:00.000Z",
      data: { activeSession: { id: "failed-session" } }
    }),
    false,
    "an upload attempt timestamp alone must not prevent deleting a failed empty session"
  );
  const invalidMasterStart = appScript.indexOf("function workspaceHasInvalidMasterOnly(workspace)");
  const invalidMasterEnd = appScript.indexOf("function canDeleteEmptyActiveWorkspace(workspace)", invalidMasterStart);
  const isInvalidMasterOnly = new Function(
    "state",
    `${appScript.slice(invalidMasterStart, invalidMasterEnd)}; return workspaceHasInvalidMasterOnly;`
  )({
    currentWorkspaceId: "workspace-1",
    workbookFiles: [{ sessionId: "session-1" }]
  });
  const invalidWorkspace = {
    id: "workspace-1",
    data: {
      activeSession: { id: "session-1", status: "active" },
      products: [{ id: "item-1" }],
      serialMaster: {},
      scanEvents: [],
      manualEntries: [],
      pjEntries: [],
      inboundEntries: [],
      layoutQuantities: {},
      layoutNumbers: {}
    }
  };
  assert.equal(isInvalidMasterOnly(invalidWorkspace), true);
  assert.equal(
    isInvalidMasterOnly({ ...invalidWorkspace, data: { ...invalidWorkspace.data, manualEntries: [{ id: "entry-1" }] } }),
    false,
    "a session with actual manual counts must not qualify for failed-upload cleanup"
  );
  assert.ok(
    html.includes(".master-page-head .master-start-scan-button { bottom: auto; left: calc(50% + 24px);"),
    "the Master VEF scan button must be offset to the right",
  );
  assert.ok(
    /\.session-actions \.button,\s*\.master-page-head \.master-start-scan-button \{ background: #c8e5d8; color: #16473e; \}/.test(html)
      && /\.session-actions \.finish-opname-button:not\(:hover\):not\(:focus-visible\):not\(:active\),\s*\.master-page-head \.master-start-scan-button:not\(:hover\):not\(:focus-visible\):not\(:active\) \{ color: #fff; \}/.test(html)
      && /\.session-actions \.button:hover,\s*\.session-actions \.finish-opname-button:hover:not\(:disabled\),\s*\.master-page-head \.master-start-scan-button:hover:not\(:disabled\) \{ background: #dbefe6; \}/.test(html)
      && /html\[data-theme="dark"\] \.session-actions \.button,\s*html\[data-theme="dark"\] \.master-page-head \.master-start-scan-button \{ background: #b7dfcd; color: #173d33; \}/.test(html)
      && /html\[data-theme="dark"\] \.session-actions \.button:hover,\s*html\[data-theme="dark"\] \.master-page-head \.master-start-scan-button:hover:not\(:disabled\) \{ background: #d0edde; \}/.test(html),
    "the Master VEF scan button must share the SO SELESAI colors in green light and dark themes",
  );
  assert.ok(html.includes("@supabase/supabase-js@2.120.0/dist/umd/supabase.js"), "Apps Script must load the pinned Supabase Realtime client");
  assert.ok(appScript.includes("function initializeSupabaseChat()"), "chat must initialize its independent Supabase client");
  assert.ok(appScript.includes("/api/chat/session"), "chat must obtain Supabase JWTs from authenticated Apps Script");
  assert.ok(
    appScript.includes('function loadChatNotificationAudio(sound = "ting")'),
    "chat notifications must load the selected MP3"
  );
  assert.ok(
    appScript.includes('const source = sound === "buble" ? "data:audio/mpeg;base64,')
      && appScript.includes(' : "data:audio/mpeg;base64,'),
    "Apps Script must embed both chat notification MP3s"
  );
  assert.ok(
    appScript.includes('playChatNotification(chatPanelOpen ? "buble" : "ting")'),
    "incoming messages must use the dialog sound when chat is open"
  );
  assert.ok(
    appScript.includes('const source = sound === "buble" ? "data:audio/mpeg;base64,'),
    "Apps Script must embed the dialog notification sound"
  );
  assert.ok(
    appScript.includes('chatToggleAlert ? "top-chat-button has-new-message" : "top-chat-button"'),
    "chat toggle highlight must use persistent alert state, independent of the expiring preview"
  );
  assert.ok(appScript.includes("chatToggleAlert = true;"), "incoming messages must activate the persistent chat toggle alert");
  assert.ok(appScript.includes("chatToggleAlert = false;\n          unlockChatAudio();"), "clicking the chat toggle must clear its alert");
  assert.ok(
    appScript.includes('currentToggle.classList.toggle("has-new-message", nextToggle.classList.contains("has-new-message"))'),
    "chat refreshes must apply the incoming-message highlight to the existing toggle"
  );
  assert.ok(html.includes("@keyframes chat-button-alert"), "new chat notifications must pulse the toggle red");
  assert.ok(
    html.includes("0%, 100% { border-color: transparent; }\n      50% { border-color: #ff1938; }"),
    "chat alert animation must blink only the button border"
  );
  assert.ok(
    html.includes(".top-chat-button.has-new-message { animation: none; border-color: #ff1938; opacity: 1; }"),
    "reduced-motion users must get a static border highlight"
  );
  assert.ok(
    !appScript.includes("      await loadSupabaseChatState();\n      const userId = authSession.user.id;"),
    "chat history must not be fetched in full before the Realtime subscription"
  );
  assert.ok(appScript.includes("await initialChatStateLoad"), "chat initialization must wait for its single initial history load");
  assert.ok(
    appScript.includes("if (chatPanelOpen && !chatArchiveOpen) scrollChatToLatest();"),
    "chat state loads must reveal the latest message when the active chat dialog is open"
  );
  assert.ok(
    appScript.includes('if (payload.eventType === "INSERT" && chatPanelOpen && !chatArchiveOpen) scrollChatToLatest();'),
    "incoming messages must bring an open active chat dialog to the latest message"
  );
  assert.ok(
    appScript.includes("pendingChanges.forEach((applyChange) => applyChange())"),
    "Realtime changes received during the initial history load must be replayed"
  );
  assert.ok(html.includes("#backend-server-settings[hidden]"), "Apps Script must keep the local server settings hidden");
  assert.ok(html.includes('id="archive-transfer-progress"'), "generated UI must include an archive transfer progress bar");
  assert.ok(html.includes('id="archive-transfer-sync-status"'), "generated UI must show archive sync status");
  assert.ok(appScript.includes("data-archive-sync-session"), "completed sessions must render an individual sync indicator");
  assert.ok(appScript.includes("function updateCompletedSessionSyncIndicators()"), "completed session sync indicators must refresh after saves");
  assert.ok(appScript.includes("waitForImportedArchiveSync(importedSessions)"), "archive import must wait for server sync confirmation");
  assert.ok(appScript.includes("ARCHIVE_SYNC_CONFIRMATION_TIMEOUT_MS"), "archive sync confirmation must not wait indefinitely");
  assert.ok(html.includes('fetchJson("/api/state"'), "Apps Script shared state must use the compressed transport");
  assert.ok(appScript.includes("STATE_TOO_LARGE"), "oversized shared state must have an actionable error message");
  assert.ok(
    Math.max(...scripts.map((script) => Buffer.byteLength(script[2]))) < 450 * 1024,
    "no inline script tag may exceed Apps Script's safe script-size budget"
  );
  scripts.forEach((script, index) => {
    if (!script[1].includes("data-gas-app-script")) {
      new vm.Script(script[2], { filename: `Index.html:inline-${index}` });
    }
  });
  new vm.Script(appScript, { filename: "Index.html:assembled-app" });
});

test("completed-session XLSX export fills the formatted seven-sheet template", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /function loadSessionExportExcelJs\(\)/);
  assert.match(html, /async function loadSessionExportTemplate\(\)/);
  assert.match(html, /async function exportCompletedSession\(sessionId\)/);
  assert.match(html, /notify\(`Ekspor Excel gagal: \$\{message\}`\)/);
  assert.match(html, /replaceSessionExportTableRows\(exportWorkbook\.getWorksheet\("Scan Layout"\), "Table2", scanRows\)/);
  assert.match(html, /replaceSessionExportTableRows\(resultSheet, "Table3", resultRows\)/);
  assert.match(html, /replaceSessionExportTableRows\(exportWorkbook\.getWorksheet\("Detail PJ"\), "Table4", pjRows\)/);
  assert.match(html, /replaceSessionExportTableRows\(exportWorkbook\.getWorksheet\("Inbound Retur"\), "Table6", inboundRows\)/);
  assert.match(html, /resultSheet\.getCell\("C1"\)\.value = sessionWorkspaceName;/);
  assert.doesNotMatch(html, /resultSheet\.getCell\("C1"\)\.value = products\.find\(\(product\) => product\.warehouse\)/);
  assert.match(html, /const sessionLogo = await loadSessionExportLogo\(sessionWorkspaceName, exportAssets\.warehouseLogo\)/);
  assert.match(html, /\.getStockOpnameExportBrandLogo\(domain\)/);
  assert.match(html, /resultSheet\.addImage\(sessionLogoId, "A1:B6"\)/);
  assert.match(html, /function workspaceBrandLogoSource\(name\)/);
  assert.match(html, /resultSheet\.getCell\("L3"\)\.value = quantityVariance;/);
  assert.match(html, /resultSheet\.getCell\("L4"\)\.value = itemVarianceCount;/);
});

test("Apps Script client replaces a session belonging to a different Google account", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let successHandler;
  let storedSession = JSON.stringify({ access_token: "previous-google-token" });
  const session = {
    access_token: "current-google-token",
    user: { id: "staff-2", user_metadata: { username: "staff2" } }
  };
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      if (envelope.path === "/api/auth/session") {
        successHandler({ status: 403, body: { code: "GOOGLE_IDENTITY_MISMATCH", message: "Account changed." } });
        return;
      }
      const body = envelope.path === "/api/health"
        ? { provider: "apps-script", chunkedFiles: true, pollingRealtime: true }
        : { data: { session } };
      successHandler({ status: 200, body });
    }
  };
  const storage = {
    getItem() { return storedSession; },
    setItem(_key, value) { storedSession = value; },
    removeItem() { storedSession = null; }
  };
  const context = {
    atob,
    btoa,
    Blob,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const result = await context.window.stockOpnameBackend.createClient().auth.getSession();
  assert.equal(result.error, null);
  assert.equal(result.data.session.access_token, "current-google-token");
  assert.deepEqual(requests.map((request) => request.path), [
    "/api/health",
    "/api/auth/session",
    "/api/auth/google-session"
  ]);
  assert.equal(JSON.parse(storedSession).access_token, "current-google-token");
});

test("Apps Script storage uploads are sent as proxy-sized chunks", async () => {
  const previousFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, options = {}) => {
    const requestUrl = new URL(url);
    requests.push({ url: requestUrl, options });
    if (requestUrl.pathname === "/api/health") {
      return Response.json({ provider: "apps-script", chunkedFiles: true, pollingRealtime: true });
    }
    if (requestUrl.pathname.endsWith("/upload/init")) return Response.json({ data: { uploadId: "upload-1" } });
    if (requestUrl.pathname.endsWith("/upload/complete")) return Response.json({ data: { path: "item.bin" } });
    if (requestUrl.pathname.endsWith("/upload/chunk")) return Response.json({ ok: true });
    throw new Error(`Unexpected request: ${requestUrl.pathname}`);
  };

  try {
    const client = makeClient();
    const file = new Blob([new Uint8Array(2 * 1024 * 1024 + 17)], { type: "application/octet-stream" });
    const progress = [];
    const result = await client.storage.from("bucket").upload("item.bin", file, {
      onUploadProgress: (value) => progress.push(value),
    });
    assert.deepEqual(result, { data: { path: "item.bin" } });
    const chunkRequests = requests.filter((request) => request.url.pathname.endsWith("/upload/chunk"));
    assert.equal(chunkRequests.length, 3);
    assert.deepEqual(chunkRequests.map((request) => request.options.body.size), [1024 * 1024, 1024 * 1024, 17]);
    const initRequest = requests.find((request) => request.url.pathname.endsWith("/upload/init"));
    assert.equal(initRequest.url.searchParams.get("bucket"), "bucket");
    assert.equal(initRequest.url.searchParams.get("path"), "item.bin");
    assert.deepEqual(progress, [1024 * 1024 / file.size, 2 * 1024 * 1024 / file.size, 1]);
  } finally {
    global.fetch = previousFetch;
  }
});

test("Apps Script storage downloads assemble authenticated chunks in order", async () => {
  const previousFetch = global.fetch;
  const offsets = [];
  global.fetch = async (url, options = {}) => {
    const requestUrl = new URL(url);
    if (requestUrl.pathname === "/api/health") {
      return Response.json({ provider: "apps-script", chunkedFiles: true, pollingRealtime: true });
    }
    if (requestUrl.searchParams.get("meta") === "1") {
      assert.equal(options.headers.Authorization, "Bearer test-token");
      return Response.json({ size: 5, chunkSize: 3, contentType: "application/octet-stream" });
    }
    const offset = Number(requestUrl.searchParams.get("offset"));
    offsets.push(offset);
    assert.equal(options.headers.Authorization, "Bearer test-token");
    return new Response(offset === 0 ? new Uint8Array([0, 1, 2]) : new Uint8Array([3, 4]));
  };

  try {
    const client = makeClient();
    const { data, error } = await client.storage.from("bucket").download("item.bin");
    assert.equal(error, null);
    assert.equal(data.size, 5);
    assert.deepEqual(offsets, [0, 3]);
    assert.deepEqual([...new Uint8Array(await data.arrayBuffer())], [0, 1, 2, 3, 4]);
  } finally {
    global.fetch = previousFetch;
  }
});

test("Apps Script realtime channels dispatch polled state changes", async () => {
  const previousFetch = global.fetch;
  const statuses = [];
  const updates = [];
  let channel;
  global.fetch = async (url, options = {}) => {
    const requestUrl = new URL(url);
    if (requestUrl.pathname === "/api/health") {
      return Response.json({ provider: "apps-script", chunkedFiles: true, pollingRealtime: true });
    }
    if (requestUrl.pathname === "/api/realtime/ticket") {
      return Response.json({ ticket: "poll-ticket", mode: "poll", version: 1 });
    }
    if (requestUrl.pathname === "/api/realtime/poll") {
      assert.equal(options.headers.get("Authorization"), "Bearer test-token");
      assert.equal(requestUrl.searchParams.get("version"), "1");
      return Response.json({
        version: 2,
        events: [{ type: "postgres_changes", payload: { new: { id: "stock-opname-team", version: 2 } } }],
      });
    }
    throw new Error(`Unexpected request: ${requestUrl.pathname}`);
  };

  try {
    const client = makeClient();
    channel = client.channel("stock-opname-state:stock-opname-team")
      .on("postgres_changes", { filter: "id=eq.stock-opname-team" }, (payload) => updates.push(payload));
    await channel.subscribe((status) => statuses.push(status));
    assert.deepEqual(statuses, ["SUBSCRIBED"]);
    assert.deepEqual(updates, [{ new: { id: "stock-opname-team", version: 2 } }]);
    assert.equal(channel.pollVersion, 2);
  } finally {
    await channel?.unsubscribe();
    global.fetch = previousFetch;
  }
});

test("presence polling hydrates existing users and accepts legacy sync events", async () => {
  const previousFetch = global.fetch;
  const updates = [];
  let channel;
  global.fetch = async (url) => {
    const requestUrl = new URL(url);
    if (requestUrl.pathname === "/api/health") {
      return Response.json({ provider: "apps-script", chunkedFiles: true, pollingRealtime: true });
    }
    if (requestUrl.pathname === "/api/realtime/ticket") {
      return Response.json({ ticket: "presence-ticket", mode: "poll", version: 0 });
    }
    if (requestUrl.pathname === "/api/realtime/poll") {
      return Response.json({
        version: 4,
        events: [{
          event: "sync",
          users: [
            { userId: "owner-id", username: "indra", name: "Indra" },
            { userId: "staff-id", username: "staff1", name: "Staff" }
          ]
        }]
      });
    }
    if (requestUrl.pathname === "/api/realtime/presence") return Response.json({ status: "ok" });
    throw new Error(`Unexpected request: ${requestUrl.pathname}`);
  };

  try {
    channel = makeClient().channel("online-users:stock-opname-team")
      .on("presence", { event: "sync" }, () => updates.push(channel.presenceState()));
    await channel.subscribe();

    assert.equal(updates.length, 1);
    assert.deepEqual(Object.keys(updates[0]).sort(), ["owner-id", "staff-id"]);
    assert.equal(updates[0]["owner-id"][0].username, "indra");
    assert.equal(updates[0]["staff-id"][0].username, "staff1");
  } finally {
    await channel?.unsubscribe();
    global.fetch = previousFetch;
  }
});

test("Apps Script online presence refreshes periodically and stops when unsubscribed", async () => {
  const previousFetch = global.fetch;
  const previousSetInterval = global.setInterval;
  const previousClearInterval = global.clearInterval;
  const requests = [];
  let heartbeatCallback;
  let heartbeatDelay;
  let heartbeatCleared = false;
  let channel;
  global.setInterval = (callback, delay) => {
    heartbeatCallback = callback;
    heartbeatDelay = delay;
    return 17;
  };
  global.clearInterval = (timer) => {
    if (timer === 17) heartbeatCleared = true;
    else previousClearInterval(timer);
  };
  global.fetch = async (url, options = {}) => {
    const requestUrl = new URL(url);
    requests.push({ path: requestUrl.pathname, method: options.method || "GET" });
    if (requestUrl.pathname === "/api/health") {
      return Response.json({ provider: "apps-script", chunkedFiles: true, pollingRealtime: true });
    }
    if (requestUrl.pathname === "/api/realtime/ticket") {
      return Response.json({ ticket: "presence-ticket", mode: "poll", version: 0 });
    }
    if (requestUrl.pathname === "/api/realtime/poll") return Response.json({ events: [], version: 0 });
    if (requestUrl.pathname === "/api/realtime/presence") return Response.json({ status: "ok" });
    throw new Error(`Unexpected request: ${requestUrl.pathname}`);
  };

  try {
    channel = makeClient().channel("online-users:stock-opname-team");
    const statuses = [];
    await channel.subscribe((status) => statuses.push(status));
    assert.deepEqual(statuses, ["SUBSCRIBED"]);
    assert.equal(await channel.track({ username: "staff", name: "Staff" }), "ok");
    assert.equal(heartbeatDelay, 15_000);
    assert.equal(requests.filter((request) => request.path === "/api/realtime/presence" && request.method === "POST").length, 1);
    await heartbeatCallback();
    assert.equal(requests.filter((request) => request.path === "/api/realtime/presence" && request.method === "POST").length, 2);

    await channel.unsubscribe();
    channel = null;
    assert.equal(heartbeatCleared, true);
    assert.equal(requests.filter((request) => request.path === "/api/realtime/presence" && request.method === "DELETE").length, 1);
  } finally {
    await channel?.unsubscribe();
    global.fetch = previousFetch;
    global.setInterval = previousSetInterval;
    global.clearInterval = previousClearInterval;
  }
});

test("Apps Script deployment sends API and binary upload calls through google.script.run", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "local-backend-client.js"), "utf8");
  const requests = [];
  let successHandler;
  const bridge = {
    withSuccessHandler(callback) { successHandler = callback; return this; },
    withFailureHandler() { return this; },
    clientApiCall(envelope) {
      requests.push(envelope);
      let body = { ok: true };
      if (envelope.path === "/api/health") body = { provider: "apps-script", chunkedFiles: true, pollingRealtime: true };
      if (envelope.path.startsWith("/api/storage/upload/init")) body = { data: { uploadId: "gas-upload" } };
      if (envelope.path.startsWith("/api/storage/upload/complete")) body = { data: { path: "item.bin" } };
      if (envelope.path.includes("/api/storage/download-authenticated?") && envelope.path.includes("meta=1")) {
        body = { size: 8, chunkSize: 4, contentType: "application/octet-stream" };
      }
      if (envelope.path.includes("/api/storage/download-authenticated?") && envelope.path.includes("offset=")) {
        const offset = Number(new URL(envelope.path, "https://script.googleusercontent.com").searchParams.get("offset"));
        body = { base64: Buffer.from(offset === 0 ? [0, 1, 2, 255] : [4, 5, 6, 7]).toString("base64") };
      }
      successHandler({ status: 200, body });
    }
  };
  const storage = {
    getItem() { return JSON.stringify({ access_token: "test-token", user: { id: "staff-1" } }); },
    setItem() {},
    removeItem() {}
  };
  const context = {
    atob,
    btoa,
    Blob,
    Headers,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
    console,
    location: { origin: "https://script.googleusercontent.com", href: "https://script.googleusercontent.com/macros/echo" },
    localStorage: storage,
    google: { script: { run: bridge } },
    window: { localStorage: storage }
  };
  vm.runInNewContext(source, context, { filename: "local-backend-client.js" });

  const client = context.window.stockOpnameBackend.createClient();
  const bytes = new Uint8Array([0, 1, 2, 255, 4, 5, 6, 7]);
  const result = await client.storage.from("bucket").upload("item.bin", new Blob([bytes]), { upsert: true });
  const downloadProgress = [];
  const downloaded = await client.storage.from("bucket").download("item.bin", {
    onDownloadProgress: (progress) => downloadProgress.push(progress)
  });

  assert.equal(context.window.stockOpnameBackend.isAppsScript(), true);
  assert.equal(result.data.path, "item.bin");
  assert.equal(downloaded.error, null);
  assert.deepEqual(downloadProgress, [0.5, 1]);
  assert.deepEqual([...new Uint8Array(await downloaded.data.arrayBuffer())], [...bytes]);
  const uploadChunk = requests.find((request) => request.path.startsWith("/api/storage/upload/chunk"));
  assert.equal(uploadChunk.method, "POST");
  assert.equal(uploadChunk.headers.authorization, "Bearer test-token");
  assert.equal(uploadChunk.body.base64, Buffer.from(bytes).toString("base64"));
});
