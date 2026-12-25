import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = "/dev/fixtures/next-analyze-price/";
const COMPETITOR = {
    block: "[data-ra-next-competitor-history-root]",
    mounted: "mounted-local-history",
    query: "tab=competitor",
    standard: "[data-mock-table]",
    state: "data-ra-next-analyze-state",
    waiting: "waiting-native-competitor-tab"
};
const TREND = {
    block: "[data-ra-next-price-trend-comparison-root]",
    mounted: "mounted-local-comparison",
    query: "tab=trend",
    standard: "[data-mock-trend-filters]",
    state: "data-ra-next-price-trend-state",
    waiting: "waiting-native-price-trend-tab"
};
const PENDING = "(pending)";
const MISSING = "−";
const UNREAD_TODAY = "今日の価格を取得できません。時間をおいて再読み込みしてください。";
const WAIT_LIMIT_MS = 15_000;
const FIXED_NOW = new Date("2026-07-23T03:00:00Z");
/** High enough for the block below the standard table, so nothing scrolls while positions are read. */
const WHOLE_TAB = { height: 1540, width: 1864 };
const ROOM = "data-ra-next-price-room";
const MEAL = "data-ra-next-price-meal";
const USUAL_ROOMS = ["すべて", "シングル", "セミダブル", "ダブル", "ツイン", "トリプル", "フォース"];
const USUAL_MEALS = ["すべて", "素泊まり", "朝食", "夕食", "朝夕食"];
const NO_SUCH_PRICE = "この条件の価格はありません。";
const SINCE_LAST_WEEK = [
    ["例示イン駅前南口", "6,500 -300", "9,700 -500", MISSING, MISSING],
    ["見本ビジネスホテル本館", "7,600", "11,400", "15,500", MISSING],
    ["自社", "7,800", "11,600", "15,800", "20,000"],
    ["見本ステーションホテル東口", "8,000 -600", "11,900 -1,000", "16,200 -1,300", "20,500 -1,700"],
    ["サンプルホテル中央駅前 プレミアム別館", "10,000 +700", "14,900 +1,000", "20,300 +1,400", "25,600 +1,700"],
    ["サンプルホテル＆スパ リバーサイドタワー", "10,600", "15,800", "21,500", "27,200"]
];
const HOTELS = SINCE_LAST_WEEK.map(([name]) => name);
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
    await withPage(origin, TREND, "", (page) => waitForPrices(page, TREND));
    const results = await Promise.allSettled([
        verifyList(origin),
        verifyBasesAndGuests(origin),
        verifyPlaceBelowTheStandardTable(origin),
        verifyStandardFiltersStayPut(origin),
        verifyArrivesWithStandardTab(origin),
        verifyDateChange(origin),
        verifySharedChoices(origin),
        verifyFilterButtonsStayPut(origin),
        verifyPricesOfToday(origin),
        verifyNewerPrices(origin),
        verifyMissingPrices(origin),
        verifyHighlight(origin),
        verifyCursor(origin),
        verifyValueTable(origin),
        verifyHiddenTab(origin),
        verifyInterruptedBatches(origin),
        verifyRouteFacilityAndCopies(origin),
        verifyRangeOfDates(origin),
        verifyMidnight(origin)
    ]);
    const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason.stack] : []);
    assert.equal(failures.length, 0, failures.join("\n\n"));
    console.log("Next Analyze price runtime checks passed");
} finally {
    await browser?.close();
    await server.close();
}

async function verifyList(origin) {
    await Promise.all([COMPETITOR, TREND].flatMap((tab) => [1864, 1440, 1100, 390].map((width) => (
        withPage(origin, tab, "", async (page) => {
            await waitForPrices(page, tab);
            assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK);
            const facts = await page.evaluate((selector) => {
                const { document } = globalThis;
                const root = document.querySelector(selector);
                const box = root.getBoundingClientRect();
                const textBox = (element) => {
                    const range = document.createRange();
                    range.selectNodeContents(element);
                    return range.getBoundingClientRect();
                };
                const texts = Array.from(root.querySelectorAll('[data-part="price"], [data-part="change"], [data-part="guest-button"]'))
                    .filter((element) => element.textContent !== "");
                const rows = Array.from(root.querySelectorAll('[data-part="prices"] tbody tr'));
                const measureOverflow = () => document.documentElement.scrollWidth - globalThis.window.innerWidth;
                const overflow = measureOverflow();
                root.style.display = "none";
                const standardOverflow = measureOverflow();
                root.style.display = "";
                return {
                    gaps: rows.flatMap((row) => {
                        const cells = Array.from(row.cells).slice(1).map((cell) => (
                            cell.querySelector('[data-part="amount"]').getBoundingClientRect()
                        ));
                        return cells.slice(1).map((cell, index) => cell.left - cells[index].right);
                    }),
                    names: Math.min(...rows.map((row) => row.cells[0].clientWidth)),
                    // The standard table alone can be wider than a narrow page.
                    overflow: overflow - standardOverflow,
                    right: Math.max(...texts.map((element) => textBox(element).right)) - box.right,
                    rowHeights: Array.from(new Set(rows.map((row) => row.getBoundingClientRect().height))),
                    // The names in the axis and the tooltip are not part of the running text.
                    text: root.innerText
                };
            }, tab.block);
            const name = `${tab.query} at ${width}px`;
            assert.ok(Math.min(...facts.gaps) >= 0, `the numbers of two columns must not overlap, ${name}`);
            assert.ok(facts.names >= (width === 390 ? 80 : 100), `the names need room, ${name}: ${facts.names}`);
            assert.ok(facts.overflow <= 0, `the block must not make the page scroll sideways, ${name}`);
            assert.ok(facts.right <= 0, `nothing may leave the block, ${name}, over by ${facts.right}`);
            assert.deepEqual(facts.rowHeights, [width === 390 ? 45 : 33], `all rows must have the same height, ${name}`);
            assert.doesNotMatch(facts.text, /snapshot|cache|LT|lead|competitor|fixture|指定なし|取得日|保存/u);
        }, { height: 900, width })
    ))));
}

async function verifyBasesAndGuests(origin) {
    await Promise.all([
        withPage(origin, TREND, "", async (page) => {
            await waitForPrices(page, TREND);
            assert.deepEqual(await readBases(page, TREND), ["1日前から", "*7日前から", "30日前から", "自社との差"]);
            await chooseBase(page, TREND, "1日前から");
            assert.deepEqual((await readList(page, TREND)).map((row) => row[2]), [
                "9,700", "11,400", "11,600", "11,900 -1,000", "14,900", "15,800"
            ]);
            await chooseBase(page, TREND, "自社との差");
            assert.deepEqual((await readList(page, TREND)).map((row) => row[2]), [
                "9,700 -1,900", "11,400 -200", "11,600", "11,900 +300", "14,900 +3,300", "15,800 +4,200"
            ]);
            await verifyColours(page, TREND);
            const spoken = page.locator(`${TREND.block} [data-ra-next-price-facility="e"] [data-part="amount"]`).nth(1);
            assert.equal(await spoken.getAttribute("aria-label"), "11,900円、自社との差は+300円。素泊まり。自社は11,600円");
            await spoken.hover();
            const tip = page.locator(`${TREND.block} [data-ra-next-text-tooltip]`);
            assert.equal(await tip.isVisible(), false, "passing over the numbers must not cover them");
            await tip.waitFor();
            assert.equal(await tip.textContent(), "素泊まり。自社は11,600円");

            await page.locator(`${TREND.block} [data-ra-next-price-guest="4"]`).click();
            assert.deepEqual((await readList(page, TREND)).map((row) => [row[0], row[4]]), [
                ["自社", "20,000"],
                ["見本ステーションホテル東口", "20,500 +500"],
                ["サンプルホテル中央駅前 プレミアム別館", "25,600 +5,600"],
                ["サンプルホテル＆スパ リバーサイドタワー", "27,200 +7,200"],
                ["見本ビジネスホテル本館", MISSING],
                ["例示イン駅前南口", MISSING]
            ], "the list must follow the chosen number of guests, and hotels without a price come last");
            assert.equal(await page.locator(`${TREND.block} svg[role="img"]`).getAttribute("aria-label"), "4名の最安値の推移");
        }),
        withPage(origin, COMPETITOR, "", async (page) => {
            await waitForPrices(page, COMPETITOR);
            assert.deepEqual(await readBases(page, COMPETITOR), ["7/21から", "*7/16から", "自社との差"]);
            await chooseBase(page, COMPETITOR, "7/21から");
            assert.deepEqual((await readList(page, COMPETITOR)).map((row) => row[2]), [
                "9,700", "11,400", "11,600", "11,900 -1,000", "14,900", "15,800"
            ]);
            await verifyColours(page, COMPETITOR);
            const spoken = page.locator(`${COMPETITOR.block} [data-ra-next-price-facility="e"] [data-part="amount"]`).nth(1);
            assert.equal(await spoken.getAttribute("aria-label"), "11,900円、7/21から-1,000円。シングル、素泊まり。7/21は12,900円");
        })
    ]);
}

/** The block uses the free space on the right of the standard table and never moves the table. */
async function verifyPlaceBelowTheStandardTable(origin) {
    await Promise.all([[1864, 1425], [1440, 1001]].map(([windowWidth, width]) => withPage(origin, COMPETITOR, "hold=load", async (page) => {
        const readPlaces = () => page.evaluate(({ block, standard }) => {
            const { document } = globalThis;
            const read = (element) => {
                const { height, left, top, width: boxWidth } = element.getBoundingClientRect();
                return [left, top + globalThis.window.scrollY, boxWidth, height].map((value) => Math.round(value * 10) / 10);
            };
            return { block: read(document.querySelector(block)), table: read(document.querySelector(standard)) };
        }, COMPETITOR);
        const places = { block: [400, 882, width, 599], table: [400, 334, width, 524] };
        await page.locator(COMPETITOR.block).waitFor();
        assert.deepEqual(await readPlaces(), places);
        await release(page);
        await waitForPrices(page, COMPETITOR);
        assert.deepEqual(await readPlaces(), places, "prices must not move anything");
        assert.equal(await page.locator(COMPETITOR.standard).getAttribute("style"), null, "the standard table must stay untouched");
        const cutNames = await page.locator(`${COMPETITOR.block} [data-part="name-text"]`).evaluateAll((names) => (
            names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent)
        ));
        assert.deepEqual(cutNames, [], "the whole width has room for the whole names");
    }, { height: 893, width: windowWidth })));
    await withPage(origin, COMPETITOR, "late-table=1", async (page) => {
        await waitForPrices(page, COMPETITOR);
        const seen = await page.evaluate(async ({ block, standard }) => {
            const { document, window } = globalThis;
            const read = () => [standard, block].map((selector) => (
                Math.round(document.querySelector(selector)?.getBoundingClientRect().top ?? -1)
            ));
            document.querySelector('[data-mock-tab="none"]').click();
            await new Promise((resolve) => window.setTimeout(resolve, 60));
            const places = [];
            const observer = new globalThis.MutationObserver(() => { places.push(read().join("|")); });
            observer.observe(document.querySelector("[data-mock-content]"), { childList: true, subtree: true });
            document.querySelector('[data-mock-tab="competitor"]').click();
            await new Promise((resolve) => window.setTimeout(resolve, 600));
            observer.disconnect();
            return Array.from(new Set(places));
        }, COMPETITOR);
        assert.deepEqual(seen, ["-1|-1", "334|882"], "the block must wait for the standard table and come together with it");
    }, { height: 893, width: 1864 });
}

/** The block stands above the standard filters, so it may never change its height. */
async function verifyStandardFiltersStayPut(origin) {
    await Promise.all([1864, 1440, 390].map((width) => withPage(origin, TREND, "state=stale&hold=load", async (page) => {
        const readTop = () => page.locator(TREND.standard).evaluate((element) => (
            Math.round((element.getBoundingClientRect().top + globalThis.window.scrollY) * 10) / 10
        ));
        await page.locator(TREND.block).waitFor();
        const top = await readTop();
        if (width > 390) {
            assert.equal(top, 861, "599px for the block and 24px below it");
        }
        const buttons = await readFilterButtons(page, TREND);
        for (const [name, run] of [
            ["the prices", async () => {
                await release(page);
                await waitForPrices(page, TREND);
            }],
            ["another number of guests", () => page.locator(`${TREND.block} [data-ra-next-price-guest="4"]`).click()],
            ["another base", () => chooseBase(page, TREND, "自社との差")],
            ["one hotel", () => page.locator(`${TREND.block} [data-ra-next-price-facility="a"]`).click()],
            ["one room type", async () => {
                await chooseFilter(page, TREND, ROOM, "ツイン");
                await waitForPrices(page, TREND);
            }],
            ["a filter without prices", () => chooseFilter(page, TREND, MEAL, "夕食")],
            ["no filter", async () => {
                await chooseFilter(page, TREND, MEAL, "");
                await chooseFilter(page, TREND, ROOM, "");
                await waitForPrices(page, TREND);
            }],
            ["the table", () => page.locator(`${TREND.block} [data-ra-next-price-values]`).click()],
            ["a hidden browser tab", () => setVisibility(page, "hidden")],
            ["the browser tab again", () => setVisibility(page, "visible")]
        ]) {
            await run();
            assert.equal(await readTop(), top, `${name} must not move the standard filters at ${width}px`);
            assert.deepEqual(await readFilterButtons(page, TREND), buttons, `${name} must not move the filter buttons at ${width}px`);
        }
        const isBefore = await page.evaluate(({ block, standard }) => (
            globalThis.document.querySelector(block).nextElementSibling === globalThis.document.querySelector(standard)
        ), TREND);
        assert.equal(isBefore, true, "the block stands right above the standard filters");
    }, { height: 893, width })));
}

/** Checked before any timer or frame, so the browser never draws the standard parts at another place. */
async function verifyArrivesWithStandardTab(origin) {
    await withPage(origin, COMPETITOR, "", async (page) => {
        await waitForPrices(page, COMPETITOR);
        const counts = await page.evaluate(async (blocks) => {
            const { document } = globalThis;
            const read = () => blocks.map((block) => document.querySelectorAll(block).length);
            const seen = [];
            for (const name of ["none", "competitor", "trend", "competitor"]) {
                document.querySelector(`[data-mock-tab="${name}"]`).click();
                await Promise.resolve();
                seen.push(read());
                await new Promise((resolve) => globalThis.window.setTimeout(resolve, 60));
            }
            return seen;
        }, [COMPETITOR.block, TREND.block]);
        assert.deepEqual(counts, [[0, 0], [1, 0], [0, 1], [1, 0]]);
        await waitForPrices(page, COMPETITOR);
        assert.deepEqual(await readList(page, COMPETITOR), SINCE_LAST_WEEK);
        assert.equal(await readCount(page, "load-competitor"), 1, "prices that are still there must not be read again");
        assert.equal(await readCount(page, "capture-competitor"), 1, "a finished batch must not be asked for again");
    });
}

/** The address changes first. The standard page drops its content later and brings the new one later still. */
async function verifyDateChange(origin) {
    await Promise.all([COMPETITOR, TREND].map((tab) => withPage(origin, tab, "slow-load=1", async (page) => {
        await waitForPrices(page, tab);
        const name = tab === COMPETITOR ? "competitor" : "trend";
        const captureName = tab === COMPETITOR ? "capture-competitor" : "capture-trend-every-room";
        await page.locator(`${tab.block} [data-ra-next-price-values]`).click();
        const seen = await page.evaluate(async ({ attribute, block }) => {
            const { document, window } = globalThis;
            const frames = [];
            let first = null;
            const record = () => {
                const root = document.querySelector(block);
                first ??= root;
                const entry = [
                    document.querySelector("[data-mock-content]").childElementCount > 0 ? "content" : "no content",
                    root === null ? "no block" : root === first ? "old block" : "new block",
                    root?.getAttribute("aria-busy") ?? "",
                    document.documentElement.getAttribute(attribute)
                ].join("|");
                if (frames.at(-1) !== entry) {
                    frames.push(entry);
                }
            };
            record();
            const observer = new globalThis.MutationObserver(record);
            observer.observe(document.body, { attributes: true, childList: true, subtree: true });
            document.querySelector("[data-mock-next-date]").click();
            await new Promise((resolve) => window.setTimeout(resolve, 1_100));
            record();
            observer.disconnect();
            return frames;
        }, { attribute: `data-mock-${captureName}-count`, block: tab.block });
        assert.deepEqual(seen, [
            "content|old block|false|1",
            "no content|no block||1",
            // This writer looks at the stored prices before it asks.
            ...(tab === COMPETITOR ? ["content|new block|false|1"] : []),
            "content|new block|false|2"
        ], "the block must change together with the standard content, with its prices, and ask for today's only then");
        assert.equal(await readCount(page, `load-${name}`), 2);
        assert.equal(await page.locator(`${tab.block} [role="slider"]`).count(), 1, "a new stay date starts with the chart");
        assert.deepEqual((await readList(page, tab)).map((row) => row[0]), HOTELS);
    })));
}

async function verifySharedChoices(origin) {
    await withPage(origin, COMPETITOR, "", async (page) => {
        await waitForPrices(page, COMPETITOR);
        const inCompetitor = (selector) => page.locator(`${COMPETITOR.block} ${selector}`);
        assert.deepEqual(await readFilter(page, COMPETITOR, ROOM), { chosen: ["すべて"], offered: USUAL_ROOMS });
        assert.deepEqual(await readFilter(page, COMPETITOR, MEAL), { chosen: ["すべて"], offered: USUAL_MEALS });
        await chooseFilter(page, COMPETITOR, ROOM, "ツイン");
        await chooseFilter(page, COMPETITOR, MEAL, "朝食");
        await inCompetitor('[data-ra-next-price-guest="1"]').click();
        await inCompetitor('[data-ra-next-price-facility="a"] button').click();
        await chooseBase(page, COMPETITOR, "自社との差");
        const twinWithBreakfast = [
            ["例示イン駅前南口", "8,400 -1,300", "11,600 -1,900", MISSING, MISSING],
            ["見本ビジネスホテル本館", "9,500 -200", "13,300 -200", "17,400 -300", MISSING],
            ["自社", "9,700", "13,500", "17,700", "21,900"]
        ];
        assert.deepEqual((await readList(page, COMPETITOR)).slice(0, 3), twinWithBreakfast);

        const verifyChoices = async (tab) => {
            await waitForPrices(page, tab);
            const inTab = (selector) => page.locator(`${tab.block} ${selector}`);
            assert.deepEqual((await readFilter(page, tab, ROOM)).chosen, ["ツイン"]);
            assert.deepEqual((await readFilter(page, tab, MEAL)).chosen, ["朝食"]);
            assert.equal(await inTab('[data-ra-next-price-guest="1"]').getAttribute("aria-pressed"), "true");
            assert.equal(await inTab('[data-ra-next-price-facility="a"] button').getAttribute("aria-pressed"), "true");
            assert.equal((await readBases(page, tab)).at(-1), "*自社との差");
            assert.deepEqual((await readList(page, tab)).slice(0, 3), twinWithBreakfast);
        };
        await page.locator('[data-mock-tab="trend"]').click();
        await verifyChoices(TREND);
        await page.locator("[data-mock-next-date]").click();
        await waitForCount(page, "load-trend", 2);
        await page.waitForFunction(() => globalThis.document.querySelector("[data-mock-content]").childElementCount === 0);
        await verifyChoices(TREND);
        assert.equal(await readCount(page, "capture-trend-TWIN"), 2, "each stay date asks for the chosen room type");
        assert.equal(await readCount(page, "capture-trend-every-room"), 0, "a batch that is not shown must not be asked for");
        assert.equal(new URL(page.url()).search, "", "the filters are not part of the address");
        await chooseFilter(page, TREND, ROOM, "");
        await waitForCount(page, "capture-trend-every-room", 1);
    });
}

/** A press must not hit another button because the row has changed under the pointer. */
async function verifyFilterButtonsStayPut(origin) {
    await withPage(origin, COMPETITOR, "extra-room=1&hold=load", async (page) => {
        await page.locator(COMPETITOR.block).waitFor();
        assert.deepEqual((await readFilter(page, COMPETITOR, ROOM)).offered, USUAL_ROOMS, "the usual names must be there before any price");
        await release(page);
        await waitForPrices(page, COMPETITOR);
        assert.deepEqual((await readFilter(page, COMPETITOR, ROOM)).offered, [...USUAL_ROOMS, "和室"]);
        const buttons = await readFilterButtons(page, COMPETITOR);
        await page.locator("[data-mock-next-date]").click();
        await waitForCount(page, "load-competitor", 2);
        await page.waitForFunction(() => globalThis.document.querySelector("[data-mock-content]").childElementCount === 0);
        await waitForPrices(page, COMPETITOR);
        assert.deepEqual(await readFilterButtons(page, COMPETITOR), buttons, "a stay date with fewer room types must not move them");

        await page.locator("[data-mock-facility]").click();
        await waitForState(page, COMPETITOR, "suspended-facility-context-mismatch");
        await page.locator("[data-mock-facility]").click();
        await waitForPrices(page, COMPETITOR);
        assert.deepEqual((await readFilter(page, COMPETITOR, ROOM)).offered, USUAL_ROOMS, "names of another facility must not stay");
    });
}

/** Older prices must never look like those of today. */
async function verifyPricesOfToday(origin) {
    await Promise.all([COMPETITOR, TREND].flatMap((tab) => [
        withPage(origin, tab, "state=stale&hold=capture", async (page) => {
            await waitForStoredNames(page, tab);
            const waiting = await readList(page, tab);
            assert.deepEqual(waiting.map((row) => row.slice(1)), HOTELS.map(() => [PENDING, PENDING, PENDING, PENDING]));
            assert.deepEqual(await readAxis(page, tab), tab === COMPETITOR ? ["7/16", "7/21"] : ["89", "75", "60", "45", "30", "22"]);
            assert.equal(await readNotice(page, tab), "", "a normal wait must not be announced");
            assert.equal(await readOrder(page, tab), "安い順");
            await release(page);
            await waitForPrices(page, tab);
            assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK);
            assert.equal((await readAxis(page, tab)).at(-1), "今日");
            assert.equal(await readNotice(page, tab), "");
        }),
        withPage(origin, tab, "state=stale&hold=capture", async (page) => {
            await waitForStoredNames(page, tab);
            await page.clock.fastForward(WAIT_LIMIT_MS);
            await waitForPrices(page, tab);
            assert.equal(await readNotice(page, tab), UNREAD_TODAY);
            assert.equal(await readOrder(page, tab), "7/21の価格が安い順", "older prices need their date");
            assert.equal((await readList(page, tab)).find(([name]) => name === "見本ステーションホテル東口")[2], "12,900");
            await release(page);
            await page.waitForFunction((selector) => (
                globalThis.document.querySelector(`${selector} [data-part="notice"]`)?.textContent === ""
            ), tab.block);
            assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK, "prices that arrive late must still be shown");
        }),
        withPage(origin, tab, "state=stale&hold=capture&renamed=1", async (page) => {
            await waitForStoredNames(page, tab);
            assert.equal((await readList(page, tab))[1][0], "見本ビジネスホテル（旧名）");
            await release(page);
            await waitForPrices(page, tab);
            assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK, "a new name must replace the old one");
        }),
        withPage(origin, tab, "state=stale&capture=fail", async (page) => {
            await waitForPrices(page, tab);
            assert.equal(await readNotice(page, tab), UNREAD_TODAY);
            assert.equal(await readOrder(page, tab), "7/21の価格が安い順");
            const isVisible = await page.locator(`${tab.block} [data-part="notice"]`).evaluate((element) => (
                element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth
            ));
            assert.equal(isVisible, true, "the notice must fit into its place");
        })
    ]).concat(withPage(origin, TREND, "source=yesterday", async (page) => {
        await waitForPrices(page, TREND);
        assert.equal(await readOrder(page, TREND), "7/22の価格が安い順", "the source itself may end on the day before");
        assert.equal((await readAxis(page, TREND)).at(-1), "21");
        assert.equal(await readNotice(page, TREND), "", "nothing has failed");
        assert.deepEqual(await readBases(page, TREND), ["1日前から", "*7日前から", "30日前から", "自社との差"]);
    })));
}

async function verifyMissingPrices(origin) {
    const readEmpty = (page, tab) => page.locator(`${tab.block} [data-part="empty"]`).innerText();
    const unread = "価格を取得できません。時間をおいて再読み込みしてください。";
    await Promise.all([
        ...[COMPETITOR, TREND].flatMap((tab) => [
            withPage(origin, tab, "state=error", async (page) => {
                await page.locator(`${tab.block} [data-part="empty"]`).waitFor();
                assert.equal(await readEmpty(page, tab), unread);
            }),
            withPage(origin, tab, "state=empty&capture=fail", async (page) => {
                await page.locator(`${tab.block} [data-part="empty"]`).waitFor();
                assert.equal(await readEmpty(page, tab), unread);
                assert.equal(await page.locator(`${tab.block} [data-part="table"]`).count(), 0);
            }),
            withPage(origin, tab, "", async (page) => {
                await waitForPrices(page, tab);
                const verifyDinner = async (shown) => {
                    await page.waitForFunction(({ block, message }) => (
                        globalThis.document.querySelector(`${block} [data-part="plot"]`)?.textContent === message
                    ), { block: shown.block, message: NO_SUCH_PRICE });
                    const list = await readList(page, shown);
                    assert.deepEqual(list.map(([name]) => name).sort(), [...HOTELS].sort(), "the hotels must stay in the list");
                    assert.deepEqual(list.map((row) => row.slice(1)), HOTELS.map(() => [MISSING, MISSING, MISSING, MISSING]));
                    assert.deepEqual((await readFilter(page, shown, MEAL)).chosen, ["夕食"], "the choice must stay visible");
                };
                await chooseFilter(page, tab, ROOM, "ツイン");
                await waitForPrices(page, tab);
                await chooseFilter(page, tab, MEAL, "夕食");
                await verifyDinner(tab);
                // The other tab has no such price either and keeps the choice.
                const other = tab === TREND ? COMPETITOR : TREND;
                await page.locator(`[data-mock-tab="${tab === TREND ? "competitor" : "trend"}"]`).click();
                await verifyDinner(other);
            })
        ]),
        withPage(origin, COMPETITOR, "state=empty&capture=no-competitors", async (page) => {
            await page.locator(`${COMPETITOR.block} [data-part="empty"]`).waitFor();
            assert.equal(await readEmpty(page, COMPETITOR), "競合施設が設定されていません。");
        }),
        withPage(origin, COMPETITOR, "state=single", async (page) => {
            await waitForPrices(page, COMPETITOR);
            assert.deepEqual(await readBases(page, COMPETITOR), ["*自社との差"], "one day has nothing to be compared with");
            assert.equal((await readList(page, COMPETITOR))[0][2], "9,700 -1,900");
            assert.equal(await page.locator(`${COMPETITOR.block} [data-part="plot"]`).innerText(), "2日分の価格がそろうと、推移を表示します。");
            assert.equal(await page.locator(`${COMPETITOR.block} [data-ra-next-price-values]`).isVisible(), false);
        }),
        withPage(origin, TREND, "competitors=11", async (page) => {
            await waitForPrices(page, TREND);
            const list = await readList(page, TREND);
            assert.equal(list.length, 12);
            assert.deepEqual(list.map((row) => Number(row[2].split(" ")[0].replace(",", ""))), [
                9_700, 11_400, 11_600, 11_600, 11_900, 12_300, 13_000, 13_700, 14_400, 14_900, 15_100, 15_800
            ]);
            assert.equal(list[2][0], "自社", "the own hotel comes first among equal prices");
            await chooseBase(page, TREND, "自社との差");
            const equal = page.locator(`${TREND.block} [data-ra-next-price-facility="f0"] [data-part="amount"]`).nth(1);
            assert.equal(await equal.textContent(), "11,600", "an equal price needs no number");
            assert.equal(await equal.getAttribute("aria-label"), "11,600円、自社と同じ。素泊まり。自社は11,600円");
            const isCut = await page.locator(`${TREND.block} [data-part="body"]`).evaluate((element) => (
                element.scrollHeight > element.clientHeight
            ));
            assert.equal(isCut, false, "a longer list must get the height it needs");
        }),
        withPage(origin, TREND, "factor=9", async (page) => {
            await waitForPrices(page, TREND);
            await page.addStyleTag({ content: "body, body * { font-family: Meiryo, Verdana, sans-serif !important; }" });
            await page.locator(`${TREND.block} [data-ra-next-price-guest="4"]`).click();
            const nameWidth = await page.locator(`${TREND.block} [data-part="order"]`).evaluate((element) => element.clientWidth);
            assert.ok(nameWidth >= 110, `long prices must leave room for the names, ${nameWidth}`);
            assert.equal((await readList(page, TREND))[1][4], "184,200 -15,500");
        }, { height: 768, width: 1366 })
    ]);
}

async function verifyHighlight(origin) {
    await Promise.all([COMPETITOR, TREND].map((tab) => withPage(origin, tab, "", async (page) => {
        await waitForPrices(page, tab);
        const row = (id) => page.locator(`${tab.block} [data-ra-next-price-facility="${id}"]`);
        const readHighlight = () => page.evaluate((selector) => {
            const root = globalThis.document.querySelector(selector);
            const read = (query, attribute) => Array.from(root.querySelectorAll(query), (element) => element.getAttribute(attribute));
            return {
                lines: read("[data-ra-next-price-series][data-highlighted]", "data-ra-next-price-series"),
                names: Array.from(root.querySelectorAll("[data-ra-next-price-name]"), (element) => element.textContent),
                rows: read("tr[data-highlighted]", "data-ra-next-price-facility")
            };
        }, tab.block);
        const measure = () => page.locator(`${tab.block} [data-part="prices"] :is(th, td)`).evaluateAll((cells) => cells.map((cell) => {
            const { height, left, top, width } = cell.getBoundingClientRect();
            return [left, top, width, height, globalThis.getComputedStyle(cell.querySelector("*") ?? cell).fontWeight].join("|");
        }));
        const before = await measure();
        assert.deepEqual(await readHighlight(), { lines: [], names: ["自社"], rows: [] });
        await row("a").locator("td").first().hover();
        assert.deepEqual(await readHighlight(), { lines: ["a"], names: ["サンプルホテル中央駅前 プレ…", "自社"], rows: ["a"] });
        await row("a").locator("td").first().click();
        await page.mouse.move(2, 2);
        assert.deepEqual((await readHighlight()).lines, ["a"], "a chosen hotel stays highlighted");
        await row("d").locator("td").first().hover();
        assert.deepEqual((await readHighlight()).lines, ["d"], "only one hotel is dark at a time");
        await page.mouse.move(2, 2);
        assert.deepEqual(await measure(), before, "a choice must not change sizes, places or the weight of the text");
        const tip = page.locator(`${tab.block} [data-ra-next-text-tooltip]`);
        // Whether a name is cut depends on the fonts of the machine, so this makes sure that it is.
        await page.addStyleTag({ content: '[data-part="name-text"] { max-width: 40px; }' });
        await row("d").locator("button").hover();
        assert.equal(await tip.isVisible(), false, "passing over the names must not cover them");
        await tip.waitFor();
        assert.equal(await tip.textContent(), "サンプルホテル＆スパ リバーサイドタワー", "a cut name must be readable");
        await page.mouse.move(2, 2);
        const strokes = await page.evaluate((selector) => Object.fromEntries(["own", "a", "b"].map((id) => {
            const { color, strokeWidth } = globalThis.getComputedStyle(
                globalThis.document.querySelector(`${selector} [data-ra-next-price-series="${id}"]`)
            );
            return [id, `${color} ${strokeWidth}`];
        })), tab.block);
        assert.deepEqual(strokes, { a: "rgb(61, 72, 83) 2.5px", b: "rgb(138, 151, 164) 1.5px", own: "rgb(45, 125, 195) 3px" });
        const own = await page.locator(`${tab.block} [data-ra-next-price-series]`).last().getAttribute("data-ra-next-price-series");
        assert.equal(own, "own", "no line may cover the own one");

        await row("b").locator("button").focus();
        assert.deepEqual((await readHighlight()).lines, ["b"], "the keyboard must show the same");
        await page.keyboard.press("Enter");
        assert.equal(await row("b").locator("button").getAttribute("aria-pressed"), "true");
        assert.equal(await row("a").locator("button").getAttribute("aria-pressed"), "false");
        await page.keyboard.press("Enter");
        assert.equal(await row("b").locator("button").getAttribute("aria-pressed"), "false", "a second press takes the choice back");
        assert.equal(await row("b").locator("button").evaluate((element) => element === globalThis.document.activeElement), true);
        assert.equal(await page.locator(`${tab.block} tr[data-own] button`).count(), 0, "the own hotel is always marked");
    }, WHOLE_TAB)));
}

async function verifyCursor(origin) {
    const readTooltip = (page, tab) => page.locator(`${tab.block} [data-ra-next-chart-tooltip]`).evaluate((element) => (
        element.hidden ? null : [
            element.querySelector("strong").textContent,
            ...Array.from(element.querySelectorAll("span"), (item) => item.textContent)
        ]
    ));
    await Promise.all([
        withPage(origin, TREND, "", async (page) => {
            await waitForPrices(page, TREND);
            const slider = page.locator(`${TREND.block} [role="slider"]`);
            assert.equal(await page.locator(`${TREND.block} :is(svg [tabindex], svg title)`).count(), 0);
            await slider.focus();
            assert.deepEqual((await readTooltip(page, TREND)).slice(0, 11), [
                "今日（宿泊20日前）", "自社との差",
                "例示イン駅前南口", "9,700", "-1,900",
                "見本ビジネスホテル本館", "11,400", "-200",
                "自社", "11,600", ""
            ]);
            assert.match(await slider.getAttribute("aria-valuetext"), /今日（宿泊20日前）、例示イン駅前南口9,700、自社との差は-1,900、/u);
            await page.keyboard.press("ArrowLeft");
            assert.equal((await readTooltip(page, TREND))[0], "宿泊21日前（7/22）");
            await page.keyboard.press("Home");
            assert.equal((await readTooltip(page, TREND))[0], "宿泊89日前（5/15）");
            await page.keyboard.press("Escape");
            assert.equal(await readTooltip(page, TREND), null);
            const plot = await slider.boundingBox();
            await page.mouse.move(plot.x + plot.width * (29 / 69) + 1, plot.y + 20);
            assert.equal((await readTooltip(page, TREND))[0], "宿泊60日前（6/13）", "the pointer must pick the nearest day");
            await page.mouse.move(2, 2);
            assert.equal(await readTooltip(page, TREND), null);
        }),
        withPage(origin, COMPETITOR, "", async (page) => {
            await waitForPrices(page, COMPETITOR);
            const plot = await page.locator(`${COMPETITOR.block} [role="slider"]`).boundingBox();
            const seen = [];
            for (const share of [0, 0.3, 0.45, 0.7, 0.9, 1]) {
                await page.mouse.move(plot.x + 1 + (plot.width - 2) * share, plot.y + 20);
                seen.push((await readTooltip(page, COMPETITOR))[0]);
            }
            // The days stand apart like in the calendar: 7/16, 7/21 and today, 7/23.
            assert.deepEqual(seen, [
                "7/16（宿泊27日前）", "7/16（宿泊27日前）", "7/21（宿泊22日前）", "7/21（宿泊22日前）",
                "今日（宿泊20日前）", "今日（宿泊20日前）"
            ]);
        }, WHOLE_TAB)
    ]);
}

async function verifyValueTable(origin) {
    await Promise.all([COMPETITOR, TREND].map((tab) => withPage(origin, tab, "", async (page) => {
        await waitForPrices(page, tab);
        const button = page.locator(`${tab.block} [data-ra-next-price-values]`);
        assert.equal(await button.innerText(), "表で見る");
        await button.click();
        const rows = await page.locator(`${tab.block} [data-part="plot"] tr`).evaluateAll((elements) => elements.map((row) => (
            Array.from(row.cells, (cell) => cell.textContent)
        )));
        const isTrend = tab === TREND;
        assert.deepEqual(rows[0], [
            isTrend ? "宿泊の何日前" : "記録した日", "自社", ...HOTELS.filter((name) => name !== "自社")
        ], "the own hotel stands next to the days");
        assert.equal(rows.length, isTrend ? 71 : 4);
        assert.deepEqual(rows[1], [
            isTrend ? "20日前（今日）" : "今日", "11,600", "9,700", "11,400", "11,900", "14,900", "15,800"
        ]);
        assert.equal(rows[2][0], isTrend ? "21日前（7/22）" : "7/21");
        await page.locator(`${tab.block} [data-ra-next-price-guest="4"]`).click();
        const names = await page.locator(`${tab.block} [data-part="plot"] thead th`).allTextContents();
        assert.equal(names.at(-1), "例示イン駅前南口");
        assert.equal(await page.locator(`${tab.block} [data-part="plot"] tbody tr`).first().locator("td").last().innerText(), MISSING);
        assert.equal(await button.innerText(), "グラフで見る");
        await button.click();
        assert.equal(await page.locator(`${tab.block} [role="slider"]`).count(), 1);
    })));
}

/** The standard table gets new prices while the page is open, and the list below it has to agree with it. */
async function verifyNewerPrices(origin) {
    await withPage(origin, COMPETITOR, "hold=capture", async (page) => {
        await waitForCount(page, "capture-competitor", 1);
        await waitForPrices(page, COMPETITOR);
        assert.deepEqual(await readList(page, COMPETITOR), SINCE_LAST_WEEK, "the prices of this morning stay until newer ones are there");
        const block = page.locator(COMPETITOR.block);
        const before = await block.boundingBox();
        await page.evaluate((selector) => {
            globalThis.document.dispatchEvent(new CustomEvent("mock-new-rate"));
            new globalThis.MutationObserver(() => {
                globalThis.sawWaiting ||= globalThis.document.querySelector(`${selector} [data-part="placeholder"]`) !== null;
            }).observe(globalThis.document.querySelector(selector), { childList: true, subtree: true });
        }, COMPETITOR.block);
        await release(page);
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} tr[data-own]`)?.textContent.includes("12,100")
        ), COMPETITOR.block);
        const [cheapest, second, , east, ...dearer] = SINCE_LAST_WEEK;
        assert.deepEqual(await readList(page, COMPETITOR), [
            cheapest, second, east, ["自社", "8,300 +500", "12,100 +500", "16,300 +500", "20,500 +500"], ...dearer
        ]);
        assert.deepEqual(await block.boundingBox(), before, "newer prices must not move anything");
        assert.equal(await page.evaluate(() => globalThis.sawWaiting === true), false, "known prices must not give way to a wait");
        assert.equal(await readNotice(page, COMPETITOR), "");

        const openAgain = async () => {
            await page.locator('[data-mock-tab="none"]').click();
            await waitForState(page, COMPETITOR, COMPETITOR.waiting);
            await page.locator('[data-mock-tab="competitor"]').click();
            await waitForState(page, COMPETITOR, COMPETITOR.mounted);
            await waitForPrices(page, COMPETITOR);
        };
        await openAgain();
        assert.equal(await readCount(page, "capture-competitor"), 1, "prices of a moment ago are good enough");
        await page.clock.fastForward(5 * 60_000);
        assert.equal(await readCount(page, "capture-competitor"), 1, "nothing may be fetched while the tab just stays open");
        await openAgain();
        await waitForCount(page, "capture-competitor", 2);
    });
    await withPage(origin, COMPETITOR, "capture=fail", async (page) => {
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} [data-part="notice"]`)?.textContent !== ""
        ), COMPETITOR.block);
        assert.equal(await readNotice(page, COMPETITOR), "最新の価格を取得できません。10:30の価格を表示しています。");
        assert.deepEqual(await readList(page, COMPETITOR), SINCE_LAST_WEEK);
        assert.equal(await readOrder(page, COMPETITOR), "安い順");
    });
}

async function verifyHiddenTab(origin) {
    await Promise.all([COMPETITOR, TREND].map((tab) => withPage(origin, tab, "", async (page) => {
        await waitForPrices(page, tab);
        const isSameBlock = () => page.evaluate((selector) => {
            const blocks = globalThis.document.querySelectorAll(selector);
            globalThis.firstBlock ??= blocks[0];
            return blocks.length === 1 && blocks[0] === globalThis.firstBlock;
        }, tab.block);
        await isSameBlock();
        await setVisibility(page, "hidden");
        await waitForState(page, tab, "suspended-hidden");
        await page.clock.fastForward(60_000);
        assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK, "the prices must stay while the browser tab is hidden");
        await setVisibility(page, "visible");
        await waitForState(page, tab, tab.mounted);
        assert.equal(await isSameBlock(), true, "the same block must be there when the browser tab is shown again");
        assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK);
        const loadName = tab === COMPETITOR ? "load-competitor" : "load-trend";
        assert.equal(await readCount(page, loadName), 1);
        assert.equal(await readCount(page, tab === COMPETITOR ? "capture-competitor" : "capture-trend-every-room"), 1);

        await setVisibility(page, "hidden");
        await waitForState(page, tab, "suspended-hidden");
        await page.evaluate(async () => {
            const { document, window } = globalThis;
            document.querySelector("[data-mock-next-date]").click();
            await new Promise((resolve) => window.setTimeout(resolve, 1_100));
        });
        assert.equal(await readCount(page, loadName), 1, "a new stay date must wait while the browser tab is hidden");
        await setVisibility(page, "visible");
        await waitForCount(page, loadName, 2);
        await waitForPrices(page, tab);
    })));
}

/** A batch is stored as a whole. The trends ask once more after an interruption, the competitor prices on every return. */
async function verifyInterruptedBatches(origin) {
    const ways = [
        [(page) => setVisibility(page, "hidden"), (page) => setVisibility(page, "visible"), "suspended-hidden"],
        [(page) => page.locator('[data-mock-tab="none"]').click(), null, null]
    ];
    await Promise.all([COMPETITOR, TREND].flatMap((tab) => ways.map(([leave, comeBack, state]) => (
        withPage(origin, tab, "state=stale&hold=capture", async (page) => {
            const captureName = tab === COMPETITOR ? "capture-competitor" : "capture-trend-every-room";
            const cancelName = tab === COMPETITOR ? "cancel-capture-competitor" : "cancel-capture-trend";
            const open = comeBack ?? (() => page.locator(`[data-mock-tab="${tab === COMPETITOR ? "competitor" : "trend"}"]`).click());
            await waitForCount(page, captureName, 1);
            const counts = [];
            for (let round = 1; round <= 3; round += 1) {
                await leave(page);
                await waitForState(page, tab, state ?? tab.waiting);
                await open(page);
                await waitForState(page, tab, tab.mounted);
                counts.push(await readCount(page, captureName));
            }
            assert.deepEqual(counts, tab === COMPETITOR ? [2, 3, 4] : [2, 2, 2]);
            assert.ok(await readCount(page, cancelName) >= (tab === COMPETITOR ? 3 : 2), "an unfinished batch must be stopped");
            if (tab === TREND) {
                await waitForPrices(page, tab);
                assert.equal(await readNotice(page, tab), UNREAD_TODAY, "a batch that is given up must not look like a wait");
            } else {
                await release(page);
                await waitForPrices(page, tab);
                assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK);
            }
        })
    ))));
}

async function verifyRouteFacilityAndCopies(origin) {
    await Promise.all([COMPETITOR, TREND].map((tab) => withPage(origin, tab, "", async (page) => {
        await waitForPrices(page, tab);
        const readStyles = () => page.locator(`style[data-ra-next-price-comparison-style]`).count();
        assert.equal(await readStyles(), 1);
        await page.locator("[data-mock-route-away]").click();
        await waitForState(page, tab, "suspended-route");
        assert.equal(await page.locator(tab.block).count(), 0);
        assert.equal(await readStyles(), 0);
        await page.locator("[data-mock-route-back]").click();
        await waitForPrices(page, tab);

        await page.locator("[data-mock-facility]").click();
        await waitForState(page, tab, "suspended-facility-context-mismatch");
        assert.equal(await page.locator(tab.block).count(), 0, "prices of another facility must not stay on the page");
        await page.locator("[data-mock-facility]").click();
        await waitForPrices(page, tab);
        assert.deepEqual(await readList(page, tab), SINCE_LAST_WEEK);

        await page.evaluate((selector) => {
            const block = globalThis.document.querySelector(selector);
            block.parentElement.append(block.cloneNode(true));
        }, tab.block);
        await waitForState(page, tab, "suspended-duplicate-root");
        assert.equal(await page.locator(tab.block).count(), 0);
    })));
}

async function verifyRangeOfDates(origin) {
    await Promise.all([
        withPage(origin, TREND, "stay=20261020", async (page) => {
            await page.locator(TREND.block).waitFor();
        }),
        withPage(origin, TREND, "stay=20261021", async (page) => {
            await waitForState(page, TREND, TREND.waiting);
            assert.equal(await page.locator(TREND.block).count(), 0, "there are no trends for stay dates more than 89 days ahead");
            assert.equal(await readCount(page, "load-trend"), 0);
            await page.locator('[data-mock-tab="competitor"]').click();
            await page.locator(COMPETITOR.block).waitFor();
        }),
        withPage(origin, TREND, "stay=20260720&state=empty", async (page) => {
            await waitForCount(page, "load-trend", 1);
            await waitForState(page, TREND, TREND.waiting);
            assert.equal(await page.locator(TREND.block).count(), 0, "a past stay date without prices must not push the page down");
        }),
        withPage(origin, TREND, "stay=20260720", async (page) => {
            await waitForPrices(page, TREND);
            assert.equal((await readList(page, TREND)).length, 6);
        })
    ]);
}

/** A page that stays open over midnight must not go on calling yesterday today. */
async function verifyMidnight(origin) {
    await Promise.all([COMPETITOR, TREND].map((tab) => withPage(origin, tab, "capture=fail", async (page) => {
        await waitForPrices(page, tab);
        const name = tab === COMPETITOR ? "competitor" : "trend";
        await setVisibility(page, "hidden");
        await waitForState(page, tab, "suspended-hidden");
        await page.clock.fastForward(24 * 60 * 60 * 1_000);
        assert.equal(await readCount(page, `load-${name}`), 1);
        await setVisibility(page, "visible");
        await waitForCount(page, `load-${name}`, 2);
        await waitForState(page, tab, tab.mounted);
        await waitForCount(page, tab === COMPETITOR ? "capture-competitor" : "capture-trend-every-room", 2);
        await waitForPrices(page, tab);
        assert.equal(await readOrder(page, tab), "7/23の価格が安い順");
    })));
}

async function verifyColours(page, tab) {
    const tones = await page.locator(`${tab.block} [data-part="change"]`).evaluateAll((elements) => elements
        .filter((element) => element.textContent !== "")
        .map((element) => {
            const cell = element.closest("td");
            const background = globalThis.getComputedStyle(cell).backgroundColor;
            return {
                background: background === "rgba(0, 0, 0, 0)" ? "rgb(255, 255, 255)" : background,
                color: globalThis.getComputedStyle(element).color,
                sign: element.textContent[0]
            };
        }));
    assert.ok(tones.length > 0);
    for (const { background, color, sign } of tones) {
        assert.equal(color, sign === "+" ? "rgb(36, 115, 75)" : "rgb(179, 64, 64)");
        assert.ok(contrastRatio(color, background) >= 4.5, `${color} on ${background} must keep 4.5:1 contrast`);
    }
}

function contrastRatio(foreground, background) {
    const [light, dark] = [foreground, background].map((color) => {
        const [red, green, blue] = color.match(/\d+/gu).slice(0, 3).map((channel) => {
            const value = Number(channel) / 255;
            return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    }).sort((left, right) => right - left);
    return (light + 0.05) / (dark + 0.05);
}

/** One press is enough. Nothing has to be opened first. */
async function chooseFilter(page, tab, attribute, name) {
    await page.locator(`${tab.block} [${attribute}="${name}"]`).click();
}

async function readFilter(page, tab, attribute) {
    const buttons = page.locator(`${tab.block} [${attribute}]`);
    return {
        chosen: await page.locator(`${tab.block} [${attribute}][aria-pressed="true"]`).allTextContents(),
        offered: await buttons.allTextContents()
    };
}

async function readFilterButtons(page, tab) {
    return page.locator(`${tab.block} [data-part="filters"] button`).evaluateAll((buttons) => buttons.map((button) => {
        const { left, top } = button.getBoundingClientRect();
        return [button.textContent, Math.round(left), Math.round(top + globalThis.window.scrollY)].join(" ");
    }));
}

async function chooseBase(page, tab, name) {
    await page.locator(`${tab.block} [data-ra-next-price-base]`, { hasText: name }).click();
}

/** The chosen one is marked with an asterisk. */
async function readBases(page, tab) {
    return page.locator(`${tab.block} [data-ra-next-price-base]`).evaluateAll((buttons) => buttons.map((button) => (
        `${button.getAttribute("aria-pressed") === "true" ? "*" : ""}${button.textContent}`
    )));
}

async function readList(page, tab) {
    return page.locator(`${tab.block} [data-part="prices"] tbody tr`).evaluateAll((rows, pendingText) => rows.map((row) => (
        Array.from(row.cells).map((cell) => (
            cell.querySelector('[data-part="placeholder"]') === null
                ? Array.from(cell.querySelectorAll('[data-part="name-text"], [data-part="price"], [data-part="change"]'))
                    .map((element) => element.textContent)
                    .filter((text) => text !== "")
                    .join(" ")
                : pendingText
        ))
    )), PENDING);
}

async function readAxis(page, tab) {
    return page.locator(`${tab.block} [data-ra-next-price-axis-label]`).evaluateAll((labels) => labels
        .sort((left, right) => Number(left.getAttribute("x")) - Number(right.getAttribute("x")))
        .map((label) => label.textContent));
}

async function readNotice(page, tab) {
    return page.locator(`${tab.block} [data-part="notice"]`).textContent();
}

async function readOrder(page, tab) {
    return page.locator(`${tab.block} [data-part="order"]`).textContent();
}

/** Lets a held read or batch go on. */
async function release(page) {
    await page.evaluate(() => {
        globalThis.document.documentElement.setAttribute("data-mock-released", "");
        globalThis.document.dispatchEvent(new CustomEvent("mock-release"));
    });
}

async function setVisibility(page, value) {
    await page.evaluate((visibility) => {
        Object.defineProperty(globalThis.document, "visibilityState", { configurable: true, get: () => visibility });
        globalThis.document.dispatchEvent(new Event("visibilitychange"));
    }, value);
}

async function waitForState(page, tab, value) {
    await page.waitForFunction(({ attribute, expected }) => (
        globalThis.document.documentElement.getAttribute(attribute) === expected
    ), { attribute: tab.state, expected: value });
}

async function waitForCount(page, name, minimum) {
    await page.waitForFunction(({ attribute, expected }) => (
        Number(globalThis.document.documentElement.getAttribute(attribute) ?? "0") >= expected
    ), { attribute: `data-mock-${name}-count`, expected: minimum });
}

async function readCount(page, name) {
    return Number(await page.locator("html").getAttribute(`data-mock-${name}-count`) ?? "0");
}

async function waitForPrices(page, tab) {
    await page.waitForFunction((selector) => {
        const element = globalThis.document.querySelector(selector);
        return element?.getAttribute("aria-busy") === "false"
            && element.querySelector('[data-part="price"]') !== null
            && element.querySelector('[data-part="placeholder"]') === null;
    }, tab.block);
}

async function waitForStoredNames(page, tab) {
    await page.waitForFunction((selector) => (
        globalThis.document.querySelectorAll(`${selector} [data-part="name-text"]`).length > 0
    ), tab.block);
}

function withPage(origin, tab, query, run, viewport = { height: 900, width: 1440 }) {
    const slot = pageCount % pageSlots.length;
    pageCount += 1;
    const result = pageSlots[slot].then(() => runPage(origin, `?${tab.query}${query === "" ? "" : `&${query}`}`, run, viewport));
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
        error.message = `${query}: ${error.message}`;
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for the price check");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
