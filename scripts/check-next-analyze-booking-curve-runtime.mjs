import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = "/dev/fixtures/next-analyze-booking-curve/";
const block = "[data-ra-next-booking-curve-reference-root]";
const chartHeader = '[data-testid="booking-curve-main-chart-header"]';
const roomButton = '[data-testid="booking-curve-rm-room-group-list"] li';
const slider = `${block} [role="slider"]`;
const tooltip = `${block} [data-ra-next-booking-curve-reference-tooltip]`;
const segmentAttribute = "data-ra-next-booking-curve-reference-segment";
const visibilityAttribute = "data-ra-next-booking-curve-reference-visibility";
const valuesButton = `${block} [data-ra-next-booking-curve-reference-values]`;
const roomSelect = `${block} [data-ra-next-booking-curve-reference-scope]`;
const PENDING = "(pending)";
const MISSING = "−";
const UNREAD_ROOMS = "取得できない室数があります。時間をおいて再読み込みしてください。";
const WAIT_LIMIT_MS = 15_000;
const FIXED_NOW = new Date("2026-07-23T03:00:00Z");
const HOTEL = [
    ["現在", "25", "31", "35", "38", "40", "42", "43", "残り 24室"],
    ["直近型より", "+5.0", "+4.4", "+3.4", "+3.6", "+3.2", "+3.5", "+3.3", "着地まで、いつもは +3.0室"],
    ["季節型より", "+1.0", "-0.5", "+1.0", "-0.6", "0", "+0.9", "+0.5", "着地まで、いつもは +2.5室"]
];
const SINGLE = [
    ["現在", "8", "10", "12", "13", "14", "14", "14", "残り 8室"],
    ["直近型より", "+1.0", "+0.9", "+1.2", "+1.3", "+1.8", "+0.9", "+0.8", "着地まで、いつもは +1.3室"],
    ["季節型より", "-0.5", "-0.6", "+0.3", "-0.1", "+0.5", "+0.5", "0", "着地まで、いつもは +1.0室"]
];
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
    await withFixturePage(origin, "", (page) => waitForSettledRows(page));
    await Promise.all([
        verifyNumbers(origin),
        verifyChangeColours(origin),
        verifyStandardChartsStayPut(origin),
        verifyFollowsStandardRooms(origin),
        verifyOwnRoomChoice(origin),
        verifyArrivesWithStandardTab(origin),
        verifyHiddenTabKeepsTheBlock(origin),
        verifyInterruptedReadsResume(origin),
        verifyMissingSourcesAreReadTogether(origin),
        verifyCursor(origin),
        verifyLinesAndTables(origin),
        verifyUnavailableValues(origin),
        verifyRouteAndDateChanges(origin)
    ]);
    console.log("Next Analyze booking curve runtime checks passed");
} finally {
    await browser?.close();
    await server.close();
}
async function verifyNumbers(origin) {
    await Promise.all([1864, 1440, 1100, 390].map((width) => withFixturePage(origin, "", async (page) => {
        await waitForSettledRows(page);
        if (width >= 1440) {
            assert.deepEqual(await readRows(page), HOTEL);
        }
        await chooseRoom(page, "シングル（mock）");
        if (width >= 1440) {
            assert.deepEqual(await readRows(page), SINGLE);
        }
        const facts = await page.evaluate(({ block: selector, header }) => {
            const { document } = globalThis;
            const root = document.querySelector(selector);
            const textBox = (element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return range.getBoundingClientRect();
            };
            const center = (box) => box.left + box.width / 2;
            const labels = new Map(Array.from(root.querySelectorAll("[data-ra-next-booking-curve-reference-x-axis-label]"))
                .map((label) => [label.getAttribute("data-ra-next-booking-curve-reference-x-axis-label"), label.getBoundingClientRect()]));
            // The first header names the rows, the last one what is still to come.
            const days = Array.from(root.querySelectorAll('[data-part="days"] > *')).map((day) => (
                /^宿泊(\d+)日前$/u.exec(day.textContent)?.[1] ?? "today"
            )).slice(1, -1);
            const rows = Array.from(root.querySelectorAll('[data-part="row"]')).map((row) => (
                Array.from(row.children).map(textBox).sort((left, right) => left.left - right.left)
            ));
            const axis = Array.from(labels.values()).sort((left, right) => left.left - right.left);
            const gaps = (boxes) => boxes.slice(1).map((box, index) => box.left - boxes[index].right);
            return {
                isBetween: root.previousElementSibling.matches('[data-testid="booking-curve-rm-room-group-list"]')
                    && root.nextElementSibling === document.querySelector(header),
                height: root.getBoundingClientRect().height,
                offsets: rows.flatMap((row) => days.map((day, index) => center(row[index + 1]) - center(labels.get(day)))),
                overflow: document.documentElement.scrollWidth - globalThis.window.innerWidth,
                right: Math.max(...rows.flat().map((box) => box.right), ...axis.map((box) => box.right)) - root.getBoundingClientRect().right,
                smallestGap: Math.min(...rows.flatMap(gaps), ...gaps(axis)),
                text: root.innerText
            };
        }, { block, header: chartHeader });
        assert.equal(facts.isBetween, true, "the block stands between the standard room buttons and the standard charts");
        assert.equal(facts.height, 406, "the height must not depend on the page width");
        assert.ok(facts.offsets.length >= 6, "today and at least one earlier day must have numbers");
        for (const offset of facts.offsets) {
            assert.ok(Math.abs(offset) <= 1.5, `a number must stand under its day at ${width}px, off by ${offset}`);
        }
        assert.ok(facts.smallestGap >= 4, `numbers and days must not touch at ${width}px, gap ${facts.smallestGap}`);
        assert.ok(facts.right <= 5, `nothing may leave the block at ${width}px, over by ${facts.right}`);
        assert.ok(facts.overflow <= 0, `the page must not scroll sideways at ${width}px`);
        assert.doesNotMatch(facts.text, /cache|source|LT|ACT|rank|booking|curve|次アクション|判定|準備中|更新中/u);
    }, { height: 900, width })));
}

async function verifyChangeColours(origin) {
    await withFixturePage(origin, "?share=0.95", async (page) => {
        await waitForSettledRows(page);
        const colours = {};
        for (const cell of await page.locator(`${block} [data-part="row"]:not(:nth-child(2)) [data-part="cell"]`).all()) {
            const { background, color } = await readTone(cell);
            assert.ok(contrastRatio(color, background) >= 4.5, `${color} on ${background} must keep 4.5:1 contrast`);
            const [sign] = await cell.innerText();
            (colours[sign] ??= new Set()).add(color);
        }
        assert.deepEqual(colours["+"], new Set(["rgb(36, 115, 75)"]));
        assert.deepEqual(colours["-"], new Set(["rgb(179, 64, 64)"]));
    });
}

/** The block stands above the standard charts, so it may never change its height. */
async function verifyStandardChartsStayPut(origin) {
    await Promise.all([1440, 390].map((width) => withFixturePage(origin, "?state=loading", async (page) => {
        const readTop = () => page.locator(chartHeader).evaluate((element) => (
            Math.round((element.getBoundingClientRect().top + globalThis.window.scrollY) * 10) / 10
        ));
        await page.locator(block).waitFor();
        assert.deepEqual((await readRows(page)).map((row) => row[1]), [PENDING, PENDING, PENDING]);
        const top = await readTop();
        for (const [name, run] of [
            ["a read that takes too long", () => page.clock.fastForward(WAIT_LIMIT_MS)],
            ["the rooms", async () => {
                await announce(page, "settled");
                await waitForSettledRows(page);
            }],
            ["one room", () => chooseRoom(page, "シングル（mock）")],
            ["group bookings", () => page.locator(`[${segmentAttribute}="group"]`).click()],
            ["a hidden line", () => page.locator(`[${visibilityAttribute}="recent"]`).click()],
            ["the table", () => page.locator(valuesButton).click()],
            ["the chart again", () => page.locator(valuesButton).click()],
            ["a room without a comparison", async () => {
                await page.locator(roomButton, { hasText: "別館（mock）" }).click();
                await page.locator(`${block} [data-part="empty"]`).waitFor();
            }],
            ["all rooms", () => chooseRoom(page, "全て")],
            ["a hidden browser tab", () => setVisibility(page, "hidden")],
            ["the browser tab again", () => setVisibility(page, "visible")]
        ]) {
            await run();
            assert.equal(await readTop(), top, `${name} must not move the standard charts at ${width}px`);
        }
    }, { height: 900, width })));
}

async function verifyFollowsStandardRooms(origin) {
    await Promise.all(["", "?rooms=fade"].map((query) => withFixturePage(origin, query, async (page) => {
        await waitForSettledRows(page);
        const readMarkup = async () => (await page.locator('[data-testid="booking-curve-rm-room-group-list"]')
            .evaluate((list) => list.outerHTML)).replaceAll(' class=""', "");
        const markup = await readMarkup();
        await chooseRoom(page, "シングル（mock）");
        assert.deepEqual(await readRows(page), SINGLE, "the block must show the room chosen on the standard page");
        assert.equal(await readCount(page, "load-room-single"), 1);
        assert.equal(await readCount(page, "load-room-twin"), 0, "a room that is not chosen must not be read");
        await page.waitForFunction((selector) => (
            globalThis.document.querySelectorAll(`${selector} [data-ra-next-booking-curve-rank-marker]`).length === 2
        ), block);

        const loads = await readCount(page, "load");
        await page.locator(roomButton, { hasText: "別館（mock）" }).click();
        await page.locator(`${block} [data-part="empty"]`).waitFor();
        await page.clock.runFor(400);
        assert.equal(await page.locator(`${block} [data-part="empty"]`).innerText(), "この部屋タイプの比較はありません。");
        assert.equal(await readCount(page, "load"), loads, "a room without a comparison must not be read");

        await chooseRoom(page, "全て");
        assert.deepEqual(await readRows(page), HOTEL);
        assert.equal(await page.locator(roomSelect).isVisible(), false, "the standard buttons are the only room choice");
        assert.equal(await readMarkup(), markup, "the standard buttons must stay untouched");
    })));
}

async function verifyOwnRoomChoice(origin) {
    await Promise.all(["?rooms=none", "?rooms=foreign"].map((query) => withFixturePage(origin, query, async (page) => {
        await page.locator(roomSelect).waitFor();
        await waitForSettledRows(page);
        assert.deepEqual(await page.locator(`${roomSelect} option`).allTextContents(), [
            "ホテル全体",
            "シングル（mock）",
            "ツイン（mock）"
        ]);
        await page.locator(roomSelect).selectOption("room:single");
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} [data-part="ahead"]`)?.textContent === "残り 8室"
        ), block);
        assert.deepEqual(await readRows(page), SINGLE);
        await page.evaluate(() => globalThis.document.body.append("x"));
        await page.clock.runFor(400);
        assert.equal(await page.locator(roomSelect).inputValue(), "room:single", "a change of the page must keep the choice");
    })));
}

/** Checked before any timer or frame, so the browser never draws the charts at another place. */
async function verifyArrivesWithStandardTab(origin) {
    await withFixturePage(origin, "", async (page) => {
        await waitForSettledRows(page);
        const counts = await page.evaluate(async (selector) => {
            const { document, window } = globalThis;
            const count = () => document.querySelectorAll(selector).length;
            document.querySelector("[data-mock-hide]").click();
            await Promise.resolve();
            const closed = count();
            await new Promise((resolve) => window.setTimeout(resolve, 25));
            document.querySelector("[data-mock-show]").click();
            await Promise.resolve();
            return { closed, open: count() };
        }, block);
        assert.deepEqual(counts, { closed: 0, open: 1 });
        await waitForSettledRows(page);
        assert.deepEqual(await readRows(page), HOTEL);
        assert.equal(await readCount(page, "load"), 1, "values that are still there must not be read again");
    });
}

async function verifyHiddenTabKeepsTheBlock(origin) {
    await withFixturePage(origin, "", async (page) => {
        await waitForSettledRows(page);
        await chooseRoom(page, "シングル（mock）");
        const isSameBlock = () => page.evaluate((selector) => {
            const blocks = globalThis.document.querySelectorAll(selector);
            globalThis.firstBlock ??= blocks[0];
            return blocks.length === 1 && blocks[0] === globalThis.firstBlock;
        }, block);
        await isSameBlock();
        const loads = await readCount(page, "load");
        await setVisibility(page, "hidden");
        await waitForState(page, "suspended-hidden");
        await announce(page, "stored", "room:single");
        await page.clock.fastForward(60_000);
        assert.equal(await readCount(page, "load"), loads, "nothing may be read while the browser tab is hidden");
        await setVisibility(page, "visible");
        await waitForState(page, "mounted-booking-comparison");
        assert.equal(await isSameBlock(), true, "the same block must be there when the browser tab is shown again");
        await waitForCount(page, "load", loads + 1);
        await waitForSettledRows(page);
        assert.deepEqual(await readRows(page), SINGLE);
    });
}

async function verifyInterruptedReadsResume(origin) {
    const ways = [
        [(page) => setVisibility(page, "hidden"), (page) => setVisibility(page, "visible")],
        [(page) => page.locator("[data-mock-hide]").click(), (page) => page.locator("[data-mock-show]").click()]
    ];
    await Promise.all(ways.map(([leave, comeBack]) => withFixturePage(origin, "?state=partial", async (page) => {
        await waitForState(page, "mounted-booking-comparison");
        assert.deepEqual(
            (await readRows(page)).map((row) => row[1]),
            ["25", PENDING, PENDING],
            "a gap must wait for the whole usual line"
        );
        await page.clock.fastForward(WAIT_LIMIT_MS);
        assert.deepEqual((await readRows(page)).map((row) => row[1]), ["25", MISSING, MISSING]);
        const loads = await readCount(page, "load");
        await leave(page);
        await page.waitForFunction(() => (
            globalThis.document.documentElement.getAttribute("data-ra-next-booking-curve-state") !== "mounted-booking-comparison"
        ));
        await comeBack(page);
        await waitForCount(page, "load", loads + 1);
        await waitForState(page, "mounted-booking-comparison");
        assert.deepEqual((await readRows(page)).map((row) => row[1]), ["25", PENDING, PENDING]);
        await announce(page, "stored", "hotel");
        await announce(page, "settled");
        await waitForSettledRows(page);
        assert.deepEqual(await readRows(page), HOTEL);
    })));
}

/** Half of the past days would give a different average, so a gap waits for the last of them. */
async function verifyMissingSourcesAreReadTogether(origin) {
    const partial = "?state=partial";
    const readFirstColumn = async (page) => (await readRows(page)).map((row) => row[1]);
    await Promise.all([
        withFixturePage(origin, partial, async (page) => {
            await waitForState(page, "mounted-booking-comparison");
            const loads = await readCount(page, "load");
            for (let count = 0; count < 3; count += 1) {
                await page.clock.fastForward(WAIT_LIMIT_MS - 5_000);
                assert.deepEqual(await readFirstColumn(page), ["25", PENDING, PENDING], "sources that keep arriving must not be shown half read");
                await announce(page, "stored", "hotel");
            }
            assert.equal(await readCount(page, "load"), loads, "a source that arrives before the last one must not cause a reading");
            await announce(page, "settled");
            await waitForSettledRows(page);
            assert.deepEqual(await readRows(page), HOTEL);
            assert.equal(await readCount(page, "load"), loads + 1, "all sources together must cause one reading");
        }),
        withFixturePage(origin, partial, async (page) => {
            await waitForState(page, "mounted-booking-comparison");
            const loads = await readCount(page, "load");
            await announce(page, "failed");
            await waitForSettledRows(page);
            assert.deepEqual(await readFirstColumn(page), ["25", MISSING, MISSING], "nothing more will come, so the wait must end");
            assert.equal(await readCount(page, "load"), loads, "sources that failed must not be asked for again");
        }),
        withFixturePage(origin, partial, async (page) => {
            await waitForState(page, "mounted-booking-comparison");
            const loads = await readCount(page, "load");
            await announce(page, "stored", "hotel");
            // A hidden browser tab ends the reading, which settles every source that was still on its way.
            await page.evaluate(() => {
                const { document } = globalThis;
                Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
                document.dispatchEvent(new CustomEvent("mock-failed"));
            });
            await waitForState(page, "suspended-hidden");
            assert.equal(await readCount(page, "load"), loads, "nothing may be read while the browser tab is hidden");
        })
    ]);
}

async function verifyCursor(origin) {
    await withFixturePage(origin, "", async (page) => {
        await waitForSettledRows(page);
        await chooseRoom(page, "シングル（mock）");
        await page.waitForFunction((selector) => (
            globalThis.document.querySelectorAll(`${selector} [data-rank-change]`).length > 0
        ), block);
        const readText = () => page.locator(tooltip).evaluate((element) => (
            element.hidden ? null : [
                element.querySelector("strong").textContent,
                ...Array.from(element.querySelectorAll("span"), (item) => item.textContent),
                ...Array.from(element.querySelectorAll("p"), (item) => item.textContent)
            ].filter((text) => text !== "")
        ));
        assert.equal(await page.locator(`${block} :is(svg [tabindex], svg title)`).count(), 0);
        assert.equal(await page.locator(`${block} [tabindex="0"]`).count(), 1, "the whole chart is one stop for the Tab key");
        await page.locator(slider).focus();
        const today = ["今日（宿泊20日前）", "現在", "14室", "直近型", "13.2室", "+0.8", "季節型", "14室", "0"];
        assert.deepEqual(await readText(), today);
        assert.match(await page.locator(slider).getAttribute("aria-valuetext"), /今日（宿泊20日前）、現在14室、直近型13\.2室、差は\+0\.8/u);
        await page.keyboard.press("ArrowLeft");
        assert.equal((await readText())[0], "宿泊21日前（7/22）");
        assert.equal((await readText()).at(-1), "調整 12→11 上げ");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        assert.deepEqual((await readText()).slice(0, 2), ["宿泊18日前（7/25）", "直近型"], "a day ahead has no rooms yet");
        await page.keyboard.press("End");
        assert.equal((await readText())[0], "着地");
        await page.keyboard.press("Escape");
        assert.equal(await readText(), null);

        const target = await page.locator(`${block} [data-ra-next-booking-curve-rank-marker="2026-07-13:11:12"]`).boundingBox();
        const plot = await page.locator(slider).boundingBox();
        await page.mouse.move(target.x + target.width / 2 + 3, plot.y + plot.height - 4);
        assert.equal((await readText())[0], "宿泊30日前（7/13）", "the pointer must pick the nearest day");
        assert.equal((await readText()).at(-1), "調整 11→12 下げ（fixture-person）");
        await page.mouse.move(plot.x + plot.width / 2, plot.y + plot.height + 200);
        assert.equal(await readText(), null, "the numbers must go when the pointer leaves the chart");

        await page.locator(`[${segmentAttribute}="all"]`).click();
        await page.locator(slider).focus();
        assert.deepEqual((await readText()).slice(-2), ["稼働率", "69%"], "only all bookings together make an occupancy");
    });
}

async function verifyLinesAndTables(origin) {
    await withFixturePage(origin, "", async (page) => {
        await waitForSettledRows(page);
        await chooseRoom(page, "シングル（mock）");
        const recent = page.locator(`${block} [${visibilityAttribute}="recent"]`);
        const line = page.locator(`${block} [data-ra-next-booking-curve-reference-series="recent"]`);
        assert.equal(await line.count(), 1);
        await recent.focus();
        await page.keyboard.press("Enter");
        assert.equal(await line.count(), 0);
        assert.equal(await recent.getAttribute("aria-pressed"), "false");
        assert.equal(
            await recent.evaluate((element) => element === globalThis.document.activeElement),
            true,
            "a pressed line name must keep the keyboard focus"
        );
        assert.deepEqual(await readRows(page), SINGLE, "the numbers must stay readable without the line");
        await recent.click();

        await page.locator(valuesButton).click();
        const tables = page.locator(`${block} table`);
        assert.deepEqual(await tables.nth(0).locator("th").allTextContents(), [
            "調整日", "宿泊の何日前", "ランク", "前後7日の予約", "7/22", "7/13"
        ]);
        const rooms = await tables.nth(1).locator("tr").evaluateAll((rows) => rows.map((row) => (
            Array.from(row.cells, (cell) => cell.textContent)
        )));
        assert.deepEqual(rooms[0], ["宿泊の何日前", "現在", "直近型", "季節型"]);
        assert.equal(rooms.length, 46);
        assert.deepEqual(rooms.at(-1).slice(0, 2), ["着地", MISSING]);
        const scroller = page.locator(`${block} [data-part="tables"]`);
        await scroller.evaluate((element) => { element.scrollTop = 300; });
        const loads = await readCount(page, "load");
        await setVisibility(page, "hidden");
        await waitForState(page, "suspended-hidden");
        await announce(page, "stored", "room:single");
        await setVisibility(page, "visible");
        await waitForCount(page, "load", loads + 1);
        await waitForState(page, "mounted-booking-comparison");
        assert.equal(await scroller.evaluate((element) => element.scrollTop), 300, "new numbers must not scroll the table");
        await page.locator(valuesButton).click();
        assert.equal(await page.locator(slider).count(), 1);
    });
}

async function verifyUnavailableValues(origin) {
    const empty = `${block} [data-part="empty"]`;
    const notice = `${block} [data-part="notice"]`;
    await Promise.all([
        withFixturePage(origin, "?state=cold", async (page) => {
            await waitForState(page, "mounted-booking-comparison");
            assert.deepEqual((await readRows(page)).map((row) => row[1]), [PENDING, PENDING, PENDING]);
            assert.equal(await page.locator(notice).innerText(), "", "a normal wait must not be announced");
            await page.clock.fastForward(WAIT_LIMIT_MS);
            assert.equal(await page.locator(empty).innerText(), UNREAD_ROOMS);
            assert.equal(await page.locator(notice).innerText(), "", "the sentence must stand on the page once");
            await announce(page, "stored", "hotel");
            await announce(page, "settled");
            await waitForSettledRows(page);
            assert.deepEqual(await readRows(page), HOTEL, "values that arrive late must still be shown");
        }),
        withFixturePage(origin, "?state=cold", async (page) => {
            await waitForState(page, "mounted-booking-comparison");
            await announce(page, "failed");
            await page.locator(empty).waitFor();
            assert.equal(await page.locator(empty).innerText(), UNREAD_ROOMS, "rooms that cannot be read must be reported at once");
        }),
        withFixturePage(origin, "?state=error", async (page) => {
            await page.locator(empty).waitFor();
            assert.equal(await page.locator(empty).innerText(), UNREAD_ROOMS);
            assert.equal(await page.locator(valuesButton).isVisible(), false, "there is no table to show");
        }),
        withFixturePage(origin, "?rank=error", async (page) => {
            await waitForSettledRows(page);
            assert.equal(await page.locator(notice).innerText(), "", "the hotel has no rank changes of its own");
            await chooseRoom(page, "シングル（mock）");
            await page.waitForFunction((selector) => (
                /調整履歴を取得できません/u.test(globalThis.document.querySelector(selector)?.textContent ?? "")
            ), notice);
            assert.deepEqual(await readRows(page), SINGLE);
        })
    ]);
}

async function verifyRouteAndDateChanges(origin) {
    await withFixturePage(origin, "", async (page) => {
        await waitForSettledRows(page);
        await page.locator(`[${segmentAttribute}="group"]`).click();
        await page.locator(valuesButton).click();
        const resets = await readCount(page, "reset");
        await page.locator("[data-mock-stay-next]").click();
        await waitForCount(page, "reset", resets + 1);
        await waitForSettledRows(page);
        assert.equal(await page.locator(`[${segmentAttribute}="group"]`).getAttribute("aria-pressed"), "true");
        assert.equal(await page.locator(block).count(), 1);

        await page.locator("[data-mock-route-away]").click();
        await waitForState(page, "suspended-route");
        assert.equal(await page.locator(block).count(), 0);
        await page.locator("[data-mock-route-back]").click();
        await waitForSettledRows(page);
        assert.equal(await page.locator(block).count(), 1);
    });
}

/** "stored" is one missing source, "settled" the end of all of them, "failed" their end without any news. */
async function announce(page, name, scopeKey) {
    await page.evaluate(({ detail, type }) => {
        globalThis.document.dispatchEvent(new CustomEvent(type, { detail }));
    }, { detail: scopeKey, type: `mock-${name}` });
}

async function setVisibility(page, value) {
    await page.evaluate((visibility) => {
        Object.defineProperty(globalThis.document, "visibilityState", { configurable: true, get: () => visibility });
        globalThis.document.dispatchEvent(new Event("visibilitychange"));
    }, value);
}

async function waitForState(page, value) {
    await page.waitForFunction((expected) => (
        globalThis.document.documentElement.getAttribute("data-ra-next-booking-curve-state") === expected
    ), value);
}

async function waitForCount(page, name, minimum) {
    await page.waitForFunction(({ attribute, expected }) => (
        Number(globalThis.document.documentElement.getAttribute(attribute) ?? "0") >= expected
    ), { attribute: `data-mock-${name}-count`, expected: minimum });
}

async function readCount(page, name) {
    return Number(await page.locator("html").getAttribute(`data-mock-${name}-count`) ?? "0");
}

async function readTone(locator) {
    return locator.evaluate((element) => {
        const { document, getComputedStyle } = globalThis;
        const band = document.querySelector('[data-ra-next-booking-curve-reference-root] [data-part="today"]');
        return {
            background: element.hasAttribute("data-today") ? getComputedStyle(band).backgroundColor : "rgb(255, 255, 255)",
            color: getComputedStyle(element).color
        };
    });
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

function withFixturePage(origin, query, run, viewport = { height: 900, width: 1440 }) {
    const slot = pageCount % pageSlots.length;
    pageCount += 1;
    const result = pageSlots[slot].then(() => runFixturePage(origin, query, run, viewport));
    pageSlots[slot] = result.catch(() => undefined);
    return result;
}

async function runFixturePage(origin, query, run, viewport) {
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
    } finally {
        await page.close();
    }
}

async function chooseRoom(page, name) {
    const button = page.locator(roomButton, { hasText: name });
    await button.click();
    // A fade runs in real time, while the timers of the page only run when the check lets them.
    await page.waitForFunction((element) => (
        globalThis.getComputedStyle(element).backgroundColor === "rgb(49, 141, 211)"
    ), await button.elementHandle());
    await page.clock.runFor(400);
    await waitForSettledRows(page);
}

async function readRows(page) {
    return page.locator(`${block} [data-part="row"]`).evaluateAll((rows, pendingText) => rows.map((row) => (
        Array.from(row.children).map((cell) => (
            cell.querySelector('[data-part="placeholder"]') === null ? cell.textContent : pendingText
        ))
    )), PENDING);
}

async function waitForSettledRows(page) {
    await page.waitForFunction((selector) => {
        const element = globalThis.document.querySelector(selector);
        return element?.getAttribute("aria-busy") === "false" && element.querySelector('[role="slider"]') !== null;
    }, block);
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for the booking curve check");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
