import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const { createMonthlyFixtureResponse } = await importBundledTypeScript("../src/next/dev/monthlyProgressFixtureData.ts", import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = "/dev/fixtures/next-monthly-progress/";
const ROOT = "[data-ra-next-monthly-progress-root]";
const CURSOR = `${ROOT} [data-ra-next-chart-cursor]`;
const TOOLTIP = `${ROOT} [data-ra-next-chart-tooltip]`;
const STATE = "data-ra-next-monthly-progress-state";
const YEARS_KEY = "revenue-assistant:next:monthly-progress:v1:yad%3Afixture:compare-years-ago";
const PENDING = "(pending)";
const UNREAD = "取得できない月があります。時間をおいて再読み込みしてください。";
const UNKNOWN_FACILITY = "表示中の施設を確認できません。再読み込みしてください。";
const FIXED_NOW = new Date("2026-08-10T03:00:00Z");
const WIDE = { height: 949, width: 1864 };
const LAPTOP = { height: 900, width: 1440 };
const ALL_MONTHS = "202608 202609 202610 202611 202612";
const MISSING = ["−", "−", "−"].join(" ");
/** Worked out from the made-up answers without the code that is checked. */
const NUMBERS = {
    1: [
        ["販売客室数（室）", "2,969 +101 103.5%", "1,446 -49 96.7%", "1,049 +119 112.8%", "479 +26 105.7%", "193 -3 98.5%"],
        ["直近7日の増加（室）", "+337 +19 106.0%", "+192 -31 86.1%", "+187 +21 112.7%", "+87 +7 108.7%", "+34 -2 94.4%"],
        ["平均客室単価（円）", "15,058 +258 101.7%", "10,198 -302 97.1%", "14,136 +136 101.0%", "12,776 +76 100.6%", "11,314 +14 100.1%"],
        ["売上（万円）", "4,471 +226 105.3%", "1,475 -95 93.9%", "1,483 +181 113.9%", "612 +37 106.4%", "218 -3 98.6%"]
    ],
    2: [
        ["販売客室数（室）", "2,969 +143 105.1%", "1,446 -27 98.2%", "1,049 +132 114.4%", "479 +33 107.4%", "193 0 100.0%"],
        ["直近7日の増加（室）", "+337 +24 107.7%", "+192 -27 87.7%", "+187 +23 114.0%", "+87 +8 110.1%", "+34 -1 97.1%"],
        ["平均客室単価（円）", "15,058 +558 103.8%", "10,198 -502 95.3%", "14,136 +436 103.2%", "12,776 +376 103.0%", "11,314 +314 102.9%"],
        ["売上（万円）", "4,471 +373 109.1%", "1,475 -101 93.6%", "1,483 +227 118.0%", "612 +59 110.7%", "218 +6 102.9%"]
    ]
};
/** The checks run side by side, but more pages at once would keep the development server from answering. */
const pageSlots = Array.from({ length: 4 }, () => Promise.resolve());
let pageCount = 0;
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
    // The first load compiles the sources once for every page below.
    await withPage(origin, "", (page) => waitForState(page, "ready"));
    const results = await Promise.allSettled([
        verifyNumbers(origin),
        verifyChart(origin),
        verifyKeyboard(origin),
        verifyYears(origin),
        verifyPlaceNeverChanges(origin),
        verifyArrivesWithCharts(origin),
        verifyMonthChange(origin),
        verifyHiddenTab(origin),
        verifyMissingMonths(origin),
        verifyUnknownFacility(origin),
        verifyFacilityChange(origin),
        verifyWaitLimit(origin),
        verifyWidths(origin),
        verifyMidnight(origin)
    ]);
    const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason.stack] : []);
    assert.equal(failures.length, 0, failures.join("\n\n"));
    console.log("Next monthly progress runtime checks passed");
} finally {
    await browser?.close();
    await server.close();
}

async function verifyNumbers(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        assert.deepEqual(await readRows(page), NUMBERS[1]);
        assert.equal(await readRequests(page), `facility ${ALL_MONTHS}`, "each month is asked for once");
        assert.deepEqual(await readTitles(page), {
            links: ["/monthly-progress/2026-09", "/monthly-progress/2026-10", "/monthly-progress/2026-11", "/monthly-progress/2026-12"],
            months: ["2026年8月", "2026年9月", "2026年10月", "2026年11月", "2026年12月"],
            names: ["今年", "前年同時期との差", "前年比"]
        });
        const facts = await page.evaluate((selector) => {
            const { document } = globalThis;
            const root = document.querySelector(selector);
            const colours = {};
            for (const cell of root.querySelectorAll('tbody [data-part="gap"]')) {
                (colours[cell.textContent[0]] ??= new Set()).add(globalThis.getComputedStyle(cell).color);
            }
            const covered = Array.from(root.querySelectorAll('a, button, [tabindex="0"]')).filter((element) => {
                const { height, left, top, width } = element.getBoundingClientRect();
                return !element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
            });
            return {
                colours: Object.fromEntries(Object.entries(colours).map(([sign, list]) => [sign, Array.from(list).join(" ")])),
                covered: covered.map((element) => element.textContent),
                next: root.nextElementSibling.matches("[data-mock-charts]"),
                previous: root.previousElementSibling.matches("[data-mock-cards]"),
                stops: root.querySelectorAll('a, button, [tabindex="0"]').length,
                text: root.innerText
            };
        }, ROOT);
        assert.deepEqual(facts.colours, { "+": "rgb(36, 115, 75)", "-": "rgb(179, 64, 64)" });
        assert.deepEqual([facts.previous, facts.next], [true, true], "the list stands between the standard cards and the standard charts");
        assert.deepEqual(facts.covered, [], "every control must be within reach of the pointer");
        assert.equal(facts.stops, 12, "years, date, months, chart and rows are the only stops of the keyboard");
        const until = page.locator(`${ROOT} [data-part="until"]`);
        assert.equal(await until.innerText(), "8/9まで", "the newest day is not over, so the figures end on the day before");
        await until.hover();
        assert.match(await page.locator(`${ROOT} [data-ra-next-text-tooltip]`).innerText(), /今日の予約はまだほとんど入っていません/u);
        assert.doesNotMatch(facts.text, /LT|bucket|snapshot|cache|compare|batch|ACT|Tooltip|graph|chart|取得中|保存|差分/u);
    });
}

async function verifyChart(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        const plot = await page.locator(CURSOR).boundingBox();
        const monthWidth = plot.width / 5;
        const pointAt = (month, daysAgo) => page.mouse.move(
            plot.x + month * monthWidth + 1 + ((90 - daysAgo) / 90) * (monthWidth - 10),
            plot.y + plot.height / 2
        );
        const readTooltip = async () => (await page.locator(TOOLTIP).innerText()).split("\n").map((line) => line.trim()).filter((line) => line !== "");
        for (const [month, yearMonth, daysAgo, date, newest] of [[1, "202609", 22, "2026-07-18"], [0, "202608", 0, "2026-08-09", "2026-08-10"], [2, "202610", 90, "2026-05-11"]]) {
            await pointAt(month, daysAgo);
            const days = createMonthlyFixtureResponse(yearMonth, "20260810").room_based;
            const now = days.find((point) => point.date === (newest ?? date)).this_year_sum;
            const before = days.find((point) => point.date === date).last_year_sum;
            assert.deepEqual(await readTooltip(), [
                `2026年${Number(yearMonth.slice(4))}月、${Number(date.slice(5, 7))}/${Number(date.slice(8))}まで`, "差",
                "今年", `${now.toLocaleString("en-US")}室`, `${now > before ? "+" : "-"}${Math.abs(now - before)}`,
                "前年同時期", `${before.toLocaleString("en-US")}室`
            ], "the day under the pointer must be the one that is explained");
        }
        await pointAt(4, 80);
        assert.deepEqual((await readTooltip()).slice(-1), ["記録がありません。"], "December has no bookings before July");
        await page.mouse.move(2, 2);
        assert.equal(await page.locator(TOOLTIP).isVisible(), false);

        const readChart = () => page.evaluate((selector) => {
            const root = globalThis.document.querySelector(selector);
            const lines = Array.from(root.querySelectorAll("[data-ra-next-monthly-progress-series]"));
            const boxes = lines.map((line) => line.getBoundingClientRect());
            const plotBox = root.querySelector("[data-ra-next-chart-cursor]").getBoundingClientRect();
            return {
                inside: boxes.every((box) => box.top >= plotBox.top - 2 && box.bottom <= plotBox.bottom + 2),
                pressed: Array.from(root.querySelectorAll('[aria-pressed="true"]')).map((button) => button.textContent),
                scale: Array.from(root.querySelectorAll('[data-part="scale"] text')).map((text) => text.textContent),
                series: lines.map((line) => line.getAttribute("data-ra-next-monthly-progress-series")).join(" ")
            };
        }, ROOT);
        const roomChart = await readChart();
        assert.deepEqual(roomChart, {
            inside: true, pressed: ["前年", "販売客室数（室）"], scale: ["-50", "前年と同じ", "+50", "+100"], series: ALL_MONTHS
        });
        const row = page.locator('[data-ra-next-monthly-progress-row="price"]');
        const shape = () => row.evaluate((element) => [element.offsetHeight, globalThis.getComputedStyle(element.cells[1]).fontWeight]);
        const before = await shape();
        await row.locator("td").nth(7).click();
        const priceChart = await readChart();
        assert.deepEqual([priceChart.pressed, priceChart.series, priceChart.inside], [["前年", "平均客室単価（円）"], ALL_MONTHS, true]);
        assert.deepEqual(priceChart.scale, ["-400", "-200", "前年と同じ", "+200"]);
        assert.deepEqual(await shape(), before, "choosing a row must not change its size or font weight");
        await pointAt(1, 0);
        assert.deepEqual((await readTooltip()).slice(2), ["今年", "10,198円", "-302", "前年同時期", "10,500円"]);
        await page.locator('[data-ra-next-monthly-progress-row="week"] td').first().click();
        assert.deepEqual((await readChart()).pressed, ["前年", "平均客室単価（円）"], "the increase of a week has no line of its own");
        await page.locator('[data-ra-next-monthly-progress-row="sales"] button').click();
        await pointAt(0, 0);
        assert.deepEqual((await readTooltip()).slice(3, 5), ["4,471万円", "+226"]);
    });
}

async function verifyKeyboard(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        const readValue = () => page.locator(CURSOR).getAttribute("aria-valuetext");
        await page.locator(`${ROOT} a`).last().focus();
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(CURSOR).evaluate((element) => element === globalThis.document.activeElement), true);
        assert.equal(await readValue(), "2026年8月、8/9まで、今年2,969室、差は+101、前年同時期2,868室", "the keyboard starts from the newest day of the displayed month");
        await page.keyboard.press("ArrowLeft");
        assert.match(await readValue(), /^2026年8月、8\/8まで、/u);
        await page.keyboard.press("End");
        assert.match(await readValue(), /^2026年12月、8\/9まで、今年193室、差は-3、/u);
        assert.equal(await page.locator(TOOLTIP).isVisible(), true);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(TOOLTIP).isVisible(), false);
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => globalThis.document.activeElement.textContent), "販売客室数（室）", "the chart is a single stop");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => globalThis.document.activeElement.getAttribute("aria-pressed")), "true");
        assert.match(await readValue(), /15,058円/u);
    });
}

async function verifyYears(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        await page.evaluate((selector) => {
            const { document } = globalThis;
            globalThis.wrong = [];
            const record = () => {
                const texts = Array.from(document.querySelectorAll(`${selector} tbody td, ${selector} [data-part="notice"]`), (element) => element.textContent);
                globalThis.wrong.push(...texts.filter((text) => text === "−" || text.length > 20));
            };
            new globalThis.MutationObserver(record).observe(document.querySelector(selector), { characterData: true, childList: true, subtree: true });
        }, ROOT);
        await chooseYears(page, 2);
        await waitForState(page, "ready");
        assert.deepEqual(await page.evaluate(() => globalThis.wrong), [], "a year that is still being read must not look like a missing one");
        assert.deepEqual(await readRows(page), NUMBERS[2]);
        assert.deepEqual((await readTitles(page)).names, ["今年", "前々年同時期との差", "前々年比"]);
        assert.equal(await readRequests(page), `facility ${ALL_MONTHS} 202508 202509 202510 202511 202512`);
        assert.equal(await page.evaluate((key) => globalThis.localStorage.getItem(key), YEARS_KEY), "2");

        await page.reload();
        await waitForState(page, "ready");
        assert.deepEqual(await readRows(page), NUMBERS[2], "the choice of the facility must last");
        assert.equal(await readRequests(page), "facility 202608", "the stored months are not asked for again");
        await chooseYears(page, 1);
        assert.deepEqual(await readRows(page), NUMBERS[1], "a year that is known is shown at once");
        await page.waitForTimeout(150);
        assert.equal(await readRequests(page), "facility 202608");
    });
}

/** The reflect controls and charts of the standard page stand below the list. */
async function verifyPlaceNeverChanges(origin) {
    await Promise.all([["hold=202609", WIDE], ["hold=202609&fail=202611", LAPTOP]].map(([query, viewport]) => withPage(origin, query, async (page) => {
        await waitForRequest(page, "202609");
        await page.evaluate((selector) => {
            const { document, requestAnimationFrame } = globalThis;
            const places = new Set();
            globalThis.places = places;
            const step = () => {
                const root = document.querySelector(selector);
                const { top } = document.querySelector("[data-mock-charts]").getBoundingClientRect();
                places.add(`${top + globalThis.scrollY} ${root.offsetHeight} ${root.offsetWidth}`);
                requestAnimationFrame(step);
            };
            step();
        }, ROOT);
        const waiting = await readRows(page);
        assert.equal(waiting[0][1], NUMBERS[1][0][1], "a month is shown as soon as it arrives");
        assert.deepEqual(waiting[0].slice(2), Array(4).fill([PENDING, PENDING, PENDING].join(" ")));
        assert.equal(await page.locator(CURSOR).count(), 0, "the chart waits for all months, because each could change its scale");
        assert.equal(await page.locator(`${ROOT} [data-part="notice"]`).innerText(), "", "a normal wait must not be announced");
        await release(page);
        await waitForState(page, query.includes("fail") ? "incomplete" : "ready");
        await page.locator('[data-ra-next-monthly-progress-row="sales"]').click();
        await chooseYears(page, 3);
        await waitForState(page, query.includes("fail") ? "incomplete" : "ready");
        await page.locator("[data-mock-tab]").last().click();
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(() => globalThis.places.size), 1, "nothing below the list may move");
    }, viewport)));
}

/** Read before any timer or frame, so the browser never draws the standard charts without the list. */
async function verifyArrivesWithCharts(origin) {
    await withPage(origin, "late", async (page) => {
        await waitForState(page, "ready");
        const seen = await page.evaluate(async (selector) => {
            const { document } = globalThis;
            const read = () => [
                document.querySelectorAll("[data-mock-charts]").length,
                document.querySelectorAll(`${selector} + [data-mock-charts]`).length,
                document.querySelectorAll(selector).length
            ].join("|");
            const places = [read()];
            for (const name of ["route-away", "route-back", "facility"]) {
                document.querySelector(`[data-mock-${name}]`).click();
                await Promise.resolve();
                places.push(read());
            }
            return places;
        }, ROOT);
        assert.deepEqual(seen, ["1|1|1", "0|0|0", "1|1|1", "1|1|1"]);
    });
}

async function verifyMonthChange(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        await page.evaluate((selector) => {
            const { document } = globalThis;
            const shown = [];
            globalThis.shown = shown;
            const record = () => {
                const root = document.querySelector(selector);
                const entry = root === null
                    ? "no list"
                    : [root.querySelector('[data-part="month"]').textContent, root.querySelector('tbody [data-part="now"]').textContent].join(" ");
                if (shown.at(-1) !== entry) {
                    shown.push(entry);
                }
            };
            record();
            new globalThis.MutationObserver(record).observe(document.body, { characterData: true, childList: true, subtree: true });
        }, ROOT);
        await page.locator('[data-testid="monthlyProgressMonthControllerAfterAMonth"]').click();
        await waitForRequest(page, "202701");
        await waitForState(page, "ready");
        await page.waitForTimeout(350);
        assert.deepEqual(await page.evaluate(() => globalThis.shown), ["2026年8月 2,969", "2026年9月 1,446"], "a known month is shown under its own name at once");
        const rows = await readRows(page);
        assert.deepEqual(rows.map((row) => row.slice(1, 5)), NUMBERS[1].map((row) => row.slice(2)));
        assert.equal(rows[0][5].includes(PENDING), false);
        assert.deepEqual((await readTitles(page)).months.slice(-1), ["2027年1月"]);
        assert.equal(await readRequests(page), `facility ${ALL_MONTHS} facility 202609 202701`);
        assert.equal(await page.locator(`${ROOT} + [data-mock-charts]`).count(), 1);
        await page.locator('[data-testid="monthlyProgressMonthControllerAfterAMonth"]').click();
        await waitForRequest(page, "202702");
        await waitForState(page, "ready");
        assert.deepEqual((await readRows(page)).map((row) => row[5]), Array(4).fill(MISSING));
        assert.deepEqual(await page.locator(`${ROOT} [data-note]`).allTextContents(), ["9/2から出ます"], "a month without records says when it starts");
        assert.equal(await page.locator(`${ROOT} [data-part="notice"]`).innerText(), "", "such a month is no failure");
    });
}

async function verifyHiddenTab(origin) {
    await withPage(origin, "hold=202610", async (page) => {
        await waitForRequest(page, "202610");
        await setVisibility(page, "hidden");
        await waitForState(page, "suspended-hidden");
        assert.equal(await page.locator("html").getAttribute("data-mock-aborted"), "202610", "a hidden page must not go on asking");
        assert.equal((await readRows(page))[0][2], NUMBERS[1][0][2], "the list stays");
        const requests = await readRequests(page);
        await page.waitForTimeout(200);
        assert.equal(await readRequests(page), requests);
        await setVisibility(page, "visible");
        await page.waitForFunction(({ before }) => (
            globalThis.document.documentElement.getAttribute("data-mock-requests").length > before.length
        ), { before: requests });
        await release(page);
        await waitForState(page, "ready");
        assert.deepEqual(await readRows(page), NUMBERS[1]);
        assert.equal(await readRequests(page), "facility 202608 202609 202610 202610 202611 202612", "only the interrupted month is asked for again");
    });
}

async function verifyMissingMonths(origin) {
    await Promise.all([
        withPage(origin, "fail=202610", async (page) => {
            await waitForState(page, "incomplete");
            assert.deepEqual((await readRows(page)).map((row) => row[3]), Array(4).fill(MISSING));
            assert.deepEqual((await readRows(page)).map((row) => row[4]), NUMBERS[1].map((row) => row[4]), "the other months must not suffer");
            assert.equal(await page.locator(`${ROOT} [data-part="notice"]`).innerText(), UNREAD);
            assert.equal(await page.locator("[data-ra-next-monthly-progress-series]").count(), 4);
            assert.equal(await readRequests(page), `facility ${ALL_MONTHS}`);
        }),
        withPage(origin, "fail=202609&status=403", async (page) => {
            await waitForState(page, "incomplete");
            assert.deepEqual((await readRows(page))[0].slice(1), [NUMBERS[1][0][1], MISSING, MISSING, MISSING, MISSING]);
            await chooseYears(page, 2);
            await page.waitForTimeout(200);
            assert.equal(await readRequests(page), "facility 202608 202609", "nothing more may be asked for after a refusal");
            assert.equal((await readRows(page))[0][1], "2,969 − −", "a year that was not read must not look like zero");
        })
    ]);
}

async function verifyUnknownFacility(origin) {
    await withPage(origin, "facility=other", async (page) => {
        await waitForState(page, "incomplete");
        assert.deepEqual((await readRows(page)).map((row) => row.slice(1)), Array(4).fill(Array(5).fill(MISSING)));
        assert.equal(await page.locator(`${ROOT} [data-part="notice"]`).innerText(), UNKNOWN_FACILITY);
        await page.locator("[data-mock-tab]").first().click();
        await page.waitForTimeout(150);
        assert.equal(await readRequests(page), "facility", "the same page must not ask again");
        for (let press = 0; press < 5; press += 1) {
            await page.locator("[data-mock-facility]").click();
            await page.waitForTimeout(100);
        }
        assert.equal(await readRequests(page), "facility facility facility facility", "a changing header must not cause request after request");
    });
}

async function verifyFacilityChange(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        await chooseYears(page, 2);
        await waitForState(page, "ready");
        const before = await readRequests(page);
        const first = await page.evaluate(async (selector) => {
            globalThis.document.querySelector("[data-mock-facility]").click();
            await Promise.resolve();
            return Array.from(globalThis.document.querySelectorAll(`${selector} tbody td`)).filter((cell) => cell.textContent !== "").length;
        }, ROOT);
        assert.equal(first, 0, "the numbers of another facility must go at once");
        await waitForState(page, "ready");
        assert.deepEqual(await readRows(page), NUMBERS[1], "each facility has its own choice of the year");
        assert.equal(await readRequests(page), `${before} facility ${ALL_MONTHS}`);
        assert.equal(await page.evaluate((key) => globalThis.localStorage.getItem(key), YEARS_KEY), "2");
    });
}

async function verifyWaitLimit(origin) {
    await withPage(origin, "hold=202609", async (page) => {
        await waitForRequest(page, "202609");
        await page.waitForTimeout(100);
        await page.clock.fastForward(15_000);
        await waitForState(page, "incomplete");
        assert.equal((await readRows(page))[0][2], MISSING);
        assert.equal(await page.locator(`${ROOT} [data-part="notice"]`).innerText(), UNREAD);
        await release(page);
        await waitForState(page, "ready");
        assert.deepEqual(await readRows(page), NUMBERS[1], "months that arrive late are shown");
        assert.equal(await page.locator(`${ROOT} [data-part="notice"]`).innerText(), "");
    });
}

async function verifyWidths(origin) {
    await Promise.all([[1864, "前年同時期との差"], [1440, "前年同時期との差"], [1280, "前年との差"], [390, "前年との差"]].map(([width, title]) => (
        withPage(origin, "", async (page) => {
            await waitForState(page, "ready");
            assert.equal((await readTitles(page)).names[1], title);
            const facts = await page.evaluate(async (selector) => {
                const root = globalThis.document.querySelector(selector);
                const wrap = root.querySelector('[data-part="table-wrap"]');
                const clipped = Array.from(root.querySelectorAll("th, td, button, a, p")).filter((element) => (
                    element.checkVisibility() && element.closest('[data-part="chart"]') === null && element.scrollWidth > element.clientWidth
                )).map((element) => element.textContent);
                const scroll = wrap.scrollWidth - wrap.clientWidth;
                wrap.scrollLeft = scroll;
                const name = root.querySelector('tbody [data-part="row-name"]').getBoundingClientRect().left - wrap.getBoundingClientRect().left;
                const last = root.querySelector("tbody tr").lastElementChild.getBoundingClientRect().right <= wrap.getBoundingClientRect().right + 1;
                wrap.scrollLeft = 0;
                return { clipped, isLastReachable: last, name, scrolls: scroll > 0, sideways: globalThis.document.documentElement.scrollWidth - globalThis.innerWidth };
            }, ROOT);
            assert.deepEqual(facts, { clipped: [], isLastReachable: true, name: 0, scrolls: width === 390, sideways: 0 }, `every number must be readable at ${width}px`);
        }, { height: 900, width })
    )));
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        await page.setViewportSize({ height: 900, width: 1280 });
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} thead [data-part="gap"]`).textContent === "前年との差"
        ), ROOT);
        const { tableWidth, width } = await page.evaluate((selector) => {
            const root = globalThis.document.querySelector(selector);
            return { tableWidth: root.querySelector("table").offsetWidth, width: root.offsetWidth };
        }, ROOT);
        assert.equal(tableWidth, width, "the list follows the width of the page");
    });
}

async function verifyMidnight(origin) {
    await withPage(origin, "", async (page) => {
        await waitForState(page, "ready");
        await page.clock.setSystemTime(new Date("2026-08-11T00:00:00Z"));
        await page.locator("[data-mock-tab]").last().click();
        await waitForRequest(page, "facility 202608 202609 202610 202611 202612 facility 202608");
        await waitForState(page, "ready");
        assert.deepEqual(await readRows(page), NUMBERS[1], "a page that stays open is read again on the next day");
    });
}

async function readRows(page) {
    return page.locator(`${ROOT} tbody tr`).evaluateAll((rows, pending) => rows.map((row) => {
        const [name, ...cells] = Array.from(row.cells, (cell) => cell.querySelector('[data-part="placeholder"]') === null ? cell.textContent : pending);
        return [name, ...Array.from({ length: cells.length / 3 }, (_, index) => cells.slice(index * 3, index * 3 + 3).join(" "))];
    }), PENDING);
}

async function readTitles(page) {
    return page.locator(ROOT).evaluate((root) => ({
        links: Array.from(root.querySelectorAll("thead a"), (link) => link.getAttribute("href")),
        months: Array.from(root.querySelectorAll('[data-part="month"]'), (cell) => cell.textContent),
        names: Array.from(root.querySelectorAll('[data-part="names"] th'), (cell) => cell.textContent).slice(0, 3)
    }));
}

async function chooseYears(page, years) {
    await page.locator(`[data-ra-next-monthly-progress-years="${years}"]`).click();
}

async function readRequests(page) {
    return page.locator("html").getAttribute("data-mock-requests");
}

async function waitForRequest(page, name) {
    await page.waitForFunction((expected) => (
        (globalThis.document.documentElement.getAttribute("data-mock-requests") ?? "").includes(expected)
    ), name);
}

async function waitForState(page, value) {
    await page.waitForFunction(({ attribute, expected }) => (
        globalThis.document.documentElement.getAttribute(attribute) === expected
    ), { attribute: STATE, expected: value });
}

async function release(page) {
    await page.evaluate(() => {
        globalThis.document.dispatchEvent(new CustomEvent("mock-release"));
    });
}

async function setVisibility(page, value) {
    await page.evaluate((visibility) => {
        Object.defineProperty(globalThis.document, "visibilityState", { configurable: true, get: () => visibility });
        globalThis.document.dispatchEvent(new Event("visibilitychange"));
    }, value);
}

function withPage(origin, query, run, viewport = WIDE) {
    const slot = pageCount % pageSlots.length;
    pageCount += 1;
    const result = pageSlots[slot].then(() => runPage(origin, query === "" ? "" : `?${query}`, run, viewport));
    pageSlots[slot] = result.catch(() => undefined);
    return result;
}

async function runPage(origin, query, run, viewport) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(10_000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    try {
        await page.clock.install({ time: FIXED_NOW });
        // The development server compiles the sources for the first page, which takes long on a busy machine.
        await page.goto(new URL(`${fixturePath}${query}`, origin).href, { timeout: 30_000, waitUntil: "load" });
        await run(page);
        assert.deepEqual(pageErrors, [], "fixture page must not emit runtime errors");
    } catch (error) {
        error.message = `${run.toString().slice(0, 60)} ${query}: ${error.message}`;
        throw error;
    } finally {
        await page.close();
    }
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for the monthly progress check");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
