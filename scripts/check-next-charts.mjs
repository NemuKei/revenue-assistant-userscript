import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundle = await build({
    bundle: true,
    format: "iife",
    globalName: "NextCharts",
    platform: "browser",
    stdin: {
        contents: [
            'export * from "./src/next/analyze/priceTrendComparisonView.ts";',
            'export * from "./src/next/analyze/bookingCurveReferenceView.ts";',
            'export * from "./src/next/monthlyProgress/monthlyProgressView.ts";',
            'export { LEAD_TIME_BUCKET_TICKS } from "./src/leadTimeBuckets.ts";'
        ].join("\n"),
        loader: "ts",
        resolveDir: repoRoot
    },
    target: "es2022",
    write: false
});
const browser = await launchBrowser();
try {
    const page = await browser.newPage({ viewport: { height: 900, width: 1280 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.setContent("<!doctype html><html><head></head><body></body></html>");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    for (const [label, leadTimes] of [
        ["daily points", Array.from({ length: 91 }, (_, index) => 90 - index)],
        ["unevenly spaced points", [90, 60, 30, 14, 7, 1]]
    ]) {
        const rows = await page.evaluate(readPriceTrendDayUnderPointer, leadTimes);
        assert.equal(rows.length, leadTimes.length);
        for (const row of rows) {
            assert.equal(row.shown, row.pointed, `${label}: the tooltip must report the day under the pointer`);
        }
    }

    assert.deepEqual(
        await page.evaluate(renderLonePriceTrendFacility),
        { lines: 2, markers: ["lone"], painted: true },
        "a facility with one price must stay visible in the price trend"
    );
    assert.deepEqual(
        await page.evaluate(renderBookingCurveGap),
        { all: ["current"], painted: true, transient: [] },
        "a booking curve value without neighbours must be marked, and connected values must not be"
    );
    assert.deepEqual(
        await page.evaluate(renderMonthlyGap),
        { painted: true, room: ["compareValue", "currentValue"] },
        "a monthly value without neighbours must be marked in both years"
    );
    assert.deepEqual(pageErrors, []);
    console.log("Next chart checks passed");
} finally {
    await browser.close();
}

function readPriceTrendDayUnderPointer(leadTimes) {
    const { document } = globalThis;
    const { NextCharts } = globalThis;
    document.body.replaceChildren();
    const root = NextCharts.createPriceTrendComparisonRoot(document);
    document.body.append(root);
    NextCharts.ensurePriceTrendComparisonStyles(document);
    NextCharts.renderPriceTrendComparison(root, {
        status: "ready",
        viewModel: {
            availableFilters: { mealTypes: [], roomTypes: [] },
            comparisons: [{
                guestCount: 1,
                points: leadTimes.map((leadTimeDays) => ({
                    facilityId: "own",
                    guestCount: 1,
                    leadTimeDays,
                    mealType: "NONE",
                    observedDate: null,
                    price: 10_000 + leadTimeDays * 10,
                    roomTypeLabel: "A"
                }))
            }],
            facilities: [{ color: "#1268a6", id: "own", isOwn: true, label: "own" }],
            filters: { mealType: null, roomType: null },
            hasAnyPoints: true,
            latestFetchedAt: "2026-07-23T01:20:00.000Z",
            latestSourceUpdatedAt: null,
            selectedRecordCount: 1,
            stayDate: "20260812",
            usesSpecificRoomTypeAggregation: false
        }
    }, { captureStatus: "stored", narrow: false });
    const svg = root.querySelector("svg");
    svg.scrollIntoView({ block: "center" });
    const line = svg.querySelector('path[stroke="#1268a6"]');
    const box = svg.getBoundingClientRect();
    const scale = box.width / svg.viewBox.baseVal.width;
    const vertices = Array.from(line.getAttribute("d").matchAll(/[ML] ([\d.]+) ([\d.]+)/gu), (match) => Number(match[1]));
    return leadTimes.map((pointed, index) => {
        const last = vertices.length - 1;
        const nudge = index === 0 ? 0.2 : index === last ? -0.2 : 0;
        const target = document.elementFromPoint(
            box.left + (vertices[index] + nudge) * scale,
            box.top + 60 * scale
        );
        target.dispatchEvent(new globalThis.MouseEvent("mouseenter", { clientX: 0 }));
        const shown = root.querySelector("[data-ra-next-price-trend-tooltip] strong")?.textContent;
        return { pointed: `${pointed}日前`, shown };
    });
}

function renderLonePriceTrendFacility() {
    const { document, NextCharts } = globalThis;
    document.body.replaceChildren();
    const root = NextCharts.createPriceTrendComparisonRoot(document);
    document.body.append(root);
    const point = (facilityId, leadTimeDays, price) => ({
        facilityId, guestCount: 1, leadTimeDays, mealType: "NONE", observedDate: null, price, roomTypeLabel: "A"
    });
    NextCharts.renderPriceTrendComparison(root, {
        status: "ready",
        viewModel: {
            availableFilters: { mealTypes: [], roomTypes: [] },
            comparisons: [{
                guestCount: 1,
                points: [point("own", 30, 10_000), point("own", 7, 12_000), point("lone", 14, 11_000)]
            }],
            facilities: [
                { color: "#1268a6", id: "own", isOwn: true, label: "own" },
                { color: "#b54a26", id: "lone", isOwn: false, label: "lone" }
            ],
            filters: { mealType: null, roomType: null },
            hasAnyPoints: true,
            latestFetchedAt: "2026-07-23T01:20:00.000Z",
            latestSourceUpdatedAt: null,
            selectedRecordCount: 1,
            stayDate: "20260812",
            usesSpecificRoomTypeAggregation: false
        }
    }, { captureStatus: "stored", narrow: false });
    const markers = Array.from(root.querySelectorAll("[data-ra-next-price-trend-isolated-point]"));
    return {
        lines: root.querySelectorAll("svg path").length,
        markers: markers.map((marker) => marker.getAttribute("data-ra-next-price-trend-isolated-point")),
        painted: markers.every((marker) => marker.getBoundingClientRect().width >= 5)
    };
}

function renderBookingCurveGap() {
    const { document, NextCharts } = globalThis;
    document.body.replaceChildren();
    const root = NextCharts.createBookingCurveReferenceRoot(document);
    document.body.append(root);
    const ticks = NextCharts.LEAD_TIME_BUCKET_TICKS;
    const series = (id, valueAt) => ({
        id,
        label: id,
        missingReason: null,
        points: ticks.map((tick, index) => ({ interpolated: false, tick, value: valueAt(index) })),
        sourceStayDateCount: 1
    });
    const panel = (segment, valueAt) => ({
        current: series("current", valueAt),
        rankMarkers: [],
        recent: series("recent", (index) => index),
        seasonal: series("seasonal", (index) => index + 1),
        segment,
        title: segment
    });
    const scope = { key: "hotel", kind: "hotel", label: "hotel", roomGroupId: null };
    NextCharts.renderBookingCurveReference(root, {
        rankHistory: { status: "scope-required" },
        status: "ready",
        viewModel: {
            adjustmentReviewEvents: [],
            asOfDate: "20260808",
            capacityRooms: 60,
            invalidRecordCount: 0,
            futureRecordCount: 0,
            panels: [
                // Only the tenth value exists, so no line segment can show it.
                panel("all", (index) => (index === 9 ? 12 : null)),
                panel("transient", (index) => (index < 12 ? index : null))
            ],
            reusedRecordCount: 0,
            scope,
            scopes: [scope],
            secondarySegment: "transient",
            sourceRecordCount: 1,
            stayDate: "20260812",
            visibility: { recent: true, seasonal: true }
        }
    }, { narrow: false });
    const read = (segment) => Array.from(root.querySelectorAll(
        `[data-ra-next-booking-curve-reference-svg="${segment}"] [data-ra-next-booking-curve-reference-isolated-point]`
    ));
    return {
        all: read("all").map((marker) => marker.getAttribute("data-ra-next-booking-curve-reference-isolated-point")),
        painted: read("all").every((marker) => marker.getBoundingClientRect().width >= 3),
        transient: read("transient").map((marker) => marker.tagName)
    };
}

function renderMonthlyGap() {
    const { document, NextCharts } = globalThis;
    document.body.replaceChildren();
    const root = document.createElement("section");
    document.body.append(root);
    const ticks = NextCharts.LEAD_TIME_BUCKET_TICKS;
    const points = ticks.map((tick, index) => ({
        compareDateKey: null,
        compareValue: index === 4 ? 30 : null,
        currentDateKey: null,
        currentValue: index === 8 ? 40 : null,
        tick
    }));
    NextCharts.renderNextMonthlyProgressView({
        model: {
            batchDateKey: "20260810",
            compareLabel: "2025年",
            compareYearsAgo: 1,
            emptyState: null,
            focusMonths: [{
                color: "#1f5fbf",
                dailyDiffItems: [],
                label: "2026-08",
                roomPoints: points,
                salesPoints: points,
                unitPricePoints: points,
                yearMonth: "202608"
            }],
            progress: { classicSeedCount: 0, networkRequestCount: 0, nextRecordCount: 0, phase: "complete" },
            routeYearMonth: "202608",
            secondaryMetric: "unit-price",
            statusSummary: ""
        },
        onCompareChange() {},
        onSecondaryMetricChange() {},
        root
    });
    const markers = Array.from(root.querySelectorAll(
        '[data-ra-next-monthly-progress-svg="room"] [data-ra-next-monthly-progress-isolated-point]'
    ));
    return {
        painted: markers.every((marker) => marker.getBoundingClientRect().width >= 3),
        room: markers.map((marker) => marker.getAttribute("data-ra-next-monthly-progress-isolated-point"))
    };
}

async function launchBrowser() {
    const executablePaths = [
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
        chromium.executablePath(),
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/opt/google/chrome/chrome"
    ].filter((candidate) => typeof candidate === "string" && existsSync(candidate));
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for chart checks");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
