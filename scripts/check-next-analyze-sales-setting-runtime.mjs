import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturePath = "/dev/fixtures/next-analyze-sales-setting/";
const rootSelector = "[data-ra-next-sales-setting-classic-root]";
const overviewSelector = "[data-ra-next-sales-setting-overview]";
const noticeSelector = `${overviewSelector} [data-part="notice"]`;
const stateAttribute = "data-ra-next-sales-setting-classic-state";
const roomAttribute = "data-ra-next-sales-setting-room";
const PENDING = "(pending)";
const MISSING = "−";
const WAIT_LIMIT_MS = 15_000;
/** Elapsed days are counted from today, so every page starts on the same day. */
const FIXED_NOW = new Date("2026-08-08T03:00:00Z");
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
        verifyOverview(origin),
        verifyChangeColours(origin),
        verifyStandardControlsStayPut(origin),
        verifySelection(origin),
        verifySegmentSurvivesStayDate(origin),
        verifyCurveControls(origin),
        verifyTooltips(origin),
        verifyListFollowsStandardCards(origin),
        verifyUnavailableValues(origin),
        verifyLateShortReadKeepsReferences(origin),
        verifyPerformanceMarkers(origin),
        verifyRevalidatingCachePaint(origin),
        verifyStoredScopeRefreshIsBounded(origin),
        verifyDelayedRankHistoryFillsTheList(origin),
        verifyRankHistorySurvivesRemount(origin),
        verifyInitialBatchStopsWithoutNativeSurface(origin),
        verifyListArrivesWithStandardCards(origin),
        verifyHiddenTabKeepsTheList(origin),
        verifyInterruptedReadsResume(origin),
        verifyHiddenAndRouteTransitions(origin),
        verifyAbsentSurfaceStayDateReset(origin),
        verifyDeferredReferenceDoesNotPrematurelySettle(origin),
        verifyMissingReferencesAreReadTogether(origin)
    ]);
    console.log("Next Analyze SalesSetting runtime remount checks passed");
} finally {
    await browser?.close();
    await server.close();
}

async function verifyOverview(origin) {
    for (const viewport of [{ height: 800, width: 1440 }, { height: 844, width: 390 }]) {
        await withFixturePage(origin, "?rank=ready", async (page) => {
            await waitForSettledRows(page);
            assert.deepEqual(await readRows(page), [
                { cells: ["39/42", "32", "0", "+1", "+2", "+2", "", "", ""], name: "ホテル全体", selected: true },
                {
                    cells: ["17/18", "15", "0", "0", "+1", "+1", "19日前", "12→11 上げ", "0 → 0"],
                    name: "シングル（mock）",
                    selected: false
                },
                {
                    cells: ["22/24", "19", "0", "+1", "+1", "+1", "10日前", "10→9 上げ", "0 → +1"],
                    name: "ツイン（mock）",
                    selected: false
                }
            ]);
            assert.equal(
                await page.locator("html").getAttribute("data-mock-sales-setting-facility"),
                "20260812|yad:fixture",
                "the confirmed facility must be handed on"
            );
            assert.equal(
                await page.locator("html").getAttribute("data-mock-sales-setting-changed"),
                "20260812|2026-07-29T02:00:00.000Z",
                "the last of all rank changes must be handed on"
            );
            await verifyCardsFollowList(page);
            const notable = page.locator(`${overviewSelector} [data-part="notable"]`);
            assert.deepEqual(await notable.allTextContents(), ["0 → +1"], "only a result against the change is marked");
            for (const locator of [
                notable,
                page.locator(`[${roomAttribute}="room:single"] button`),
                page.locator(`${overviewSelector} thead th`).first()
            ]) {
                const { background, color } = await readTone(locator);
                assert.ok(contrastRatio(color, background) >= 4.5, `${color} on ${background} must keep 4.5:1 contrast`);
            }
            const facts = await page.evaluate((selector) => {
                const overview = globalThis.document.querySelector(selector);
                const isAdded = (element) => element.getAttributeNames().some((name) => name.startsWith("data-ra-next"));
                return {
                    addedInsideStandardCards: Array.from(
                        globalThis.document.querySelectorAll("[data-mock-native-card] *")
                    ).filter(isAdded).length,
                    clipped: Array.from(overview.querySelectorAll("thead th, td, button[data-part]"))
                        .filter((element) => element.checkVisibility() && element.scrollWidth > element.clientWidth)
                        .map((element) => element.textContent),
                    isFirstInCardList: overview.parentElement.nextElementSibling?.matches("[data-mock-native-card]"),
                    pageOverflow: globalThis.document.documentElement.scrollWidth - globalThis.window.innerWidth,
                    text: overview.innerText
                };
            }, overviewSelector);
            assert.equal(facts.addedInsideStandardCards, 0, "the standard cards must stay untouched");
            assert.equal(facts.isFirstInCardList, true);
            assert.deepEqual(facts.clipped, [], `no value may be cut at ${viewport.width}px`);
            assert.ok(facts.pageOverflow <= 0, `the page must not scroll sideways at ${viewport.width}px`);
            assert.doesNotMatch(facts.text, /次アクション|判定|準備中|更新中|保存済み|成功|失敗/u);
        }, viewport);
    }
}

/** The place beside each card gets the row of its room, without what the card itself shows. */
async function verifyCardsFollowList(page) {
    const readCards = async () => JSON.parse(await page.locator("html").getAttribute("data-mock-sales-setting-rooms"));
    const compare = async (segment) => {
        const rows = await readRows(page);
        assert.deepEqual(await readCards(), rows.slice(1).map(({ cells: [, count, ...others], name }) => (
            [name, segment, count, ...others.slice(0, 4), ...others.slice(5)]
        )), "a card must never say something else than the list");
    };
    await compare("個人");
    for (const [value, label] of [["group", "団体"], ["all", "全体"], ["transient", "個人"]]) {
        await page.locator(`[data-ra-next-sales-setting-segment="${value}"]`).click();
        await compare(label);
    }
}

async function verifyChangeColours(origin) {
    await withFixturePage(origin, "?rank=ready&cancelled=1", async (page) => {
        await waitForSettledRows(page);
        const colours = {};
        for (const part of ["day", "week", "fortnight", "month"]) {
            for (const cell of await page.locator(`${overviewSelector} td[data-part="${part}"]`).all()) {
                const { background, color } = await readTone(cell);
                assert.ok(contrastRatio(color, background) >= 4.5, `${color} on ${background} must keep 4.5:1 contrast`);
                const [sign] = await cell.innerText();
                (colours[sign] ??= new Set()).add(color);
            }
        }
        assert.deepEqual(colours, {
            "+": new Set(["rgb(36, 115, 75)"]),
            "-": new Set(["rgb(179, 64, 64)"]),
            0: new Set(["rgb(85, 85, 85)"])
        });
    });
}

/** The reflect button writes prices, so it must never move under the pointer. */
async function verifyStandardControlsStayPut(origin) {
    await Promise.all([1440, 1280, 390].map((width) => withFixturePage(
        origin,
        "?state=deferred-once&rank=deferred-once",
        async (page) => {
            const readPositions = () => page.locator("[data-mock-reflect]").evaluateAll((buttons) => buttons.map(
                (button) => Math.round((button.getBoundingClientRect().top + globalThis.window.scrollY) * 10) / 10
            ));
            await waitForRoot(page, "loading");
            const initial = await readPositions();
            const press = (attribute) => page.locator(`[${attribute}]`).click();
            for (const [name, run] of [
                ["booking data", async () => {
                    await resolveFixtureRead(page, "data");
                    await page.waitForFunction((attribute) => (
                        globalThis.document.querySelector(`[${attribute}="room:twin"] td`)?.textContent === "22/24"
                    ), roomAttribute);
                }],
                ["rank history", async () => {
                    await resolveFixtureRead(page, "rank-status");
                    await waitForSettledRows(page);
                }],
                ["a selected room", async () => selectRoom(page, "room:twin")],
                ["the group segment", async () => press('data-ra-next-sales-setting-segment="group"')],
                ["a hidden reference line", async () => press('data-ra-next-booking-curve-reference-visibility="recent"')],
                ["the table", async () => press("data-ra-next-sales-setting-values")],
                ["a stored refresh", async () => {
                    const before = (await readScopeLoadCounts(page)).single;
                    await page.evaluate(() => {
                        globalThis.document.dispatchEvent(new Event("mock-refresh-room-single"));
                    });
                    await waitForScopeLoads(page, "single", before + 1);
                    await drainFixtureTasks(page);
                }]
            ]) {
                await run();
                assert.deepEqual(await readPositions(), initial, `${name} must not move the standard buttons at ${width}px`);
            }
        },
        { height: 800, width }
    )));
}

async function verifySelection(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForSettledRows(page);
        const before = await readScopeLoadCounts(page);
        const single = page.locator(`[${roomAttribute}="room:single"]`);
        const readShape = () => single.evaluate((row) => ({
            cursor: globalThis.getComputedStyle(row).cursor,
            fontWeight: globalThis.getComputedStyle(row.querySelector("button")).fontWeight,
            height: row.getBoundingClientRect().height,
            widths: Array.from(row.cells).map((cell) => cell.getBoundingClientRect().width)
        }));
        const shape = await readShape();
        assert.equal(shape.cursor, "pointer");
        assert.equal(await readHeading(page), "ホテル全体");
        assert.equal(await page.locator("[data-ra-next-sales-setting-jump]").isVisible(), false, "the hotel has no standard card");

        await single.locator("td").nth(3).click();
        await waitForHeading(page, "シングル（mock）");
        await waitForScopeLoads(page, "single", before.single + 1);
        await drainFixtureTasks(page);
        assert.deepEqual(await readShape(), shape, "selecting a row must not change its size or font weight");
        assert.equal(await readProfile(page, "room-single"), "full", "a selected room must read its references");
        assert.equal(await readProfile(page, "room-twin"), "current-only", "other rooms must not read references");
        assert.deepEqual(await readScopeLoadCounts(page), { ...before, single: before.single + 1 });

        await single.locator("td").nth(3).click();
        await drainFixtureTasks(page);
        assert.equal((await readScopeLoadCounts(page)).single, before.single + 1, "the selected row must not load twice");

        await page.locator(`[${roomAttribute}="room:twin"] button`).focus();
        await page.keyboard.press("Enter");
        await waitForHeading(page, "ツイン（mock）");
        await waitForScopeLoads(page, "twin", before.twin + 1);
        await drainFixtureTasks(page);
        assert.equal(
            await page.evaluate((attribute) => (
                globalThis.document.activeElement?.closest(`[${attribute}]`)?.getAttribute(attribute)
            ), roomAttribute),
            "room:twin",
            "arriving data must not take the keyboard focus away"
        );
        assert.deepEqual((await readRows(page)).map((row) => row.selected), [false, false, true]);
    });
}

async function verifySegmentSurvivesStayDate(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForSettledRows(page);
        await selectRoom(page, "room:single");
        await page.locator('[data-ra-next-sales-setting-segment="group"]').click();
        await page.locator('[data-ra-next-booking-curve-reference-visibility="seasonal"]').click();
        const readChoice = async () => ({
            chart: await page.locator(`${overviewSelector} svg[data-ra-next-booking-curve-reference-svg]`)
                .getAttribute("data-ra-next-booking-curve-reference-svg"),
            counts: (await readRows(page)).map((row) => row.cells[1]),
            header: await page.locator(`${overviewSelector} th[data-part="count"]`).innerText(),
            seasonal: await page.locator('[data-ra-next-booking-curve-reference-visibility="seasonal"]')
                .getAttribute("aria-pressed")
        });
        await page.locator('[data-ra-next-sales-setting-segment="all"]').click();
        assert.deepEqual(
            await readChoice(),
            { chart: "all", counts: ["", "", ""], header: "", seasonal: "false" },
            "the total column already shows the count of all bookings"
        );
        await page.locator('[data-ra-next-sales-setting-segment="group"]').click();
        const choice = { chart: "group", counts: ["7", "2", "3"], header: "団体", seasonal: "false" };
        assert.deepEqual(await readChoice(), choice);
        await page.locator("[data-mock-stay-next]").click();
        await waitForHeading(page, "ホテル全体");
        await waitForSettledRows(page);
        assert.deepEqual(await readChoice(), choice, "the segment and the visible lines must survive a stay date change");
        assert.deepEqual((await readRows(page)).map((row) => row.selected), [true, false, false]);
    });
}

async function verifyCurveControls(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForSettledRows(page);
        await selectRoom(page, "room:twin");
        await page.waitForFunction((selector) => (
            /直近型と同じ[\s\S]*季節型と同じ/u.test(globalThis.document.querySelector(selector).innerText)
        ), overviewSelector);
        const body = page.locator(`${overviewSelector} [data-part="body"]`);
        const recent = page.locator('[data-ra-next-booking-curve-reference-visibility="recent"]');
        const line = page.locator(`${overviewSelector} [data-part="body"] [data-ra-next-booking-curve-reference-series="recent"]`);
        const lineCount = await line.count();
        assert.ok(lineCount > 0, "the reference line must be drawn");
        await recent.click();
        assert.equal(await line.count(), 0, "a released button must hide its line");
        assert.equal(await recent.getAttribute("aria-pressed"), "false");
        assert.equal(await recent.innerText(), "直近型と同じ", "the difference must stay readable while the line is hidden");
        assert.equal(await recent.evaluate((button) => globalThis.document.activeElement === button), true);
        await recent.click();
        assert.equal(await line.count(), lineCount);

        const readFrame = () => body.evaluate((element) => {
            const { height, left, top, width } = element.getBoundingClientRect();
            return { height, left, top: top + globalThis.window.scrollY, width };
        });
        const frame = await readFrame();
        const values = page.locator("[data-ra-next-sales-setting-values]");
        assert.equal(await values.innerText(), "表で見る");
        await values.click();
        assert.equal(await values.innerText(), "グラフで見る");
        assert.deepEqual(await readFrame(), frame, "the table must use the frame of the chart");
        assert.equal(await body.locator("svg").count(), 0);
        assert.match(await body.innerText(), /調整日[\s\S]*7\/29[\s\S]*14日[\s\S]*10→9 上げ[\s\S]*0 → \+1[\s\S]*360日前/u);
        await recent.click();
        assert.doesNotMatch(await body.innerText(), /直近型/u, "a released button must also hide its column");
        await recent.click();
        await values.click();
        assert.equal(await body.locator("svg").count(), 1);

        await page.locator("[data-ra-next-sales-setting-jump]").click();
        const twinCard = page.locator("[data-mock-native-card]").nth(1);
        const { bottom, top } = await twinCard.evaluate((card) => card.getBoundingClientRect().toJSON());
        const { scrolledToEnd, viewportHeight } = await page.evaluate(() => ({
            scrolledToEnd: globalThis.window.scrollY + globalThis.window.innerHeight
                >= globalThis.document.documentElement.scrollHeight - 1,
            viewportHeight: globalThis.window.innerHeight
        }));
        assert.ok(top >= 0 && bottom <= viewportHeight, "the button must bring the standard card into view");
        assert.ok(Math.abs(top) < 1 || scrolledToEnd, "the card must be placed at the top when the page is long enough");
    }, { height: 420, width: 1440 });
}

async function verifyTooltips(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForSettledRows(page);
        const tooltip = page.locator("[data-ra-next-text-tooltip]");
        const term = page.locator(`${overviewSelector} [data-part="term"]`);
        assert.equal(await tooltip.isVisible(), false);
        await term.hover();
        assert.equal(await tooltip.innerText(), "調整の前の7日間と、後の7日間に増えた個人予約の室数です。");
        await page.locator("[data-ra-next-sales-setting-room='room:twin'] [data-part='notable']").hover();
        assert.equal(await tooltip.innerText(), "ランクを上げた後のほうが、個人予約が多く増えています。");
        await page.mouse.move(2, 2);
        assert.equal(await tooltip.isVisible(), false);
        const name = page.locator("[data-ra-next-sales-setting-room='room:single'] button");
        for (const [fontSize, cut] of [["8px", false], ["28px", true]]) {
            await name.evaluate((button, size) => { button.style.fontSize = size; }, fontSize);
            await name.hover();
            assert.equal(await tooltip.isVisible(), cut, "only a room name that is cut must show its full text");
            await page.mouse.move(2, 2);
        }
        await name.hover();
        assert.equal(await tooltip.innerText(), "シングル（mock）");
        await page.mouse.move(2, 2);
        await term.focus();
        assert.equal(await tooltip.isVisible(), true, "the explanation must also open with the keyboard");
        const { left, right } = await tooltip.evaluate((element) => element.getBoundingClientRect().toJSON());
        assert.ok(left >= 0 && right <= await page.evaluate(() => globalThis.window.innerWidth));
        await page.keyboard.press("Escape");
        assert.equal(await tooltip.isVisible(), false);
    });
}

async function verifyListFollowsStandardCards(origin) {
    await withFixturePage(origin, "?rank=empty&order=reversed", async (page) => {
        await waitForSettledRows(page);
        assert.deepEqual(
            (await readRows(page)).map((row) => row.name),
            ["ホテル全体", "シングル（mock）", "ツイン（mock）"],
            "the list must follow the standard cards even when the settings list them in another order"
        );
        assert.deepEqual(
            (await readRows(page))[1].cells.slice(6),
            ["", "", ""],
            "a room without a rank change must stay blank"
        );
    });
}

async function verifyUnavailableValues(origin) {
    await Promise.all([
        withFixturePage(origin, "?state=cold&rank=empty", async (page) => {
            const pendingCells = Array(6).fill(PENDING);
            const missingCells = Array(6).fill(MISSING);
            await waitForRoot(page, "ready");
            assert.deepEqual(
                JSON.parse(await page.locator("html").getAttribute("data-mock-sales-setting-rooms")).map((card) => card.slice(2, 7)),
                Array(2).fill(Array(5).fill(PENDING)),
                "the cards wait together with the list"
            );
            assert.deepEqual((await readRows(page)).map((row) => row.cells.slice(0, 6)), Array(3).fill(pendingCells));
            assert.equal(await page.locator(noticeSelector).innerText(), "", "a normal wait must not be announced");
            await page.clock.fastForward(WAIT_LIMIT_MS);
            assert.match(await page.locator(noticeSelector).innerText(), /取得できない室数があります/u);
            assert.deepEqual((await readRows(page)).map((row) => row.cells.slice(0, 6)), Array(3).fill(missingCells));
            await selectRoom(page, "room:single");
            assert.deepEqual(
                (await readRows(page)).map((row) => row.cells.slice(0, 6)),
                Array(3).fill(missingCells),
                "selecting a room must not turn unavailable values back into pending ones"
            );
            await resolveFixtureRead(page, "revalidate");
            await page.waitForFunction((attribute) => (
                globalThis.document.querySelector(`[${attribute}="hotel"] td`)?.textContent === "39/42"
            ), roomAttribute);
            assert.equal(await page.locator(noticeSelector).innerText(), "", "values that arrive late must clear the notice");
        }),
        withFixturePage(origin, "?rank=error", async (page) => {
            await waitForSettledRows(page);
            assert.match(await page.locator(noticeSelector).innerText(), /調整履歴を取得できません/u);
            assert.deepEqual((await readRows(page))[1].cells, ["17/18", "15", "0", "0", "+1", "+1", MISSING, MISSING, MISSING]);
        }),
        withFixturePage(origin, "?state=error&rank=ready", async (page) => {
            await waitForSettledRows(page);
            assert.match(await page.locator(noticeSelector).innerText(), /取得できない室数があります/u);
            assert.deepEqual((await readRows(page)).map((row) => row.name), ["ホテル全体", "シングル（mock）", "ツイン（mock）"]);
            assert.equal(await page.locator(`[${roomAttribute}] button:enabled`).count(), 0, "unknown rooms must not look selectable");
            assert.equal(await page.locator("[data-ra-next-sales-setting-values]").isVisible(), false, "there is no table to show");
        }),
        withFixturePage(origin, "?rank=empty&reference=deferred", async (page) => {
            await waitForSettledRows(page);
            await selectRoom(page, "room:single");
            const recent = page.locator('[data-ra-next-booking-curve-reference-visibility="recent"]');
            assert.equal(await recent.innerText(), "直近型", "an unfinished reference must not show a difference");
            await page.clock.fastForward(WAIT_LIMIT_MS);
            assert.equal(await recent.innerText(), "直近型と同じ", "after the limit the difference follows the line drawn so far");
        })
    ]);
}

async function verifyLateShortReadKeepsReferences(origin) {
    await withFixturePage(origin, "?state=slow-rooms&rank=empty", async (page) => {
        await waitForRoot(page, "ready");
        await selectRoom(page, "room:single");
        const recent = page.locator('[data-ra-next-booking-curve-reference-visibility="recent"]');
        await page.waitForFunction(() => globalThis.document.querySelector(
            '[data-ra-next-booking-curve-reference-visibility="recent"]'
        )?.innerText === "直近型と同じ");
        await resolveFixtureRead(page, "rooms");
        await waitForSettledRows(page);
        assert.equal(await recent.innerText(), "直近型と同じ", "the short read of the first load must not drop the references");
    });
}

async function verifyDeferredReferenceDoesNotPrematurelySettle(origin) {
    await withFixturePage(origin, "?rank=empty&reference=deferred", async (page) => {
        await waitForRoot(page, "ready");
        await selectRoom(page, "room:single");
        await drainFixtureTasks(page);
        const roomSummary = await readPerformanceSummary(page);
        assert.equal(roomSummary.operation, "room-open");
        assert.equal(roomSummary.milestones.selectedRoomCurrentSettled.outcome, "ready");
        assert.equal(
            roomSummary.milestones.selectedRoomEvidenceSettled,
            undefined,
            "deferred references must remain pending instead of first-writing a terminal partial milestone"
        );
    });
}

async function verifyMissingReferencesAreReadTogether(origin) {
    await withFixturePage(origin, "?rank=empty&reference=deferred", async (page) => {
        await waitForRoot(page, "ready");
        await selectRoom(page, "room:single");
        await page.waitForFunction(() => (
            globalThis.document.documentElement.getAttribute(
                "data-mock-sales-setting-read-room-single-profile"
            ) === "full"
        ));
        await drainFixtureTasks(page);
        const recent = page.locator('[data-ra-next-booking-curve-reference-visibility="recent"]');
        const first = await readScopeLoadCounts(page);
        await page.clock.pauseAt(new Date(FIXED_NOW.getTime() + 60_000));
        await selectRoom(page, "hotel");
        await selectRoom(page, "room:single");
        await waitForScopeLoads(page, "single", first.single + 1);
        const before = await readScopeLoadCounts(page);
        for (let count = 0; count < 3; count += 1) {
            await page.clock.runFor(WAIT_LIMIT_MS - 1_000);
            assert.equal(await recent.innerText(), "直近型", "references that keep arriving must not be shown half read");
            await page.evaluate(() => {
                globalThis.document.dispatchEvent(new Event("mock-refresh-room-single"));
            });
        }
        assert.equal(
            (await readScopeLoadCounts(page)).single,
            before.single,
            "a source that arrives before the last one must not cause a reading"
        );
        await resolveFixtureRead(page, "references");
        await page.clock.runFor(600);
        assert.equal(
            (await readScopeLoadCounts(page)).single,
            before.single + 1,
            "all sources together must cause one reading"
        );
    });
}

async function verifyPerformanceMarkers(origin) {
    await withFixturePage(origin, "?rank=empty", async (page) => {
        await waitForSettledRows(page);
        const surfaceSummary = await readPerformanceSummary(page);
        assert.equal(surfaceSummary.schemaVersion, "rau-next-performance-v2");
        assert.equal(surfaceSummary.requestProfile, "booking-curve-top-50ms-20-foreground-35ms-20");
        assert.equal(surfaceSummary.operation, "analyze-surface");
        assert.equal(surfaceSummary.route, "analyze");
        assert.equal(surfaceSummary.milestones.shellPainted.outcome, "ready");
        assert.equal(surfaceSummary.milestones.overallSettled.outcome, "ready");
        assert.equal(surfaceSummary.milestones.allRoomSummarySettled.outcome, "ready");
        assert.deepEqual(surfaceSummary.counts, {
            readyRequiredRoomScopes: 2,
            requiredRoomScopes: 2
        });
        assert.equal(await page.locator("[data-ra-fetch-performance-summary]").count(), 1);

        const singleLoadCount = (await readScopeLoadCounts(page)).single;
        await selectRoom(page, "room:single");
        await waitForScopeLoads(page, "single", singleLoadCount + 1);
        await drainFixtureTasks(page);
        const roomSummary = await readPerformanceSummary(page);
        assert.equal(roomSummary.operation, "room-open");
        assert.equal(roomSummary.milestones.selectedRoomCurrentSettled.outcome, "ready");
        assert.equal(roomSummary.milestones.selectedRoomEvidenceSettled.outcome, "ready");
        assert.equal(roomSummary.mainThread.observerStatus, "active");
        assert.equal(roomSummary.mainThread.longTaskCount >= 0, true);
        assert.equal(roomSummary.phases.referenceRead.count >= 1, true);
        assert.equal(roomSummary.phases.curveBuild.count >= 1, true);
        assert.equal(roomSummary.phases.curveRender.count >= 1, true);
        const serialized = JSON.stringify(roomSummary).toLowerCase();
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
    });
}

async function verifyStoredScopeRefreshIsBounded(origin) {
    await withFixturePage(origin, "?rank=empty", async (page) => {
        await waitForSettledRows(page);
        const before = await readScopeLoadCounts(page);
        const markNodes = () => page.evaluate(({ attribute, selector }) => {
            globalThis.__mockSalesSettingNodes = [
                globalThis.document.querySelector(`${selector} [data-part="body"] svg`),
                ...globalThis.document.querySelectorAll(`[${attribute}]`)
            ];
        }, { attribute: roomAttribute, selector: overviewSelector });
        await markNodes();
        await page.evaluate(() => {
            globalThis.document.dispatchEvent(new Event("mock-refresh-room-single"));
            globalThis.document.dispatchEvent(new Event("mock-refresh-room-single"));
        });
        await waitForScopeLoads(page, "single", before.single + 1);
        await drainFixtureTasks(page);
        const after = await readScopeLoadCounts(page);
        assert.equal(after.hotel, before.hotel, "a room write must not reread hotel evidence");
        assert.equal(after.single, before.single + 1, "duplicate room writes must coalesce into one scope read");
        assert.equal(after.twin, before.twin, "a room write must not reread other room evidence");
        assert.equal(
            await readProfile(page, "room-single"),
            "current-only",
            "a stored-source refresh must not hydrate references for an unselected room"
        );
        assert.equal(
            await page.evaluate(() => globalThis.__mockSalesSettingNodes.every((node) => node?.isConnected === true)),
            true,
            "a room write must keep the rows and the chart of the selected scope in place"
        );
    });
}

async function readScopeLoadCounts(page) {
    return page.evaluate(() => ({
        hotel: Number(globalThis.document.documentElement.getAttribute(
            "data-mock-sales-setting-load-hotel-count"
        ) ?? "0"),
        single: Number(globalThis.document.documentElement.getAttribute(
            "data-mock-sales-setting-load-room-single-count"
        ) ?? "0"),
        twin: Number(globalThis.document.documentElement.getAttribute(
            "data-mock-sales-setting-load-room-twin-count"
        ) ?? "0")
    }));
}

async function verifyRevalidatingCachePaint(origin) {
    await withFixturePage(origin, "?state=revalidate&rank=empty", async (page) => {
        await waitForSettledRows(page);
        const pendingSummary = await readPerformanceSummary(page);
        assert.equal(
            pendingSummary.milestones.overallSettled,
            undefined,
            "last-known hotel paint must not settle the fresh overall milestone"
        );
        assert.equal(
            pendingSummary.milestones.allRoomSummarySettled,
            undefined,
            "last-known room paint must not settle the fresh all-room milestone"
        );
        assert.equal((await readRows(page))[0].cells[0], "39/42", "last-known values must stay readable while revalidating");

        await resolveFixtureRead(page, "revalidate");
        await page.waitForFunction(() => {
            const marker = globalThis.document.querySelector("[data-ra-fetch-performance-summary]");
            const summary = marker === null ? null : JSON.parse(marker.textContent ?? "null");
            return summary?.milestones?.overallSettled?.outcome === "ready"
                && summary?.milestones?.allRoomSummarySettled?.outcome === "ready";
        });
    });
}

async function verifyRankHistorySurvivesRemount(origin) {
    await withFixturePage(origin, "?rank=deferred-once", async (page) => {
        await waitForRoot(page, "ready");
        await waitForCount(page, "rank-load", 1);
        await page.locator("[data-mock-detach-sales]").click();
        await waitForMarker(page, "waiting-native-sales-setting");
        await waitForRootCount(page, 0);
        await page.locator("[data-mock-resolve-rank-status]").click();
        await drainFixtureTasks(page);
        await page.locator("[data-mock-restore-sales]").click();
        await waitForSettledRows(page);
        assert.equal((await readRows(page))[1].cells[7], "12→11 上げ");
        assert.equal(
            await readCount(page, "rank-load"),
            1,
            "rank status resolved while absent must clear loading and be reused after remount"
        );
        assert.equal(await page.locator(rootSelector).count(), 1);
    });
}

async function verifyDelayedRankHistoryFillsTheList(origin) {
    await withFixturePage(origin, "?rank=deferred-once", async (page) => {
        await waitForRoot(page, "ready");
        await waitForCount(page, "rank-load", 1);
        await waitForMarker(page, "mounted-classic-ui");
        const before = await readScopeLoadCounts(page);
        assert.deepEqual(
            (await readRows(page)).map((row) => row.cells.slice(6)),
            [["", "", ""], [PENDING, PENDING, PENDING], [PENDING, PENDING, PENDING]],
            "only the rank columns of the rooms wait for the rank history"
        );
        await resolveFixtureRead(page, "rank-status");
        await waitForSettledRows(page);
        assert.deepEqual((await readRows(page)).map((row) => row.cells.slice(7)), [
            ["", ""],
            ["12→11 上げ", "0 → 0"],
            ["10→9 上げ", "0 → +1"]
        ]);
        assert.deepEqual(
            await readScopeLoadCounts(page),
            before,
            "settling rank status must not add booking-curve reads"
        );
        assert.equal(
            await readProfile(page, "room-single"),
            "current-only",
            "settling rank status must keep unselected rooms on the bounded current-only profile"
        );
        assert.equal(await readHeading(page), "ホテル全体", "settling rank status must not select a room");
    });
}

async function verifyInitialBatchStopsWithoutNativeSurface(origin) {
    await withFixturePage(origin, "?state=deferred-once&rank=ready", async (page) => {
        await waitForCount(page, "load", 1);
        const cancelCountBeforeDetach = await readCount(page, "data-cancel");
        await page.locator("[data-mock-detach-sales]").click();
        await waitForMarker(page, "waiting-native-sales-setting");
        await waitForRootCount(page, 0);
        await page.waitForFunction(
            ({ attribute, minimum }) => Number(
                globalThis.document.documentElement.getAttribute(attribute) ?? "0"
            ) >= minimum,
            {
                attribute: countAttribute("data-cancel"),
                minimum: cancelCountBeforeDetach + 1
            }
        );
        await resolveFixtureRead(page, "data");
        await drainFixtureTasks(page);
        assert.equal(
            await readCount(page, "load"),
            1,
            "an absent native surface must prevent background room-scope continuation"
        );
        assert.equal(await page.locator(rootSelector).count(), 0);
    });
}

/** Checked before any timer or frame, so the browser never draws the cards without the list. */
async function verifyListArrivesWithStandardCards(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForSettledRows(page);
        const facts = await page.evaluate(async (selector) => {
            const { document, window } = globalThis;
            const list = document.querySelector("[data-mock-native-card-list]");
            const cards = Array.from(list.querySelectorAll("[data-mock-native-card]"));
            const count = () => document.querySelectorAll(selector).length;
            for (const card of cards) {
                card.remove();
            }
            await Promise.resolve();
            const withoutCards = count();
            await new Promise((resolve) => window.setTimeout(resolve, 25));
            list.append(...cards);
            await Promise.resolve();
            return {
                isBeforeCards: cards[0].previousElementSibling?.matches(selector) === true,
                withCards: count(),
                withoutCards
            };
        }, rootSelector);
        assert.deepEqual(facts, { isBeforeCards: true, withCards: 1, withoutCards: 0 });
        await waitForSettledRows(page);
    });
}

async function verifyHiddenTabKeepsTheList(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForSettledRows(page);
        await selectRoom(page, "room:single");
        const isFirstList = () => page.evaluate((selector) => {
            const roots = globalThis.document.querySelectorAll(selector);
            globalThis.firstList ??= roots[0];
            return roots.length === 1 && roots[0] === globalThis.firstList;
        }, rootSelector);
        const readPositions = () => page.locator("[data-mock-reflect]").evaluateAll(
            (buttons) => buttons.map((button) => button.getBoundingClientRect().top)
        );
        await isFirstList();
        const positions = await readPositions();
        const rows = await readRows(page);
        const loads = await readScopeLoadCounts(page);
        await setFixtureVisibility(page, "hidden");
        await waitForMarker(page, "suspended-hidden");
        assert.equal(await isFirstList(), true, "a hidden browser tab must keep the list");
        assert.deepEqual(await readPositions(), positions);

        await page.evaluate(() => globalThis.document.dispatchEvent(new Event("mock-refresh-room-single")));
        await page.clock.fastForward(60_000);
        assert.deepEqual(await readScopeLoadCounts(page), loads, "nothing may be read while the browser tab is hidden");
        await setFixtureVisibility(page, "visible");
        await waitForMarker(page, "mounted-classic-ui");
        assert.equal(await isFirstList(), true, "the same list must be there when the browser tab is shown again");
        assert.deepEqual(await readPositions(), positions);
        assert.deepEqual(await readRows(page), rows);
        assert.equal(await page.locator(noticeSelector).innerText(), "");
        await waitForScopeLoads(page, "single", loads.single + 1);
        assert.deepEqual(
            await readScopeLoadCounts(page),
            { ...loads, single: loads.single + 1 },
            "only the room stored meanwhile is read again"
        );
    });
}

async function verifyInterruptedReadsResume(origin) {
    const leaveBrowserTab = [
        (page) => setFixtureVisibility(page, "hidden"),
        (page) => setFixtureVisibility(page, "visible")
    ];
    const leaveSalesSetting = [
        (page) => page.locator("[data-mock-detach-sales]").click(),
        (page) => page.locator("[data-mock-restore-sales]").click()
    ];
    await Promise.all([leaveBrowserTab, leaveSalesSetting].map(([leave, comeBack]) => withFixturePage(
        origin,
        "?state=cold&rank=ready",
        async (page) => {
            await waitForMarker(page, "mounted-classic-ui");
            const before = await readScopeLoadCounts(page);
            await page.clock.fastForward(WAIT_LIMIT_MS);
            assert.match(await page.locator(noticeSelector).innerText(), /取得できない室数/u);
            await leave(page);
            await page.waitForFunction((attribute) => (
                globalThis.document.documentElement.getAttribute(attribute) !== "mounted-classic-ui"
            ), stateAttribute);
            await comeBack(page);
            await waitForMarker(page, "mounted-classic-ui");
            assert.equal(await page.locator(noticeSelector).innerText(), "", "the wait must start again with the reading");
            for (const name of ["hotel", "single", "twin"]) {
                await waitForScopeLoads(page, name, before[name] + 1);
            }
            assert.ok((await readRows(page)).every((row) => row.cells[0] === PENDING));
            await resolveFixtureRead(page, "revalidate");
            await waitForSettledRows(page);
            assert.deepEqual((await readRows(page)).map((row) => row.cells[0]), ["39/42", "17/18", "22/24"]);
        }
    )));
}

async function verifyHiddenAndRouteTransitions(origin) {
    await withFixturePage(origin, "?rank=deferred-once", async (page) => {
        await waitForRoot(page, "ready");
        await selectRoom(page, "room:single");
        await waitForCount(page, "rank-load", 1);
        await setFixtureVisibility(page, "hidden");
        await waitForMarker(page, "suspended-hidden");
        await waitForCount(page, "rank-cancel", 1);
        await setFixtureVisibility(page, "visible");
        await waitForRoot(page, "ready");
        await waitForCount(page, "rank-load", 2);
        assert.equal(
            await readHeading(page),
            "シングル（mock）",
            "hidden suspension must keep the selected room while retrying the aborted read"
        );

        const dataResetBeforeRoute = await readCount(page, "data-reset");
        const rankResetBeforeRoute = await readCount(page, "rank-reset");
        const rankLoadBeforeRoute = await readCount(page, "rank-load");
        await page.locator("[data-mock-route-away]").click();
        await waitForMarker(page, "suspended-route");
        await waitForRootCount(page, 0);
        assert.equal(await readCount(page, "data-reset"), dataResetBeforeRoute + 1);
        assert.equal(await readCount(page, "rank-reset"), rankResetBeforeRoute + 1);
        await page.locator("[data-mock-route-back]").click();
        await waitForRoot(page, "ready");
        await waitForCount(page, "rank-load", rankLoadBeforeRoute + 1);
        assert.equal(await page.locator(rootSelector).count(), 1);
        assert.equal(await readHeading(page), "ホテル全体", "a new visit must start from the hotel");
    });
}

async function verifyAbsentSurfaceStayDateReset(origin) {
    await withFixturePage(origin, "?rank=ready", async (page) => {
        await waitForRoot(page, "ready");
        await waitForCount(page, "rank-load", 1);
        await page.locator("[data-mock-detach-sales]").click();
        await waitForMarker(page, "waiting-native-sales-setting");
        const dataResetBeforeStayChange = await readCount(page, "data-reset");
        const rankResetBeforeStayChange = await readCount(page, "rank-reset");
        await page.locator("[data-mock-stay-next]").click();
        await page.waitForURL(/2026-08-13$/u);
        await waitForCount(page, "data-reset", dataResetBeforeStayChange + 1);
        assert.equal(await readCount(page, "rank-reset"), rankResetBeforeStayChange + 1);
        const returnedRoots = await page.evaluate((selector) => {
            globalThis.document.querySelector("[data-mock-restore-sales]").click();
            return globalThis.document.querySelectorAll(selector).length;
        }, rootSelector);
        assert.equal(returnedRoots, 0, "the list of the previous stay date must not come back with the standard cards");
        await waitForSettledRows(page);
        assert.equal(
            await readCount(page, "rank-load"),
            2,
            "a stay-date change while native DOM is absent must start a fresh rank context"
        );
        assert.equal(await page.locator(rootSelector).count(), 1);
    });
}

function withFixturePage(origin, query, run, viewport = { height: 800, width: 1440 }) {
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

async function selectRoom(page, scopeKey) {
    const row = page.locator(`[${roomAttribute}="${scopeKey}"]`);
    const name = await row.locator("button").innerText();
    await row.click();
    await waitForHeading(page, name);
}

async function readHeading(page) {
    return page.locator(`${overviewSelector} [data-part="heading"]`).innerText();
}

async function waitForHeading(page, expected) {
    await page.waitForFunction(({ selector, text }) => (
        globalThis.document.querySelector(`${selector} [data-part="heading"]`)?.textContent === text
    ), { selector: overviewSelector, text: expected });
}

async function readRows(page) {
    return page.locator(`[${roomAttribute}]`).evaluateAll((rows, pendingText) => rows.map((row) => {
        const [name, ...cells] = Array.from(row.cells);
        return {
            cells: cells.map((cell) => (
                cell.querySelector('[data-part="placeholder"]') === null ? cell.textContent : pendingText
            )),
            name: name.textContent,
            selected: row.getAttribute("data-selected") === "true"
        };
    }), PENDING);
}

/** Every value is shown or reported as unavailable. */
async function waitForSettledRows(page) {
    await waitForRoot(page, "ready");
    await page.waitForFunction((selector) => (
        globalThis.document.querySelector(`${selector} [data-part="placeholder"]`) === null
    ), overviewSelector);
}

async function waitForScopeLoads(page, name, minimum) {
    await waitForCount(page, name === "hotel" ? "load-hotel" : `load-room-${name}`, minimum);
}

async function readProfile(page, name) {
    return page.locator("html").getAttribute(`data-mock-sales-setting-read-${name}-profile`);
}

async function waitForRoot(page, state) {
    await page.waitForFunction(
        ({ root, stateAttributeName, stateValue }) => {
            const roots = globalThis.document.querySelectorAll(root);
            return roots.length === 1 && roots[0]?.getAttribute(stateAttributeName) === stateValue;
        },
        { root: rootSelector, stateAttributeName: stateAttribute, stateValue: state }
    );
}

async function waitForRootCount(page, count) {
    await page.waitForFunction(
        ({ root, expected }) => globalThis.document.querySelectorAll(root).length === expected,
        { root: rootSelector, expected: count }
    );
}

async function waitForMarker(page, value) {
    await page.waitForFunction(
        ({ attribute, expected }) => globalThis.document.documentElement.getAttribute(attribute) === expected,
        { attribute: stateAttribute, expected: value }
    );
}

async function waitForCount(page, name, minimum) {
    await page.waitForFunction(
        ({ attribute, expected }) => Number(
            globalThis.document.documentElement.getAttribute(attribute) ?? "0"
        ) >= expected,
        { attribute: countAttribute(name), expected: minimum }
    );
}

async function readCount(page, name) {
    return page.evaluate(
        (attribute) => Number(globalThis.document.documentElement.getAttribute(attribute) ?? "0"),
        countAttribute(name)
    );
}

async function readPerformanceSummary(page) {
    return page.evaluate(() => {
        const text = globalThis.document.querySelector(
            "[data-ra-fetch-performance-summary]"
        )?.textContent ?? "";
        return JSON.parse(text);
    });
}

async function readTone(locator) {
    return locator.evaluate((element) => {
        let painted = element;
        while (/^(?:transparent|rgba\(.*, 0\))$/u.test(globalThis.getComputedStyle(painted).backgroundColor)) {
            painted = painted.parentElement;
        }
        return {
            background: globalThis.getComputedStyle(painted).backgroundColor,
            color: globalThis.getComputedStyle(element).color
        };
    });
}

function contrastRatio(foreground, background) {
    const foregroundLuminance = relativeLuminance(parseRgb(foreground));
    const backgroundLuminance = relativeLuminance(parseRgb(background));
    return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
        / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
}

function parseRgb(value) {
    const match = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/u);
    assert.notEqual(match, null, `expected computed rgb color, received ${value}`);
    return match.slice(1, 4).map(Number);
}

function relativeLuminance(rgb) {
    const [red, green, blue] = rgb.map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.03928
            ? normalized / 12.92
            : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function countAttribute(name) {
    return `data-mock-sales-setting-${name}-count`;
}

async function resolveFixtureRead(page, name) {
    await page.evaluate((readName) => {
        globalThis.document.dispatchEvent(new Event(`mock-resolve-${readName}`));
    }, name);
}

async function drainFixtureTasks(page) {
    await page.evaluate(() => new Promise((resolve) => globalThis.window.setTimeout(resolve, 25)));
}

async function setFixtureVisibility(page, value) {
    await page.evaluate((visibility) => {
        Object.defineProperty(globalThis.document, "visibilityState", {
            configurable: true,
            get: () => visibility
        });
        globalThis.document.dispatchEvent(new Event("visibilitychange"));
    }, value);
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for runtime fixture");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}
