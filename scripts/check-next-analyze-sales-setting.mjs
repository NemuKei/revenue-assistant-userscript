import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const model = await importBundledTypeScript(
    "../src/next/analyze/salesSettingClassicModel.ts",
    import.meta.url
);
const view = await importBundledTypeScript(
    "../src/next/analyze/salesSettingClassicView.ts",
    import.meta.url
);
const [
    entrySource,
    runtimeSource,
    fixture,
    fixtureEntry,
    referenceModelSource,
    curveCoreSource
] = await Promise.all([
    readFile(new URL("../src/next/entry.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/salesSettingClassicRuntime.ts", import.meta.url), "utf8"),
    readFile(new URL("../dev/fixtures/next-analyze-sales-setting/index.html", import.meta.url), "utf8"),
    readFile(new URL("../src/next/dev/analyzeSalesSettingClassicFixtureEntry.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/bookingCurveReferenceModel.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/curveCore.ts", import.meta.url), "utf8")
]);

const hotelScope = { key: "hotel", kind: "hotel", label: "ホテル全体", roomGroupId: null };
const singleScope = { key: "room:single", kind: "roomGroup", label: "シングル", roomGroupId: "single" };
const twinScope = { key: "room:twin", kind: "roomGroup", label: "ツイン", roomGroupId: "twin" };
const scopes = [hotelScope, singleScope, twinScope];
const hotelSummary = summary([18, 17, 14, 9], [15, 14, 12, 8], [3, 3, 2, 1]);
const singleSummary = summary([8, 7, 5, 3], [7, 6, 4, 3], [1, 1, 1, 0]);
const twinSummary = summary([10, 9, 8, 5], [8, 7, 6, 4], [2, 2, 2, 1]);
const rankSnapshot = {
    stayDate: "20260812",
    invalidEventCount: 0,
    assessmentEvents: [
        rankEvent("single", "2026-07-10", "13", "12", "single-old-event"),
        rankEvent("single", "2026-07-20", "12", "11", "single-event"),
        rankEvent("twin", "2026-07-29", "10", "9", "twin-event")
    ],
    events: [
        rankEvent("single", "2026-07-10", "13", "12", "single-old-event"),
        rankEvent("single", "2026-07-20", "12", "11", "single-event"),
        rankEvent("twin", "2026-07-29", "10", "9", "twin-event")
    ]
};
const built = model.buildSalesSettingClassicViewModel({
    curves: [
        curve(hotelScope, 42, hotelSummary, null),
        curve(
            singleScope,
            18,
            singleSummary,
            { signature: "single-event", value: 4 },
            adjustmentReviewEvent("single", "2026-07-20", "12", "11", "aligned")
        ),
        curve(twinScope, 24, twinSummary, { signature: "twin-event", value: 6 })
    ],
    rankState: { error: null, loading: false, snapshot: rankSnapshot },
    scopes,
    todayDate: "20260808"
});

assert.equal(built.overall.capacityRooms, 42);
assert.deepEqual(built.overall.summary.all, {
    currentValue: 18,
    previousDayValue: 16,
    previousMonthValue: 8,
    previousWeekValue: 13
});
assert.deepEqual(built.overall.summary.transient, hotelSummary.transient);
assert.deepEqual(built.overall.summary.group, hotelSummary.group);
assert.deepEqual(built.cards.map((card) => card.scope.key), ["room:single", "room:twin"]);
assert.equal(built.cards[0].rankSummary.daysAgo, 19);
assert.equal(built.cards[0].rankSummary.beforeRankName, "12");
assert.equal(built.cards[0].rankSummary.afterRankName, "11");
assert.equal(built.cards[0].rankSummary.direction, "raise", "a smaller numeric rank name is the higher rank");
assert.equal(built.cards[0].rankSummary.settledDate, "2026-07-27");
assert.deepEqual(built.cards[0].rankSummary.observation, { afterPace: 1, beforePace: 2, delta: -1, state: "ready" });
assert.equal(built.cards[0].rankSummary.intentAssessment.state, "aligned");
assert.equal(built.cards[0].rankSummary.intentAssessment.nextAction, "monitor");
assert.equal(built.cards[1].rankSummary.observation, null);
assert.equal(built.cards[1].rankSummary.intentAssessment.state, "unavailable");

const transientRows = model.buildSalesSettingRoomRows(built, "transient");
assert.deepEqual(
    transientRows.map((row) => [row.scopeKey, row.label]),
    [["hotel", "ホテル全体"], ["room:single", "シングル"], ["room:twin", "ツイン"]],
    "the list must lead with the hotel and then follow the standard card order"
);
assert.deepEqual(
    transientRows.map(({ capacityRooms, changes, segmentRooms, totalRooms }) => ({ capacityRooms, changes, segmentRooms, totalRooms })),
    [
        { capacityRooms: 42, changes: [1, 3, 7], segmentRooms: 15, totalRooms: 18 },
        { capacityRooms: 18, changes: [1, 3, 4], segmentRooms: 7, totalRooms: 8 },
        { capacityRooms: 24, changes: [1, 2, 4], segmentRooms: 8, totalRooms: 10 }
    ],
    "the total must include groups while the count and changes follow the selected segment"
);
assert.equal(transientRows[0].rank, null, "the hotel has no rank of its own");
assert.deepEqual(model.buildSalesSettingRoomRows(built, "group").map((row) => row.segmentRooms), [3, 1, 2]);
assert.deepEqual(model.buildSalesSettingRoomRows(built, "all").map((row) => row.changes), [[2, 5, 10], [1, 3, 5], [1, 2, 5]]);

const incomplete = model.buildSalesSettingClassicViewModel({
    curves: [
        curve(hotelScope, 42, hotelSummary, null),
        curve(singleScope, 18, singleSummary, null)
    ],
    rankState: { error: null, loading: false, snapshot: null },
    scopes,
    todayDate: "20260808"
});
assert.equal(incomplete.overall.capacityRooms, null, "missing room scope must not be treated as zero");
assert.equal(incomplete.overall.summary.all.currentValue, null, "a partial total must stay unknown");
const incompleteTwin = model.buildSalesSettingRoomRows(incomplete, "transient").at(-1);
assert.deepEqual(
    [incompleteTwin.totalRooms, incompleteTwin.segmentRooms, ...incompleteTwin.changes],
    [null, null, null, null, null],
    "a room without a source must stay unknown instead of becoming zero"
);

// The gap is read where the drawn reference line crosses today, not at the nearest labelled day.
const gapCurve = (stayDate, points) => ({
    ...curve(singleScope, 18, singleSummary, null),
    panels: [{
        recent: { points: points.map(([tick, value]) => ({ interpolated: false, tick, value })) },
        seasonal: { points: [] },
        segment: "transient"
    }],
    stayDate
});
const readGap = (stayDate, points) => model.resolveSalesSettingReferenceGap(gapCurve(stayDate, points), "transient", "recent");
assert.equal(readGap("20260829", [[24, 5], [21, 6], [20, 9]]), 1, "a labelled lead time uses its own value");
assert.equal(readGap("20260830", [[24, 3], [21, 6]]), 2, "22 days ahead lies two thirds of the way from 24 to 21");
assert.equal(readGap("20260830", [[24, null], [21, 6]]), null, "a missing end must not be guessed");
assert.equal(readGap("20260801", [[0, 1], ["ACT", 5]]), 2, "a past stay date compares the final rooms");
assert.equal(model.resolveSalesSettingReferenceGap(gapCurve("20260829", []), "transient", "seasonal"), null);

const pace = (observation, state = "unavailable", direction = "raise") => view.describePace({
    direction,
    intentAssessment: { followUpDirection: null, nextAction: "monitor", state },
    observation,
    settledDate: "2026-08-10"
});
const ready = (beforePace, afterPace) => ({ afterPace, beforePace, delta: afterPace - beforePace, state: "ready" });
assert.deepEqual(pace(ready(6, 3), "aligned"), { text: "+6 → +3" }, "an expected result is only stated");
assert.deepEqual(pace(ready(2, 2), "unchanged"), { text: "+2 → +2" });
assert.equal(pace(ready(3, 5), "opposed").notable, true);
assert.match(pace(ready(3, 5), "opposed").tip, /上げた後のほうが、個人予約が多く/u);
assert.match(pace(ready(1, -1), "opposed", "lower").tip, /下げた後のほうが/u);
assert.equal(pace(ready(1, -1), "opposed", "lower").text, "+1 → -1", "cancellations keep their sign");
for (const [observation, expected] of [
    [null, /取得できていません/u],
    [{ reason: "future-window", state: "pending" }, /8\/10に出ます/u],
    [{ reason: "later-adjustment", state: "censored" }, /次の調整があります/u],
    [{ reason: "exact-point-missing", state: "missing" }, /室数が足りません/u],
    [{ reason: "same-day-multiple", state: "excluded" }, /同じ日に2回以上/u],
    [{ reason: "crosses-stay", state: "excluded" }, /宿泊日まで7日ありません/u]
]) {
    const cell = pace(observation);
    assert.equal(cell.text, "−", "an unavailable comparison must not look like a number");
    assert.equal(cell.notable, undefined);
    assert.match(cell.tip, expected);
}

for (const [containerWidth, expected, reason] of [
    [1800, { compact: false, curveWidth: 1076, listWidth: 700 }, "a very wide page must not stretch the list"],
    [1425, { compact: false, curveWidth: 760, listWidth: 641 }, "a wide page gives room names more space"],
    [1001, { compact: true, curveWidth: 359, listWidth: 618 }, "a 1440px screen leaves about 1000px and must keep both parts side by side"],
    [982, { compact: true, curveWidth: 340, listWidth: 618 }, "the narrowest page with both parts side by side"],
    [981, { compact: false, curveWidth: 981, listWidth: null }, "a narrower page must stack them"],
    [330, { compact: true, curveWidth: 330, listWidth: null }, "a phone uses the short axis"]
]) {
    assert.deepEqual(view.resolveSalesSettingLayout(containerWidth), expected, reason);
}

for (const selector of [
    "suggestions-heading",
    "suggestions-room-type-name",
    "suggestions-detail-wrapper"
]) {
    assert.match(runtimeSource, new RegExp(selector, "u"));
    assert.match(fixture, new RegExp(selector, "u"));
}
assert.match(entrySource, /startSalesSettingClassicRuntime\(document, window, \{/u);
assert.match(entrySource, /startSalesSettingClassicRuntime[\s\S]*acquisition: bookingCurveAcquisition/u);
assert.match(
    runtimeSource,
    /const roomScopes = activeScopes\.filter[\s\S]*await Promise\.all\(roomScopes\.map\(async \(scope\) => \{[\s\S]*dataSource\.load/u,
    "room current loads must enter the shared queue concurrently after the hotel is ready"
);
assert.doesNotMatch(runtimeSource, /for \(const scope of activeScopes\)[\s\S]*await dataSource\.load/u);
assert.match(
    runtimeSource,
    /dataSource\.load\(stayDate, asOfDate, "hotel", \{\s*currentPriority: "critical-current",\s*referencePriority: null/u,
    "hotel current must load without starting reference work ahead of room current"
);
assert.match(
    runtimeSource,
    /dataSource\.prioritize\?\.\(stayDate, asOfDate, "hotel", \{\s*currentPriority: "critical-current",\s*referencePriority: "visible-reference"\s*\}\);\s*scopeBatchLoading = false/u,
    "hotel reference must be admitted only after the room-current batch"
);
assert.match(
    runtimeSource,
    /dataSource\.load\(stayDate, asOfDate, scope\.key, \{\s*currentPriority: "visible-current",\s*readProfile: scope\.key === selectedScopeKey \? "full" : "current-only",\s*referencePriority: scope\.key === selectedScopeKey \? "selected-reference" : null/u,
    "remaining room current must read only its target source and must not enqueue unselected room reference work"
);
assert.match(
    runtimeSource,
    /beginAnalyzePerformance\("room-open", scopeKey\);[\s\S]*hydrateSelectedScope\(activeStayDate, activeAsOfDate, scopeKey\)/u,
    "selecting a room must hydrate its full local reference set and selected queue only"
);
assert.match(runtimeSource, /dataSource\.cancel\(\);\s*dirtyScopeKeys\.clear\(\);\s*dataRefreshPending = false;\s*scopeBatchLoading = true;/u);
assert.match(runtimeSource, /addEventListener\("load", scheduleReconcile/u);
assert.match(runtimeSource, /addEventListener\("pageshow", scheduleReconcile/u);
assert.doesNotMatch(runtimeSource, /seasonal:\s*false/u);
const roomScopeBatch = runtimeSource.match(
    /const roomScopes = activeScopes\.filter[\s\S]*await Promise\.all\(roomScopes\.map\(async \(scope\) => \{([\s\S]*?)\n {8}\}\)\);\n {8}if \(!isCurrentLoad/u
);
assert.notEqual(roomScopeBatch, null, "room scopes must load concurrently after the hotel result");
assert.match(
    roomScopeBatch?.[1] ?? "",
    /storeScopeData\(result\);\s*updateAnalyzePerformanceCohort\(result\);\s*return;/u,
    "ready rooms must update the batch without rebuilding every graph per scope"
);
assert.doesNotMatch(
    roomScopeBatch?.[1] ?? "",
    /rebuildCurves\(\)|renderCurrentState\(\)/u,
    "the initial parallel room batch must render once after all cache reads settle"
);
assert.match(
    runtimeSource,
    /scopeBatchLoading = false;\s*initialScopeBatchLoading = false;\s*rebuildCurves\(new Set\(roomScopes\.map\(\(scope\) => scope\.key\)\)\);\s*renderCurrentState\(\);/u,
    "a completed initial room batch must rebuild only room summaries and preserve the already-built hotel curve"
);
assert.doesNotMatch(
    runtimeSource.match(/function startRankLoad[\s\S]*?function rebuildAllRoomCurves/u)?.[0] ?? "rebuildCurves();",
    /rebuildCurves\(\);/u,
    "rank loading must not rebuild the hotel curve"
);
assert.match(
    referenceModelSource,
    /segments: \["all", secondarySegment\]/u,
    "Analyze must materialize only the two segments displayed by the curve"
);
assert.match(
    curveCoreSource,
    /const requestedLeadTimes = new Set\(options\.ticks\.filter[\s\S]*const observationsByLt = new Map<number, CurveObservation\[\]>\(\);[\s\S]*!requestedLeadTimes\.has\(observation\.lt\)[\s\S]*buildRecentWeightedSamplesForLt\(observationsByLt\.get\(tick\) \?\? \[\], asOfDate, tick\)/u,
    "recent reference ticks must reuse one lead-time index instead of rescanning every observation per tick"
);
assert.match(runtimeSource, /hotelResult\.status === "error"\) \{\s*scopeBatchLoading = false;/u);
assert.match(runtimeSource, /referencePriority: null,\s*waitForCurrent: false/u);
assert.match(
    runtimeSource,
    /function hydrateSelectedScope[\s\S]*readProfile: "full",\s*referencePriority: "selected-reference",\s*waitForCurrent: false[\s\S]*rebuildCurves\(new Set\(\[scopeKey\]\)\);\s*renderCurrentState\(\)/u,
    "a selected room must upgrade from current-only to full without a global rebuild"
);
assert.match(runtimeSource, /if \(scopeBatchLoading\) \{\s*dataRefreshPending = true;\s*return;/u);
assert.match(runtimeSource, /subscribe\?\.\(\(scopeKey\) => \{\s*scheduleDataRefresh\(scopeKey \?\? null\);/u);
assert.match(
    runtimeSource,
    /scheduledDataRefreshTimer !== null\s*&& shouldTrailPendingReferenceRefresh\(\)[\s\S]*clearTimeout\(scheduledDataRefreshTimer\)[\s\S]*function shouldTrailPendingReferenceRefresh[\s\S]*data\?\.readProfile === "full"[\s\S]*current\.dueTaskCount === 0[\s\S]*reference\.dueTaskCount \?\? 0\) > 0/u,
    "settled-current full reference batches must reset the shared timer until store notifications become quiet"
);
assert.match(runtimeSource, /function startScopeRefresh\([\s\S]*void refreshScopes/u);
assert.match(runtimeSource, /const requested = new Set\(scopeKeys\);\s*const scopes = activeScopes\.filter\(\(scope\) => requested\.has\(scope\.key\)\)/u);
assert.doesNotMatch(
    runtimeSource.match(/function startScopeRefresh[\s\S]*?async function refreshScopes/u)?.[0] ?? "",
    /dataSource\.cancel\(\)/u,
    "a stored-source refresh must not abort in-flight Analyze acquisition"
);
assert.match(runtimeSource, /\}, 250\);/u);
assert.match(runtimeSource, /!isCurrentRevalidating\(hotelData\)/u);
assert.match(runtimeSource, /!isCurrentRevalidating\(activeData\.get\(card\.scope\.key\)\)/u);
assert.match(runtimeSource, /function cancelScopeBatchForInactiveSurface\(\): void/u);
assert.match(
    runtimeSource,
    /const clearInitialBatch = initialScopeBatchLoading;[\s\S]*loadGeneration \+= 1;\s*dataSource\.cancel\(\);\s*scopeBatchLoading = false;\s*initialScopeBatchLoading = false;[\s\S]*if \(clearInitialBatch\) \{[\s\S]*state = "idle";[\s\S]*activeData = new Map\(\);[\s\S]*activeCurves = new Map\(\);[\s\S]*activeScopes = \[\];/u,
    "an absent native surface must abort an initial partial scope batch without retaining partial room data"
);
assert.match(
    runtimeSource,
    /activeStayDate !== null && activeStayDate !== stayDate\) \{\s*resetContext\(stayDate, null\);\s*\}[\s\S]*const nextSurface/u,
    "a stay-date change must reset rank and data context even while the native surface is absent"
);
assert.match(runtimeSource, /rankFacilityId !== facilityId/u);
assert.doesNotMatch(runtimeSource, /rankOrder|rank-order|rank_sequences/u);
assert.doesNotMatch(runtimeSource, /\bfetch\s*\(|XMLHttpRequest|POST|PUT|PATCH|DELETE/u);
assert.match(fixture, /data-mock-route-away/u);
assert.match(fixtureEntry, /fixtureMode === "missing"/u);
assert.match(fixtureEntry, /fixtureMode === "deferred-once"/u);
assert.match(fixtureEntry, /rankMode === "empty"/u);
assert.match(fixtureEntry, /rankMode === "deferred-once"/u);
assert.doesNotMatch(fixtureEntry, /rankOrder|rank-order|adjustment-response/u);
for (const control of ["detach-sales", "restore-sales", "stay-next"]) {
    assert.match(fixture, new RegExp(`data-mock-${control}`, "u"));
}
for (const counter of ["data-cancel", "data-reset", "rank-cancel", "rank-reset"]) {
    assert.match(fixtureEntry, new RegExp(`setFixtureCount\\("${counter}"`, "u"));
}

console.log("Next Analyze Classic sales setting checks passed");

function summary(all, transient, group) {
    return {
        all: metric(all),
        transient: metric(transient),
        group: metric(group)
    };
}

function metric([currentValue, previousDayValue, previousWeekValue, previousMonthValue]) {
    return { currentValue, previousDayValue, previousWeekValue, previousMonthValue };
}

function rankEvent(roomGroupId, reflectedDate, beforeRankName, afterRankName, signature) {
    return {
        afterRankName,
        beforeRankName,
        daysBeforeStay: 1,
        reflectedAt: `${reflectedDate}T03:00:00.000Z`,
        reflectedDate,
        roomGroupId,
        signature,
        stayDate: "20260812"
    };
}

function curve(scope, capacityRooms, currentSummary, marker, adjustmentReview = null) {
    return {
        adjustmentReviewEvents: adjustmentReview === null ? [] : [adjustmentReview],
        asOfDate: "20260808",
        capacityRooms,
        currentSummary,
        invalidRecordCount: 0,
        panels: [
            {
                current: { id: "current", label: "現在", missingReason: null, points: [], sourceStayDateCount: 1 },
                rankMarkers: marker === null ? [] : [{ ...marker }],
                recent: { id: "recent", label: "直近", missingReason: null, points: [], sourceStayDateCount: 3 },
                seasonal: { id: "seasonal", label: "前年", missingReason: null, points: [], sourceStayDateCount: 0 },
                segment: "all",
                title: "全体"
            }
        ],
        scope,
        scopes,
        secondarySegment: "transient",
        reusedRecordCount: 0,
        sourceRecordCount: 4,
        futureRecordCount: 0,
        stayDate: "20260812",
        visibility: { recent: true, seasonal: true }
    };
}

function adjustmentReviewEvent(roomGroupId, reflectedDate, beforeRankName, afterRankName, state) {
    const reflectedAt = `${reflectedDate}T03:00:00.000Z`;
    const nextAction = state === "aligned" ? "monitor" : "needs-evidence";
    return {
        actorName: null,
        afterRankName,
        beforeRankName,
        daysBeforeStay: 1,
        direction: "raise",
        directionSource: "numeric_rank_name",
        eventKey: JSON.stringify(["20260812", roomGroupId, reflectedAt, beforeRankName, afterRankName]),
        intentAssessments: {
            3: { followUpDirection: null, nextAction, state },
            7: { followUpDirection: null, nextAction, state }
        },
        observations: {
            3: { afterPace: 1, beforePace: 2, delta: -1, state: "ready" },
            7: { afterPace: 1, beforePace: 2, delta: -1, state: "ready" }
        },
        reflectedAt,
        reflectedDate,
        roomGroupId,
        roomGroupName: roomGroupId,
        roomOrder: 0,
        stayDate: "20260812"
    };
}
