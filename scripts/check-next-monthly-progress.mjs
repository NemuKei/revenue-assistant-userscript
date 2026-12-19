import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const model = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressModel.ts",
    import.meta.url
);
const storeModule = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressStore.ts",
    import.meta.url
);
const dataSourceModule = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressDataSource.ts",
    import.meta.url
);
const fixtureModule = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressFixture.ts",
    import.meta.url
);
const transportModule = await importBundledTypeScript(
    "../src/next/live/nextReadTransport.ts",
    import.meta.url
);
const runtimeModule = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressRuntime.ts",
    import.meta.url
);
const MONTHLY_PROGRESS_TEST_PREFERENCE_PREFIX =
    "revenue-assistant:next:monthly-progress:v1:yad%3Afixture:";

assert.equal(model.parseNextMonthlyProgressRoute("/monthly-progress/2026-08"), "202608");
assert.equal(model.parseNextMonthlyProgressRoute("/monthly-progress/2026-13"), null);
assert.equal(model.parseNextMonthlyProgressRoute("/analyze/2026-08-01"), null);
assert.equal(model.formatNextMonthlyProgressCompareLabel("202608", 1), "2025年");
assert.equal(model.formatNextMonthlyProgressCompareLabel("202608", 2), "2024年");
assert.equal(model.formatNextMonthlyProgressCompareLabel("202608", 3), "2023年");
assert.equal(model.formatNextMonthlyProgressCompareLabel("invalid", 1), "前年");
// Focus months 2026-11..2027-03 cross a year boundary: 2027-01 is compared with
// 2026-01, so a single calendar-year label ("2025年") would be wrong.
assert.equal(model.formatNextMonthlyProgressCompareLabel("202611", 1), "前年");
assert.equal(model.formatNextMonthlyProgressCompareLabel("202609", 2), "前々年");
assert.equal(model.formatNextMonthlyProgressCompareLabel("202612", 3), "3年前");
assert.equal(model.formatNextMonthlyProgressCompareLabel("202601", 1), "2025年");
assert.deepEqual(model.buildNextMonthlyProgressFocusYearMonths("202611"), [
    "202611", "202612", "202701", "202702", "202703"
]);
assert.deepEqual(model.buildNextMonthlyProgressTargetYearMonths("202608", 1), [
    "202608", "202609", "202610", "202611", "202612"
]);
assert.deepEqual(model.buildNextMonthlyProgressTargetYearMonths("202608", 2), [
    "202608", "202609", "202610", "202611", "202612",
    "202508", "202509", "202510", "202511", "202512"
]);

const monthlyUrl = transportModule.buildNextReadUrl({
    kind: "monthly-booking-curve",
    yearMonth: "202608"
}, "https://example.test");
assert.equal(monthlyUrl.pathname, "/api/v1/booking_curve/monthly");
assert.equal(monthlyUrl.search, "?year_month=202608");
assert.equal(runtimeModule.resolveNextMonthlyProgressBatchDateKey({
    body: { innerText: "最終データ更新: 2026年8月10日" }
}), "20260810");
assert.equal(runtimeModule.resolveNextMonthlyProgressBatchDateKey({
    body: { innerText: "最終データ更新: 2026年13月40日" }
}), null);
assert.equal(runtimeModule.resolveNextMonthlyProgressBatchDateKey({
    body: { innerText: "更新日を確認できません" }
}), null);
assert.equal(
    model.resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt("2026-08-12"),
    "20260812"
);
assert.equal(
    model.resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt("2026-08-12T03:00:00Z"),
    "20260812"
);
assert.equal(model.resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt("2026-02-30"), null);
assert.equal(model.resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt(null), null);
assert.equal(model.compactNextMonthlyProgressResponse({
    year_month: "202608",
    room_based: []
}, "202608"), null);

const parent = {};
const root = { nextSibling: null, parentElement: parent };
assert.equal(runtimeModule.isNextMonthlyProgressRootPlaced(root, {
    insertBefore: root,
    parent
}), true);
assert.equal(runtimeModule.isNextMonthlyProgressRootPlaced(root, {
    insertBefore: null,
    parent
}), true);

const fixtureDataSource = fixtureModule.createNextMonthlyProgressFixtureDataSource({ mode: "ready" });
const fixtureLoad = await fixtureDataSource.load("202608", "20260810", 1);
assert.equal(fixtureLoad.status, "ready");
assert.ok(fixtureLoad.status === "ready");
const fixtureViewModel = model.buildNextMonthlyProgressViewModel({
    data: fixtureLoad.snapshot,
    secondaryMetric: "unit-price"
});
assert.equal(fixtureViewModel.focusMonths.length, 5);
assert.equal(fixtureViewModel.focusMonths[0]?.roomPoints.length, 45);
assert.equal(fixtureViewModel.focusMonths[0]?.dailyDiffItems.some(
    (item) => item.direction === "increase" || item.direction === "decrease"
), true);
assert.equal(fixtureViewModel.emptyState, null);

const loadingFixture = fixtureModule.createNextMonthlyProgressFixtureDataSource({ mode: "loading" });
const loadingLoad = await loadingFixture.load("202608", "20260810", 1);
assert.ok(loadingLoad.status === "ready");
assert.match(model.buildNextMonthlyProgressViewModel({
    data: loadingLoad.snapshot,
    secondaryMetric: "sales"
}).emptyState ?? "", /取得中/u);

const emptyFixture = fixtureModule.createNextMonthlyProgressFixtureDataSource({ mode: "empty" });
const emptyLoad = await emptyFixture.load("202608", "20260810", 1);
assert.ok(emptyLoad.status === "ready");
assert.match(model.buildNextMonthlyProgressViewModel({
    data: emptyLoad.snapshot,
    secondaryMetric: "sales"
}).emptyState ?? "", /利用できるsnapshotがありません/u);

const shortageFixture = fixtureModule.createNextMonthlyProgressFixtureDataSource({
    mode: "compare-shortage"
});
const shortageLoad = await shortageFixture.load("202608", "20260810", 3);
assert.ok(shortageLoad.status === "ready");
assert.match(model.buildNextMonthlyProgressViewModel({
    data: shortageLoad.snapshot,
    secondaryMetric: "unit-price"
}).statusSummary, /比較不足/u);

const storeRecord = storeModule.createNextMonthlyProgressSnapshotRecord({
    facilityId: "yad:fixture",
    yearMonth: "202608",
    batchDateKey: "20260810",
    fetchedAt: "2026-08-10T03:00:00.000Z",
    payload: createCompactPayload("202608")
});
assert.equal(storeModule.isNextMonthlyProgressSnapshotRecord(storeRecord), true);
assert.match(storeRecord.recordKey, /facility:yad:fixture\|yearMonth:202608\|batch:20260810/u);
assert.equal(storeRecord.source, "next-bounded-monthly-progress");
const newerClassicRecord = {
    ...storeRecord,
    fetchedAt: "2026-08-10T04:00:00.000Z",
    source: "classic-readonly-seed",
    payload: {
        ...storeRecord.payload,
        roomBased: storeRecord.payload.roomBased.map((point) => ({
            ...point,
            thisYearSum: 999
        }))
    }
};
const precedenceModel = model.buildNextMonthlyProgressViewModel({
    data: {
        facilityId: "yad:fixture",
        facilityLabel: "施設A（mock）",
        routeYearMonth: "202608",
        batchDateKey: "20260810",
        compareYearsAgo: 1,
        records: [storeRecord, newerClassicRecord],
        progress: {
            phase: "complete",
            targetYearMonths: [],
            processedCount: 0,
            failedCount: 0,
            currentYearMonth: null,
            networkRequestCount: 0,
            nextRecordCount: 1,
            classicSeedCount: 1,
            stopReason: null
        }
    },
    secondaryMetric: "unit-price"
});
assert.equal(
    precedenceModel.focusMonths[0]?.roomPoints.find((point) => point.tick === 30)?.currentValue,
    20,
    "Next record must outrank a newer Classic read-only seed"
);

const store = createMemoryStore();
const transportCalls = [];
let clock = Date.parse("2026-08-10T03:00:00.000Z");
const dataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    now: () => {
        clock += 101;
        return clock;
    },
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store,
    transport: {
        async read(request) {
            transportCalls.push(request);
            return request.kind === "facility"
                ? { yad_no: "fixture", name: "施設A（mock）" }
                : createRawPayload(request.yearMonth);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});

let load = await dataSource.load("202608", "20260810", 1);
assert.equal(load.status, "ready");
assert.equal(transportCalls.filter((request) => request.kind === "monthly-booking-curve").length, 1);
await waitForTerminalPhase(dataSource);
assert.deepEqual(transportCalls.map(describeRequest), [
    "facility",
    "monthly:202608",
    "monthly:202609",
    "monthly:202610",
    "monthly:202611",
    "monthly:202612"
]);
assert.equal(store.records.size, 5);

load = await dataSource.load("202608", "20260810", 2);
assert.equal(load.status, "ready");
await waitForTerminalPhase(dataSource);
assert.equal(transportCalls.filter((request) => request.kind === "facility").length, 1);
assert.equal(transportCalls.filter((request) => request.kind === "monthly-booking-curve").length, 10);

load = await dataSource.load("202608", "20260810", 3);
assert.equal(load.status, "ready");
await waitForTerminalPhase(dataSource);
assert.equal(transportCalls.filter((request) => request.kind === "monthly-booking-curve").length, 15);
assert.equal(dataSource.snapshot()?.progress.networkRequestCount, 15);

load = await dataSource.load("202608", "20260810", 1);
assert.equal(load.status, "ready");
await waitForTerminalPhase(dataSource);
assert.equal(transportCalls.filter((request) => request.kind === "monthly-booking-curve").length, 15);

const bootstrapCalls = [];
const bootstrapStore = createMemoryStore();
const bootstrapDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: bootstrapStore,
    transport: {
        async read(request) {
            bootstrapCalls.push(request);
            return request.kind === "facility"
                ? { yad_no: "fixture", name: "施設A（mock）" }
                : createRawPayload(request.yearMonth);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
const bootstrapLoad = await bootstrapDataSource.load("202608", null, 1);
assert.equal(bootstrapLoad.status, "ready");
assert.equal(bootstrapDataSource.snapshot()?.batchDateKey, "20260810");
await waitForTerminalPhase(bootstrapDataSource);
assert.deepEqual(bootstrapCalls.map(describeRequest), [
    "facility",
    "monthly:202608",
    "monthly:202609",
    "monthly:202610",
    "monthly:202611",
    "monthly:202612"
]);
assert.equal(bootstrapStore.records.size, 5);
assert.equal(bootstrapDataSource.snapshot()?.progress.networkRequestCount, 5);

const classicSeed = {
    ...storeModule.createNextMonthlyProgressSnapshotRecord({
        facilityId: "yad:fixture",
        yearMonth: "202608",
        batchDateKey: "20260810",
        fetchedAt: "2026-08-10T02:00:00.000Z",
        payload: createCompactPayload("202608")
    }),
    source: "classic-readonly-seed"
};
const seedCalls = [];
const seedStore = createMemoryStore();
const seedDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: {
        async readExact() {
            return { status: "ready", records: [classicSeed] };
        }
    },
    now: () => Date.parse("2026-08-10T03:00:00.000Z"),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: seedStore,
    transport: {
        async read(request) {
            seedCalls.push(request);
            return request.kind === "facility"
                ? { yad_no: "fixture", name: "施設A（mock）" }
                : createRawPayload(request.yearMonth);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.equal((await seedDataSource.load("202608", "20260810", 1)).status, "ready");
await waitForTerminalPhase(seedDataSource);
assert.equal(seedCalls.some((request) => (
    request.kind === "monthly-booking-curve" && request.yearMonth === "202608"
)), false);
assert.equal(seedStore.records.has(classicSeed.recordKey), false);
assert.equal(seedDataSource.snapshot()?.progress.classicSeedCount, 1);

const bootstrapSeedCalls = [];
const bootstrapSeedStore = createMemoryStore();
const bootstrapSeedDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: {
        async readExact() {
            return { status: "ready", records: [classicSeed] };
        }
    },
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: () => undefined,
    store: bootstrapSeedStore,
    transport: {
        async read(request) {
            bootstrapSeedCalls.push(request);
            return request.kind === "facility"
                ? { yad_no: "fixture", name: "施設A（mock）" }
                : createRawPayload(request.yearMonth);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.equal((await bootstrapSeedDataSource.load("202608", null, 1)).status, "ready");
assert.deepEqual(bootstrapSeedCalls.map(describeRequest), ["facility", "monthly:202608"]);
assert.equal(bootstrapSeedDataSource.snapshot()?.records[0]?.source, "classic-readonly-seed");
assert.equal(bootstrapSeedStore.records.size, 0);

const missingGuardCalls = [];
const missingGuardDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => [],
    schedule: (task) => setTimeout(task, 0),
    store: createMemoryStore(),
    transport: {
        async read(request) {
            missingGuardCalls.push(request);
            return { yad_no: "fixture", name: "施設A（mock）" };
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
const missingGuardLoad = await missingGuardDataSource.load("202608", null, 1);
assert.deepEqual(missingGuardLoad, {
    status: "error",
    reason: "facility-context-mismatch"
});
assert.deepEqual(missingGuardCalls.map(describeRequest), ["facility"]);

const invalidBatchCalls = [];
const invalidBatchDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    readFacilityContextHints: () => ["施設A（mock）"],
    transport: {
        async read(request) {
            invalidBatchCalls.push(request);
            return { yad_no: "fixture", name: "施設A（mock）" };
        }
    },
    windowHost: {}
});
assert.deepEqual(await invalidBatchDataSource.load("202608", "20261340", 1), {
    status: "error",
    reason: "batch-date-invalid"
});
assert.deepEqual(invalidBatchCalls, []);

const missingUpdatedAtCalls = [];
const missingUpdatedAtStore = createMemoryStore();
const missingUpdatedAtDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    store: missingUpdatedAtStore,
    transport: {
        async read(request) {
            missingUpdatedAtCalls.push(request);
            if (request.kind === "facility") {
                return { yad_no: "fixture", name: "施設A（mock）" };
            }
            return { ...createRawPayload(request.yearMonth), updated_at: null };
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.deepEqual(await missingUpdatedAtDataSource.load("202608", null, 1), {
    status: "error",
    reason: "batch-date-unavailable"
});
assert.deepEqual(missingUpdatedAtCalls.map(describeRequest), [
    "facility",
    "monthly:202608"
]);
assert.equal(missingUpdatedAtStore.records.size, 0);

const consecutiveErrorCalls = [];
const consecutiveErrorDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: createMemoryStore(),
    transport: {
        async read(request) {
            consecutiveErrorCalls.push(request);
            if (request.kind === "facility") {
                return { yad_no: "fixture", name: "施設A（mock）" };
            }
            throw new transportModule.NextReadHttpError("monthly-booking-curve", 500);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.equal((await consecutiveErrorDataSource.load("202608", "20260810", 1)).status, "ready");
await waitForTerminalPhase(consecutiveErrorDataSource);
assert.equal(consecutiveErrorCalls.filter(
    (request) => request.kind === "monthly-booking-curve"
).length, 3);
assert.equal(consecutiveErrorDataSource.snapshot()?.progress.failedCount, 3);
assert.equal(consecutiveErrorDataSource.snapshot()?.progress.stopReason, "request-failed");

const duplicateStoredRecord = storeModule.createNextMonthlyProgressSnapshotRecord({
    facilityId: "yad:fixture",
    yearMonth: "202608",
    batchDateKey: "20260810",
    fetchedAt: "2026-08-10T01:00:00.000Z",
    payload: createCompactPayload("202608")
});
let deferredDuplicateTask = null;
const duplicateDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => {
        deferredDuplicateTask = task;
    },
    store: {
        async add() {
            return 0;
        },
        async readByRecordKeys(recordKeys) {
            return recordKeys.includes(duplicateStoredRecord.recordKey)
                ? [duplicateStoredRecord]
                : [];
        }
    },
    transport: {
        async read(request) {
            if (request.kind === "facility") {
                return { yad_no: "fixture", name: "施設A（mock）" };
            }
            const payload = createRawPayload(request.yearMonth);
            payload.room_based = payload.room_based.map((point) => ({
                ...point,
                this_year_sum: 999
            }));
            return payload;
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.equal((await duplicateDataSource.load("202608", "20260810", 1)).status, "ready");
assert.equal(deferredDuplicateTask instanceof Function, true);
assert.equal(
    duplicateDataSource.snapshot()?.records[0]?.payload.roomBased[0]?.thisYearSum,
    20,
    "a duplicate add must render the already-persisted record"
);
duplicateDataSource.stop();

const failingStoreDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: {
        async add() {
            throw new Error("fixture store failure");
        },
        async readByRecordKeys() {
            return [];
        }
    },
    transport: {
        async read(request) {
            return request.kind === "facility"
                ? { yad_no: "fixture", name: "施設A（mock）" }
                : createRawPayload(request.yearMonth);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
const failingStoreLoad = await failingStoreDataSource.load("202608", "20260810", 1);
assert.equal(failingStoreLoad.status, "ready");
assert.deepEqual(failingStoreDataSource.snapshot()?.records, []);
assert.equal(failingStoreDataSource.snapshot()?.progress.phase, "stopped");
assert.equal(failingStoreDataSource.snapshot()?.progress.stopReason, "store-write-failed");

const crossYearModel = model.buildNextMonthlyProgressViewModel({
    data: {
        facilityId: "yad:fixture",
        facilityLabel: "施設A（mock）",
        routeYearMonth: "202611",
        batchDateKey: "20261110",
        compareYearsAgo: 1,
        records: ["202611", "202612", "202701"].map((yearMonth) => (
            storeModule.createNextMonthlyProgressSnapshotRecord({
                facilityId: "yad:fixture",
                yearMonth,
                batchDateKey: "20261110",
                fetchedAt: "2026-11-10T03:00:00.000Z",
                payload: createCompactPayload(yearMonth)
            })
        )),
        progress: createTestProgress("complete")
    },
    secondaryMetric: "unit-price"
});
assert.equal(crossYearModel.compareLabel, "前年");
assert.deepEqual(
    crossYearModel.focusMonths.map((month) => month.compareLabel),
    ["2025-11", "2025-12", "2026-01"]
);

// An aborted background month must be fetched again by the next load.
const abortResumeCalls = [];
const abortResumeStore = createMemoryStore();
let holdAbortResumeMonth = "202610";
let abortResumeInFlight = null;
const abortResumeDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: abortResumeStore,
    transport: {
        read(request, signal) {
            abortResumeCalls.push(request);
            if (request.kind === "facility") {
                return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
            }
            if (request.yearMonth === holdAbortResumeMonth) {
                holdAbortResumeMonth = null;
                return createAbortableHold(signal, (hold) => {
                    abortResumeInFlight = hold;
                });
            }
            return Promise.resolve(createRawPayload(request.yearMonth));
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.equal((await abortResumeDataSource.load("202608", "20260810", 1)).status, "ready");
await waitUntil(() => abortResumeInFlight !== null, "background month 202610 in flight");
abortResumeDataSource.cancel();
await abortResumeInFlight.settled;
assert.equal((await abortResumeDataSource.load("202608", "20260810", 1)).status, "ready");
await waitForTerminalPhase(abortResumeDataSource);
assert.deepEqual(abortResumeCalls.map(describeRequest), [
    "facility",
    "monthly:202608",
    "monthly:202609",
    "monthly:202610",
    "monthly:202610",
    "monthly:202611",
    "monthly:202612"
]);
assert.equal(abortResumeStore.records.size, 5);
assert.equal(abortResumeDataSource.snapshot()?.progress.phase, "complete");
assert.equal(abortResumeDataSource.snapshot()?.progress.failedCount, 0);
assert.equal(abortResumeDataSource.snapshot()?.progress.networkRequestCount, 6);

// An abort during bootstrap must not turn later loads into request-failed.
const bootstrapAbortCalls = [];
let holdBootstrap = true;
let bootstrapInFlight = null;
const bootstrapAbortDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: createMemoryStore(),
    transport: {
        read(request, signal) {
            bootstrapAbortCalls.push(request);
            if (request.kind === "facility") {
                return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
            }
            if (holdBootstrap) {
                holdBootstrap = false;
                return createAbortableHold(signal, (hold) => {
                    bootstrapInFlight = hold;
                });
            }
            return Promise.resolve(createRawPayload(request.yearMonth));
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
const abortedBootstrapLoad = bootstrapAbortDataSource.load("202608", null, 1);
await waitUntil(() => bootstrapInFlight !== null, "bootstrap month in flight");
bootstrapAbortDataSource.cancel();
assert.deepEqual(await abortedBootstrapLoad, { status: "error", reason: "aborted" });
const resumedBootstrapLoad = await bootstrapAbortDataSource.load("202608", null, 1);
assert.equal(resumedBootstrapLoad.status, "ready");
assert.equal(bootstrapAbortDataSource.snapshot()?.batchDateKey, "20260810");
await waitForTerminalPhase(bootstrapAbortDataSource);
assert.deepEqual(bootstrapAbortCalls.map(describeRequest), [
    "facility",
    "monthly:202608",
    "monthly:202608",
    "monthly:202609",
    "monthly:202610",
    "monthly:202611",
    "monthly:202612"
]);

// Retries after abort count against the per-context request budget.
let budgetMonthlyCalls = 0;
const budgetDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: () => undefined,
    store: createMemoryStore(),
    transport: {
        read(request, signal) {
            if (request.kind === "facility") {
                return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
            }
            budgetMonthlyCalls += 1;
            return createAbortableHold(signal, () => undefined);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
for (let attempt = 0; attempt < 20; attempt += 1) {
    const pendingLoad = budgetDataSource.load("202608", "20260810", 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    budgetDataSource.cancel();
    await pendingLoad;
}
assert.equal(budgetMonthlyCalls, 15);
const exhaustedBudgetLoad = await budgetDataSource.load("202608", "20260810", 1);
assert.equal(exhaustedBudgetLoad.status, "ready");
assert.equal(budgetMonthlyCalls, 15);
assert.equal(budgetDataSource.snapshot()?.progress.stopReason, "request-budget-exceeded");
assert.equal(budgetDataSource.snapshot()?.progress.networkRequestCount, 15);
budgetDataSource.stop();

// An http-403 on the facility GET blocks every later load in the page session,
// including loads in a new context and after reset().
const facilityStopCalls = [];
const facilityStopDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => ["施設A（mock）"],
    schedule: (task) => setTimeout(task, 0),
    store: createMemoryStore(),
    transport: {
        async read(request) {
            facilityStopCalls.push(request);
            if (request.kind === "facility") {
                throw new transportModule.NextReadHttpError("facility", 403);
            }
            return createRawPayload(request.yearMonth);
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.deepEqual(await facilityStopDataSource.load("202608", "20260810", 1), {
    status: "error",
    reason: "request-failed"
});
assert.equal((await facilityStopDataSource.load("202608", "20260810", 2)).status, "error");
assert.equal((await facilityStopDataSource.load("202609", "20260810", 1)).status, "error");
facilityStopDataSource.reset();
assert.equal((await facilityStopDataSource.load("202608", null, 1)).status, "error");
assert.deepEqual(
    facilityStopCalls.map(describeRequest),
    ["facility"],
    "an http-403 facility stop must not be retried in the same page session"
);
facilityStopDataSource.stop();

// A facility switch while a fetched month is in flight must not write that month
// under the previous facility id, and stops acquisition without further requests.
const persistSwitchCalls = [];
const persistSwitchStore = createMemoryStore();
let persistSwitchHints = ["施設A（mock）"];
let releasePersistSwitchMonth = null;
const persistSwitchDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
    documentHost: {},
    legacySeedReader: createEmptyLegacyReader(),
    readFacilityContextHints: () => persistSwitchHints,
    schedule: (task) => setTimeout(task, 0),
    store: persistSwitchStore,
    transport: {
        read(request) {
            persistSwitchCalls.push(request);
            if (request.kind === "facility") {
                return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
            }
            if (request.yearMonth === "202609") {
                return new Promise((resolve) => {
                    releasePersistSwitchMonth = () => resolve(createRawPayload(request.yearMonth));
                });
            }
            return Promise.resolve(createRawPayload(request.yearMonth));
        }
    },
    wait: async () => undefined,
    windowHost: {}
});
assert.equal((await persistSwitchDataSource.load("202608", "20260810", 1)).status, "ready");
await waitUntil(() => releasePersistSwitchMonth !== null, "background month 202609 in flight");
persistSwitchHints = ["施設B（mock）"];
releasePersistSwitchMonth();
await waitForTerminalPhase(persistSwitchDataSource);
assert.equal(persistSwitchDataSource.snapshot()?.progress.phase, "stopped");
assert.equal(
    persistSwitchDataSource.snapshot()?.progress.stopReason,
    "facility-context-mismatch"
);
assert.deepEqual(Array.from(persistSwitchStore.records.values()).map(
    (record) => record.yearMonth
), ["202608"]);
assert.deepEqual(await persistSwitchDataSource.load("202608", "20260810", 1), {
    status: "error",
    reason: "facility-context-mismatch"
});
assert.equal(persistSwitchDataSource.snapshot(), null);
assert.deepEqual(await persistSwitchDataSource.load("202608", "20260810", 2), {
    status: "error",
    reason: "facility-context-mismatch"
});
assert.deepEqual(persistSwitchCalls.map(describeRequest), [
    "facility",
    "monthly:202608",
    "monthly:202609"
]);
persistSwitchDataSource.stop();

await checkRuntimeResumesAfterHide();
await checkRuntimeAppliesCompareChangedWhileLoading();
await checkRuntimeKeepsCompareChosenBeforePreferences();
await checkRuntimeHttpStopIsSticky();
await checkRuntimeFacilitySwitchStopsResume();

const [
    dataSourceSource,
    entrySource,
    fixtureHtml,
    fixtureEntrySource,
    legacyReaderSource,
    runtimeDomMutationSource,
    runtimeSource,
    storeSource,
    transportSource,
    viewSource
] = await Promise.all([
    readFile(new URL("../src/next/monthlyProgress/monthlyProgressDataSource.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/entry.ts", import.meta.url), "utf8"),
    readFile(new URL("../dev/fixtures/next-monthly-progress/index.html", import.meta.url), "utf8"),
    readFile(new URL("../src/next/dev/monthlyProgressFixtureEntry.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/monthlyProgress/monthlyProgressLegacySeedReader.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/runtimeDomMutation.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/monthlyProgress/monthlyProgressRuntime.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/monthlyProgress/monthlyProgressStore.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/live/nextReadTransport.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/monthlyProgress/monthlyProgressView.ts", import.meta.url), "utf8")
]);

assert.match(entrySource, /startNextMonthlyProgressRuntime/u);
assert.doesNotMatch(entrySource, /monthlyProgressFixture/u);
assert.doesNotMatch(entrySource, /fixture-mode/u);
assert.match(runtimeSource, /parseNextMonthlyProgressRoute/u);
assert.match(runtimeSource, /waiting-native-monthly-chart/u);
assert.match(runtimeSource, /visibilitychange/u);
assert.match(runtimeSource, /pageshow/u);
assert.match(runtimeSource, /removeNextMonthlyProgressArtifacts/u);
assert.match(runtimeSource, /renderNextMonthlyProgressLoadingState/u);
assert.match(runtimeSource, /ensureRoot\(target\);\s*const observedBatchDateKey/u);
assert.doesNotMatch(runtimeSource, /waiting-batch-date/u);
assert.match(runtimeSource, /revenue-assistant:next:monthly-progress:v1:/u);
assert.match(runtimeDomMutationSource, /data-ra-next-monthly-progress-root/u);
assert.match(viewSource, /販売客室数/u);
assert.match(viewSource, /販売単価/u);
assert.match(viewSource, /日次差分/u);
assert.match(viewSource, /比較年（表示月基準）/u);
assert.match(viewSource, /formatNextMonthlyProgressCompareLabel/u);
assert.match(viewSource, /月次データを準備しています/u);
assert.match(viewSource, /prefers-reduced-motion/u);
assert.match(viewSource, /positionViewportTooltip/u);
assert.match(viewSource, /pointermove/u);
assert.match(viewSource, /tabindex/u);
assert.match(viewSource, /@media \(max-width: 680px\)/u);
assert.match(fixtureHtml, /chart-content-numberOfRoomsSold-dateOfReservationBasis/u);
assert.match(fixtureHtml, /data-mock-route-away/u);
assert.match(fixtureEntrySource, /loading/u);
assert.match(fixtureEntrySource, /bootstrap-loading/u);
assert.match(fixtureEntrySource, /partial-failure/u);
assert.match(legacyReaderSource, /readExistingIndexedDbRecordsByPrimaryKeys/u);
assert.doesNotMatch(legacyReaderSource, /\.put\(|\.add\(|\.delete\(/u);
assert.match(storeSource, /store\.add\(record\)/u);
assert.doesNotMatch(storeSource, /store\.put\(|store\.delete\(|\.clear\(/u);
assert.match(dataSourceSource, /MONTHLY_PROGRESS_SESSION_REQUEST_LIMIT = 15/u);
assert.match(dataSourceSource, /MONTHLY_PROGRESS_MINIMUM_START_INTERVAL_MS = 100/u);
assert.match(dataSourceSource, /resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt/u);
assert.match(dataSourceSource, /batch-date-unavailable/u);
assert.match(dataSourceSource, /http-401/u);
assert.match(dataSourceSource, /http-403/u);
assert.match(dataSourceSource, /http-429/u);
assert.match(transportSource, /method: "GET"/u);
assert.doesNotMatch(transportSource, /method: "POST"/u);

console.log("Next monthly progress checks passed");

function createMemoryStore() {
    const records = new Map();
    return {
        records,
        async add(values) {
            let added = 0;
            for (const value of values) {
                if (!records.has(value.recordKey)) {
                    records.set(value.recordKey, value);
                    added += 1;
                }
            }
            return added;
        },
        async readByRecordKeys(recordKeys) {
            return recordKeys.flatMap((recordKey) => {
                const value = records.get(recordKey);
                return value === undefined ? [] : [value];
            });
        }
    };
}

function createEmptyLegacyReader() {
    return {
        async readExact() {
            return { status: "ready", records: [] };
        }
    };
}

function createRawPayload(yearMonth) {
    const payload = createCompactPayload(yearMonth);
    return {
        year_month: yearMonth,
        updated_at: payload.updatedAt,
        room_based: payload.roomBased.map(toRawPoint),
        sales_based: payload.salesBased.map(toRawPoint)
    };
}

function createCompactPayload(yearMonth) {
    const year = Number(yearMonth.slice(0, 4));
    const month = Number(yearMonth.slice(4, 6));
    const lastDay = String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0");
    const dates = [`${yearMonth}01`, `${yearMonth}${lastDay}`];
    return {
        yearMonth,
        updatedAt: "2026-08-10T12:00:00+09:00",
        roomBased: dates.map((date, index) => ({
            date,
            thisYearSum: 20 + (index * 60),
            lastYearSum: 18 + (index * 54)
        })),
        salesBased: dates.map((date, index) => ({
            date,
            thisYearSum: 240_000 + (index * 760_000),
            lastYearSum: 220_000 + (index * 680_000)
        }))
    };
}

function toRawPoint(point) {
    return {
        date: point.date,
        this_year_sum: point.thisYearSum,
        last_year_sum: point.lastYearSum
    };
}

function describeRequest(request) {
    return request.kind === "monthly-booking-curve"
        ? `monthly:${request.yearMonth}`
        : request.kind;
}

function createTestProgress(phase) {
    return {
        phase,
        targetYearMonths: [],
        processedCount: 0,
        failedCount: 0,
        currentYearMonth: null,
        networkRequestCount: 0,
        nextRecordCount: 0,
        classicSeedCount: 0,
        stopReason: null
    };
}

function createAbortableHold(signal, onStart) {
    let resolveSettled;
    const hold = {
        settled: new Promise((resolve) => {
            resolveSettled = resolve;
        })
    };
    const request = new Promise((_resolve, reject) => {
        const abort = () => {
            reject(new DOMException("aborted", "AbortError"));
            resolveSettled();
        };
        if (signal.aborted) {
            abort();
            return;
        }
        signal.addEventListener("abort", abort, { once: true });
    });
    onStart(hold);
    return request;
}

async function waitUntil(predicate, description) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        if (predicate()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`timed out waiting for ${description}`);
}

async function checkRuntimeResumesAfterHide() {
    const calls = [];
    const runtimeStore = createMemoryStore();
    let holdMonth = "202610";
    let inFlight = null;
    const runtimeDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
        documentHost: {},
        legacySeedReader: createEmptyLegacyReader(),
        readFacilityContextHints: () => ["施設A（mock）"],
        schedule: (task) => setTimeout(task, 0),
        store: runtimeStore,
        transport: {
            read(request, signal) {
                calls.push(request);
                if (request.kind === "facility") {
                    return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
                }
                if (request.yearMonth === holdMonth) {
                    holdMonth = null;
                    return createAbortableHold(signal, (hold) => {
                        inFlight = hold;
                    });
                }
                return Promise.resolve(createRawPayload(request.yearMonth));
            }
        },
        wait: async () => undefined,
        windowHost: {}
    });
    const harness = createRuntimeHarness({ dataSource: runtimeDataSource });
    await waitUntil(() => inFlight !== null, "runtime background month 202610 in flight");
    harness.documentHost.visibilityState = "hidden";
    harness.handle.reconcile();
    assert.equal(harness.state(), "suspended-hidden");
    await inFlight.settled;
    harness.documentHost.visibilityState = "visible";
    harness.handle.reconcile();
    await waitForTerminalPhase(runtimeDataSource);
    await waitUntil(() => harness.state() === "ready", "runtime ready after resume");
    assert.deepEqual(calls.map(describeRequest), [
        "facility",
        "monthly:202608",
        "monthly:202609",
        "monthly:202610",
        "monthly:202610",
        "monthly:202611",
        "monthly:202612"
    ]);
    assert.equal(runtimeStore.records.size, 5);
    // Re-showing a completed acquisition must not start another load.
    harness.documentHost.visibilityState = "hidden";
    harness.handle.reconcile();
    harness.documentHost.visibilityState = "visible";
    harness.handle.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.length, 7);
    harness.handle.stop();
}

async function checkRuntimeAppliesCompareChangedWhileLoading() {
    const controlled = createControlledDataSource();
    const harness = createRuntimeHarness({ dataSource: controlled });
    assert.deepEqual(controlled.calls.map((call) => call.compare), [1]);
    await controlled.resolveNext();
    harness.clickCompare(2);
    assert.deepEqual(controlled.calls.map((call) => call.compare), [1, 2]);
    harness.clickCompare(3);
    assert.deepEqual(
        controlled.calls.map((call) => call.compare),
        [1, 2],
        "a compare change while loading must wait for the pending load"
    );
    await controlled.resolveNext();
    assert.deepEqual(controlled.calls.map((call) => call.compare), [1, 2, 3]);
    await controlled.resolveNext();
    assert.deepEqual(controlled.calls.map((call) => call.compare), [1, 2, 3]);
    assert.equal(harness.storage.get(`${MONTHLY_PROGRESS_TEST_PREFERENCE_PREFIX}compare-years-ago`), "3");
    harness.handle.stop();
}

async function checkRuntimeKeepsCompareChosenBeforePreferences() {
    const controlled = createControlledDataSource();
    const storage = new Map([[`${MONTHLY_PROGRESS_TEST_PREFERENCE_PREFIX}compare-years-ago`, "2"]]);
    const harness = createRuntimeHarness({ dataSource: controlled, storage });
    assert.deepEqual(controlled.calls.map((call) => call.compare), [1]);
    controlled.publishSnapshot(1);
    await waitUntil(() => harness.hasCompareButton(3), "compare buttons rendered while loading");
    harness.clickCompare(3);
    await controlled.resolveNext();
    assert.deepEqual(
        controlled.calls.map((call) => call.compare),
        [1, 3],
        "a stored preference must not override a compare year chosen while loading"
    );
    assert.equal(storage.get(`${MONTHLY_PROGRESS_TEST_PREFERENCE_PREFIX}compare-years-ago`), "3");
    await controlled.resolveNext();
    assert.deepEqual(controlled.calls.map((call) => call.compare), [1, 3]);
    harness.handle.stop();
}

async function checkRuntimeHttpStopIsSticky() {
    const calls = [];
    let rejectCurrent = null;
    const runtimeDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
        documentHost: {},
        legacySeedReader: createEmptyLegacyReader(),
        readFacilityContextHints: () => ["施設A（mock）"],
        schedule: (task) => setTimeout(task, 0),
        store: createMemoryStore(),
        transport: {
            read(request) {
                calls.push(request);
                if (request.kind === "facility") {
                    return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
                }
                if (request.yearMonth === "202608") {
                    return new Promise((_resolve, reject) => {
                        rejectCurrent = () => reject(
                            new transportModule.NextReadHttpError("monthly-booking-curve", 429)
                        );
                    });
                }
                return Promise.resolve(createRawPayload(request.yearMonth));
            }
        },
        wait: async () => undefined,
        windowHost: {}
    });
    const harness = createRuntimeHarness({ dataSource: runtimeDataSource });
    await waitUntil(
        () => rejectCurrent !== null && harness.hasCompareButton(2),
        "current month in flight with compare buttons rendered"
    );
    // The compare change waits for the pending load, which then stops on 429.
    harness.clickCompare(2);
    rejectCurrent();
    await waitUntil(
        () => runtimeDataSource.snapshot()?.compareYearsAgo === 2,
        "compare 2 loaded after the 429 stop"
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(
        calls.map(describeRequest),
        ["facility", "monthly:202608"],
        "a compare change after an http-429 stop must not start requests"
    );
    assert.equal(harness.state(), "ready-stopped");
    const assertStopped = (compareYearsAgo) => {
        const snapshot = runtimeDataSource.snapshot();
        assert.equal(snapshot?.compareYearsAgo, compareYearsAgo);
        assert.equal(snapshot?.progress.phase, "stopped");
        assert.equal(snapshot?.progress.stopReason, "http-429");
    };
    assertStopped(2);
    harness.clickCompare(3);
    await waitUntil(
        () => runtimeDataSource.snapshot()?.compareYearsAgo === 3,
        "compare 3 re-rendered after the 429 stop"
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    assertStopped(3);
    const nextContextLoad = await runtimeDataSource.load("202609", "20260810", 1);
    assert.equal(nextContextLoad.status, "ready");
    assert.equal(nextContextLoad.snapshot.progress.phase, "stopped");
    assert.equal(nextContextLoad.snapshot.progress.stopReason, "http-429");
    runtimeDataSource.reset();
    assert.equal((await runtimeDataSource.load("202608", null, 1)).status, "error");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(
        calls.map(describeRequest),
        ["facility", "monthly:202608"],
        "an http-429 stop must block every later request in the page session"
    );
    harness.handle.stop();
}

async function checkRuntimeFacilitySwitchStopsResume() {
    const calls = [];
    const runtimeStore = createMemoryStore();
    const storeAdd = runtimeStore.add;
    let addCallsAfterSwitch = 0;
    let switched = false;
    runtimeStore.add = async (values) => {
        if (switched) {
            addCallsAfterSwitch += 1;
        }
        return storeAdd(values);
    };
    let hints = ["施設A（mock）"];
    let holdMonth = "202610";
    let inFlight = null;
    const runtimeDataSource = dataSourceModule.createNextMonthlyProgressDataSource({
        documentHost: {},
        legacySeedReader: createEmptyLegacyReader(),
        readFacilityContextHints: () => hints,
        schedule: (task) => setTimeout(task, 0),
        store: runtimeStore,
        transport: {
            read(request, signal) {
                calls.push(request);
                if (request.kind === "facility") {
                    return Promise.resolve({ yad_no: "fixture", name: "施設A（mock）" });
                }
                if (request.yearMonth === holdMonth) {
                    holdMonth = null;
                    return createAbortableHold(signal, (hold) => {
                        inFlight = hold;
                    });
                }
                return Promise.resolve(createRawPayload(request.yearMonth));
            }
        },
        wait: async () => undefined,
        windowHost: {}
    });
    const harness = createRuntimeHarness({ dataSource: runtimeDataSource });
    await waitUntil(() => inFlight !== null, "runtime background month 202610 in flight");
    harness.documentHost.visibilityState = "hidden";
    harness.handle.reconcile();
    await inFlight.settled;
    // Same route month and batch date, but the visible facility is now B.
    hints = ["施設B（mock）"];
    switched = true;
    const callCountBeforeShow = calls.length;
    const recordKeysBeforeShow = Array.from(runtimeStore.records.keys());
    harness.documentHost.visibilityState = "visible";
    harness.handle.reconcile();
    await waitUntil(
        () => harness.state() === "error-facility-context-mismatch",
        "runtime facility mismatch after re-show"
    );
    assert.equal(runtimeDataSource.snapshot(), null);
    harness.handle.reconcile();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(harness.state(), "error-facility-context-mismatch");
    assert.equal(calls.length, callCountBeforeShow);
    assert.deepEqual(calls.map(describeRequest), [
        "facility",
        "monthly:202608",
        "monthly:202609",
        "monthly:202610"
    ]);
    assert.equal(addCallsAfterSwitch, 0, "no store write after the facility switch");
    assert.deepEqual(Array.from(runtimeStore.records.keys()), recordKeysBeforeShow);
    harness.handle.stop();
}

function createControlledDataSource() {
    const calls = [];
    const listeners = new Set();
    let current = null;
    const createSnapshot = (compareYearsAgo) => ({
        facilityId: "yad:fixture",
        facilityLabel: "施設A（mock）",
        routeYearMonth: "202608",
        batchDateKey: "20260810",
        compareYearsAgo,
        records: [],
        progress: createTestProgress("complete")
    });
    return {
        calls,
        cancel() {},
        load(_routeYearMonth, _batchDateKey, compareYearsAgo) {
            if (current !== null) {
                current = createSnapshot(compareYearsAgo);
            }
            return new Promise((resolve) => {
                calls.push({ compare: compareYearsAgo, resolve, settled: false });
            });
        },
        publishSnapshot(compareYearsAgo) {
            current = createSnapshot(compareYearsAgo);
            for (const listener of listeners) {
                listener();
            }
        },
        async resolveNext() {
            const call = calls.find((candidate) => !candidate.settled);
            assert.ok(call !== undefined, "no pending controlled load");
            call.settled = true;
            current = createSnapshot(call.compare);
            call.resolve({ status: "ready", snapshot: current });
            await new Promise((resolve) => setTimeout(resolve, 0));
        },
        reset() {
            current = null;
        },
        snapshot() {
            return current;
        },
        stop() {
            listeners.clear();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        }
    };
}

function createRuntimeHarness({ dataSource: runtimeDataSource, storage = new Map() }) {
    installRuntimeTestGlobals();
    const registry = [];
    let stateValue = null;
    const parentElement = new globalThis.HTMLElement();
    parentElement.insertBefore = () => undefined;
    const chartContainer = new globalThis.HTMLElement();
    chartContainer.parentElement = parentElement;
    chartContainer.nextSibling = null;
    const chart = new globalThis.HTMLElement();
    chart.parentElement = chartContainer;
    const documentHost = {
        visibilityState: "visible",
        addEventListener() {},
        body: { innerText: "" },
        documentElement: {
            setAttribute(_name, value) {
                stateValue = value;
            }
        },
        createElement() {
            return createUniversalFake(registry);
        },
        getElementById() {
            return null;
        },
        head: createUniversalFake(registry),
        querySelector(selector) {
            return selector.includes("chart-content-numberOfRoomsSold") ? chart : null;
        },
        querySelectorAll() {
            return [];
        }
    };
    const windowHost = {
        addEventListener() {},
        clearTimeout,
        localStorage: {
            getItem: (key) => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, String(value))
        },
        location: { pathname: "/monthly-progress/2026-08" },
        setTimeout
    };
    const handle = runtimeModule.startNextMonthlyProgressRuntime(documentHost, windowHost, {
        dataSource: runtimeDataSource,
        resolveBatchDateKey: () => "20260810"
    });
    const findCompareButton = (compareYearsAgo) => registry.filter((element) => (
        element.__attributes.get("data-ra-next-monthly-progress-compare") === String(compareYearsAgo)
    )).at(-1);
    return {
        documentHost,
        handle,
        storage,
        state: () => stateValue,
        hasCompareButton: (compareYearsAgo) => findCompareButton(compareYearsAgo) !== undefined,
        clickCompare(compareYearsAgo) {
            const button = findCompareButton(compareYearsAgo);
            assert.ok(button !== undefined, `compare button ${compareYearsAgo} not rendered`);
            const clickListener = button.__listeners.find((entry) => entry.type === "click");
            assert.ok(clickListener !== undefined, `compare button ${compareYearsAgo} has no click listener`);
            clickListener.listener();
        }
    };
}

function installRuntimeTestGlobals() {
    if (globalThis.HTMLElement === undefined) {
        globalThis.HTMLElement = class FakeHTMLElement {};
    }
    if (globalThis.MutationObserver === undefined) {
        globalThis.MutationObserver = class FakeMutationObserver {
            observe() {}
            disconnect() {}
        };
    }
}

// A permissive DOM stand-in: unknown properties are callable fakes, attributes and
// listeners are recorded so tests can find and click rendered controls.
function createUniversalFake(registry) {
    const properties = new Map();
    const attributes = new Map();
    const listeners = [];
    const proxy = new Proxy(function fakeNode() {}, {
        apply() {
            return createUniversalFake(registry);
        },
        get(_target, key) {
            if (key === Symbol.toPrimitive) {
                return () => "";
            }
            if (key === Symbol.iterator) {
                return function* emptyIterator() {};
            }
            if (key === "then") {
                return undefined;
            }
            if (key === "__attributes") {
                return attributes;
            }
            if (key === "__listeners") {
                return listeners;
            }
            if (key === "setAttribute") {
                return (name, value) => {
                    attributes.set(name, String(value));
                };
            }
            if (key === "getAttribute") {
                return (name) => attributes.get(name) ?? null;
            }
            if (key === "hasAttribute") {
                return (name) => attributes.has(name);
            }
            if (key === "addEventListener") {
                return (type, listener) => {
                    listeners.push({ type, listener });
                };
            }
            if (!properties.has(key)) {
                properties.set(key, createUniversalFake(registry));
            }
            return properties.get(key);
        },
        set(_target, key, value) {
            properties.set(key, value);
            return true;
        }
    });
    registry.push(proxy);
    return proxy;
}

async function waitForTerminalPhase(dataSource) {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
        const phase = dataSource.snapshot()?.progress.phase;
        if (phase === "complete" || phase === "stopped") {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(
        `monthly progress data source did not reach a terminal phase; last phase: ${dataSource.snapshot()?.progress.phase ?? "missing"}`
    );
}
