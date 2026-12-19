import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const summaryModule = await importBundledTypeScript(
    "../src/next/live/liveCalendarSummaryDataSource.ts",
    import.meta.url
);
const transportModule = await importBundledTypeScript(
    "../src/next/live/nextReadTransport.ts",
    import.meta.url
);
const cueViewModule = await importBundledTypeScript(
    "../src/next/live/liveCalendarCueView.ts",
    import.meta.url
);
const adjustmentReviewModule = await importBundledTypeScript(
    "../src/next/adjustmentReview/adjustmentReviewModel.ts",
    import.meta.url
);
const contractModule = await importBundledTypeScript(
    "../src/bookingCurveRawSourceContract.ts",
    import.meta.url
);
const entrySource = await readFile(new URL("../src/next/entry.ts", import.meta.url), "utf8");
const acquisitionRuntimeSource = await readFile(
    new URL("../src/next/bookingCurve/bookingCurveAcquisitionRuntime.ts", import.meta.url),
    "utf8"
);
assert.equal(
    entrySource.match(/calendarSummary: liveCalendarSummary/gu)?.length,
    3,
    "the bulk rank calendar, calendar cue, and acquisition runtimes must share one in-memory calendar summary"
);
assert.match(
    entrySource,
    /const rankLearningCaptureWriter = createRankLearningCaptureWriter\(\{ windowHost: window \}\);[\s\S]*?createLiveCalendarSummaryDataSource\(\{[\s\S]*?documentHost: document,[\s\S]*?rankLearningCaptureWriter,/u,
    "entry must inject one transportless rank-learning writer into the shared calendar summary"
);
assert.match(
    acquisitionRuntimeSource,
    /surface\.kind === "analyze"[\s\S]*?return;[\s\S]*?calendarSummary\?\.setContext\(context\)[\s\S]*?ensureVisibleHotelCurrent\([\s\S]*?startBackground\(context\)/u,
    "the verified visible calendar context must paint before visible hotel admission and background planning"
);

const latestChangePayload = {
    suggest_statuses: [
        {
            date: "2026-08-12",
            accepted_at: "2026-08-06T23:00:00+09:00",
            completed_at: "2026-08-07T10:00:00+09:00",
            after_price_rank_name: "2",
            before_price_rank_name: "3",
            rm_room_group_id: "room-a"
        },
        {
            date: "2026-08-12",
            completed_at: "2026-08-05T10:00:00+09:00",
            after_price_rank_name: "3",
            before_price_rank_name: "4",
            rm_room_group_id: "room-b"
        },
        {
            // A status row without a rank change is not an adjustment for the cue or the dialog.
            date: "2026-08-12",
            suggest_calc_datetime: "2026-08-08T09:00:00+09:00",
            rm_room_group_id: "room-a"
        },
        {
            date: "2026-08-13",
            accepted_at: "invalid",
            after_price_rank_name: "2",
            before_price_rank_name: "3",
            rm_room_group_id: "room-a"
        },
        {
            // Rankless only: must not create a `0日前` cue.
            date: "2026-08-13",
            suggest_calc_datetime: "2026-08-08T09:00:00+09:00",
            rm_room_group_id: "room-a"
        },
        {
            // Reflected after the as-of date: excluded by the dialog, so excluded by the cue.
            date: "2026-08-14",
            accepted_at: "2026-08-09T10:00:00+09:00",
            after_price_rank_name: "2",
            before_price_rank_name: "3",
            rm_room_group_id: "room-a"
        },
        {
            date: "2026-08-14",
            accepted_at: "2026-08-04T10:00:00+09:00",
            after_price_rank_name: "1",
            before_price_rank_name: null,
            rm_room_group_id: "room-a"
        },
        {
            date: "2026-08-15",
            accepted_at: "2026-08-04T10:00:00+09:00",
            after_price_rank_name: "2",
            before_price_rank_name: "3"
        },
        {
            date: "2026-09-01",
            accepted_at: "2026-08-08T10:00:00+09:00",
            after_price_rank_name: "2",
            before_price_rank_name: "3",
            rm_room_group_id: "room-a"
        }
    ]
};
const latestChangeEvents = adjustmentReviewModule.parseAdjustmentReviewEvents(latestChangePayload, {
    asOfDate: "20260808",
    visibleStayDates: ["20260812", "20260813", "20260814", "20260815"]
});
const latestChanges = summaryModule.buildLiveCalendarLatestChanges(
    latestChangeEvents,
    new Date("2026-08-08T12:00:00+09:00")
);
assert.deepEqual(latestChanges, [
    { daysAgo: 2, stayDate: "20260812" },
    { daysAgo: 4, stayDate: "20260814" }
], "the calendar cue must use the same validated rank events as the bulk rank dialog");
assert.deepEqual(
    Array.from(new Set(latestChangeEvents.map((event) => event.stayDate))).sort(),
    latestChanges.map((change) => change.stayDate),
    "every stay date with a dialog event must show a cue"
);
assert.equal(
    summaryModule.buildLiveCalendarLatestChanges([], new Date(Number.NaN)),
    null,
    "an invalid clock must not be treated as no adjustment"
);

const rangeUrl = transportModule.buildNextReadUrl({
    from: "20260801",
    kind: "rank-status",
    to: "20261031"
}, "https://ra.jalan.net");
assert.equal(rangeUrl.pathname, "/api/v3/lincoln/suggest/status");
assert.equal(rangeUrl.searchParams.get("filter_type"), "stay_date");
assert.equal(rangeUrl.searchParams.get("from"), "20260801");
assert.equal(rangeUrl.searchParams.get("to"), "20261031");

const stateListeners = new Set();
const storedListeners = new Set();
const suspendedReasons = [];
let storedCount = 0;
let readLatestCount = 0;
const acquisition = createAcquisitionStub({
    readLatest() {
        readLatestCount += 1;
        return Promise.resolve([createHotelRecord("20260812", 3)]);
    },
    stateListeners,
    storedListeners,
    suspendedReasons
});
const requests = [];
const captureCalls = [];
const source = summaryModule.createLiveCalendarSummaryDataSource({
    acquisition,
    documentHost: { visibilityState: "visible" },
    now: () => new Date("2026-08-08T12:00:00+09:00"),
    rankLearningCaptureWriter: {
        async capture(options) {
            captureCalls.push(options);
            return { status: "stored" };
        }
    },
    refreshDelayMs: 0,
    transport: {
        async read(request) {
            requests.push(request);
            return {
                suggest_statuses: [{
                    date: "2026-08-12",
                    accepted_at: "2026-08-07T10:00:00+09:00",
                    after_price_rank_name: "2",
                    before_price_rank_name: "3",
                    reflector_name: "fixture actor",
                    rm_room_group_id: "room-a"
                }, {
                    date: "2026-08-12",
                    rm_room_group_id: "room-a",
                    suggest_calc_datetime: "2026-08-08T09:00:00+09:00"
                }, {
                    date: "2026-08-13",
                    rm_room_group_id: "room-a",
                    suggest_calc_datetime: "2026-08-08T09:00:00+09:00"
                }]
            };
        }
    },
    windowHost: createTimerWindow()
});
source.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    reviewRooms: [{ order: 0, roomGroupId: "room-a", roomGroupName: "fixture room" }],
    visibleStayDates: ["20260813", "20260812"]
});
await waitFor(() => source.getSnapshot().rankStatus === "ready");
const firstSnapshot = source.getSnapshot();
assert.deepEqual(requests, [{
    from: "20260812",
    kind: "rank-status",
    to: "20260813"
}], "the visible range must use one rank-status GET");
assert.equal(captureCalls.length, 1, "the ready visible response must be offered to the learning writer once");
assert.deepEqual(
    {
        asOfDate: captureCalls[0].asOfDate,
        capturedAt: captureCalls[0].capturedAt,
        facilityId: captureCalls[0].facilityId,
        sourceRangeFrom: captureCalls[0].sourceRangeFrom,
        sourceRangeTo: captureCalls[0].sourceRangeTo
    },
    {
        asOfDate: "20260808",
        capturedAt: "2026-08-08T03:00:00.000Z",
        facilityId: "yad:fixture",
        sourceRangeFrom: "20260812",
        sourceRangeTo: "20260813"
    }
);
assert.equal(captureCalls[0].signal.aborted, false);
assert.equal(Array.isArray(captureCalls[0].payload.suggest_statuses), true);
assert.equal(firstSnapshot.contextKey, "yad:fixture|20260808|20260812,20260813");
assert.deepEqual(
    firstSnapshot.latestChanges,
    [{ daysAgo: 1, stayDate: "20260812" }],
    "newer rankless status rows must not move or create the calendar cue"
);
assert.deepEqual(firstSnapshot.reviewContext?.rooms, [{
    order: 0,
    roomGroupId: "room-a",
    roomGroupName: "fixture room"
}]);
assert.deepEqual(firstSnapshot.adjustmentEvents.map((event) => ({
    actorName: event.actorName,
    direction: event.direction,
    roomGroupId: event.roomGroupId,
    stayDate: event.stayDate
})), [{
    actorName: "fixture actor",
    direction: "raise",
    roomGroupId: "room-a",
    stayDate: "20260812"
}], "the same rank-status response must provide page-memory-only review events");
assert.equal(
    cueViewModule.getLiveCalendarCurrentGroupRooms(firstSnapshot.calendarGroups[0]),
    3,
    "stored hotel-scope group rooms must be available before base-date selection"
);
source.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    visibleStayDates: ["20260812", "20260813"]
});
await flushTasks();
assert.equal(requests.length, 1, "the same visible context must not retry rank status");
const notifyStored = (event) => {
    storedCount += 1;
    for (const listener of storedListeners) {
        listener(event);
    }
    for (const listener of stateListeners) {
        listener(createCoordinatorState({ status: "complete", storedCount }));
    }
};
notifyStored({ scopeKey: "room:room-a", stayDate: "20260812" });
notifyStored({ scopeKey: "hotel", stayDate: "20260930" });
await flushTasks();
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(readLatestCount, 1, "room or out-of-range sources must not reread every visible hotel source");
notifyStored({ scopeKey: "hotel", stayDate: "20260812" });
await waitFor(() => readLatestCount >= 2);
assert.equal(requests.length, 1, "local booking-curve refresh must not add rank-status GETs");
assert.equal(captureCalls.length, 1, "local booking-curve refresh must not duplicate learning capture");
source.clear();
assert.equal(captureCalls[0].signal.aborted, true, "route cleanup must invalidate any unfinished learning write");
assert.deepEqual(source.getSnapshot(), summaryModule.createIdleLiveCalendarSummarySnapshot());
source.stop();

let rankRequestAborted = false;
const abortSource = summaryModule.createLiveCalendarSummaryDataSource({
    acquisition: createAcquisitionStub({
        readLatest: () => Promise.resolve([]),
        stateListeners: new Set(),
        suspendedReasons: []
    }),
    transport: {
        read(_request, signal) {
            return new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => {
                    rankRequestAborted = true;
                    reject(new DOMException("aborted", "AbortError"));
                }, { once: true });
            });
        }
    },
    windowHost: createTimerWindow()
});
abortSource.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    visibleStayDates: ["20260812", "20260813"]
});
abortSource.clear();
await flushTasks();
assert.equal(rankRequestAborted, true, "route or calendar cleanup must abort the in-flight range GET");
assert.deepEqual(abortSource.getSnapshot(), summaryModule.createIdleLiveCalendarSummarySnapshot());
abortSource.stop();

let hiddenCaptureCount = 0;
const hiddenSource = summaryModule.createLiveCalendarSummaryDataSource({
    acquisition: createAcquisitionStub({
        readLatest: () => Promise.resolve([]),
        stateListeners: new Set(),
        suspendedReasons: []
    }),
    documentHost: { visibilityState: "hidden" },
    now: () => new Date("2026-08-08T12:00:00+09:00"),
    rankLearningCaptureWriter: {
        async capture() {
            hiddenCaptureCount += 1;
            return { status: "stored" };
        }
    },
    transport: {
        async read() {
            return { suggest_statuses: [] };
        }
    },
    windowHost: createTimerWindow()
});
hiddenSource.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    visibleStayDates: ["20260812"]
});
await waitFor(() => hiddenSource.getSnapshot().rankStatus === "ready");
assert.equal(hiddenCaptureCount, 0, "a response resolved while the document is hidden must write nothing");
hiddenSource.stop();

let unknownVisibilityCaptureCount = 0;
const unknownVisibilitySource = summaryModule.createLiveCalendarSummaryDataSource({
    acquisition: createAcquisitionStub({
        readLatest: () => Promise.resolve([]),
        stateListeners: new Set(),
        suspendedReasons: []
    }),
    now: () => new Date("2026-08-08T12:00:00+09:00"),
    rankLearningCaptureWriter: {
        async capture() {
            unknownVisibilityCaptureCount += 1;
            return { status: "stored" };
        }
    },
    transport: {
        async read() {
            return { suggest_statuses: [] };
        }
    },
    windowHost: createTimerWindow()
});
unknownVisibilitySource.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    visibleStayDates: ["20260812"]
});
await waitFor(() => unknownVisibilitySource.getSnapshot().rankStatus === "ready");
assert.equal(
    unknownVisibilityCaptureCount,
    0,
    "learning capture must fail closed when document visibility is not provided"
);
unknownVisibilitySource.stop();

const failingWriterSource = summaryModule.createLiveCalendarSummaryDataSource({
    acquisition: createAcquisitionStub({
        readLatest: () => Promise.resolve([]),
        stateListeners: new Set(),
        suspendedReasons: []
    }),
    documentHost: { visibilityState: "visible" },
    rankLearningCaptureWriter: {
        capture() {
            throw new Error("fixture storage failure");
        }
    },
    transport: {
        async read() {
            return { suggest_statuses: [] };
        }
    },
    windowHost: createTimerWindow()
});
failingWriterSource.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    visibleStayDates: ["20260812"]
});
await waitFor(() => failingWriterSource.getSnapshot().rankStatus === "ready");
await flushTasks();
assert.equal(
    failingWriterSource.getSnapshot().rankStatus,
    "ready",
    "learning storage failure must not fail the existing calendar summary"
);
failingWriterSource.stop();

let invalidCaptureCount = 0;
const invalidResponseSource = summaryModule.createLiveCalendarSummaryDataSource({
    acquisition: createAcquisitionStub({
        readLatest: () => Promise.resolve([]),
        stateListeners: new Set(),
        suspendedReasons: []
    }),
    documentHost: { visibilityState: "visible" },
    rankLearningCaptureWriter: {
        async capture() {
            invalidCaptureCount += 1;
            return { status: "stored" };
        }
    },
    transport: {
        async read() {
            return {};
        }
    },
    windowHost: createTimerWindow()
});
invalidResponseSource.setContext({
    asOfDate: "20260808",
    facilityId: "yad:fixture",
    visibleStayDates: ["20260812"]
});
await waitFor(() => invalidResponseSource.getSnapshot().rankStatus === "error");
assert.equal(invalidCaptureCount, 0, "an invalid rank response must write nothing");
invalidResponseSource.stop();

for (const status of [401, 403, 429]) {
    const authStopReasons = [];
    let fetchCount = 0;
    const authSource = summaryModule.createLiveCalendarSummaryDataSource({
        acquisition: createAcquisitionStub({
            readLatest: () => Promise.resolve([]),
            stateListeners: new Set(),
            suspendedReasons: authStopReasons
        }),
        windowHost: createTimerWindow({
            async fetch() {
                fetchCount += 1;
                return {
                    ok: false,
                    status
                };
            }
        })
    });
    authSource.setContext({
        asOfDate: "20260808",
        facilityId: "yad:fixture",
        visibleStayDates: ["20260812", "20260813"]
    });
    await waitFor(() => authSource.getSnapshot().rankStatus === "error");
    assert.equal(authSource.getSnapshot().rankStatusError, `http-${status}`);
    assert.deepEqual(authStopReasons, [`http-${status}`]);
    authSource.setContext({
        asOfDate: "20260808",
        facilityId: "yad:fixture",
        visibleStayDates: ["20260812", "20260813"]
    });
    await flushTasks();
    assert.equal(fetchCount, 1, `${status} must stop without an automatic retry in the same context`);
    authSource.stop();
}

function createAcquisitionStub(options) {
    const initialState = createCoordinatorState({ status: "idle", storedCount: 0 });
    return {
        ensureCurrent: async () => undefined,
        readLatest: options.readLatest,
        startBackground: async () => undefined,
        startReference: async () => undefined,
        subscribeStored(listener) {
            options.storedListeners?.add(listener);
            return () => options.storedListeners?.delete(listener);
        },
        subscribe(listener) {
            options.stateListeners.add(listener);
            listener(initialState);
            return () => options.stateListeners.delete(listener);
        },
        suspend(reason) {
            options.suspendedReasons.push(reason);
        },
        stop() {}
    };
}

function createCoordinatorState(overrides) {
    return {
        errorCount: 0,
        mode: null,
        processedCount: 0,
        requestCount: 0,
        skippedCount: 0,
        status: "idle",
        stopReason: null,
        storedCount: 0,
        totalCount: 0,
        ...overrides
    };
}

function createHotelRecord(stayDate, groupRooms) {
    return {
        asOfDate: "20260808",
        cacheKey: `fixture:${stayDate}`,
        endpoint: contractModule.BOOKING_CURVE_ENDPOINT,
        facilityId: "yad:fixture",
        fetchedAt: "2026-08-08T03:00:00.000Z",
        query: `date=${stayDate}`,
        response: {
            booking_curve: [{
                date: "20260808",
                group: { this_year_room_sum: groupRooms }
            }],
            stay_date: stayDate
        },
        roomGroupId: null,
        schemaVersion: contractModule.BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION,
        scope: "hotel",
        stayDate
    };
}

function createTimerWindow(overrides = {}) {
    return {
        clearTimeout(handle) {
            clearTimeout(handle);
        },
        fetch: async () => ({
            ok: true,
            async json() {
                return { suggest_statuses: [] };
            }
        }),
        location: { origin: "https://ra.jalan.net" },
        setTimeout(callback, delay) {
            return setTimeout(callback, delay);
        },
        ...overrides
    };
}

async function waitFor(predicate) {
    const startedAt = Date.now();
    while (!predicate()) {
        if (Date.now() - startedAt > 2_000) {
            throw new Error("timed out waiting for calendar summary state");
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

async function flushTasks() {
    await new Promise((resolve) => setTimeout(resolve, 10));
}

await checkCalendarCueCountsChangesAfterAsOf();

console.log("Next calendar summary checks passed");

async function checkCalendarCueCountsChangesAfterAsOf() {
    // The batch is as of 08-08 and the clock is 08-10: a change reflected on 08-09 is newer
    // than the batch. The cue counts from the current JST date, so it shows that change;
    // the bulk rank dialog stays at the as-of date and leaves it out.
    const cueSource = summaryModule.createLiveCalendarSummaryDataSource({
        acquisition: createAcquisitionStub({
            readLatest: () => Promise.resolve([]),
            stateListeners: new Set(),
            storedListeners: new Set(),
            suspendedReasons: []
        }),
        documentHost: { visibilityState: "visible" },
        now: () => new Date("2026-08-10T12:00:00+09:00"),
        refreshDelayMs: 0,
        transport: {
            async read() {
                return {
                    suggest_statuses: [{
                        date: "2026-08-12",
                        accepted_at: "2026-08-07T10:00:00+09:00",
                        after_price_rank_name: "2",
                        before_price_rank_name: "3",
                        rm_room_group_id: "room-a"
                    }, {
                        date: "2026-08-12",
                        accepted_at: "2026-08-09T10:00:00+09:00",
                        after_price_rank_name: "1",
                        before_price_rank_name: "2",
                        rm_room_group_id: "room-a"
                    }, {
                        date: "2026-08-13",
                        accepted_at: "2026-08-11T10:00:00+09:00",
                        after_price_rank_name: "1",
                        before_price_rank_name: "2",
                        rm_room_group_id: "room-a"
                    }]
                };
            }
        },
        windowHost: createTimerWindow()
    });
    cueSource.setContext({
        asOfDate: "20260808",
        facilityId: "yad:fixture",
        reviewRooms: [{ order: 0, roomGroupId: "room-a", roomGroupName: "fixture room" }],
        visibleStayDates: ["20260812", "20260813"]
    });
    await waitFor(() => cueSource.getSnapshot().rankStatus === "ready");
    const snapshot = cueSource.getSnapshot();
    assert.deepEqual(
        snapshot.latestChanges,
        [{ daysAgo: 1, stayDate: "20260812" }],
        "a change reflected after the as-of batch but by today must move the calendar cue"
    );
    assert.deepEqual(
        snapshot.adjustmentEvents.map((event) => event.reflectedDate),
        ["20260807"],
        "the bulk rank dialog must keep excluding changes after the as-of date"
    );
    cueSource.stop?.();
}
