import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const adapter = await importBundledTypeScript("../src/next/live/liveCalendarDomAdapter.ts", import.meta.url);
const view = await importBundledTypeScript("../src/next/live/liveCalendarCueView.ts", import.meta.url);
const runtime = await importBundledTypeScript("../src/next/live/liveCalendarCueRuntime.ts", import.meta.url);
const fixture = await readFile(
    new URL("../dev/fixtures/next-live-shell/index.html", import.meta.url),
    "utf8"
);
const viewSource = await readFile(
    new URL("../src/next/live/liveCalendarCueView.ts", import.meta.url),
    "utf8"
);
const runtimeSource = await readFile(
    new URL("../src/next/live/liveCalendarCueRuntime.ts", import.meta.url),
    "utf8"
);

assert.equal(adapter.parseStayDateFromCalendarTestId("calendar-date-2026-08-12"), "2026-08-12");
assert.equal(adapter.parseStayDateFromCalendarTestId("calendar-date-2026-02-29"), null);
assert.equal(adapter.parseStayDateFromCalendarTestId("calendar-date-2024-02-29"), "2024-02-29");
assert.equal(adapter.parseStayDateFromCalendarTestId("room-num-2026-08-12"), null);
assert.equal(adapter.parseStayDateFromCalendarTestId("calendar-date-2026-8-12"), null);

assert.equal(runtime.isLiveCalendarRoute("/"), true);
assert.equal(runtime.isLiveCalendarRoute(""), true);
assert.equal(runtime.isLiveCalendarRoute("/analyze/2026-08-12"), false);
assert.equal(runtime.isLiveCalendarRoute("/monthly-progress/2026-08"), false);
assert.equal(
    adapter.hasLiveFacilityContextLabel(["施設A（mock）", "メニュー"], "施設A（mock）"),
    true
);
assert.equal(
    adapter.hasLiveFacilityContextLabel(["施設B（mock）", "メニュー"], "施設A（mock）"),
    false,
    "facility context must not accept a different visible facility"
);
assert.equal(
    adapter.hasLiveFacilityContextLabel(["ホテル東京別館"], "ホテル東京"),
    false,
    "facility context must not accept a longer facility name by substring"
);
assert.match(
    runtimeSource,
    /characterData:\s*true/u,
    "facility label text-node changes must schedule runtime reconciliation"
);
assert.match(
    runtimeSource,
    /windowHost\.addEventListener\("popstate", scheduleReconcile/u,
    "SPA back and forward navigation must reconcile the route boundary"
);

const styles = view.getLiveCalendarCueStyles();
assert.match(fixture, /\[data-mock-header\] \{[^}]*flex-wrap: wrap;/);
assert.match(fixture, /\[data-mock-ra-shell\]\[data-mock-fixed-width-host\] \{ min-width: 1200px; \}/);
assert.match(
    fixture,
    /@media \(max-width: 900px\) \{[\s\S]*?\[data-mock-ra-shell\]\[data-mock-fixed-width-host\] \[data-mock-calendar-strip\] \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/u
);
assert.match(fixture, /data-mock-remount/);
assert.match(fixture, /replaceChildren\(\);[\s\S]*?window\.setTimeout\(renderCalendar, 120\)/);
assert.match(fixture, /data-mock-facility-context/);
assert.match(fixture, /data-mock-route-analyze/);
assert.match(fixture, /data-mock-route-calendar/);
assert.match(fixture, /moveToRoute\("\/analyze\/2026-08-12"\)/);
assert.match(fixture, /data-mock-analyze-content hidden/);
assert.match(
    fixture,
    /URLSearchParams\(window\.location\.search\)\.get\("fixed-host"\) === "1"/
);
assert.match(fixture, /anchor\.href = `\/analyze\/\$\{stayDate\.replaceAll\("-", ""\)\}`/);
assert.match(fixture, /src="\/src\/next\/dev\/liveShellEntry\.ts"/);
assert.match(
    styles,
    /a\[data-testid\^="calendar-date-"\] > \[data-ra-next-calendar-group-badge\] \{[^}]*position: absolute;[^}]*top: 24px;[^}]*left: 6px;[^}]*color: #1f5fbf;/u,
    "calendar group badges must use an independent overlay without changing native date-link positioning"
);
assert.match(
    styles,
    /a\[data-testid\^="calendar-date-"\] > \[data-ra-next-calendar-last-change\] \{[^}]*position: absolute;[^}]*bottom: 28px;[^}]*left: 2px;[^}]*color: #6a7e99;/u,
    "calendar latest-change labels must use the free middle row without changing native geometry"
);
assert.doesNotMatch(
    styles,
    /a\[data-testid\^="calendar-date-"\][^{>]*\{[^}]*position:/u,
    "calendar group badge styles must not overwrite native date-link positioning"
);
assert.match(
    styles,
    /@media \(max-width: 680px\) \{[\s\S]*?a\[data-testid\^="calendar-date-"\] > \[data-ra-next-calendar-group-badge\] \{[^}]*left: 0;[^}]*font-size: 9px;/u,
    "narrow calendar cells must keep the independent group badge clear of the native value"
);
assert.match(
    styles,
    /@media \(max-width: 680px\) \{[\s\S]*?a\[data-testid\^="calendar-date-"\] > \[data-ra-next-calendar-last-change\] \{[^}]*left: 1px;[^}]*font-size: 9px;/u,
    "narrow calendar cells must keep the latest-change label readable"
);
assert.match(viewSource, /accessibleLabel = `前回調整 \$\{label\}`/u);
assert.doesNotMatch(viewSource, /調整なし/u, "missing rank status must stay absent instead of being inferred");
console.log("Next live shell checks passed");
