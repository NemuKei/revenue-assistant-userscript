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
            'export * from "./src/next/analyze/priceComparison.ts";',
            'export * from "./src/next/analyze/priceComparisonChart.ts";',
            'export * from "./src/next/analyze/bookingCurveChart.ts";',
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
        const rows = await page.evaluate(readPriceDayUnderPointer, leadTimes);
        assert.equal(rows.length, leadTimes.length);
        for (const row of rows) {
            assert.equal(row.shown, row.pointed, `${label}: the tooltip must report the day under the pointer`);
        }
    }

    assert.deepEqual(
        await page.evaluate(renderLonePrices),
        { lone: [1, 1], own: [1, 1], painted: true, split: [2, 0] },
        "a price without neighbours must be marked, a missing one must end the line, and a long line needs no marks"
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

function readPriceDayUnderPointer(leadTimes) {
    const { document, NextCharts, PointerEvent } = globalThis;
    const comparison = NextCharts.createPriceComparison({
        competitors: [],
        daysBeforeStay: leadTimes,
        mealTypes: [],
        prices: leadTimes.map((daysBeforeStay) => ({
            daysBeforeStay,
            entry: { meal: null, price: 10_000 + daysBeforeStay * 10, room: null },
            facilityId: "own",
            guestCount: 1
        })),
        readOn: null,
        roomTypes: [],
        stayDate: "2026-08-12"
    });
    const { element } = NextCharts.createPriceChart(document, {
        // A day outside the chart, so every day is named by its number.
        axis: "days-before-stay", comparison, guestCount: 1, height: 220, today: "2026-08-13", width: 760
    });
    const root = document.createElement("section");
    root.style.width = "760px";
    root.append(element);
    document.body.replaceChildren(root);
    const svg = element.querySelector("svg");
    const box = svg.getBoundingClientRect();
    const slider = element.querySelector('[role="slider"]');
    const vertices = Array.from(
        element.querySelector('[data-ra-next-price-series="own"] path').getAttribute("d").matchAll(/[ML]([\d.]+) ([\d.]+)/gu),
        (match) => Number(match[1])
    );
    return leadTimes.map((pointed, index) => {
        slider.dispatchEvent(new PointerEvent("pointermove", { clientX: box.left + vertices[index], clientY: box.top + 60 }));
        const shown = element.querySelector("[data-ra-next-chart-tooltip] strong").textContent;
        return { pointed: pointed === 0 ? "宿泊当日" : `宿泊${pointed}日前`, shown: shown.replace(/（.*）$/u, "") };
    });
}

function renderLonePrices() {
    const { document, NextCharts } = globalThis;
    const leadTimes = Array.from({ length: 40 }, (_, index) => 60 - index);
    const price = (facilityId, daysBeforeStay, value) => ({
        daysBeforeStay, entry: { meal: null, price: value, room: null }, facilityId, guestCount: 1
    });
    const comparison = NextCharts.createPriceComparison({
        competitors: [{ id: "lone", name: "lone" }, { id: "split", name: "split" }],
        daysBeforeStay: leadTimes,
        mealTypes: [],
        prices: [
            ...leadTimes.map((lead) => price("own", lead, 10_000)),
            price("lone", 40, 11_000),
            ...leadTimes.filter((lead) => lead !== 45).map((lead) => price("split", lead, 12_000))
        ],
        readOn: null,
        roomTypes: [],
        stayDate: "2026-08-12"
    });
    const { element } = NextCharts.createPriceChart(document, {
        axis: "days-before-stay", comparison, guestCount: 1, height: 220, today: "2026-07-23", width: 760
    });
    document.body.replaceChildren(element);
    // The separate strokes of a line, and its marks.
    const read = (id) => {
        const group = element.querySelector(`[data-ra-next-price-series="${id}"]`);
        return [group.querySelector("path").getAttribute("d").match(/M/gu).length, group.querySelectorAll("rect").length];
    };
    return {
        lone: read("lone"),
        own: read("own"),
        painted: Array.from(element.querySelectorAll("[data-ra-next-price-series] rect"))
            .every((marker) => marker.getBoundingClientRect().width >= 5),
        split: read("split")
    };
}

function renderBookingCurveGap() {
    const { document, NextCharts } = globalThis;
    document.body.replaceChildren();
    const ticks = NextCharts.LEAD_TIME_BUCKET_TICKS;
    const series = (id, valueAt) => ({
        id,
        label: id,
        missingReason: null,
        points: ticks.map((tick, index) => ({ interpolated: false, tick, value: valueAt(index) }))
    });
    const panel = (segment, valueAt) => ({
        current: series("current", valueAt),
        rankMarkers: [],
        recent: series("recent", (index) => index),
        seasonal: series("seasonal", (index) => index + 1),
        segment
    });
    const summary = { currentValue: null };
    const curve = {
        adjustmentReviewEvents: [],
        asOfDate: "20260808",
        capacityRooms: 60,
        currentSummary: { all: summary, group: summary, transient: summary },
        panels: [
            // Only the tenth value exists, so no line segment can show it.
            panel("all", (index) => (index === 9 ? 12 : null)),
            panel("transient", (index) => (index < 12 ? index : null))
        ],
        scope: { key: "hotel", kind: "hotel", label: "hotel", roomGroupId: null },
        secondarySegment: "transient",
        stayDate: "20260812"
    };
    const root = document.createElement("section");
    root.append(...["all", "transient"].map((segment) => NextCharts.createBookingCurveChart(document, {
        curve,
        height: 240,
        segment,
        visibility: { recent: true, seasonal: true },
        width: 760
    })));
    document.body.append(root);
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
