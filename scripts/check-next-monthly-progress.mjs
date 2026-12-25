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
const figures = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressFigures.ts",
    import.meta.url
);
const chart = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressChart.ts",
    import.meta.url
);
const view = await importBundledTypeScript(
    "../src/next/monthlyProgress/monthlyProgressView.ts",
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
assert.equal(model.parseNextMonthlyProgressRoute("/monthly-progress/2026-08"), "202608");
assert.equal(model.parseNextMonthlyProgressRoute("/monthly-progress/2026-13"), null);
assert.equal(model.parseNextMonthlyProgressRoute("/analyze/2026-08-01"), null);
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

checkFigures();
checkScale();
checkLayout();
checkStoredYears();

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
assert.deepEqual(
    seedDataSource.snapshot()?.records.filter((record) => record.source === "classic-readonly-seed"),
    [classicSeed]
);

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

const [dataSourceSource, entrySource, legacyReaderSource, storeSource, transportSource] = await Promise.all([
    "../src/next/monthlyProgress/monthlyProgressDataSource.ts",
    "../src/next/entry.ts",
    "../src/next/monthlyProgress/monthlyProgressLegacySeedReader.ts",
    "../src/next/monthlyProgress/monthlyProgressStore.ts",
    "../src/next/live/nextReadTransport.ts"
].map((file) => readFile(new URL(file, import.meta.url), "utf8")));
assert.match(entrySource, /startNextMonthlyProgressRuntime\(document, window\)/u);
assert.doesNotMatch(entrySource, /monthlyProgressFixture/u);
assert.match(legacyReaderSource, /readExistingIndexedDbRecordsByPrimaryKeys/u);
assert.doesNotMatch(legacyReaderSource, /\.put\(|\.add\(|\.delete\(/u);
assert.match(storeSource, /store\.add\(record\)/u);
assert.doesNotMatch(storeSource, /store\.put\(|store\.delete\(|\.clear\(/u);
assert.match(dataSourceSource, /MONTHLY_PROGRESS_SESSION_REQUEST_LIMIT = 15/u);
assert.match(dataSourceSource, /MONTHLY_PROGRESS_MINIMUM_START_INTERVAL_MS = 100/u);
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

/** 100 rooms on the first day and 2 more on each day, against 90 rooms and 1 more in the year before. */
function createDailyRecord(yearMonth, { first, until }, changes = {}) {
    const last = new Date(Date.UTC(Number(yearMonth.slice(0, 4)), Number(yearMonth.slice(4)), 0));
    const points = [];
    for (let time = Date.parse(first), index = 0; time <= last.getTime(); time += 86_400_000, index += 1) {
        const date = new Date(time).toISOString().slice(0, 10);
        points.push({ date: date.replaceAll("-", ""), lastYearSum: 90 + index, thisYearSum: date <= until ? 100 + index * 2 : null });
    }
    const record = storeModule.createNextMonthlyProgressSnapshotRecord({
        batchDateKey: until.replaceAll("-", ""),
        facilityId: "yad:fixture",
        fetchedAt: `${until}T03:00:00.000Z`,
        payload: {
            roomBased: points,
            salesBased: points.map(({ date, lastYearSum, thisYearSum }) => ({
                date,
                lastYearSum: lastYearSum * 9_000,
                thisYearSum: thisYearSum === null ? null : thisYearSum * 10_000
            })),
            updatedAt: until,
            yearMonth
        },
        yearMonth
    });
    return { ...record, ...changes };
}

function buildMonths(records, batchDateKey, routeYearMonth, compareYearsAgo = 1) {
    return figures.buildMonthlyProgressMonths({ batchDateKey, compareYearsAgo, records, routeYearMonth });
}

function checkFigures() {
    const august = createDailyRecord("202608", { first: "2026-03-01", until: "2026-08-10" });
    const [month, ...others] = buildMonths([august], "20260810", "202608");
    // 10 August is the 163rd day of the records. The other year and the week end on 9 August, the last complete day.
    assert.deepEqual(month.figures, {
        price: { before: 9_000, now: 10_000 },
        rooms: { before: 90 + 161, now: 100 + 162 * 2 },
        sales: { before: 251 * 9_000, now: 424 * 10_000 },
        week: { before: 7, now: 424 - (100 + 154 * 2) }
    });
    assert.deepEqual([month.isNowRead, month.isBeforeRead, month.startsOn, month.yearMonth], [true, true, null, "202608"]);
    assert.deepEqual([month.days.length, month.days[0].daysAgo, month.days.at(-1).daysAgo], [91, 90, 0]);
    assert.equal(figures.readMonthlyProgressGap(month.days.at(-1), "rooms"), 424 - 251);
    assert.equal(figures.readMonthlyProgressGap(month.days.at(-2), "rooms"), (100 + 160 * 2) - (90 + 160), "every earlier day is complete in both years");
    assert.equal(figures.readMonthlyProgressGap(month.days[0], "rooms"), (100 + 71 * 2) - (90 + 71));
    assert.deepEqual(others.map(({ days, figures: values, isNowRead, yearMonth }) => [yearMonth, isNowRead, days.length, values.rooms.now]), [
        ["202609", false, 0, null], ["202610", false, 0, null], ["202611", false, 0, null], ["202612", false, 0, null]
    ], "a month that was not read must stay unknown");

    const classic = createDailyRecord("202608", { first: "2026-04-01", until: "2026-08-10" }, {
        fetchedAt: "2026-08-10T09:00:00.000Z", source: "classic-readonly-seed"
    });
    assert.equal(buildMonths([classic, august], "20260810", "202608")[0].figures.rooms.now, 424, "a record of this script outranks a newer Classic one");

    const [over] = buildMonths([createDailyRecord("202606", { first: "2026-01-01", until: "2026-08-10" })], "20260810", "202606");
    assert.deepEqual([over.figures.rooms, over.figures.week], [{ before: 270, now: 460 }, { before: 0, now: 0 }], "a month that is over stays as it ended");
    assert.deepEqual([over.days[0].daysAgo, over.days.at(-1).daysAgo], [90, 40]);

    const [young] = buildMonths([createDailyRecord("202612", { first: "2026-07-01", until: "2026-07-03" })], "20260703", "202612");
    assert.deepEqual([young.figures.rooms, young.figures.week, young.days.length], [{ before: 91, now: 104 }, { before: null, now: null }, 2]);
    const [unborn] = buildMonths([createDailyRecord("202701", { first: "2026-09-01", until: "2026-08-10" })], "20260810", "202701");
    assert.deepEqual([unborn.isNowRead, unborn.days.length, unborn.figures.rooms.now, unborn.startsOn], [true, 0, null, "9/2"], "a month without records says when it starts");

    // Both years are read eleven days before the end of February, which has 29 days in 2028.
    const leap = createDailyRecord("202802", { first: "2027-09-01", until: "2028-02-19" });
    const yearBefore = createDailyRecord("202702", { first: "2026-09-01", until: "2028-02-19" });
    const [february] = buildMonths([leap, yearBefore], "20280219", "202802", 2);
    assert.deepEqual(february.figures.rooms, { before: 90 + 169, now: 100 + 171 * 2 });
    const [withoutYearBefore] = buildMonths([leap], "20280219", "202802", 2);
    assert.deepEqual([withoutYearBefore.isBeforeRead, withoutYearBefore.figures.rooms], [false, { before: null, now: 442 }]);

    const withHole = structuredClone(august);
    withHole.payload.roomBased = withHole.payload.roomBased.filter(({ date }) => date !== "20260802");
    assert.equal(buildMonths([withHole], "20260810", "202608")[0].figures.week.now, 18, "a missing day keeps the total of the day before");

    const few = { daysAgo: 0, figures: { price: { before: 9_000, now: 20_000 }, rooms: { before: 9, now: 40 }, sales: { before: 1, now: 2 } } };
    assert.equal(figures.readMonthlyProgressGap(few, "price"), null, "a price of a few rooms must not stretch the chart");
    assert.equal(figures.readMonthlyProgressGap(few, "rooms"), 31);
    assert.deepEqual(
        [{ before: 200, now: 210 }, { before: 0, now: 5 }, { before: 5, now: -1 }, { before: null, now: 5 }].map(figures.readMonthlyProgressRatio),
        [105, null, null, null]
    );
    assert.deepEqual([0, 1].map((daysAgo) => figures.formatMonthlyProgressDay("20260301", daysAgo)), ["2/28", "2/27"], "a day is named after its last complete day");
}

function checkScale() {
    for (const [gaps, steps] of [[[-49, 119], [-50, 0, 50, 100]], [[-1700, 350], [-1500, -1000, -500, 0, 500]], [[0, 0], [-5, 0, 5]], [[-3, 2], [-5, 0, 5]], [[120, 480], [0, 200, 400]]]) {
        const scale = chart.resolveMonthlyProgressScale(gaps, 96);
        assert.deepEqual(scale.steps, steps, `a chart from ${gaps[0]} to ${gaps[1]} needs steps that can be read`);
        assert.ok(scale.lowest < Math.min(0, ...gaps) && scale.highest > Math.max(0, ...gaps));
    }
}

function checkLayout() {
    for (const [width, name, title] of [
        [1816, "前年", "前年同時期との差"], [1392, "前々年", "前々年同時期との差"], [1232, "前年", "前年との差"], [342, "3年前", "3年前との差"]
    ]) {
        const layout = view.resolveMonthlyProgressLayout(width, name);
        assert.equal(layout.gapTitle, title);
        assert.equal(layout.nameWidth + layout.monthWidth * 5, Math.max(width, 1129), "the list fills the page and never gets narrower than its numbers");
        assert.equal(layout.valueWidth + layout.gapWidth + layout.ratioWidth, layout.monthWidth);
        assert.ok(layout.valueWidth >= 57 && layout.ratioWidth >= 60 && layout.gapWidth >= title.length * 12 + 8, `every value must fit at ${width}px`);
    }
}

function checkStoredYears() {
    const values = new Map([["revenue-assistant:next:monthly-progress:v1:yad%3Afixture:compare-years-ago", "3"]]);
    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    assert.equal(runtimeModule.readMonthlyProgressYears(storage, "yad:fixture"), 3);
    assert.equal(runtimeModule.readMonthlyProgressYears(storage, "yad:other"), 1);
    runtimeModule.writeMonthlyProgressYears(storage, "yad:fixture", 2);
    assert.deepEqual([...values.values()], ["2"]);
    const refusing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
    assert.equal(runtimeModule.readMonthlyProgressYears(refusing, "yad:fixture"), 1);
    runtimeModule.writeMonthlyProgressYears(refusing, "yad:fixture", 2);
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
