import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tooltipApi = await importBundledTypeScript(
    "../src/next/bulkRankCalendar/bulkRankCalendarTooltip.ts",
    import.meta.url
);
const acquisitionApi = await importBundledTypeScript(
    "../src/next/bookingCurve/bookingCurveAcquisitionModel.ts",
    import.meta.url
);
const modelApi = await importBundledTypeScript(
    "../src/next/bulkRankCalendar/bulkRankCalendarModel.ts",
    import.meta.url
);
const domApi = await importBundledTypeScript(
    "../src/next/bulkRankCalendar/bulkRankCalendarDom.ts",
    import.meta.url
);
const viewApi = await importBundledTypeScript(
    "../src/next/bulkRankCalendar/bulkRankCalendarView.ts",
    import.meta.url
);

verifyModel();
verifyOverviewModel();
verifyFormatting();
await verifyRuntime();
console.log("Next bulk rank calendar checks passed");

function verifyModel() {
    assert.equal(domApi.parseBulkRankCalendarMonth("2026年 12月"), "202612");
    assert.equal(domApi.parseBulkRankCalendarMonth("2027年1月"), "202701");
    assert.equal(domApi.parseBulkRankCalendarMonth("2026年 13月"), null);
    assert.equal(domApi.parseBulkRankCalendarMonth("2026年 12月2027年 1月"), null);

    const sourceDates = modelApi.buildBulkRankCalendarSourceStayDates(["20261220", "20261227"]);
    assert.equal(sourceDates.length, 14, "overlapping weekly samples must be read once");
    assert.equal(sourceDates[0], "20260927");

    const build = (records, events = [event("20261220", "20261211", "2026-12-11T01:00:00.000Z")]) => (
        modelApi.buildBulkRankCalendarCells({
            asOfDate: "20261217",
            events,
            records,
            roomGroupId: "room-a",
            stayDates: ["20261210", "20261220", "20261221"]
        })
    );
    const own = record("20261220", { 20261211: [10, 12], 20261217: [18, 15] });
    const samples = (count, growth) => Array.from({ length: count }, (_, index) => (
        record(shift("20261220", -7 * (index + 1)), {
            [shift("20261211", -7 * (index + 1))]: [5, 5],
            [shift("20261217", -7 * (index + 1))]: [5 + growth, 5 + growth * 2]
        })
    ));

    const cells = build([own, ...samples(12, 4)]);
    assert.deepEqual([...cells.keys()], ["20261220"], "missing events and past dates must stay absent");
    const cell = cells.get("20261220");
    assert.equal(cell.daysAgo, 6);
    assert.deepEqual(cell.transient, { average: { sampleCount: 12, value: 4 }, growth: 8 });
    assert.deepEqual(cell.all, { average: { sampleCount: 12, value: 8 }, growth: 3 });
    assert.equal(cell.tone, "stronger", "tone must follow individual bookings, not group-inclusive rooms");
    assert.equal(build([own, ...samples(12, 8)]).get("20261220").tone, "neutral");
    assert.equal(build([own, ...samples(12, 9)]).get("20261220").tone, "weaker");
    assert.equal(
        build([own, ...samples(3, 4)]).get("20261220").transient.average,
        null,
        "fewer than four samples must not produce an average"
    );
    assert.equal(build([own, ...samples(4, 4)]).get("20261220").transient.average.sampleCount, 4);
    const missingPoint = build([record("20261220", { 20261211: [10, 12] }), ...samples(12, 4)]).get("20261220");
    assert.equal(missingPoint.transient.growth, null, "a missing exact point must not be interpolated");
    assert.equal(missingPoint.tone, "neutral");
    assert.equal(
        build([record("20261220", { 20261211: [10, 12], 20261217: [7, 9] })]).get("20261220").transient.growth,
        -3,
        "cancellations must keep their sign"
    );
    assert.equal(
        build([{ ...own, roomGroupId: "room-b" }]).get("20261220").transient.growth,
        null,
        "another room group must not be used as a substitute"
    );

    const roomWindows = modelApi.buildBulkRankCalendarRoomWindows({
        asOfDate: "20261217",
        records: [
            record("20261220", { 20261117: [2, 2], 20261210: [9, 9], 20261216: [17, 14], 20261217: [18, 15] }),
            ...Array.from({ length: 12 }, (_, index) => record(shift("20261220", -7 * (index + 1)), {
                [shift("20261216", -7 * (index + 1))]: [5, 5],
                [shift("20261217", -7 * (index + 1))]: [8, 8]
            }))
        ],
        roomGroupId: "room-a",
        stayDates: ["20261216", "20261220"]
    });
    assert.deepEqual([...roomWindows.keys()], ["20261220"]);
    assert.deepEqual(roomWindows.get("20261220").map((window) => [window.days, window.transient.growth]), [
        [1, 1], [7, 9], [30, 16]
    ]);
    assert.deepEqual(roomWindows.get("20261220")[0].transient.average, { sampleCount: 12, value: 3 });
    assert.equal(roomWindows.get("20261220")[0].tone, "weaker");
    assert.equal(roomWindows.get("20261220")[1].transient.average, null);

    const readStock = (count, roomGroupId = "room-a") => modelApi.buildBulkRankCalendarRoomStocks({
        asOfDate: "20261217",
        records: [own, ...Array.from({ length: count }, (_, index) => record(shift("20261220", -7 * (index + 1)), {
            // A later value must not leak into the same lead time.
            [shift("20261217", -7 * (index + 1))]: [index % 2 === 0 ? 12 : 13, 15.5],
            [shift("20261219", -7 * (index + 1))]: [40, 40]
        }))],
        roomGroupId,
        stayDates: ["20261216", "20261220"]
    });
    assert.deepEqual([...readStock(12).keys()], ["20261220"]);
    assert.deepEqual(readStock(12).get("20261220"), {
        all: { average: { sampleCount: 12, value: 15.5 }, rooms: 15, tone: "neutral" },
        transient: { average: { sampleCount: 12, value: 12.5 }, rooms: 18, tone: "stronger" }
    });
    assert.equal(readStock(3).get("20261220").transient.average, null);
    assert.equal(readStock(3).get("20261220").transient.tone, "neutral");
    assert.equal(readStock(12, "room-b").get("20261220").all.rooms, null);

    const latest = build([own], [
        event("20261220", "20261214", "2026-12-14T01:00:00.000Z"),
        event("20261220", "20261211", "2026-12-11T01:00:00.000Z"),
        { ...event("20261220", "20261216", "2026-12-16T01:00:00.000Z"), roomGroupId: "room-b" }
    ]).get("20261220");
    assert.equal(latest.daysAgo, 3, "only the newest event of the selected room group may be used");
    const today = build([own, ...samples(12, 4)], [
        event("20261220", "20261217", "2026-12-17T01:00:00.000Z")
    ]).get("20261220");
    assert.deepEqual(today.transient, { average: null, growth: null });
}

function verifyOverviewModel() {
    assert.deepEqual(acquisitionApi.createNextBookingCurveCurrentRanks({
        suggest_output_current_settings: [{
            rm_room_groups: [
                { latest_current: { price_rank_code: "c", price_rank_name: "12" }, rm_room_group_id: "room-a" },
                { latest_current: null, rm_room_group_id: "room-b" }
            ],
            stay_date: "2026-12-20"
        }]
    }), [{ rankName: "12", roomGroupId: "room-a", stayDate: "20261220" }]);

    const hotel = (week) => ({
        ...record(shift("20261220", -7 * week), {
            [shift("20261117", -7 * week)]: [5, 5],
            [shift("20261210", -7 * week)]: [week === 0 ? 20 : 12, 30],
            [shift("20261217", -7 * week)]: [week === 0 ? 24 : 18, 33]
        }),
        roomGroupId: null,
        scope: "hotel"
    });
    const build = (ranks, records = Array.from({ length: 13 }, (_, week) => hotel(week))) => (
        modelApi.buildBulkRankCalendarOverviewCells({
            asOfDate: "20261217",
            currentRanks: ranks.map(([roomGroupId, rankName]) => ({ rankName, roomGroupId, stayDate: "20261220" })),
            events: [
                event("20261220", "20261206", "2026-12-06T01:00:00.000Z"),
                { ...event("20261220", "20261211", "2026-12-11T01:00:00.000Z"), roomGroupId: "room-b" }
            ],
            records,
            roomGroups: [
                { roomGroupId: "room-a", roomGroupName: "A" },
                { roomGroupId: "room-b", roomGroupName: "B" }
            ],
            stayDates: ["20261216", "20261220"]
        })
    );
    const cells = build([["room-a", "12"], ["room-b", "11"]]);
    assert.deepEqual([...cells.keys()], ["20261220"]);
    const cell = cells.get("20261220");
    assert.equal(cell.leadRankName, "12");
    assert.equal(cell.hasDifferentRank, true);
    assert.equal(cell.shortestDaysAgo, 6, "the most recent adjustment across room groups must win");
    assert.deepEqual(cell.windows.map((window) => window.days), [7, 30]);
    assert.deepEqual(cell.windows[0].transient, { average: { sampleCount: 12, value: 6 }, growth: 4 });
    assert.equal(cell.windows[0].tone, "weaker");
    assert.equal(cell.windows[0].all.growth, 3);
    assert.deepEqual(cell.windows[1].transient, { average: { sampleCount: 12, value: 13 }, growth: 19 });
    assert.equal(cell.windows[1].tone, "stronger");
    assert.deepEqual(cell.stock.transient, { average: { sampleCount: 12, value: 18 }, rooms: 24, tone: "stronger" });
    assert.deepEqual(cell.stock.all, { average: { sampleCount: 12, value: 33 }, rooms: 33, tone: "neutral" });
    assert.equal(build([["room-a", "12"], ["room-b", "12"]]).get("20261220").hasDifferentRank, false);
    assert.equal(
        build([["room-a", "12"]]).get("20261220").hasDifferentRank,
        false,
        "a missing rank must not be reported as a different rank"
    );
    assert.equal(
        build([], [record("20261220", { 20261210: [1, 1], 20261217: [2, 2] })]).get("20261220").windows[0].transient.growth,
        null,
        "room-group records must not stand in for hotel records"
    );
}

function verifyFormatting() {
    const cell = {
        afterRankName: "10",
        all: { average: { sampleCount: 12, value: 3.24 }, growth: 8 },
        beforeRankName: "11",
        daysAgo: 6,
        reflectedDate: "20261211",
        stayDate: "20261220",
        tone: "stronger",
        transient: { average: { sampleCount: 12, value: -0.3 }, growth: 8 }
    };
    const windows = [1, 7, 30].map((days) => ({
        all: { average: null, growth: days },
        days,
        tone: "neutral",
        transient: { average: { sampleCount: 12, value: 1.5 }, growth: days }
    }));
    const stock = {
        all: { average: { sampleCount: 12, value: 55.25 }, rooms: 61, tone: "stronger" },
        transient: { average: null, rooms: 40, tone: "neutral" }
    };
    const badge = viewApi.formatBulkRankCalendarBadge(cell, true, windows, stock);
    assert.match(badge.detail, /今のOH室数（合計）: 61室 \/ 同曜日・同時期の平均 55\.3室（12件）、5\.8室多い/u);
    assert.match(badge.detail, /今のOH室数（個人）: 40室 \/ 同曜日・同時期の平均 −、比較不可/u);
    assert.match(badge.detail, /1日前からの個人の増減: \+1室 \/ 同曜日平均 \+1\.5室（12件）/u);
    assert.match(badge.detail, /30日前からの個人の増減: \+30室/u);
    assert.match(
        viewApi.formatMissingBulkRankCalendarBadge("20261220", "no-event", windows, stock).detail,
        /7日前からの個人の増減: \+7室/u,
        "recent changes must stay available without an adjustment event"
    );
    const readPart = (value, name) => value.parts.find((part) => part.name === name)?.text;
    assert.equal(readPart(badge, "days"), "6日前");
    assert.equal(readPart(badge, "growth"), "+8/0", "rounded zero must not keep a sign");
    assert.match(badge.detail, /前回調整: 6日前（12\/11、ランク 11→10）/u);
    assert.match(badge.detail, /個人の伸び: \+8室 \/ 同曜日平均 -0\.3室（12件）/u);
    assert.match(badge.detail, /団体込みの伸び: \+8室 \/ 同曜日平均 \+3\.2室（12件）/u);
    const verdict = (growth, value) => tooltipApi.formatBulkRankCalendarVerdict({
        average: value === null ? null : { sampleCount: 12, value },
        growth
    });
    assert.equal(verdict(8, 4), "平均より4.0室多い");
    assert.equal(verdict(-2, 1.5), "平均より3.5室少ない");
    assert.equal(verdict(4, 4.5), "平均並み（差は1室未満）");
    assert.equal(verdict(4, null), "平均を出せる件数がありません");
    assert.equal(verdict(null, 4), "伸びのデータが未取得です");
    assert.equal(tooltipApi.formatStayDate("20261220"), "12/20（日）");
    assert.equal(readPart(viewApi.formatBulkRankCalendarBadge({ ...cell, daysAgo: 112 }, true, windows, stock), "days"), "112日");
    assert.equal(readPart(viewApi.formatBulkRankCalendarBadge({ ...cell, daysAgo: 0 }, true, windows, stock), "days"), "今日");
    assert.equal(readPart(viewApi.formatBulkRankCalendarBadge(cell, false, [], null), "growth"), "…");
    assert.doesNotMatch(
        viewApi.formatMissingBulkRankCalendarBadge("20261220", "no-event", null, null).detail,
        /調整なし/u,
        "a missing event must not be claimed as no adjustment"
    );
}

async function verifyRuntime() {
    const bundle = await build({
        bundle: true,
        format: "iife",
        globalName: "BulkRankCalendarFixture",
        platform: "browser",
        stdin: {
            contents: 'export * from "./src/next/bulkRankCalendar/bulkRankCalendarRuntime.ts";',
            loader: "ts",
            resolveDir: repoRoot
        },
        target: "es2022",
        write: false
    });
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        const pageErrors = [];
        const requests = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        page.on("request", (request) => requests.push(request.url()));
        await page.setContent(buildFixtureHtml());
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.evaluate(installFixture);

        const badgeSelector = "[data-ra-next-bulk-rank-calendar-badge]";
        const readDay = (day) => page.evaluate((expected) => {
            const anchor = Array.from(globalThis.document.querySelectorAll("#sales-settings-calendar a"))
                .find((item) => item.querySelector('[data-testid="day"]')?.textContent === String(expected));
            const badge = anchor?.querySelector("[data-ra-next-bulk-rank-calendar-badge]");
            return badge === null || badge === undefined
                ? null
                : { parts: Array.from(badge.children, (part) => part.textContent), tone: badge.querySelector('[data-part="growth"]')?.dataset.tone };
        }, day);
        const waitForBadge = (day, text) => page.waitForFunction(([expected, value]) => (
            Array.from(globalThis.document.querySelectorAll("#sales-settings-calendar a"))
                .find((item) => item.querySelector('[data-testid="day"]')?.textContent === String(expected))
                ?.querySelector('[data-part="growth"]')?.textContent === value
        ), [day, text]);

        await verifyOverview(page);
        assert.equal(await page.evaluate(() => globalThis.fixture.maxBatch <= 32), true);

        await page.evaluate(() => globalThis.fixture.selectRoom("room-a"));
        await waitForBadge(20, "+8/+4");
        assert.deepEqual((await readDay(20)).parts, ["6日前", "+8/+4"]);
        assert.equal((await readDay(20)).tone, "stronger");
        assert.equal((await readDay(21)).parts[1], "−");
        assert.equal(await readDay(16), null, "past stay dates must stay undecorated");
        assert.equal(await page.locator(badgeSelector).count(), 15);
        assert.equal(await page.evaluate(() => globalThis.fixture.maxBatch <= 32), true);
        assert.equal(await page.evaluate(() => {
            const calendar = globalThis.document.querySelector("#sales-settings-calendar");
            return calendar.scrollHeight <= calendar.clientHeight;
        }), true, "a five-week month must fit without extra scrolling");
        assert.equal(await page.evaluate(() => {
            const cell = Array.from(globalThis.document.querySelectorAll("#sales-settings-calendar > div"))
                .find((item) => item.querySelector('[data-testid="day"]')?.textContent === "20");
            const box = cell.getBoundingClientRect();
            return Array.from(cell.querySelectorAll("[data-part]")).every((part) => {
                const rect = part.getBoundingClientRect();
                return rect.left >= box.left && rect.right <= box.right && rect.bottom <= box.bottom;
            });
        }), true, "cell values must stay inside the standard cell");

        const mutations = await page.evaluate(async () => {
            let count = 0;
            const observer = new globalThis.MutationObserver((records) => { count += records.length; });
            observer.observe(globalThis.document.body, { attributes: true, childList: true, subtree: true });
            await new Promise((resolve) => globalThis.setTimeout(resolve, 250));
            observer.disconnect();
            return count;
        });
        assert.equal(mutations, 0, "settled rendering must not loop");

        await page.locator('#sales-settings-calendar a:has([data-testid="line-clamp"])').nth(3).click();
        assert.deepEqual(
            await page.evaluate(() => globalThis.fixture.clickedDays),
            ["20"],
            "the overlay must keep the native date action"
        );

        await verifyPrioritizedAcquisition(page);
        await verifyTooltip(page);

        await page.evaluate(() => globalThis.fixture.store("20261220", 20));
        await waitForBadge(20, "+10/+4");

        await page.locator("#apply").click();
        await waitForBadge(20, "−");
        const staleRoom = await page.evaluate(() => (
            Array.from(globalThis.document.querySelectorAll("[data-ra-next-bulk-rank-calendar-badge]"))
                .map((badge) => [badge.textContent, badge.getAttribute("aria-label")])
                .find(([, label]) => label.includes("7日前からの個人の増減: +9室"))
        ));
        assert.equal(staleRoom[0], "−", "the previous adjustment date must be hidden after applying");
        assert.match(staleRoom[1], /再読み込み/u);
        assert.doesNotMatch(staleRoom[1], /ランク 11→10/u);

        await page.evaluate(() => globalThis.fixture.selectRoom("room-b"));
        await page.waitForFunction(() => globalThis.document.querySelectorAll(
            '[data-part="growth"]'
        ).length === 15 && !globalThis.document.querySelector("#sales-settings-calendar").textContent.includes("…"));
        assert.equal(await page.evaluate(() => Array.from(globalThis.document.querySelectorAll(
            "[data-ra-next-bulk-rank-calendar-badge]"
        )).some((badge) => badge.getAttribute("aria-label").includes("再読み込み"))), false,
        "applying one room group must not hide another one");
        await page.evaluate(() => globalThis.fixture.selectRoom("room-a"));
        await waitForBadge(20, "−");
        await page.evaluate(() => globalThis.fixture.setContext(false));
        await page.evaluate(() => globalThis.fixture.setContext(true));
        await waitForBadge(20, "+10/+4");

        await page.evaluate(() => globalThis.fixture.showMonth(2027, 3));
        await page.waitForFunction(() => globalThis.document.querySelector(
            "[data-ra-next-bulk-rank-calendar-badge]"
        )?.getAttribute("aria-label").includes("期間外"));
        assert.equal(await page.locator(badgeSelector).count(), 31);
        await page.evaluate(() => globalThis.fixture.showMonth(2026, 12));
        await waitForBadge(20, "+10/+4");

        await page.evaluate(() => globalThis.fixture.setRankStatus("error"));
        await page.waitForFunction(() => Array.from(globalThis.document.querySelectorAll(
            "[data-ra-next-bulk-rank-calendar-badge]"
        )).every((badge) => badge.getAttribute("aria-label").includes("取得できませんでした")));
        await page.evaluate(() => globalThis.fixture.setRankStatus("ready"));
        await waitForBadge(20, "+10/+4");

        await page.evaluate(() => globalThis.fixture.selectRoom(""));
        await page.waitForFunction(() => globalThis.document.querySelectorAll('[data-part="growth-long"]').length === 15);
        assert.equal(await page.locator('[data-part="growth"]').count(), 0, "room cells must be replaced");
        await page.evaluate(() => globalThis.fixture.setContext(false));
        await page.waitForFunction((selector) => (
            globalThis.document.querySelectorAll(selector).length === 0
        ), badgeSelector);
        assert.equal(await page.evaluate(() => globalThis.fixture.cellHeight()), 76);
        assert.equal(await page.evaluate(() => (
            Array.from(globalThis.document.querySelectorAll("*")).some((element) => (
                element.getAttributeNames().some((name) => name.startsWith("data-ra-next-bulk-rank-calendar"))
            ))
        )), false, "losing the page context must remove every artifact");
        await page.evaluate(() => globalThis.fixture.setContext(true));

        await page.evaluate(() => globalThis.fixture.selectRoom("room-a"));
        await waitForBadge(20, "+10/+4");
        await page.evaluate(() => globalThis.fixture.closeDialog());
        await page.waitForFunction(() => (
            globalThis.document.querySelector("[data-ra-next-bulk-rank-calendar-style]") === null
        ));
        assert.deepEqual(requests.filter((url) => url.startsWith("http")), [], "the runtime must not send requests");
        assert.deepEqual(pageErrors, []);
        await page.evaluate(() => globalThis.fixture.handle.stop());
    } finally {
        await browser.close();
    }
}

async function verifyOverview(page) {
    const readDay = (day) => page.evaluate((expected) => {
        const anchor = Array.from(globalThis.document.querySelectorAll("#sales-settings-calendar a"))
            .find((item) => item.querySelector('[data-testid="day"]')?.textContent === String(expected));
        const badge = anchor.querySelector("[data-ra-next-bulk-rank-calendar-badge]");
        const visible = (part) => globalThis.getComputedStyle(part).display !== "none";
        return Object.fromEntries(Array.from(badge.children).filter(visible).map((part) => [
            part.dataset.part,
            part.dataset.part === "fill" ? part.style.backgroundColor : `${part.textContent}|${part.dataset.tone ?? ""}`
        ]));
    }, day);
    await page.waitForFunction(() => (
        globalThis.document.querySelectorAll('[data-part="growth-long"]').length === 15
        && !globalThis.document.querySelector("#sales-settings-calendar").textContent.includes("…")
    ));
    assert.deepEqual(await readDay(20), {
        alert: "!|",
        days: "6日前|",
        fill: "rgb(254, 192, 101)",
        "growth-long": "30日+19|stronger",
        "growth-short": "7日+4|weaker",
        rank: "12|"
    });
    const same = await readDay(21);
    assert.equal(same.alert, undefined);
    assert.equal(same.days, undefined);
    assert.equal(same.rank, "11|");
    assert.equal(await page.evaluate(() => {
        const calendar = globalThis.document.querySelector("#sales-settings-calendar");
        return calendar.scrollHeight <= calendar.clientHeight;
    }), true);

    const tooltip = page.locator("[data-ra-next-bulk-rank-calendar-tooltip]");
    await page.locator('#sales-settings-calendar a:has([data-part="alert"])').hover();
    const text = await tooltip.innerText();
    for (const expected of ["12/20（日）", "最短 6日前に調整", "Room A", "Room B", "7日前", "+4", "平均 +6.0", "2.0室少ない", "30日前", "6.0室多い", "今のOH室数", "24", "平均 18.0"]) {
        assert.equal(text.includes(expected), true, `overview tooltip must include ${expected}`);
    }
    if (process.env.BULK_RANK_OVERVIEW_SCREENSHOT !== undefined) {
        await page.screenshot({ path: process.env.BULK_RANK_OVERVIEW_SCREENSHOT });
    }
    await page.mouse.move(1200, 880);

    await page.evaluate(() => globalThis.fixture.showMonth(2027, 1));
    await page.waitForFunction(() => globalThis.document.querySelectorAll('[data-part="growth-long"]').length === 31);
    const readSixWeeks = () => page.evaluate(() => {
        const calendar = globalThis.document.querySelector("#sales-settings-calendar");
        const box = calendar.getBoundingClientRect();
        const last = Array.from(calendar.querySelectorAll("a")).at(-1).getBoundingClientRect();
        return {
            coversBelow: [20, 170, 320].some((x) => calendar.contains(
                globalThis.document.elementFromPoint(box.left + x, box.bottom + 20)
            )),
            lastWeekVisible: last.bottom <= box.bottom + 1,
            columns: globalThis.getComputedStyle(calendar).gridTemplateColumns.split(" ").length,
            narrowed: calendar.clientWidth < calendar.offsetWidth,
            scrollbar: globalThis.getComputedStyle(calendar).scrollbarWidth,
            scrolls: calendar.scrollHeight > calendar.clientHeight
        };
    });
    assert.deepEqual(
        await readSixWeeks(),
        { columns: 7, coversBelow: false, lastWeekVisible: false, narrowed: true, scrollbar: "thin", scrolls: true },
        "a six-week month must scroll in seven weekday columns without covering the dialog actions below"
    );
    await page.evaluate(() => { globalThis.document.querySelector("#sales-settings-calendar").scrollTop = 999; });
    assert.deepEqual(await readSixWeeks(), {
        columns: 7,
        coversBelow: false,
        lastWeekVisible: true,
        narrowed: true,
        scrollbar: "thin",
        scrolls: true
    });
    await page.evaluate(() => globalThis.fixture.showMonth(2026, 12));
    await page.waitForFunction(() => globalThis.document.querySelectorAll('[data-part="growth-long"]').length === 15);

    await page.evaluate(() => globalThis.fixture.showNativeRank(20, "3"));
    const native = await readDay(20);
    assert.equal(native.fill, undefined, "a standard pending rank must take precedence");
    assert.equal(native.rank, undefined);
    await page.evaluate(() => globalThis.fixture.showMonth(2026, 12));

    await page.waitForFunction(() => globalThis.document.querySelectorAll('[data-part="alert"]').length === 1);
    const settle = () => page.evaluate(() => new Promise((resolve) => globalThis.setTimeout(resolve, 40)));
    await page.locator("#apply").click();
    await settle();
    assert.equal((await readDay(20)).rank, "12|", "applying without a selected date must keep every value");
    await page.locator('#sales-settings-calendar a:has([data-part="alert"])').click();
    await settle();
    assert.equal((await readDay(20)).rank, "12|", "a selected date must keep its values until it is applied");
    await page.locator("#apply").click();
    await page.waitForFunction(() => globalThis.document.querySelectorAll('[data-part="alert"]').length === 0);
    assert.deepEqual(
        Object.keys(await readDay(20)),
        ["growth-short", "growth-long"],
        "possibly stale ranks must be hidden after applying"
    );
    assert.equal((await readDay(21)).rank, "11|", "dates that were not applied must keep their rank");
    assert.equal(await page.evaluate(() => globalThis.fixture.applyCount), 2, "the standard apply action must not be blocked");
    await page.evaluate(() => { globalThis.fixture.clickedDays = []; });
    await page.evaluate(() => globalThis.fixture.setContext(false));
    await page.evaluate(() => globalThis.fixture.setContext(true));
    await page.waitForFunction(() => globalThis.document.querySelectorAll('[data-part="rank"]').length > 0);
}

async function verifyPrioritizedAcquisition(page) {
    const readGrowth = () => page.evaluate(() => (
        Array.from(globalThis.document.querySelectorAll("#sales-settings-calendar a"))
            .find((item) => item.querySelector('[data-testid="day"]')?.textContent === "20")
            ?.querySelector('[data-part="growth"]')?.textContent
    ));
    const requests = await page.evaluate(() => globalThis.fixture.prioritized.map((entry) => ({ ...entry })));
    assert.deepEqual(
        requests.map((entry) => entry.scopeKey),
        ["hotel", "hotel", "hotel", "hotel", "room:room-a"],
        "each room, month or page-context selection must be prioritized exactly once"
    );
    assert.equal(requests.at(-1).stayDates[0], "20261217", "past stay dates must not be requested");
    assert.equal(requests.at(-1).stayDates.length, 15);

    await page.evaluate(() => {
        globalThis.fixture.pendingStayDates = ["20261220"];
        globalThis.fixture.showMonth(2027, 1);
    });
    await page.waitForFunction(() => globalThis.fixture.prioritized.length === 6);
    await page.evaluate(() => globalThis.fixture.showMonth(2026, 12));
    await page.waitForFunction(() => globalThis.fixture.prioritized.length === 7);
    await page.waitForFunction(() => globalThis.document.querySelectorAll(
        '[data-part="growth"]'
    ).length === 15 && Array.from(globalThis.document.querySelectorAll('[data-part="growth"]')).some(
        (part) => part.textContent === "…"
    ));
    assert.equal(await readGrowth(), "…", "a source being fetched must not be shown as missing");
    await page.evaluate(() => globalThis.fixture.finishPrioritized());
    await page.waitForFunction(() => !globalThis.document.querySelector(
        "#sales-settings-calendar"
    ).textContent.includes("…"));
    assert.equal(await readGrowth(), "+8/+4");
    await page.evaluate(() => { globalThis.fixture.pendingStayDates = []; });
}

async function verifyTooltip(page) {
    const tooltip = page.locator("[data-ra-next-bulk-rank-calendar-tooltip]");
    const cell = page.locator('#sales-settings-calendar a:has([data-testid="line-clamp"])').nth(3);
    const readGeometry = () => page.evaluate(() => {
        const rect = (selector) => {
            const { bottom, left, right, top } = globalThis.document.querySelector(selector).getBoundingClientRect();
            return { bottom, left, right, top };
        };
        return {
            calendar: rect("#sales-settings-calendar"),
            tooltip: rect("[data-ra-next-bulk-rank-calendar-tooltip]"),
            viewport: [globalThis.innerWidth, globalThis.innerHeight]
        };
    });
    const assertInsideViewport = ({ tooltip: box, viewport }) => {
        assert.equal(box.left >= 0 && box.top >= 0 && box.right <= viewport[0] && box.bottom <= viewport[1], true);
    };

    assert.equal(await page.locator("[data-ra-next-bulk-rank-calendar-badge][title]").count(), 0);
    await page.mouse.move(1200, 880);
    assert.equal(await tooltip.isVisible(), false);
    await cell.hover();
    assert.equal(await tooltip.isVisible(), true, "the tooltip must open without a native title delay");
    const text = await tooltip.innerText();
    for (const expected of ["12/20（日）", "6日前に調整", "12/11", "+8", "+4.0", "平均より4.0室多い", "1日前", "+2", "7日前", "+7", "30日前", "+12", "今のOH室数", "合計", "個人", "18", "平均 14.0", "4.0室多い"]) {
        assert.equal(text.includes(expected), true, `tooltip must include ${expected}`);
    }
    const wide = await readGeometry();
    assertInsideViewport(wide);
    assert.equal(
        wide.tooltip.left >= wide.calendar.right || wide.tooltip.right <= wide.calendar.left,
        true,
        "the tooltip must not cover neighbouring dates when side space exists"
    );
    const readCount = await page.evaluate(() => globalThis.fixture.snapshotCount);
    await page.evaluate(() => globalThis.fixture.setRankStatus("ready"));
    await page.evaluate(() => new Promise((resolve) => globalThis.setTimeout(resolve, 30)));
    assert.equal(
        await page.evaluate(() => globalThis.fixture.snapshotCount) - readCount,
        1,
        "a calendar-only summary update must not recalculate the open dialog"
    );
    if (process.env.BULK_RANK_CALENDAR_SCREENSHOT !== undefined) {
        await page.screenshot({ path: process.env.BULK_RANK_CALENDAR_SCREENSHOT });
    }
    await page.evaluate(() => globalThis.fixture.store("20261220", 7));
    await page.waitForFunction(() => globalThis.document.querySelector(
        "[data-ra-next-bulk-rank-calendar-tooltip]"
    ).textContent.includes("平均より7.0室少ない"));
    await page.evaluate(() => globalThis.fixture.store("20261220", 18));
    await page.waitForFunction(() => globalThis.document.querySelector(
        "[data-ra-next-bulk-rank-calendar-tooltip]"
    ).textContent.includes("平均より4.0室多い"));
    await page.keyboard.press("Escape");
    assert.equal(await tooltip.isVisible(), false);
    await page.locator('#sales-settings-calendar a:has([data-testid="line-clamp"])').nth(4).hover();
    const missingText = await tooltip.innerText();
    assert.match(missingText, /調整履歴がありません/u);
    assert.match(missingText, /1日前/u, "recent changes must also appear on dates without an adjustment");

    await page.locator("[data-ra-next-bulk-rank-calendar-legend]").hover();
    assert.match(await tooltip.innerText(), /白枠の見方/u);
    await page.mouse.move(1200, 880);
    assert.equal(await tooltip.isVisible(), false);

    await page.setViewportSize({ width: 390, height: 844 });
    await cell.hover();
    assertInsideViewport(await readGeometry());
    await page.mouse.move(380, 840);
    await page.setViewportSize({ width: 1280, height: 900 });
}

function buildFixtureHtml() {
    return `<!doctype html><html><head><style>
#sales-settings-calendar { display: grid; grid-template-columns: repeat(auto-fit, minmax(49px, 1fr)); grid-template-rows: 32px; grid-auto-rows: 76px; box-sizing: border-box; min-height: 437px; height: 437px; padding-bottom: 16px; width: 344px; }
body:has(input[name="room"]:not([value=""]):checked) #sales-settings-calendar { overflow: auto; }
#sales-settings-calendar > div { height: 76px; }
#sales-settings-calendar > div:nth-child(-n+7) { height: 32px; }
#sales-settings-calendar a { box-sizing: border-box; display: flex; flex-direction: column; height: 75px; padding: 2px 5px; position: relative; text-align: right; }
#sales-settings-calendar a > span { font-size: 10px; line-height: 14px; }
#sales-settings-calendar a > [data-testid="day"], #sales-settings-calendar a > [data-testid="total-sales-num-room"] { font-size: 14px; line-height: 20px; }
</style></head><body><div id="dialog">
<div data-testid="rm-room-group-radios-pane"><input type="radio" name="room" value="" checked><input type="radio" name="room" value="room-a"><input type="radio" name="room" value="room-b"></div>
<div data-testid="price-ranks-bulk-update-modal-year-month-select-wrapper"><div data-testid="form-dropdown-button"><span></span></div></div>
<div data-testid="sales-settings-calendar-pane"><p>カレンダーの見方</p><div id="sales-settings-calendar"></div></div>
<menu id="rank-colors-menu-pane"><button style="background:rgb(255, 233, 236)">11</button><button style="background:rgb(254, 192, 101)">12</button></menu>
<button id="apply">一括反映する</button>
</div></body></html>`;
}

function installFixture() {
    const day = 86_400_000;
    const toTime = (value) => Date.UTC(Number(value.slice(0, 4)), Number(value.slice(4, 6)) - 1, Number(value.slice(6)));
    const toKey = (time) => new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
    const shiftKey = (value, days) => toKey(toTime(value) + days * day);
    const asOfDate = "20261217";
    const summaryListeners = new Set();
    const storedListeners = new Set();
    let currentRooms = 18;
    let hasContext = true;
    let rankStatus = "ready";
    const point = (date, rooms) => ({
        all: { this_year_room_sum: rooms },
        date,
        transient: { this_year_room_sum: rooms }
    });
    const fixture = {
        applyCount: 0,
        clickedDays: [],
        finishPrioritized: () => undefined,
        maxBatch: 0,
        snapshotCount: 0,
        pendingStayDates: [],
        prioritized: [],
        readCount: 0,
        cellHeight: () => globalThis.document.querySelector(
            '#sales-settings-calendar > div:has([data-testid="day"])'
        ).getBoundingClientRect().height,
        closeDialog: () => globalThis.document.querySelector("#dialog").remove(),
        selectRoom(value) {
            const input = globalThis.document.querySelector(`input[value="${value}"]`);
            input.checked = true;
            fixture.showMonth(...fixture.month);
            input.dispatchEvent(new globalThis.Event("change", { bubbles: true }));
        },
        setContext(value) {
            hasContext = value;
            summaryListeners.forEach((listener) => listener());
        },
        showNativeRank(day, rank) {
            const anchor = Array.from(globalThis.document.querySelectorAll("#sales-settings-calendar a"))
                .find((item) => item.querySelector('[data-testid="day"]').textContent === String(day));
            const node = globalThis.document.createElement("span");
            node.innerHTML = `<span data-testid="line-clamp">${rank}</span>`;
            anchor.append(node);
        },
        setRankStatus(value) {
            rankStatus = value;
            summaryListeners.forEach((listener) => listener());
        },
        showMonth(year, month) {
            fixture.month = [year, month];
            globalThis.document.querySelector('[data-testid="form-dropdown-button"] span').textContent = `${year}年 ${month}月`;
            const calendar = globalThis.document.querySelector("#sales-settings-calendar");
            calendar.replaceChildren(...["日", "月", "火", "水", "木", "金", "土"].map((label) => {
                const cell = globalThis.document.createElement("div");
                cell.textContent = label;
                return cell;
            }));
            const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
            for (let index = 0; index < first; index += 1) {
                calendar.append(globalThis.document.createElement("div"));
            }
            const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
            for (let value = 1; value <= count; value += 1) {
                const stayDate = `${year}${String(month).padStart(2, "0")}${String(value).padStart(2, "0")}`;
                const cell = globalThis.document.createElement("div");
                cell.innerHTML = `<a role="button"><span data-testid="day">${value}</span><span data-testid="total-sales-num-room">100</span>${
                    stayDate >= asOfDate && selectedRoom() !== "" ? '<span>18/61</span><span><span data-testid="line-clamp">10</span></span>' : ""
                }</a>`;
                cell.firstElementChild.addEventListener("click", () => fixture.clickedDays.push(String(value)));
                calendar.append(cell);
            }
        },
        store(stayDate, rooms) {
            currentRooms = rooms;
            storedListeners.forEach((listener) => listener({ scopeKey: "room:room-a", stayDate }));
        }
    };
    globalThis.fixture = fixture;
    const selectedRoom = () => globalThis.document.querySelector('input[name="room"]:checked').value;
    globalThis.document.querySelector("#apply").addEventListener("click", () => { fixture.applyCount += 1; });
    fixture.showMonth(2026, 12);
    const visibleStayDates = Array.from({ length: 90 }, (_, index) => shiftKey("20261201", index));
    fixture.handle = globalThis.BulkRankCalendarFixture.startBulkRankCalendarRuntime(
        globalThis.document,
        globalThis.window,
        {
            acquisition: {
                async prioritizeVisibleCurrent(request) {
                    if (!hasContext) {
                        return null;
                    }
                    fixture.prioritized.push(request);
                    const pendingStayDates = fixture.pendingStayDates.filter(
                        (stayDate) => request.stayDates.includes(stayDate)
                    );
                    return {
                        completion: pendingStayDates.length === 0
                            ? Promise.resolve()
                            : new Promise((resolve) => { fixture.finishPrioritized = resolve; }),
                        pendingStayDates
                    };
                },
                async readLatest(sourceKeys) {
                    fixture.readCount += 1;
                    fixture.maxBatch = Math.max(fixture.maxBatch, sourceKeys.length);
                    return sourceKeys.flatMap((sourceKey) => {
                        const stayDate = /stayDate:(\d{8})/u.exec(sourceKey)[1];
                        const offset = (toTime(stayDate) - toTime("20261220")) / day;
                        if (offset % 7 !== 0 || offset > 0) {
                            return [];
                        }
                        if (sourceKey.includes("scope:hotel")) {
                            return [{
                                response: {
                                    booking_curve: [
                                        point(shiftKey("20261117", offset), 5),
                                        point(shiftKey("20261210", offset), offset === 0 ? 20 : 12),
                                        point(shiftKey(asOfDate, offset), offset === 0 ? 24 : 18)
                                    ],
                                    stay_date: stayDate
                                },
                                roomGroupId: null,
                                scope: "hotel",
                                sourceKey,
                                stayDate
                            }];
                        }
                        return [{
                            response: {
                                booking_curve: [
                                    point(shiftKey("20261117", offset), offset === 0 ? 6 : 8),
                                    point(shiftKey("20261210", offset), offset === 0 ? 11 : 9),
                                    point(shiftKey("20261211", offset), 10),
                                    point(shiftKey("20261216", offset), offset === 0 ? 16 : 13),
                                    point(shiftKey(asOfDate, offset), offset === 0 ? currentRooms : 14)
                                ],
                                stay_date: stayDate
                            },
                            roomGroupId: "room-a",
                            scope: "roomGroup",
                            sourceKey,
                            stayDate
                        }];
                    });
                },
                subscribeStored(listener) {
                    storedListeners.add(listener);
                    return () => storedListeners.delete(listener);
                }
            },
            calendarSummary: {
                getSnapshot: () => ({
                    snapshotCount: (fixture.snapshotCount += 1),
                    adjustmentEvents: rankStatus !== "ready" ? [] : [{
                        afterRankName: "10",
                        beforeRankName: "11",
                        reflectedAt: "2026-12-11T01:00:00.000Z",
                        reflectedDate: "20261211",
                        roomGroupId: "room-a",
                        stayDate: "20261220"
                    }],
                    contextKey: hasContext ? "fixture" : null,
                    rankStatus,
                    reviewContext: !hasContext ? null : {
                        asOfDate,
                        currentRanks: [
                            { rankName: "12", roomGroupId: "room-a", stayDate: "20261220" },
                            { rankName: "11", roomGroupId: "room-b", stayDate: "20261220" },
                            { rankName: "11", roomGroupId: "room-a", stayDate: "20261221" },
                            { rankName: "11", roomGroupId: "room-b", stayDate: "20261221" }
                        ],
                        facilityId: "facility:fixture",
                        rooms: [
                            { order: 0, roomGroupId: "room-a", roomGroupName: "Room A" },
                            { order: 1, roomGroupId: "room-b", roomGroupName: "Room B" }
                        ],
                        visibleStayDates
                    }
                }),
                subscribe(listener) {
                    summaryListeners.add(listener);
                    return () => summaryListeners.delete(listener);
                }
            }
        }
    );
}

function event(stayDate, reflectedDate, reflectedAt) {
    return {
        afterRankName: "10",
        beforeRankName: "11",
        reflectedAt,
        reflectedDate,
        roomGroupId: "room-a",
        stayDate
    };
}

function record(stayDate, values) {
    return {
        response: {
            booking_curve: Object.entries(values).map(([date, [transient, all]]) => ({
                all: { this_year_room_sum: all },
                date,
                transient: { this_year_room_sum: transient }
            })),
            stay_date: stayDate
        },
        roomGroupId: "room-a",
        scope: "roomGroup",
        stayDate
    };
}

function shift(value, days) {
    const time = Date.UTC(Number(value.slice(0, 4)), Number(value.slice(4, 6)) - 1, Number(value.slice(6)));
    return new Date(time + days * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true,
        // Real scrollbars narrow the calendar, which must not reflow its weekday columns.
        ignoreDefaultArgs: ["--hide-scrollbars"]
    });
}
