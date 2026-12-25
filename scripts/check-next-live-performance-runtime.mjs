import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = "/dev/fixtures/next-live-shell/?state=ready";
const server = await createServer({
    configFile: path.join(repoRoot, "vite.next-fixture.config.mjs"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false }
});
let browser;

try {
    await server.listen();
    const origin = server.resolvedUrls?.local[0];
    assert.notEqual(origin, undefined, "Vite did not expose a local fixture URL");
    browser = await launchBrowser();
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    try {
        await page.goto(new URL(fixturePath, origin).href, { waitUntil: "networkidle" });
        await page.waitForFunction(() => {
            const text = globalThis.document.querySelector(
                "[data-ra-fetch-performance-summary]"
            )?.textContent ?? "";
            if (text === "") {
                return false;
            }
            const summary = JSON.parse(text);
            return summary.operation === "top-route"
                && summary.milestones?.shellPainted?.outcome === "ready"
                && summary.milestones?.cachedGroupSettled?.outcome === "ready"
                && (summary.milestones?.rankSettled?.outcome === "ready"
                    || summary.milestones?.rankSettled?.outcome === "empty");
        });
        const topSummary = await readPerformanceSummary(page);
        assert.equal(topSummary.schemaVersion, "rau-next-performance-v2");
        assert.equal(topSummary.requestProfile, "booking-curve-top-50ms-20-foreground-35ms-20");
        assert.equal(topSummary.route, "top");
        assert.equal(topSummary.counts.eligibleVisibleDates > 0, true);
        assert.equal(
            topSummary.counts.renderedExactGroupDates,
            topSummary.counts.validExactGroupSourceDates
        );
        assert.equal(
            topSummary.counts.renderedRankEventDates,
            topSummary.counts.validRankEventDates
        );
        assert.equal(await page.locator("[data-ra-fetch-performance-summary]").count(), 1);

        const cueSelector = "[data-ra-next-calendar-group-badge], [data-ra-next-calendar-last-change]";
        const cueCount = await page.locator(cueSelector).count();
        assert.equal(
            cueCount,
            topSummary.counts.renderedExactGroupDates + topSummary.counts.renderedRankEventDates
        );
        assert.equal(cueCount > 0, true);
        await page.locator("[data-mock-route-analyze]").click();
        await page.waitForFunction(() => (
            globalThis.document.querySelectorAll("[data-ra-fetch-performance-summary]").length === 0
        ));
        assert.equal(await page.locator(cueSelector).count(), 0, "leaving Top must remove calendar cues");
        await page.locator("[data-mock-route-calendar]").click();
        await page.waitForFunction(() => {
            const text = globalThis.document.querySelector(
                "[data-ra-fetch-performance-summary]"
            )?.textContent ?? "";
            return text !== "" && JSON.parse(text).operation === "top-route";
        });
        assert.equal(await page.locator(cueSelector).count(), cueCount, "returning to Top must restore calendar cues");
        assertForbiddenFieldsAbsent(topSummary);
        await page.evaluate(() => {
            globalThis.document.querySelector("[data-mock-calendar-host]")?.replaceChildren();
        });
        await page.waitForFunction(() => (
            globalThis.document.querySelectorAll("[data-ra-fetch-performance-summary]").length === 0
        ));
        await page.locator("[data-mock-rerender]").click();
        await page.waitForFunction(() => {
            const text = globalThis.document.querySelector(
                "[data-ra-fetch-performance-summary]"
            )?.textContent ?? "";
            return text !== "" && JSON.parse(text).operation === "top-route";
        });
        await page.locator("[data-mock-classic]").click();
        await page.waitForFunction(() => (
            globalThis.document.querySelectorAll("[data-ra-fetch-performance-summary]").length === 0
        ));
        assert.deepEqual(pageErrors, [], "fixture page must not emit runtime errors");
    } finally {
        await page.close();
    }
    await verifyCompetitorPerformance(browser, origin);
    console.log("Next live performance runtime check passed");
} finally {
    await browser?.close();
    await server.close();
}

async function verifyCompetitorPerformance(activeBrowser, origin) {
    const page = await activeBrowser.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    try {
        // Two minutes after the prices of the test page were stored, so they are still good.
        await page.clock.install({ time: new Date("2026-07-23T01:32:00Z") });
        await page.goto(new URL(
            "/dev/fixtures/next-analyze-price/?tab=competitor",
            origin
        ).href, { waitUntil: "networkidle" });
        await page.waitForFunction(() => {
            const text = globalThis.document.querySelector(
                "[data-ra-fetch-performance-summary]"
            )?.textContent ?? "";
            if (text === "") {
                return false;
            }
            const summary = JSON.parse(text);
            return summary.operation === "competitor-surface"
                && summary.milestones?.competitorCachePainted?.outcome === "ready"
                && summary.milestones?.competitorFreshSettled?.outcome === "ready";
        });
        const summary = await readPerformanceSummary(page);
        assert.equal(summary.route, "competitor");
        assert.equal(summary.warmth, "warm");
        assert.equal(summary.milestones.shellPainted.outcome, "ready");
        assert.equal(summary.milestones.competitorCachePainted.source, "cache");
        assert.equal(summary.milestones.competitorFreshSettled.source, "cache");
        assert.equal(await page.locator("[data-ra-fetch-performance-summary]").count(), 1);
        assertForbiddenFieldsAbsent(summary);
        await page.evaluate(() => {
            globalThis.history.pushState({}, "", "/inactive-route");
            globalThis.dispatchEvent(new globalThis.PopStateEvent("popstate"));
        });
        await page.waitForFunction(() => (
            globalThis.document.querySelectorAll("[data-ra-fetch-performance-summary]").length === 0
        ));
        assert.deepEqual(pageErrors, [], "competitor fixture page must not emit runtime errors");
    } finally {
        await page.close();
    }
}

async function readPerformanceSummary(page) {
    return page.evaluate(() => JSON.parse(
        globalThis.document.querySelector("[data-ra-fetch-performance-summary]")?.textContent ?? "{}"
    ));
}

function assertForbiddenFieldsAbsent(summary) {
    const serialized = JSON.stringify(summary).toLowerCase();
    for (const forbidden of [
        "facilityid",
        "staydate",
        "roomgroupid",
        "price",
        "inventory",
        "requestbody",
        "responsebody",
        "storagekey",
        "cookie",
        "token",
        "credential",
        "url"
    ]) {
        assert.equal(serialized.includes(forbidden), false, forbidden);
    }
}

async function launchBrowser() {
    const executablePaths = [
        chromium.executablePath(),
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/opt/google/chrome/chrome"
    ].filter((candidate) => typeof candidate === "string" && existsSync(candidate));
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for runtime fixture");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
