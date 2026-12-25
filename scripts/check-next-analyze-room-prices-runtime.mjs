import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = "/dev/fixtures/next-analyze-room-prices/";
const ROOT = "[data-ra-next-room-prices]";
const CONDITION = "[data-ra-next-room-price-condition]";
const STATE = "data-ra-next-room-price-state";
const STORAGE_KEY = "revenue-assistant:next:room-prices:v1:yad%3Afixture";
const PENDING = "(pending)";
const NO_PRICE = "この条件の価格はありません。";
const UNREAD = "競合の価格を取得できません。時間をおいて再読み込みしてください。";
const FIXED_NOW = new Date("2026-07-23T03:00:00Z");
/** Longer than the time a stay date has to stay open before its prices are fetched. */
const SETTLED_MS = 1_300;
const WIDE = { height: 949, width: 1864 };
const LAPTOP = { height: 900, width: 1440 };
/** Rooms in the order of the standard cards. */
const [SINGLE, DOUBLE, TWIN, SMOKE_FREE_TWIN, FOUR_BEDS, UNKNOWN] = [0, 1, 2, 3, 4, 5];
const SINGLE_PRICES = [
    ["例示イン駅前南口", "6,500", "-1,300", "-300"],
    ["見本ビジネスホテル本館", "7,600", "-200", ""],
    ["自社", "7,800", "", ""],
    ["見本ステーションホテル東口", "8,000", "+200", "-600"],
    ["サンプルホテル中央駅前 プレミアム別館", "10,000", "+2,200", "+700"],
    ["サンプルホテル＆スパ リバーサイドタワー", "10,600", "+2,800", ""]
];
const TWIN_PRICES = [
    ["例示イン駅前南口", "10,600", "-1,900", "-500"],
    ["見本ビジネスホテル本館", "12,300", "-200", ""],
    ["自社", "12,500", "", ""],
    ["見本ステーションホテル東口", "12,800", "+300", "-1,000"],
    ["サンプルホテル中央駅前 プレミアム別館", "15,800", "+3,300", "+1,000"],
    ["サンプルホテル＆スパ リバーサイドタワー", "16,700", "+4,200", ""]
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
    await withPage(origin, "", (page) => waitForPrices(page));
    const results = await Promise.allSettled([
        verifyPrices(origin),
        verifyStandardPartsStayPut(origin),
        verifyNarrowPages(origin),
        verifyChanges(origin),
        verifyArrivesWithCards(origin),
        verifyConditions(origin),
        verifyUnknownRoom(origin),
        verifyWaitsBeforeFetching(origin),
        verifyPricesFollowRateChange(origin),
        verifyEarlierRateChange(origin),
        verifyBatchSurvivesOtherTab(origin),
        verifyHiddenTab(origin),
        verifyFailures(origin),
        verifyPastStayDate(origin),
        verifyManyHotels(origin),
        verifyFacilityRouteAndCopies(origin),
        verifyMidnight(origin)
    ]);
    const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason.stack] : []);
    assert.equal(failures.length, 0, failures.join("\n\n"));
    console.log("Next Analyze room prices runtime checks passed");
} finally {
    await browser?.close();
    await server.close();
}

async function verifyPrices(origin) {
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        assert.deepEqual(await readConditions(page), [
            "シングル・1名・素泊まり", "ダブル・2名・素泊まり", "ツイン・2名・素泊まり", "ツイン・2名・素泊まり", "フォース・4名・素泊まり", "条件を選ぶ"
        ], "the name of the room says what it is compared with");
        assert.deepEqual(await readTable(page, SINGLE), { head: ["安い順", "税込価格", "自社との差", "7/16から"], rows: SINGLE_PRICES });
        assert.deepEqual((await readTable(page, SMOKE_FREE_TWIN)).rows, TWIN_PRICES);
        assert.deepEqual([await readMessage(page, DOUBLE), await readMessage(page, FOUR_BEDS)], [NO_PRICE, NO_PRICE]);
        const cell = (column) => block(page, SINGLE).locator("tbody tr").nth(3).locator("td").nth(column);
        const readColour = (locator) => locator.evaluate((element) => globalThis.getComputedStyle(element).color);
        assert.deepEqual(
            [await readColour(cell(0)), await readColour(cell(1)), await readColour(cell(2))],
            ["rgb(85, 85, 85)", "rgb(36, 115, 75)", "rgb(179, 64, 64)"],
            "a higher price is green and a lower one red"
        );
        assert.equal(await cell(2).locator("[data-ra-next-tip]").getAttribute("aria-label"), "-600。7/16は8,600円");
        const chart = block(page, SINGLE).locator("[data-ra-next-price-chart]");
        assert.equal(await chart.locator("[data-ra-next-price-series]").count(), 6);
        assert.equal((await chart.boundingBox()).width, 332, "the table takes what the chart does not need");
        const cutNames = await page.locator(`${ROOT} [data-part="name-text"]`).evaluateAll((names) => (
            names.filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent)
        ));
        assert.deepEqual(cutNames, [], "a wide window shows the names of the hotels in full");
        await block(page, SINGLE).locator("tbody tr").nth(4).hover();
        assert.equal(await chart.locator("[data-highlighted]").getAttribute("data-ra-next-price-series"), "a");
        await page.mouse.move(2, 2);
        assert.equal(await chart.locator("[data-highlighted]").count(), 0);
        const stops = await page.locator(`${ROOT} :is(button, [tabindex="0"])`).evaluateAll((elements) => (
            elements.filter((element) => element.checkVisibility()).length
        ));
        assert.equal(stops, 6 + 3, "the keyboard stops at the condition and the chart of a card only");
        assert.doesNotMatch(await page.locator(ROOT).first().innerText(), /snapshot|cache|LT|competitor|fixture|指定なし/u);
    });
}

/** Everything standard is measured with and without the blocks. */
async function verifyStandardPartsStayPut(origin) {
    await Promise.all([WIDE, LAPTOP].map((viewport) => withPage(origin, "", async (page) => {
        await waitForPrices(page);
        const compare = () => page.evaluate((selector) => {
            const { document, window } = globalThis;
            const roots = Array.from(document.querySelectorAll(selector));
            const read = () => Array.from(document.querySelectorAll("[data-mock-cards] *")).filter((element) => (
                element.closest(selector) === null
            )).map((element) => {
                const { height, left, top, width } = element.getBoundingClientRect();
                return [left, top + window.scrollY, width, height].map((value) => Math.round(value * 10) / 10).join(" ");
            });
            // The standard texts and controls must stay within reach of the pointer.
            const covered = roots.flatMap(({ parentElement }) => Array.from(parentElement.querySelectorAll("a, span, [data-mock-current]"))).filter((element) => {
                if (element.closest(selector) !== null) {
                    return false;
                }
                element.scrollIntoView({ block: "center" });
                const { height, left, top, width } = element.getBoundingClientRect();
                return document.elementFromPoint(left + width / 2, top + height / 2) !== element;
            }).map((element) => element.textContent);
            window.scrollTo(0, 0);
            const place = (element) => element.getBoundingClientRect();
            const blocks = roots.map((root) => place(root.firstElementChild));
            const cards = roots.map((root) => root.parentElement);
            const nextTops = cards.map((card) => card.nextElementSibling === null
                ? Number.POSITIVE_INFINITY
                : place(card.nextElementSibling.querySelector('[data-testid="suggestions-heading"]')).top);
            const withBlocks = read();
            roots.forEach((root) => { root.style.display = "none"; });
            const without = read();
            roots.forEach((root) => { root.style.display = ""; });
            return {
                covered,
                isSame: JSON.stringify(withBlocks) === JSON.stringify(without),
                overlaps: cards.filter((card, index) => (
                    place(card.querySelector('[data-testid="suggestions-detail-wrapper"]')).right > blocks[index].left
                    || blocks[index].bottom > nextTops[index]
                )).length,
                sideways: document.documentElement.scrollWidth - window.innerWidth,
                styles: cards.filter((card) => card.getAttribute("style") !== null).length,
                tops: blocks.map((box, index) => Math.round(box.top - place(cards[index]).top))
            };
        }, ROOT);
        const expected = { covered: [], isSame: true, overlaps: 0, sideways: 0, styles: 0, tops: [40, 40, 40, 40, 40, 40] };
        assert.deepEqual(await compare(), expected, "the block must not move or cover a standard part");
        await page.locator('[data-testid="suggestions-custom-suggest-button"]').first().click();
        assert.deepEqual(await compare(), expected, "an open standard card must keep its block in place");
        const readBox = async () => {
            const { height, width, x } = await block(page, SINGLE).locator('[data-part="block"]').boundingBox();
            return [x, width, height];
        };
        const width = viewport.width - 948;
        assert.deepEqual(await readBox(), [909, width, 224]);
        // A standard part that grows pushes the block aside and hides it when nothing is left.
        const widen = (size) => page.evaluate((value) => {
            globalThis.document.querySelector('[data-testid="suggestions-detail-wrapper"]').style.width = `${value}px`;
        }, size);
        if (width > 600) {
            await widen(520);
            await page.waitForFunction((selector) => (
                globalThis.document.querySelector(`${selector} [data-part="block"]`).getBoundingClientRect().left === 960
            ), ROOT);
            assert.deepEqual(await readBox(), [960, width - 51, 224]);
        }
        await widen(viewport.width - 800);
        await block(page, SINGLE).locator('[data-part="block"]').waitFor({ state: "hidden" });
    }, viewport)));
}

async function verifyNarrowPages(origin) {
    await Promise.all([1100, 390].map((width) => withPage(origin, "", async (page) => {
        await page.waitForFunction((state) => globalThis.document.documentElement.getAttribute(state) === "mounted", STATE);
        assert.equal(await page.locator(`${ROOT} [data-part="block"]:visible`).count(), 0, "without free space nothing may be shown");
    }, { height: 900, width })));
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        assert.equal(await page.locator(`${ROOT} [data-ra-next-price-chart]`).count(), 0, "a laptop has room for the table only");
        assert.deepEqual((await readTable(page, SINGLE)).rows, SINGLE_PRICES);
        await page.setViewportSize(WIDE);
        await page.waitForFunction((selector) => (
            globalThis.document.querySelectorAll(`${selector} [data-ra-next-price-chart]`).length === 3
        ), ROOT);
    }, LAPTOP);
}

/** The line of the changes ends before the text at the right end of the standard heading. What has no room is left out from the end. */
async function verifyChanges(origin) {
    const SINGLE_CHANGES = ["個人 41", "1日 0", "7日 +1", "14日 +3", "30日 +5", "前回調整 3→2 上げ", "前後7日の予約 +2 → 0"];
    const readLine = (page, index) => block(page, index).locator('[data-part="changes"]').evaluate((line) => {
        const { bottom, right, top } = line.getBoundingClientRect();
        const card = line.closest("[data-mock-card]");
        const facts = Array.from(line.children).filter((fact) => fact.checkVisibility() && fact.getBoundingClientRect().top < bottom);
        return {
            isClear: right <= card.querySelector('[data-testid="suggestions-latest-reflection-at"]').getBoundingClientRect().left,
            isInHeading: Math.abs(top - card.querySelector('[data-testid="suggestions-heading"]').getBoundingClientRect().top) < 1,
            isWhole: facts.every((fact) => fact.getBoundingClientRect().right <= right),
            text: facts.map((fact) => Array.from(fact.children, (part) => part.textContent).join(" ").trim()).join(" / ")
        };
    });
    const place = { isClear: true, isInHeading: true, isWhole: true };
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        assert.deepEqual(await readLine(page, SINGLE), { ...place, text: SINGLE_CHANGES.join(" / ") });
        assert.deepEqual(await readLine(page, FOUR_BEDS), {
            ...place, text: "個人 105 / 1日 -12 / 7日 +57 / 14日 +105 / 30日 -105 / 前回調整 12→11 上げ / 前後7日の予約 +13 → +15"
        }, "the widest values must fit");
        assert.deepEqual(await readLine(page, UNKNOWN), { ...place, text: "個人 0 / 1日 0 / 7日 0 / 14日 0 / 30日 0" }, "a room without a rank change says nothing about one");
        const colours = await block(page, FOUR_BEDS).locator('[data-kind="change"] [data-part="fact-value"]').evaluateAll((values) => (
            values.map((value) => globalThis.getComputedStyle(value).color)
        ));
        assert.deepEqual(colours, ["rgb(179, 64, 64)", "rgb(36, 115, 75)", "rgb(36, 115, 75)", "rgb(179, 64, 64)"]);
        await block(page, TWIN).locator('[data-part="notable"]').hover();
        assert.match(await block(page, TWIN).locator("[data-ra-next-text-tooltip]").innerText(), /上げた後のほうが/u);
        const requests = await readCount(page, "load-competitor");
        await page.evaluate(() => {
            globalThis.document.dispatchEvent(new CustomEvent("mock-new-booking"));
        });
        assert.match((await readLine(page, SINGLE)).text, /^個人 42 \/ 1日 \+1 \/ 7日 \+2 /u, "the line follows the list above the cards at once");
        assert.equal(await readCount(page, "load-competitor"), requests, "new numbers of the list must not read the prices again");

        const waiting = await page.evaluate(async (selector) => {
            globalThis.document.querySelector("[data-mock-next-date]").click();
            while (globalThis.document.querySelector(`${selector} [data-part="changes"] [data-part="placeholder"]`) === null) {
                await new Promise((resolve) => globalThis.requestAnimationFrame(resolve));
            }
            return Array.from(globalThis.document.querySelectorAll(`${selector}:first-child [data-part="changes"]`)[0].children, (fact) => fact.lastElementChild.textContent).join("");
        }, ROOT);
        assert.equal(waiting, "", "numbers that are still being read must not look like known ones");
    });
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        const line = await readLine(page, SINGLE);
        const shown = line.text.split(" / ");
        assert.ok(shown.length >= 5 && shown.length < SINGLE_CHANGES.length, "how much more than the changes has room depends on the letters");
        assert.deepEqual(line, { ...place, text: SINGLE_CHANGES.slice(0, shown.length).join(" / ") });
        // The widest text of the standard heading that was measured.
        await page.evaluate(() => {
            for (const element of globalThis.document.querySelectorAll('[data-testid="suggestions-latest-reflection-at"]')) {
                element.style.cssText = "display: inline-block; width: 196px";
            }
        });
        await page.setViewportSize({ height: 900, width: 1439 });
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} [data-part="changes"]`).hasAttribute("data-compact")
        ), ROOT);
        assert.deepEqual(await readLine(page, SINGLE), { ...place, text: "個人 / 1日 0 / 7日 +1 / 14日 +3 / 30日 +5" }, "the number of rooms gives way, the changes do not");
    }, LAPTOP);
    await withPage(origin, "state=empty&capture=no-competitors", async (page) => {
        await waitForCount(page, "capture-competitor", 1);
        await page.waitForFunction((selector) => (
            Array.from(globalThis.document.querySelectorAll(`${selector} [data-part="competitors"]`)).every((part) => part.hidden)
        ), ROOT);
        assert.match((await readLine(page, SINGLE)).text, /^個人 41 /u, "without competitors the changes stay");
        assert.equal(await page.locator(`${ROOT} [data-part="title"]:visible`).count(), 0);
    });
}

/** Read before any timer or frame, so the browser never draws a card without its block. */
async function verifyArrivesWithCards(origin) {
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        const seen = await page.evaluate(async (selector) => {
            const { document, window } = globalThis;
            const read = () => [
                document.querySelectorAll("[data-mock-card]").length,
                document.querySelectorAll(`[data-mock-card] > ${selector}:first-child`).length,
                document.querySelectorAll(selector).length
            ].join("|");
            const places = [];
            for (const name of ["none", "cards", "competitor", "cards"]) {
                document.querySelector(`[data-mock-tab="${name}"]`).click();
                await Promise.resolve();
                places.push(read());
                await new Promise((resolve) => window.setTimeout(resolve, 60));
            }
            return places;
        }, ROOT);
        assert.deepEqual(seen, ["0|0|0", "6|6|6", "0|0|0", "6|6|6"]);
        await waitForPrices(page);
        assert.equal(await readCount(page, "load-competitor"), 2, "each tab reads the stored prices once");

        const first = await block(page, SINGLE).innerText();
        const changes = await page.evaluate(async (selector) => {
            const { document, window } = globalThis;
            const texts = [];
            const record = () => {
                const root = document.querySelector(selector);
                const entry = root === null ? "no card" : root.innerText;
                if (texts.at(-1) !== entry) {
                    texts.push(entry);
                }
            };
            record();
            const observer = new globalThis.MutationObserver(record);
            observer.observe(document.body, { characterData: true, childList: true, subtree: true });
            document.querySelector("[data-mock-next-date]").click();
            await new Promise((resolve) => window.setTimeout(resolve, 460));
            observer.disconnect();
            return texts;
        }, ROOT);
        assert.deepEqual(changes, [first, "no card"], "an old card keeps its prices until it goes");
        await waitForPrices(page);
        assert.equal((await readTable(page, SINGLE)).rows.length, 6);
    });
}

async function verifyConditions(origin) {
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        const panel = (index) => block(page, index).locator('[data-part="panel"]');
        const choose = (index, kind, value) => panel(index).locator(`[data-ra-next-room-price-${kind}="${value}"]`).click();
        const readStored = () => page.evaluate((key) => JSON.parse(globalThis.localStorage.getItem(key) ?? "null"), STORAGE_KEY);
        assert.equal(await readStored(), null, "the usual conditions need no place in the browser");
        await block(page, TWIN).locator(CONDITION).click();
        assert.equal(await panel(TWIN).isVisible(), true);
        assert.deepEqual(await panel(TWIN).locator('[aria-pressed="true"]').allTextContents(), ["ツイン", "2名", "素泊まり"]);
        assert.equal(await page.locator(`${ROOT} [data-part="panel"]:visible`).count(), 1);

        await choose(TWIN, "guest", "1");
        // A low card leaves the panel lying over the block of the next one.
        const moveNextCard = (margin) => page.locator("[data-mock-card]").nth(SMOKE_FREE_TWIN).evaluate((card, value) => {
            card.style.marginTop = value;
        }, margin);
        await moveNextCard("-200px");
        await choose(TWIN, "meal", "朝食");
        await moveNextCard("");
        assert.equal(await panel(TWIN).isVisible(), true, "several choices can be made in a row");
        assert.deepEqual(await readStored(), { ツイン: { guestCount: 1, mealType: "朝食", roomType: "ツイン" } });
        assert.equal((await readConditions(page))[TWIN], "ツイン・1名・朝食");
        assert.equal((await readConditions(page))[SMOKE_FREE_TWIN], "ツイン・2名・素泊まり", "each room has a condition of its own");
        assert.equal((await readTable(page, TWIN)).rows[2][1], "9,700");

        await page.keyboard.press("Escape");
        assert.equal(await panel(TWIN).isVisible(), false);
        assert.equal(await block(page, TWIN).locator(CONDITION).evaluate((element) => (
            element === globalThis.document.activeElement
        )), true, "the keyboard goes back to the condition");
        await page.keyboard.press("Enter");
        assert.equal(await panel(TWIN).isVisible(), true);
        await page.locator("[data-mock-title]").click();
        assert.equal(await panel(TWIN).isVisible(), false, "a press elsewhere closes the conditions");

        await page.reload();
        await waitForPrices(page);
        assert.equal((await readConditions(page))[TWIN], "ツイン・1名・朝食", "the choice must last");
        await block(page, TWIN).locator(CONDITION).click();
        await choose(TWIN, "type", "");
        assert.equal((await readConditions(page))[TWIN], "すべての部屋タイプ・1名・朝食");
        await choose(TWIN, "type", "ツイン");
        await choose(TWIN, "guest", "2");
        await choose(TWIN, "meal", "素泊まり");
        assert.equal(await page.evaluate((key) => globalThis.localStorage.getItem(key), STORAGE_KEY), null, "the usual condition leaves nothing behind");
        await block(page, TWIN).locator(CONDITION).click();
        assert.equal(await panel(TWIN).isVisible(), false);
        assert.deepEqual((await readTable(page, TWIN)).rows, TWIN_PRICES);
    });
    await withPage(origin, "", async (page) => {
        await page.evaluate((key) => {
            globalThis.localStorage.setItem(key, JSON.stringify({ シングル: { guestCount: 9 }, ツイン: { guestCount: 3, mealType: null, roomType: "ツイン" } }));
        }, STORAGE_KEY);
        await page.reload();
        await waitForPrices(page);
        assert.deepEqual((await readConditions(page)).slice(0, 3), [
            "シングル・1名・素泊まり", "ダブル・2名・素泊まり", "ツイン・3名・すべての食事"
        ], "a value that cannot be read must not matter");
    });
}

async function verifyUnknownRoom(origin) {
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        assert.equal(await block(page, UNKNOWN).locator("table").count(), 0);
        await block(page, UNKNOWN).locator(CONDITION).click();
        assert.equal(await block(page, UNKNOWN).locator('[data-part="panel"] [aria-pressed="true"]').count(), 0);
        await block(page, UNKNOWN).locator('[data-ra-next-room-price-type="ツイン"]').click();
        assert.equal((await readConditions(page))[UNKNOWN], "ツイン・2名・素泊まり");
        assert.deepEqual((await readTable(page, UNKNOWN)).rows, TWIN_PRICES);
    });
}

async function verifyWaitsBeforeFetching(origin) {
    await withPage(origin, "tab=none&state=stale&hold=capture", async (page) => {
        await waitForState(page, "waiting-native-cards");
        // The timers of the page keep their order on a slow machine, too.
        const count = await page.evaluate(async () => {
            const { document, window } = globalThis;
            const wait = (time) => new Promise((resolve) => window.setTimeout(resolve, time));
            document.querySelector('[data-mock-tab="cards"]').click();
            await wait(300);
            for (let day = 0; day < 2; day += 1) {
                document.querySelector("[data-mock-next-date]").click();
                await wait(800);
            }
            return document.documentElement.getAttribute("data-mock-capture-competitor-count");
        });
        assert.equal(count, null, "going through the stay dates must not ask for prices");
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} [data-part="name-text"]`) !== null
        ), ROOT);
        const waiting = await readTable(page, SINGLE);
        assert.deepEqual(waiting.head, ["安い順", "税込価格", "自社との差", ""], "the columns must not move later");
        assert.deepEqual(waiting.rows.map((row) => row.slice(1)), Array.from({ length: 6 }, () => [PENDING, PENDING, PENDING]));
        await waitForCount(page, "capture-competitor", 1);
        await release(page);
        await waitForPrices(page);
        assert.deepEqual((await readTable(page, SINGLE)).head.slice(0, 1), ["安い順"]);
        await page.waitForTimeout(SETTLED_MS);
        assert.equal(await readCount(page, "capture-competitor"), 1, "one batch is enough for all rooms");
    });
}

/** One fetch a day is enough, unless the rates of the stay date have changed since. */
async function verifyPricesFollowRateChange(origin) {
    await withPage(origin, "", async (page) => {
        await page.route("**/api/v1/lincoln/suggest", (route) => route.fulfill({ status: 204 }));
        await page.route("**/api/v3/lincoln/suggest/status", (route) => route.fulfill({ json: {}, status: 200 }));
        const openAgain = async (tab = "cards") => {
            await page.locator('[data-mock-tab="none"]').click();
            await waitForState(page, "waiting-native-cards");
            await page.locator(`[data-mock-tab="${tab}"]`).click();
        };
        /** Waits for the fetch that has to come, and then long enough to notice one too many. */
        const verifyFetches = async (count, reason) => {
            await waitForCount(page, "capture-competitor", count);
            await page.waitForTimeout(SETTLED_MS);
            assert.equal(await readCount(page, "capture-competitor"), count, reason);
        };
        await waitForPrices(page);
        await page.evaluate(() => globalThis.fetch("/api/v3/lincoln/suggest/status"));
        await page.clock.fastForward(3 * 60 * 60_000);
        await openAgain();
        await verifyFetches(0, "without a change the prices of this morning are good enough");

        const before = await block(page, SINGLE).boundingBox();
        await page.evaluate(() => {
            globalThis.document.dispatchEvent(new CustomEvent("mock-new-rate"));
            return globalThis.fetch("/api/v1/lincoln/suggest", { method: "POST" });
        });
        await page.clock.fastForward(50_000);
        await verifyFetches(0, "the booking sites need a moment to follow");
        await page.clock.fastForward(10_000);
        await waitForCount(page, "capture-competitor", 1);
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} [data-own] td`)?.textContent === "8,300"
        ), ROOT);
        const [cheapest, second, , east, central, spa] = SINGLE_PRICES;
        assert.deepEqual((await readTable(page, SINGLE)).rows, [
            [...cheapest.slice(0, 2), "-1,800", cheapest[3]],
            [...second.slice(0, 2), "-700", second[3]],
            [...east.slice(0, 2), "-300", east[3]],
            ["自社", "8,300", "", "+500"],
            [...central.slice(0, 2), "+1,700", central[3]],
            [...spa.slice(0, 2), "+2,300", spa[3]]
        ]);
        assert.deepEqual(await block(page, SINGLE).boundingBox(), before);

        await openAgain();
        await verifyFetches(1, "prices of a moment ago are good enough");
        await page.clock.fastForward(5 * 60_000);
        await verifyFetches(1, "nothing may be fetched while the cards just stay open");
        await openAgain();
        await verifyFetches(2, "the booking sites can still be behind");
        await page.clock.fastForward(60 * 60_000);
        await openAgain();
        await verifyFetches(3, "the last look comes after the hour");
        await page.clock.fastForward(60 * 60_000);
        await openAgain();
        await verifyFetches(3, "from then on the prices are good for the rest of the day");

        // Right after a change the price tab does not wait, because the standard table above it does not either.
        await openAgain("competitor");
        await waitForCount(page, "capture-competitor", 4);
        await openAgain();
        await page.evaluate(() => globalThis.fetch("/api/v1/lincoln/suggest", { method: "POST" }));
        await openAgain("competitor");
        await waitForCount(page, "capture-competitor", 5);
        await setVisibility(page, "hidden");
        await page.clock.fastForward(2 * 60_000);
        await verifyFetches(5, "a hidden page must not go on asking");
    });
    await withPage(origin, "capture=fail", async (page) => {
        await waitForPrices(page);
        await page.waitForTimeout(SETTLED_MS);
        await page.evaluate(() => {
            globalThis.document.dispatchEvent(new CustomEvent("mock-rate-history", { detail: "2026-07-23T02:00:00Z" }));
        });
        await waitForCount(page, "capture-competitor", 1);
        await page.waitForFunction((selector) => (
            globalThis.document.querySelector(`${selector} thead th`)?.textContent === "10:30の価格が安い順"
        ), ROOT);
        assert.deepEqual((await readTable(page, SINGLE)).rows, SINGLE_PRICES, "known prices stay, with their time");
    });
}

/** A change that was made on another page comes with the history of the ranks. */
async function verifyEarlierRateChange(origin) {
    await withPage(origin, "", async (page) => {
        const tellHistory = (changedAt) => page.evaluate((detail) => {
            globalThis.document.dispatchEvent(new CustomEvent("mock-rate-history", { detail }));
        }, changedAt);
        await waitForPrices(page);
        await page.waitForTimeout(SETTLED_MS);
        await tellHistory("2026-07-22T23:00:00Z");
        await page.waitForTimeout(SETTLED_MS);
        assert.equal(await readCount(page, "capture-competitor"), 0, "the prices were fetched long after that change");
        await tellHistory("2026-07-23T02:00:00Z");
        await waitForCount(page, "capture-competitor", 1);
        await page.locator("[data-mock-next-date]").click();
        await page.waitForFunction(() => globalThis.document.querySelector("[data-mock-card]") === null);
        await waitForPrices(page);
        await page.waitForTimeout(SETTLED_MS);
        assert.equal(await readCount(page, "capture-competitor"), 1, "the change belongs to one stay date");
    });
}

/** The other tab shows the same prices, so a batch that is under way goes on. */
async function verifyBatchSurvivesOtherTab(origin) {
    await withPage(origin, "state=stale&hold=capture", async (page) => {
        await waitForCount(page, "capture-competitor", 1);
        await page.locator('[data-mock-tab="none"]').click();
        await waitForState(page, "waiting-native-cards");
        assert.equal(await readCount(page, "cancel-capture-competitor"), 0);
        await release(page);
        await page.locator('[data-mock-tab="cards"]').click();
        await waitForPrices(page);
        assert.deepEqual((await readTable(page, SINGLE)).rows, SINGLE_PRICES);
        await page.waitForTimeout(SETTLED_MS);
        assert.equal(await readCount(page, "capture-competitor"), 1);
        await page.locator("[data-mock-next-date]").click();
        await waitForCount(page, "capture-competitor", 2);
    });
}

async function verifyHiddenTab(origin) {
    await withPage(origin, "state=stale&hold=capture", async (page) => {
        await waitForCount(page, "capture-competitor", 1);
        await setVisibility(page, "hidden");
        await waitForState(page, "suspended-hidden");
        assert.equal(await readCount(page, "cancel-capture-competitor"), 1, "a hidden page must not go on asking");
        assert.equal(await page.locator(ROOT).count(), 6, "the blocks must stay");
        await page.waitForTimeout(SETTLED_MS);
        assert.equal(await readCount(page, "capture-competitor"), 1);
        await setVisibility(page, "visible");
        await waitForCount(page, "capture-competitor", 2);
        await release(page);
        await waitForPrices(page);
        assert.deepEqual((await readTable(page, SINGLE)).rows, SINGLE_PRICES);
    });
}

async function verifyFailures(origin) {
    await Promise.all([
        withPage(origin, "state=stale&capture=fail", async (page) => {
            await waitForPrices(page);
            const { head, rows } = await readTable(page, SINGLE);
            assert.deepEqual([head[0], rows[3][1]], ["7/21の価格が安い順", "8,600"], "older prices need their date");
            assert.equal(await readMessage(page, DOUBLE), NO_PRICE);
            for (let attempt = 2; attempt <= 3; attempt += 1) {
                await page.locator("[data-mock-next-date]").click();
                await waitForCount(page, "capture-competitor", attempt);
            }
            await page.locator("[data-mock-next-date]").click();
            await waitForPrices(page);
            await page.waitForTimeout(SETTLED_MS);
            assert.equal(await readCount(page, "capture-competitor"), 3, "three failures in a row are enough");
        }),
        withPage(origin, "state=stale&capture=refused", async (page) => {
            await waitForPrices(page);
            await page.locator("[data-mock-next-date]").click();
            await page.waitForFunction(() => globalThis.document.querySelector("[data-mock-card]") === null);
            await waitForPrices(page);
            await page.waitForTimeout(SETTLED_MS);
            assert.equal(await readCount(page, "capture-competitor"), 1, "nothing may be asked for after a refusal");
        }),
        withPage(origin, "state=empty&capture=fail", async (page) => {
            await waitForMessage(page, SINGLE, UNREAD);
            assert.deepEqual([await readMessage(page, DOUBLE), await readMessage(page, TWIN)], ["", ""], "one card speaks for all");
        })
    ]);
}

async function verifyPastStayDate(origin) {
    await withPage(origin, "stay=20260722&state=stale", async (page) => {
        await waitForPrices(page);
        assert.equal((await readTable(page, SINGLE)).head[0], "7/20の価格が安い順");
        await page.waitForTimeout(SETTLED_MS);
        assert.equal(await readCount(page, "capture-competitor"), 0, "a stay date that has passed has no new prices");
    });
}

async function verifyManyHotels(origin) {
    await withPage(origin, "competitors=11", async (page) => {
        await waitForPrices(page);
        const { head, rows } = await readTable(page, TWIN);
        assert.equal(head[0], "安い順（12施設中1〜6番目）");
        assert.deepEqual(rows.map((row) => row[1]), ["10,600", "12,300", "12,500", "12,500", "12,800", "13,200"]);
        assert.equal(rows[2][0], "自社");
        const isCut = await block(page, TWIN).locator("thead th").first().evaluate((cell) => cell.scrollWidth > cell.clientWidth);
        assert.equal(isCut, false);
    });
}

async function verifyFacilityRouteAndCopies(origin) {
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        await page.locator("[data-mock-facility]").click();
        await waitForMessage(page, SINGLE, NO_PRICE);
        assert.equal(await page.locator(`${ROOT} table`).count(), 0, "prices of another facility must not stay on the page");
        await page.locator("[data-mock-facility]").click();
        await waitForPrices(page);
        assert.deepEqual((await readTable(page, SINGLE)).rows, SINGLE_PRICES);

        await page.locator("[data-mock-route-away]").click();
        await waitForState(page, "suspended-route");
        assert.equal(await page.locator(`${ROOT}, [data-ra-next-room-price-style]`).count(), 0);
        await page.locator("[data-mock-route-back]").click();
        await waitForPrices(page);

        await page.evaluate((selector) => {
            const root = globalThis.document.querySelector(selector);
            root.parentElement.append(root.cloneNode(true));
        }, ROOT);
        await waitForState(page, "suspended-duplicate-root");
        assert.equal(await page.locator(ROOT).count(), 0);
    });
}

async function verifyMidnight(origin) {
    await withPage(origin, "", async (page) => {
        await waitForPrices(page);
        await setVisibility(page, "hidden");
        await waitForState(page, "suspended-hidden");
        await page.clock.fastForward(24 * 60 * 60 * 1_000);
        await setVisibility(page, "visible");
        await waitForCount(page, "load-competitor", 2);
        await waitForPrices(page);
    });
}

function block(page, index) {
    return page.locator(ROOT).nth(index);
}

async function readConditions(page) {
    return page.locator(`${ROOT} [data-part="condition-text"]`).allTextContents();
}

async function readTable(page, index) {
    return block(page, index).evaluate((root, pending) => ({
        head: Array.from(root.querySelectorAll('[data-part="prices"] thead th'), (cell) => cell.textContent),
        rows: Array.from(root.querySelectorAll('[data-part="prices"] tbody tr'), (row) => Array.from(row.cells, (cell) => (
            cell.querySelector('[data-part="placeholder"]') === null ? cell.textContent : pending
        )))
    }), PENDING);
}

async function readMessage(page, index) {
    return block(page, index).locator('[data-part="message"]').textContent();
}

async function waitForMessage(page, index, text) {
    await page.waitForFunction(({ expected, position, selector }) => (
        globalThis.document.querySelectorAll(selector)[position]?.querySelector('[data-part="message"]')?.textContent === expected
    ), { expected: text, position: index, selector: ROOT });
}

async function waitForPrices(page) {
    await page.waitForFunction((selector) => {
        const roots = Array.from(globalThis.document.querySelectorAll(selector));
        return roots.length > 0
            && roots.every((root) => root.querySelector('[data-part="placeholder"]') === null)
            && roots.some((root) => root.querySelector('[data-part="prices"]') !== null);
    }, ROOT);
}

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

async function waitForState(page, value) {
    await page.waitForFunction(({ attribute, expected }) => (
        globalThis.document.documentElement.getAttribute(attribute) === expected
    ), { attribute: STATE, expected: value });
}

async function waitForCount(page, name, minimum) {
    await page.waitForFunction(({ attribute, expected }) => (
        Number(globalThis.document.documentElement.getAttribute(attribute) ?? "0") >= expected
    ), { attribute: `data-mock-${name}-count`, expected: minimum });
}

async function readCount(page, name) {
    return Number(await page.locator("html").getAttribute(`data-mock-${name}-count`) ?? "0");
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for the room price check");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
