import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { FakeIDBKeyRange, createFakeIndexedDb } from "./fake-indexed-db.mjs";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const model = await importBundledTypeScript(
    "../src/next/analyze/priceTrendComparisonModel.ts",
    import.meta.url
);
const dataSourceModule = await importBundledTypeScript(
    "../src/next/analyze/priceTrendComparisonDataSource.ts",
    import.meta.url
);
const runtime = await importBundledTypeScript(
    "../src/next/analyze/priceTrendComparisonRuntime.ts",
    import.meta.url
);
const view = await importBundledTypeScript(
    "../src/next/analyze/priceTrendComparisonView.ts",
    import.meta.url
);
const writerModule = await importBundledTypeScript(
    "../src/next/analyze/priceTrendCaptureWriter.ts",
    import.meta.url
);
const storeModule = await importBundledTypeScript(
    "../src/next/analyze/priceTrendCaptureStore.ts",
    import.meta.url
);
const transportModule = await importBundledTypeScript(
    "../src/next/live/nextReadTransport.ts",
    import.meta.url
);
const [
    entrySource,
    fixture,
    fixtureEntry,
    dataSourceSource,
    modelSource,
    runtimeSource,
    storeSource,
    viewSource,
    writerSource
] = await Promise.all([
    readFile(new URL("../src/next/entry.ts", import.meta.url), "utf8"),
    readFile(new URL("../dev/fixtures/next-analyze-price-trend/index.html", import.meta.url), "utf8"),
    readFile(
        new URL("../src/next/dev/analyzePriceTrendComparisonFixtureEntry.ts", import.meta.url),
        "utf8"
    ),
    readFile(new URL("../src/next/analyze/priceTrendComparisonDataSource.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/priceTrendComparisonModel.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/priceTrendComparisonRuntime.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/priceTrendCaptureStore.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/priceTrendComparisonView.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/priceTrendCaptureWriter.ts", import.meta.url), "utf8")
]);

assert.equal(runtime.parsePriceTrendComparisonAnalyzeStayDate("/analyze/2026-08-12"), "20260812");
assert.equal(runtime.parsePriceTrendComparisonAnalyzeStayDate("/analyze/2026-02-29"), null);
assert.equal(runtime.parsePriceTrendComparisonAnalyzeStayDate("/"), null);

const records = [
    ...[1, 2, 3, 4].flatMap((guestCount) => [
        createRecord({ guestCount, key: `${guestCount}-none`, mealType: "NONE" }),
        createRecord({
            guestCount,
            key: `${guestCount}-breakfast`,
            mealType: "BREAKFAST",
            priceOffset: 1_000
        }),
        createRecord({
            guestCount,
            key: `${guestCount}-twin`,
            mealType: "NONE",
            priceOffset: 700,
            roomType: "TWIN"
        })
    ]),
    createRecord({
        fetchedAt: "2026-07-22T00:00:00.000Z",
        guestCount: 2,
        key: "older-two",
        mealType: "NONE",
        priceOffset: 9_000
    }),
    { invalid: true }
];

const defaultResult = model.buildPriceTrendComparisonViewModel({
    facilityId: "yad:fixture",
    records,
    stayDate: "20260812"
});
assert.equal(defaultResult.status, "ready");
assert.equal(defaultResult.viewModel.comparisons.length, 4);
assert.equal(defaultResult.viewModel.usesSpecificRoomTypeAggregation, false);
assert.equal(defaultResult.viewModel.selectedRecordCount, 8);
assert.equal(defaultResult.viewModel.comparisons[1].latestLeadTimeDays, 1);
assert.equal(defaultResult.viewModel.comparisons[1].ownPrice, 15_400);
assert.equal(defaultResult.viewModel.comparisons[1].competitorMinPrice, 14_900);
assert.equal(defaultResult.viewModel.comparisons[1].gapFromCompetitor, 500);
assert.deepEqual(
    defaultResult.viewModel.availableFilters.roomTypes.slice(0, 5).map((option) => option.label),
    ["シングル", "ダブル", "ツイン", "トリプル", "フォース"]
);
assert.deepEqual(
    defaultResult.viewModel.availableFilters.mealTypes.map((option) => option.label),
    ["素泊まり", "朝食", "夕食", "朝夕食"]
);

const twinResult = model.buildPriceTrendComparisonViewModel({
    facilityId: "yad:fixture",
    filters: { roomType: "TWIN" },
    records,
    stayDate: "2026-08-12"
});
assert.equal(twinResult.status, "ready");
assert.equal(twinResult.viewModel.filters.roomType, "TWIN");
assert.equal(twinResult.viewModel.selectedRecordCount, 4);
assert.equal(twinResult.viewModel.comparisons[1].ownPrice, 16_100);
assert.equal(
    twinResult.viewModel.comparisons[1].points.every((point) => point.roomTypeLabel === "ツイン"),
    true
);
const doubleResult = model.buildPriceTrendComparisonViewModel({
    facilityId: "yad:fixture",
    filters: { roomType: "DOUBLE" },
    records,
    stayDate: "2026-08-12"
});
assert.equal(doubleResult.status, "ready");
assert.equal(doubleResult.viewModel.filters.roomType, "DOUBLE");
assert.equal(doubleResult.viewModel.selectedRecordCount, 0);
assert.equal(doubleResult.viewModel.hasAnyPoints, false);
const emptySeriesRecord = createRecord({
    guestCount: 1,
    key: "valid-empty-series",
    mealType: "NONE"
});
emptySeriesRecord.payload.yads = [];
const emptySeriesResult = model.buildPriceTrendComparisonViewModel({
    facilityId: "yad:fixture",
    records: [emptySeriesRecord],
    stayDate: "20260812"
});
assert.equal(emptySeriesResult.status, "ready");
assert.equal(emptySeriesResult.viewModel.hasAnyPoints, false);
assert.equal(emptySeriesResult.viewModel.availableFilters.roomTypes.length >= 5, true);
assert.deepEqual(
    model.buildPriceTrendComparisonViewModel({
        facilityId: "yad:fixture",
        records: [],
        stayDate: "20260812"
    }),
    { status: "empty", reason: "no-records" }
);

const transportRequests = [];
const seriesReads = [];
const dataSource = dataSourceModule.createPriceTrendComparisonDataSource({
    seriesReader: async (options) => {
        seriesReads.push(options);
        return options.databaseName === "revenue-assistant-price-trends"
            ? { status: "ready", records }
            : { status: "missing", reason: "database-missing" };
    },
    transport: {
        async read(request) {
            transportRequests.push(request);
            return { yad_no: "fixture", name: "施設A（mock）" };
        }
    },
    windowHost: {}
});
const loaded = await dataSource.load("2026-08-12");
assert.equal(loaded.status, "ready");
assert.deepEqual(transportRequests, [{ kind: "facility" }]);
assert.equal(seriesReads.length, 2);
assert.deepEqual(
    seriesReads.map((options) => options.databaseName).sort(),
    ["revenue-assistant-next-price-trends", "revenue-assistant-price-trends"]
);
assert.equal(seriesReads.every((options) => options.databaseVersion === 1), true);
assert.equal(seriesReads.every((options) => options.storeName === "price-trend-records"), true);
assert.equal(seriesReads.every((options) => options.indexName === "facility-stayDate"), true);
assert.equal(
    seriesReads.every((options) => (
        options.key[0] === "yad:fixture" && options.key[1] === "20260812"
    )),
    true
);
dataSource.stop();
assert.equal((await dataSource.load("20260812")).reason, "aborted");

const invalidFacilityDataSource = dataSourceModule.createPriceTrendComparisonDataSource({
    seriesReader: async () => {
        throw new Error("invalid facility must not read IndexedDB");
    },
    transport: {
        async read() {
            return { yad_no: "fixture" };
        }
    },
    windowHost: {}
});
assert.equal(
    (await invalidFacilityDataSource.load("20260812")).reason,
    "facility-response-invalid"
);
invalidFacilityDataSource.stop();

const captureNow = new Date("2026-07-23T01:00:00.000Z");
const completeSameDayRecords = createCompleteDefaultRecords({
    fetchedAt: captureNow.toISOString(),
    stayDate: "20260812"
});
const skipRequests = [];
const skipWriter = writerModule.createPriceTrendCaptureWriter({
    now: () => captureNow,
    transport: {
        async read(request) {
            skipRequests.push(request);
            throw new Error("complete same-day records must skip network");
        }
    },
    windowHost: {}
});
const skipResult = await skipWriter.capture({
    existingRecords: completeSameDayRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(skipResult.status, "skipped");
assert.equal(skipResult.reason, "already-stored");
assert.equal(skipResult.hasPriceData, true);
assert.equal(skipResult.records.length, 16);
assert.equal(skipRequests.length, 0);
skipWriter.stop();

const partialRecords = completeSameDayRecords.slice(0, -1);
const captureRequests = [];
const captureStoreWrites = [];
const captureStore = {
    async addAndPrune(recordsToStore, retentionWindow) {
        captureStoreWrites.push({ records: recordsToStore, retentionWindow });
        return {
            addedCount: recordsToStore.length,
            deletedCount: 0,
            records: recordsToStore
        };
    },
    async readByFacilityStayDate() {
        return [];
    }
};
const captureWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: captureStore,
    transport: {
        async read(request) {
            captureRequests.push(request);
            if (request.kind === "competitors") {
                return [{ yad_no: "competitor-a", name: "競合A（mock）" }];
            }
            if (request.kind === "price-trends") {
                return createPriceTrendApiResponse(request);
            }
            throw new Error(`unexpected request kind: ${request.kind}`);
        }
    },
    windowHost: { indexedDB: {} }
});
const captureResult = await captureWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(captureResult.status, "stored");
assert.equal(captureResult.requestedCount, 1);
assert.equal(captureResult.addedCount, 1);
assert.equal(captureResult.hasPriceData, true);
assert.deepEqual(captureRequests.map((request) => request.kind), ["competitors", "price-trends"]);
assert.equal(captureStoreWrites.length, 1);
assert.equal(captureStoreWrites[0].records.length, 1);
assert.deepEqual(captureStoreWrites[0].retentionWindow, {
    minStayDate: "20260723",
    maxStayDate: "20261020"
});
const capturedRecord = captureStoreWrites[0].records[0];
assert.equal(capturedRecord.schemaVersion, "price_trend:v1");
assert.equal(capturedRecord.endpoint, "/api/v1/price_trends");
assert.equal(capturedRecord.query, null);
assert.equal(capturedRecord.roomType, null);
assert.equal(capturedRecord.scope.source, "next-price-trends-tab");
assert.equal(capturedRecord.payload.stayDate, "20260812");
assert.equal(capturedRecord.facilities.length, 2);
assert.equal(
    capturedRecord.recordKey,
    "next-price-trend|facility:yad:fixture|stayDate:20260812|guest:4"
    + "|meal:BREAKFAST_DINNER|room:unspecified|observedOn:2026-07-23"
);
const secondCapture = await captureWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(secondCapture.status, "skipped");
assert.equal(secondCapture.reason, "already-stored");
assert.equal(captureRequests.length, 2);
captureWriter.stop();

const roomCaptureRequests = [];
const roomCaptureWrites = [];
let activeRoomPriceRequests = 0;
let maxConcurrentRoomPriceRequests = 0;
const roomCaptureWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune(recordsToStore) {
            roomCaptureWrites.push(recordsToStore);
            return {
                addedCount: recordsToStore.length,
                deletedCount: 0,
                records: recordsToStore
            };
        },
        async readByFacilityStayDate() {
            return [];
        }
    },
    transport: {
        async read(request) {
            roomCaptureRequests.push(request);
            if (request.kind === "competitors") {
                return [{ yad_no: "competitor-a", name: "競合A（mock）" }];
            }
            activeRoomPriceRequests += 1;
            maxConcurrentRoomPriceRequests = Math.max(
                maxConcurrentRoomPriceRequests,
                activeRoomPriceRequests
            );
            await new Promise((resolve) => setTimeout(resolve, 1));
            activeRoomPriceRequests -= 1;
            return createPriceTrendApiResponse(request);
        }
    },
    windowHost: { indexedDB: {} }
});
const roomCaptureResult = await roomCaptureWriter.capture({
    existingRecords: completeSameDayRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    roomType: "TWIN",
    stayDate: "20260812"
});
assert.equal(roomCaptureResult.status, "stored");
assert.equal(roomCaptureResult.requestedCount, 16);
assert.equal(roomCaptureWrites.length, 1);
assert.equal(roomCaptureWrites[0].length, 16);
assert.equal(maxConcurrentRoomPriceRequests, 2);
assert.equal(roomCaptureWrites[0].every((record) => record.roomType === "TWIN"), true);
assert.equal(roomCaptureWrites[0].every((record) => record.roomTypeLabel === "ツイン"), true);
assert.equal(
    roomCaptureRequests.filter((request) => request.kind === "price-trends").every(
        (request) => request.roomType === "TWIN"
    ),
    true
);
assert.match(roomCaptureWrites[0][0].recordKey, /\|room:TWIN\|/u);
const repeatedRoomCapture = await roomCaptureWriter.capture({
    existingRecords: completeSameDayRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    roomType: "TWIN",
    stayDate: "20260812"
});
assert.equal(repeatedRoomCapture.status, "skipped");
assert.equal(repeatedRoomCapture.reason, "already-stored");
assert.equal(roomCaptureRequests.length, 17);
roomCaptureWriter.stop();

const priceTrendUrl = transportModule.buildNextReadUrl({
    kind: "price-trends",
    mealType: "BREAKFAST_DINNER",
    numGuests: 4,
    roomType: null,
    stayDate: "20260812",
    yadNos: ["fixture", "competitor-a"]
}, "https://ra.jalan.net");
assert.equal(priceTrendUrl.pathname, "/api/v1/price_trends");
assert.equal(priceTrendUrl.searchParams.get("stay_date"), "20260812");
assert.equal(priceTrendUrl.searchParams.get("num_guests"), "4");
assert.equal(priceTrendUrl.searchParams.get("meal_type"), "BREAKFAST_DINNER");
assert.deepEqual(priceTrendUrl.searchParams.getAll("yad_nos[]"), ["fixture", "competitor-a"]);
assert.equal(priceTrendUrl.searchParams.has("room_type_options[]"), false);
const roomPriceTrendUrl = transportModule.buildNextReadUrl({
    kind: "price-trends",
    mealType: "NONE",
    numGuests: 2,
    roomType: "TWIN",
    stayDate: "20260812",
    yadNos: ["fixture", "competitor-a"]
}, "https://ra.jalan.net");
assert.deepEqual(roomPriceTrendUrl.searchParams.getAll("room_type_options[]"), ["TWIN"]);

const outOfRangeWriter = writerModule.createPriceTrendCaptureWriter({
    now: () => captureNow,
    transport: {
        async read() {
            throw new Error("out-of-range capture must not use network");
        }
    },
    windowHost: {}
});
const outOfRange = await outOfRangeWriter.capture({
    existingRecords: [],
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20261021"
});
assert.equal(outOfRange.status, "skipped");
assert.equal(outOfRange.reason, "out-of-range");
outOfRangeWriter.stop();

let invalidStoreWriteCount = 0;
const invalidWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune() {
            invalidStoreWriteCount += 1;
            return { addedCount: 0, deletedCount: 0, records: [] };
        },
        async readByFacilityStayDate() {
            return [];
        }
    },
    transport: {
        async read(request) {
            if (request.kind === "competitors") {
                return [];
            }
            return {
                ...createPriceTrendApiResponse(request),
                stay_date: "20260813"
            };
        }
    },
    windowHost: { indexedDB: {} }
});
const invalidResponse = await invalidWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(invalidResponse.status, "error");
assert.equal(invalidResponse.reason, "price-trends-response-invalid");
assert.equal(invalidStoreWriteCount, 0);
invalidWriter.stop();

const corruptCompleteRecords = structuredClone(completeSameDayRecords);
corruptCompleteRecords.at(-1).payload.stayDate = "20260813";
const corruptRecordRequests = [];
const corruptRecordWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune(recordsToStore) {
            return {
                addedCount: recordsToStore.length,
                deletedCount: 0,
                records: recordsToStore
            };
        },
        async readByFacilityStayDate() {
            return [];
        }
    },
    transport: {
        async read(request) {
            corruptRecordRequests.push(request);
            return request.kind === "competitors"
                ? []
                : createPriceTrendApiResponse(request);
        }
    },
    windowHost: { indexedDB: {} }
});
const corruptRecordResult = await corruptRecordWriter.capture({
    existingRecords: corruptCompleteRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(corruptRecordResult.status, "stored");
assert.equal(corruptRecordResult.requestedCount, 1);
assert.deepEqual(
    corruptRecordRequests.map((request) => request.kind),
    ["competitors", "price-trends"]
);
corruptRecordWriter.stop();

let requestFailureStoreWriteCount = 0;
const requestFailureWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune() {
            requestFailureStoreWriteCount += 1;
            return { addedCount: 0, deletedCount: 0, records: [] };
        },
        async readByFacilityStayDate() {
            return [];
        }
    },
    transport: {
        async read() {
            throw new Error("fixture request failure");
        }
    },
    windowHost: { indexedDB: {} }
});
const requestFailure = await requestFailureWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(requestFailure.status, "error");
assert.equal(requestFailure.reason, "request-failed");
assert.equal(requestFailureStoreWriteCount, 0);
requestFailureWriter.stop();

let abortRequestStartedResolve;
const abortRequestStarted = new Promise((resolve) => {
    abortRequestStartedResolve = resolve;
});
let abortObserved = false;
let abortStoreWriteCount = 0;
const abortWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune() {
            abortStoreWriteCount += 1;
            return { addedCount: 0, deletedCount: 0, records: [] };
        },
        async readByFacilityStayDate() {
            return [];
        }
    },
    transport: {
        async read(request, signal) {
            if (request.kind === "competitors") {
                return [];
            }
            abortRequestStartedResolve();
            return new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => {
                    abortObserved = true;
                    reject(new DOMException("fixture abort", "AbortError"));
                }, { once: true });
            });
        }
    },
    windowHost: { indexedDB: {} }
});
const abortCapture = abortWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
await abortRequestStarted;
abortWriter.cancel();
const abortedResult = await abortCapture;
assert.equal(abortedResult.status, "error");
assert.equal(abortedResult.reason, "aborted");
assert.equal(abortObserved, true);
assert.equal(abortStoreWriteCount, 0);
abortWriter.stop();

const noPriceWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune(recordsToStore) {
            return {
                addedCount: recordsToStore.length,
                deletedCount: 0,
                records: recordsToStore
            };
        },
        async readByFacilityStayDate() {
            return [];
        }
    },
    transport: {
        async read(request) {
            if (request.kind === "competitors") {
                return [];
            }
            return {
                ...createPriceTrendApiResponse(request),
                yads: []
            };
        }
    },
    windowHost: { indexedDB: {} }
});
const noPriceResult = await noPriceWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(noPriceResult.status, "stored");
assert.equal(noPriceResult.hasPriceData, false);
assert.equal(noPriceResult.addedCount, 1);
noPriceWriter.stop();

const storageFailureWriter = writerModule.createPriceTrendCaptureWriter({
    lockRunner: async (_lockName, _signal, run) => run(),
    now: () => captureNow,
    store: {
        async addAndPrune() {
            throw new Error("must not write after read failure");
        },
        async readByFacilityStayDate() {
            throw new Error("fixture storage failure");
        }
    },
    transport: {
        async read() {
            throw new Error("storage failure must precede network");
        }
    },
    windowHost: { indexedDB: {} }
});
const storageFailure = await storageFailureWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(storageFailure.status, "error");
assert.equal(storageFailure.reason, "storage-failed");
storageFailureWriter.stop();

const unavailableWriter = writerModule.createPriceTrendCaptureWriter({
    now: () => captureNow,
    windowHost: {}
});
const unavailable = await unavailableWriter.capture({
    existingRecords: partialRecords,
    facilityId: "yad:fixture",
    facilityLabel: "施設A（mock）",
    stayDate: "20260812"
});
assert.equal(unavailable.status, "unavailable");
assert.equal(unavailable.reason, "indexeddb-unavailable");
unavailableWriter.stop();

const pruneRecords = [
    createRecord({
        fetchedAt: "2026-07-23T01:00:00.000Z",
        guestCount: 1,
        key: "current",
        mealType: "NONE",
        stayDate: "20260812"
    }),
    createRecord({
        fetchedAt: "2026-07-22T01:00:00.000Z",
        guestCount: 1,
        key: "older-same-scope",
        mealType: "NONE",
        stayDate: "20260812"
    }),
    createRecord({
        fetchedAt: "2026-07-22T01:00:00.000Z",
        guestCount: 2,
        key: "past-stay",
        mealType: "NONE",
        stayDate: "20260722"
    }),
    createRecord({
        fetchedAt: "2026-07-23T01:00:00.000Z",
        guestCount: 3,
        key: "too-far",
        mealType: "NONE",
        stayDate: "20261021"
    })
];
const pruneKeys = storeModule.selectNextPriceTrendPruneKeys(pruneRecords, {
    minStayDate: "20260723",
    maxStayDate: "20261020"
});
assert.deepEqual(
    Array.from(pruneKeys).sort(),
    ["older-same-scope", "past-stay", "too-far"]
);
assert.equal(storeModule.NEXT_PRICE_TREND_DB_NAME, "revenue-assistant-next-price-trends");
assert.equal(storeModule.NEXT_PRICE_TREND_DB_VERSION, 1);
assert.equal(storeModule.NEXT_PRICE_TREND_STORE_NAME, "price-trend-records");
assert.equal(storeModule.NEXT_PRICE_TREND_RETENTION_LIMIT, 11_520);
assert.equal(storeModule.NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT, 16);

await checkClassicPriceTrendHistoryBeyondSeriesLimit();
await checkSmallPriceTrendSeriesReadsEveryRecord();
await checkKeyBasedPruneMatchesRecordBasedPrune();
await checkCaptureStorePrunesFromKeys();
await checkRuntimeResumesInterruptedCapturesOnce();

const styles = view.getPriceTrendComparisonStyles();
assert.match(styles, /data-ra-next-price-trend-panels/u);
assert.match(styles, /grid-template-columns: minmax\(0, 1fr\)/u);
assert.match(styles, /@media \(max-width: 680px\)/u);
assert.match(styles, /max-width: calc\(100vw - 16px\)/u);
assert.match(styles, /min-height: 44px/u);
assert.match(styles, /max-width: 760px/u);
assert.match(styles, /background: transparent/u);
assert.match(styles, /data-ra-next-price-trend-guide/u);
assert.match(styles, /data-ra-next-price-trend-hitbox-active/u);
assert.match(styles, /data-ra-next-price-trend-delta="positive"\] \{ color: #176b63; \}/u);
assert.match(styles, /data-ra-next-price-trend-delta="negative"\] \{ color: #9b3d1c; \}/u);
assert.match(styles, /cursor: crosshair/u);
assert.match(viewSource, /PRICE_TREND_COMPARISON_GUEST_COUNTS/u);
assert.match(viewSource, /createPriceConditionFilters/u);
assert.match(viewSource, /getPriceConditionFilterStyles/u);
assert.match(viewSource, /getPriceComparisonDeltaStyles/u);
assert.match(viewSource, /getPriceComparisonDeltaTone/u);
assert.match(viewSource, /formatPriceComparisonSignedPrice/u);
assert.match(modelSource, /formatPriceConditionRoomType/u);
assert.match(modelSource, /formatPriceConditionMealType/u);
assert.match(viewSource, /data-ra-next-price-trend-panel/u);
assert.match(viewSource, /\$\{guestCount\}名 最安値/u);
assert.match(viewSource, /保存状態 \$\{formatCaptureStatus\(captureStatus\)\}/u);
assert.match(viewSource, /\["施設", "部屋タイプ", "価格", "前回差分", "自社との差"\]/u);
assert.match(viewSource, /guide\.setAttribute\(PRICE_TREND_COMPARISON_GUIDE_ATTRIBUTE/u);
assert.match(viewSource, /setActiveHitbox\(hitboxes, hitbox\)/u);
assert.match(viewSource, /positionTooltip\(tooltip, x, width, event\.clientX\)/u);
assert.doesNotMatch(viewSource, /createElementNS\("http:\/\/www\.w3\.org\/2000\/svg", "title"\)/u);
assert.match(viewSource, /svg\.setAttribute\("aria-label", `\$\{comparison\.guestCount\}名の施設別90日価格推移`\)/u);
assert.match(viewSource, /description\.id = `ra-next-price-trend-chart-description-\$\{comparison\.guestCount\}`/u);
assert.match(viewSource, /svg\.setAttribute\("aria-describedby", description\.id\)/u);
assert.match(viewSource, /showGuide\(guide, x\)/u);
assert.match(viewSource, /positionViewportTooltip\(tooltip, \{/u);
assert.match(viewSource, /anchorClientX: cursorClientX \?\? chartViewportLeft \+ x \* scale/u);
assert.match(viewSource, /preferredClientTop: \(chartRect\?\.top \?\? panelRect\?\.top \?\? 0\) \+ 28/u);
assert.doesNotMatch(viewSource, /panelConstrainedLeft|const xInPanel/u);
assert.match(styles, /max-width: min\(560px, calc\(100vw - 16px\)\)/u);
assert.match(styles, /position: fixed/u);
assert.match(fixture, /data-transformed-host/u);
assert.doesNotMatch(viewSource, /circle\.setAttribute\("r", facility\.isOwn/u);
assert.doesNotMatch(viewSource, /createGuestSummaries|data-ra-next-price-trend-summaries/u);
assert.doesNotMatch(viewSource, /price-trend-eyebrow|price-trend-capture|左が90日前側/u);
assert.doesNotMatch(runtimeSource, /selectedGuestCount|PRICE_TREND_COMPARISON_GUEST_ATTRIBUTE/u);
assert.match(entrySource, /startPriceTrendComparisonRuntime\(document, window\)/u);
assert.match(runtimeSource, /price-trends-content/u);
assert.match(runtimeSource, /hasLiveFacilityContextLabel/u);
assert.match(runtimeSource, /createPriceTrendCaptureWriter/u);
assert.match(runtimeSource, /writer\?\.cancel/u);
assert.match(runtimeSource, /if \(kind === "roomType"\)/u);
assert.match(runtimeSource, /startCapture\(filters\.roomType\)/u);
assert.match(runtimeSource, /roomType,/u);
assert.match(fixture, /data-testid="price-trends-content"/u);
assert.match(fixture, /data-mock-native-chart/u);
assert.match(fixture, /data-mock-route-away/u);
assert.match(fixtureEntry, /createFixtureDataSource/u);
assert.match(fixtureEntry, /state === "empty"/u);
assert.match(fixtureEntry, /state === "error"/u);
assert.match(fixtureEntry, /state === "partial" \? 4 : null/u);
assert.match(fixtureEntry, /writer: null/u);
assert.match(storeSource, /revenue-assistant-next-price-trends/u);
assert.match(storeSource, /store\.add\(record\)/u);
assert.match(storeSource, /store\.delete\(recordKey\)/u);
assert.match(writerSource, /PRICE_TREND_CAPTURE_CONCURRENCY = 2/u);
assert.match(writerSource, /NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT/u);
assert.match(writerSource, /PRICE_TREND_CAPTURE_ROOM_TYPES/u);
assert.match(writerSource, /roomType: options\.roomType/u);
assert.match(writerSource, /locks\.request\(lockName, \{ mode: "exclusive", signal \}, run\)/u);

for (const source of [dataSourceSource, modelSource, runtimeSource, storeSource, writerSource]) {
    assert.doesNotMatch(source, /priceTrendStore|src\/main|from\s+["'][^"']*main/u);
}
for (const source of [dataSourceSource, modelSource, runtimeSource]) {
    assert.doesNotMatch(source, /\/api\/v1\/price_trends/u);
    assert.doesNotMatch(source, /\bfetch\s*\(/u);
}
for (const source of [dataSourceSource, runtimeSource, writerSource]) {
    assert.doesNotMatch(source, /(?:store|database|indexedDB)\.(?:put|clear)\(|deleteDatabase/u);
}

console.log("Next Analyze 90-day price trend checks passed");

async function checkRuntimeResumesInterruptedCapturesOnce() {
    const runtimeBundle = await build({
        bundle: true,
        format: "iife",
        globalName: "PriceTrendRuntimeFixture",
        platform: "browser",
        stdin: {
            contents: 'export * from "./src/next/analyze/priceTrendComparisonRuntime.ts";',
            loader: "ts",
            resolveDir: fileURLToPath(new URL("../", import.meta.url))
        },
        target: "chrome120",
        write: false
    });
    // A stored TWIN record makes the room-type filter button available.
    const records = [
        createRecord({ guestCount: 1, key: "1-none", mealType: "NONE" }),
        createRecord({ guestCount: 1, key: "1-twin", mealType: "NONE", roomType: "TWIN" })
    ];
    const browser = await launchPriceTrendRuntimeBrowser();
    try {
        const page = await browser.newPage();
        await page.route("http://price-trend-runtime.test/", (route) => route.fulfill({
            body: `<!doctype html><html><head><meta charset="utf-8"></head><body><header><button>施設A（mock）</button></header>
<main><div data-testid="price-trends-content" style="min-height:40px">native</div></main></body></html>`,
            contentType: "text/html; charset=utf-8"
        }));
        await page.goto("http://price-trend-runtime.test/");
        await page.addScriptTag({ content: runtimeBundle.outputFiles[0].text });
        const result = await page.evaluate(async (seedRecords) => {
            const wait = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));
            const content = globalThis.document.querySelector('[data-testid="price-trends-content"]');
            const captures = [];
            let pending = null;
            const writer = {
                cancel() {
                    pending?.resolve({ status: "error", reason: "aborted" });
                    pending = null;
                },
                capture(options) {
                    captures.push(options.roomType ?? "unspecified");
                    return new Promise((resolve) => { pending = { resolve }; });
                },
                stop() {}
            };
            const dataSource = {
                cancel() {},
                async load() {
                    return {
                        contextKey: "yad:fixture|20260812",
                        facilityId: "yad:fixture",
                        facilityLabel: "施設A（mock）",
                        records: seedRecords,
                        status: "ready"
                    };
                },
                reset() {},
                stop() {}
            };
            const finish = () => {
                pending?.resolve({
                    status: "stored",
                    addedCount: 0,
                    deletedCount: 0,
                    hasPriceData: true,
                    records: [],
                    requestedCount: 0
                });
                pending = null;
            };
            const hide = async () => { content.hidden = true; await wait(50); };
            const show = async () => { content.hidden = false; await wait(50); };
            const handle = globalThis.PriceTrendRuntimeFixture.startPriceTrendComparisonRuntime(
                globalThis.document,
                globalThis.window,
                { dataSource, resolveStayDate: () => "20260812", writer }
            );
            await wait(50);
            const afterStart = captures.slice();
            // Hidden twice in the middle of the unspecified capture: one resume, then no more.
            await hide();
            await show();
            const afterFirstResume = captures.slice();
            await hide();
            await show();
            const afterSecondInterruption = captures.slice();
            const statusText = globalThis.document.body.textContent ?? "";
            // Select TWIN, interrupt its capture, and come back: the selected room resumes.
            globalThis.document.querySelector(
                '[data-ra-next-price-trend-filter-kind="roomType"][data-ra-next-price-trend-filter-value="TWIN"]'
            )?.dispatchEvent(new globalThis.MouseEvent("click", { bubbles: true }));
            await wait(50);
            const afterSelect = captures.slice();
            await hide();
            await show();
            const afterRoomResume = captures.slice();
            finish();
            await wait(20);
            handle.stop();
            return { afterFirstResume, afterRoomResume, afterSecondInterruption, afterSelect, afterStart, statusText };
        }, records);
        assert.deepEqual(result.afterStart, ["unspecified"]);
        assert.deepEqual(
            result.afterFirstResume,
            ["unspecified", "unspecified"],
            "a capture interrupted by hiding the surface must resume once"
        );
        assert.deepEqual(
            result.afterSecondInterruption,
            ["unspecified", "unspecified"],
            "repeated interruptions must not keep re-reading the same scopes"
        );
        assert.match(result.statusText, /取得失敗/u, "an abandoned capture must not stay checking");
        assert.doesNotMatch(result.statusText, /保存状況を確認中/u);
        assert.deepEqual(result.afterSelect, ["unspecified", "unspecified", "TWIN"]);
        assert.deepEqual(
            result.afterRoomResume,
            ["unspecified", "unspecified", "TWIN", "TWIN"],
            "the selected room type must resume when the surface returns"
        );
    } finally {
        await browser.close();
    }
}

async function launchPriceTrendRuntimeBrowser() {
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
    assert.notEqual(executablePaths.length, 0, "no Chromium or Chrome executable found for price trend runtime fixture");
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}

function installFakeIndexedDb() {
    const indexedDB = createFakeIndexedDb();
    globalThis.window = { indexedDB };
    globalThis.IDBKeyRange = FakeIDBKeyRange;
    return indexedDB;
}

function uninstallFakeIndexedDb() {
    delete globalThis.window;
    delete globalThis.IDBKeyRange;
}

function buildClassicPriceTrendKey({ fetchedAt, guestCount, mealType, roomType, stayDate }) {
    return [
        "yad:fixture",
        stayDate,
        `guest:${guestCount}`,
        `meal:${mealType}`,
        `room:${roomType ?? "unspecified"}`,
        fetchedAt
    ].join("|");
}

async function checkClassicPriceTrendHistoryBeyondSeriesLimit() {
    const indexedDB = installFakeIndexedDb();
    try {
        // Classic appends one record per scope per full fetch and never deletes. 32 scopes
        // fetched 20 times put 640 records under one stay date, beyond the 512-record read.
        const scopes = [];
        for (const guestCount of [1, 2, 3, 4]) {
            for (const mealType of ["BREAKFAST", "BREAKFAST_DINNER", "DINNER", "NONE"]) {
                for (const roomType of [null, "TWIN"]) {
                    scopes.push({ guestCount, mealType, roomType });
                }
            }
        }
        const fetches = Array.from({ length: 20 }, (_, index) => (
            new Date(Date.UTC(2026, 5, 1 + index, 1)).toISOString()
        ));
        const newestFetchedAt = fetches.at(-1);
        const classicRecords = [];
        for (const fetchedAt of fetches) {
            for (const [scopeIndex, scope] of scopes.entries()) {
                classicRecords.push(createRecord({
                    ...scope,
                    fetchedAt,
                    key: buildClassicPriceTrendKey({ ...scope, fetchedAt, stayDate: "20260812" }),
                    priceOffset: fetchedAt === newestFetchedAt ? 50 + scopeIndex : 0,
                    stayDate: "20260812"
                }));
            }
        }
        // Another stay date of the same facility must not leak into the read.
        classicRecords.push(createRecord({
            fetchedAt: "2026-07-01T00:00:00.000Z",
            guestCount: 1,
            key: buildClassicPriceTrendKey({
                fetchedAt: "2026-07-01T00:00:00.000Z",
                guestCount: 1,
                mealType: "NONE",
                roomType: null,
                stayDate: "20260813"
            }),
            mealType: "NONE",
            stayDate: "20260813"
        }));
        indexedDB.seed({
            name: "revenue-assistant-price-trends",
            version: 1,
            storeName: "price-trend-records",
            keyPath: "recordKey",
            indexes: { "facility-stayDate": ["facilityId", "stayDate"] },
            records: classicRecords
        });
        const sameStayDateKeys = classicRecords
            .filter((record) => record.stayDate === "20260812")
            .map((record) => record.recordKey)
            .sort();
        assert.equal(sameStayDateKeys.length, 640);
        const firstPage = new Set(sameStayDateKeys.slice(0, 512).map((key) => key.split("|").slice(0, 5).join("|")));
        assert.equal(
            firstPage.size < scopes.length,
            true,
            "fixture must reproduce the scope loss of a plain 512-record getAll"
        );

        const dataSource = dataSourceModule.createPriceTrendComparisonDataSource({
            transport: {
                async read() {
                    return { yad_no: "fixture", name: "施設A（mock）" };
                }
            },
            windowHost: {}
        });
        indexedDB.log.length = 0;
        const loaded = await dataSource.load("20260812");
        dataSource.stop();
        assert.equal(loaded.status, "ready");
        assert.equal(loaded.truncated, undefined, "every scope fits the bounded read");
        assert.equal(loaded.records.length, scopes.length, "one newest record per scope must be read");
        assert.equal(
            loaded.records.every((record) => record.fetchedAt === newestFetchedAt && record.stayDate === "20260812"),
            true,
            "the newest fetch of every scope must be returned"
        );
        assert.deepEqual(
            loaded.records.map((record) => record.recordKey),
            sameStayDateKeys.filter((key) => key.endsWith(newestFetchedAt)),
            "selected records keep ascending primary-key order"
        );
        assert.equal(
            indexedDB.log.filter((entry) => entry.kind === "getAll").length,
            0,
            "an over-limit Classic history must not be materialized with getAll"
        );
        assert.equal(indexedDB.log.filter((entry) => entry.kind === "get").length, scopes.length);
        assert.equal(
            indexedDB.log.filter((entry) => entry.kind === "keyCursorStep").length,
            scopes.length + 1,
            "the key walk must skip older keys of each scope"
        );
        assert.equal(
            indexedDB.log.every((entry) => entry.kind !== "transaction" || entry.mode === "readonly"),
            true,
            "Classic and Next price trend databases must only be read"
        );
        assert.equal(
            indexedDB.primaryKeys("revenue-assistant-price-trends", "price-trend-records").length,
            classicRecords.length,
            "Classic history must stay untouched"
        );

        const viewModel = model.buildPriceTrendComparisonViewModel({
            facilityId: "yad:fixture",
            filters: { mealType: "NONE", roomType: null },
            records: loaded.records,
            stayDate: "20260812"
        });
        assert.equal(viewModel.status, "ready");
        assert.equal(viewModel.viewModel.latestFetchedAt, newestFetchedAt);
        assert.equal(
            viewModel.viewModel.availableFilters.mealTypes.some((option) => option.value === "NONE"),
            true
        );
        const guestFour = viewModel.viewModel.comparisons.find((comparison) => comparison.guestCount === 4);
        assert.equal(
            guestFour.points.length > 0,
            true,
            "scopes sorting after the first 512 keys (4 guests) must still be compared"
        );
    } finally {
        uninstallFakeIndexedDb();
    }
}

async function checkSmallPriceTrendSeriesReadsEveryRecord() {
    const indexedDB = installFakeIndexedDb();
    try {
        const records = ["2026-07-01T00:00:00.000Z", "2026-07-02T00:00:00.000Z"].map((fetchedAt) => createRecord({
            fetchedAt,
            guestCount: 2,
            key: buildClassicPriceTrendKey({
                fetchedAt,
                guestCount: 2,
                mealType: "NONE",
                roomType: null,
                stayDate: "20260812"
            }),
            mealType: "NONE"
        }));
        indexedDB.seed({
            name: "revenue-assistant-price-trends",
            version: 1,
            storeName: "price-trend-records",
            keyPath: "recordKey",
            indexes: { "facility-stayDate": ["facilityId", "stayDate"] },
            records
        });
        const dataSource = dataSourceModule.createPriceTrendComparisonDataSource({
            transport: {
                async read() {
                    return { yad_no: "fixture", name: "施設A（mock）" };
                }
            },
            windowHost: {}
        });
        const loaded = await dataSource.load("20260812");
        dataSource.stop();
        assert.equal(loaded.status, "ready");
        assert.deepEqual(
            loaded.records.map((record) => record.recordKey),
            records.map((record) => record.recordKey),
            "a series within the read limit keeps every stored record"
        );
        assert.equal(indexedDB.log.filter((entry) => entry.kind === "keyCursorStep").length, 0);
    } finally {
        uninstallFakeIndexedDb();
    }
}

function createPruneFixture() {
    // 100 in-window stay dates x 120 scopes exceed the 11,520 retention limit, so the cut
    // falls inside one stay date where fetchedAt decides. Some scopes hold several
    // observations whose fetchedAt order disagrees with their observedOn order.
    const records = [];
    const stayDates = Array.from({ length: 100 }, (_, index) => (
        new Date(Date.UTC(2026, 7, 1 + index)).toISOString().slice(0, 10).replaceAll("-", "")
    ));
    const roomTypes = [null, ...Array.from({ length: 29 }, (_, index) => `ROOM_${String(index).padStart(2, "0")}`)];
    const mealTypes = ["BREAKFAST", "NONE"];
    let sequence = 0;
    const push = ({ fetchedAt, guestCount, mealType, observationDate, roomType, stayDate }) => {
        const record = createRecord({
            fetchedAt,
            guestCount,
            key: storeModule.buildNextPriceTrendRecordKey({
                facilityId: "yad:fixture",
                mealType,
                numGuests: guestCount,
                observationDate,
                roomType,
                stayDate
            }),
            mealType,
            roomType,
            stayDate
        });
        records.push(record);
    };
    for (const stayDate of stayDates) {
        for (const guestCount of [1, 2]) {
            for (const mealType of mealTypes) {
                for (const roomType of roomTypes) {
                    sequence += 1;
                    const minute = String((sequence * 37) % 60).padStart(2, "0");
                    push({
                        fetchedAt: `2026-07-2${sequence % 3}T01:${minute}:00.000Z`,
                        guestCount,
                        mealType,
                        observationDate: `2026072${sequence % 3}`,
                        roomType,
                        stayDate
                    });
                    if (sequence % 50 === 0) {
                        push({
                            fetchedAt: "2026-07-19T23:00:00.000Z",
                            guestCount,
                            mealType,
                            observationDate: "20260723",
                            roomType,
                            stayDate
                        });
                    }
                }
            }
        }
    }
    for (const stayDate of ["20260720", "20270115"]) {
        push({
            fetchedAt: "2026-07-22T01:00:00.000Z",
            guestCount: 1,
            mealType: "NONE",
            observationDate: "20260722",
            roomType: null,
            stayDate
        });
    }
    return {
        records,
        retentionWindow: { minStayDate: "20260723", maxStayDate: "20261231" }
    };
}

async function checkKeyBasedPruneMatchesRecordBasedPrune() {
    const { records, retentionWindow } = createPruneFixture();
    assert.equal(records.length > storeModule.NEXT_PRICE_TREND_RETENTION_LIMIT, true);
    const byKey = new Map(records.map((record) => [record.recordKey, record]));
    const recordKeys = Array.from(byKey.keys()).sort();
    const cases = [
        { name: "over retention limit", keys: recordKeys, window: retentionWindow },
        {
            name: "within retention limit",
            keys: recordKeys.filter((key) => !key.includes("ROOM_2")),
            window: retentionWindow
        },
        {
            name: "unparseable keys fall back to record values",
            keys: [...recordKeys.slice(0, 400), "legacy-key"],
            window: retentionWindow,
            extra: createRecord({
                fetchedAt: "2026-07-24T00:00:00.000Z",
                guestCount: 1,
                key: "legacy-key",
                mealType: "BREAKFAST",
                stayDate: "20260801"
            })
        }
    ];
    for (const testCase of cases) {
        const lookup = new Map(byKey);
        if (testCase.extra !== undefined) {
            lookup.set(testCase.extra.recordKey, testCase.extra);
        }
        const caseRecords = testCase.keys.map((key) => lookup.get(key));
        const expected = storeModule.selectNextPriceTrendPruneKeys(caseRecords, testCase.window);
        const loads = [];
        const actual = await storeModule.selectNextPriceTrendPruneKeysByRecordKey(
            testCase.keys,
            testCase.window,
            async (recordKey) => {
                loads.push(recordKey);
                return lookup.get(recordKey);
            }
        );
        assert.deepEqual(
            Array.from(actual.deletedKeys).sort(),
            Array.from(expected).sort(),
            `key-based prune must match record-based prune: ${testCase.name}`
        );
        assert.equal(expected.size > 0, true, `fixture must prune something: ${testCase.name}`);
        assert.equal(
            loads.length < testCase.keys.length / 10,
            true,
            `key-based prune must load only deciding records: ${testCase.name} loaded ${loads.length}`
        );
    }
}

async function checkCaptureStorePrunesFromKeys() {
    const indexedDB = createFakeIndexedDb();
    const previousIDBKeyRange = globalThis.IDBKeyRange;
    globalThis.IDBKeyRange = FakeIDBKeyRange;
    try {
        const { records, retentionWindow } = createPruneFixture();
        const stayDate = "20260801";
        const added = [1, 2].map((guestCount) => createRecord({
            fetchedAt: "2026-07-24T02:00:00.000Z",
            guestCount,
            key: storeModule.buildNextPriceTrendRecordKey({
                facilityId: "yad:fixture",
                mealType: "NONE",
                numGuests: guestCount,
                observationDate: "20260724",
                roomType: null,
                stayDate
            }),
            mealType: "NONE",
            stayDate
        }));
        indexedDB.seed({
            name: storeModule.NEXT_PRICE_TREND_DB_NAME,
            version: storeModule.NEXT_PRICE_TREND_DB_VERSION,
            storeName: storeModule.NEXT_PRICE_TREND_STORE_NAME,
            keyPath: "recordKey",
            indexes: {
                facility: "facilityId",
                "facility-stayDate": ["facilityId", "stayDate"]
            },
            records
        });
        const allRecords = [...records, ...added];
        // The previous implementation pruned from a getAll bounded to the same facility read
        // limit as the key read, in primary-key order.
        const expectedDeleted = storeModule.selectNextPriceTrendPruneKeys(
            allRecords
                .slice()
                .sort((left, right) => (left.recordKey < right.recordKey ? -1 : 1))
                .slice(
                    0,
                    storeModule.NEXT_PRICE_TREND_RETENTION_LIMIT
                        + storeModule.NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT
                        + 1
                ),
            retentionWindow
        );
        const expectedRemaining = allRecords
            .map((record) => record.recordKey)
            .filter((key) => !expectedDeleted.has(key))
            .sort();
        const store = storeModule.createBrowserPriceTrendCaptureStore({ indexedDB });
        indexedDB.log.length = 0;
        const result = await store.addAndPrune(added, retentionWindow);
        assert.equal(result.addedCount, 2);
        assert.equal(result.deletedCount, expectedDeleted.size);
        assert.deepEqual(
            indexedDB.primaryKeys(storeModule.NEXT_PRICE_TREND_DB_NAME, storeModule.NEXT_PRICE_TREND_STORE_NAME),
            expectedRemaining,
            "store pruning must keep exactly the records the record-based rule keeps"
        );
        assert.deepEqual(
            result.records.map((record) => record.recordKey),
            expectedRemaining.filter((key) => key.includes(`|stayDate:${stayDate}|`)),
            "addAndPrune must still return the retained records of the captured stay date"
        );
        assert.equal(
            indexedDB.log.filter((entry) => entry.kind === "getAll").length,
            0,
            "pruning must not materialize every facility record"
        );
        assert.equal(indexedDB.log.filter((entry) => entry.kind === "getAllKeys").length, 1);
        const valueReads = indexedDB.log.filter((entry) => entry.kind === "get").length;
        assert.equal(
            valueReads < allRecords.length / 10,
            true,
            `pruning must load only deciding records; loaded ${valueReads}`
        );
    } finally {
        globalThis.IDBKeyRange = previousIDBKeyRange;
    }
}

function createCompleteDefaultRecords({ fetchedAt, stayDate }) {
    const complete = [];
    for (const mealType of ["NONE", "BREAKFAST", "DINNER", "BREAKFAST_DINNER"]) {
        for (const guestCount of [1, 2, 3, 4]) {
            complete.push(createRecord({
                fetchedAt,
                guestCount,
                key: `complete-${guestCount}-${mealType}`,
                mealType,
                stayDate
            }));
        }
    }
    return complete;
}

function createPriceTrendApiResponse(request) {
    return {
        latest_source_updated_at: "2026-07-23T00:30:00.000Z",
        stay_date: request.stayDate,
        yads: request.yadNos.map((yadNo, facilityIndex) => ({
            price_trends: [
                {
                    date: "2026-05-14",
                    lead_time_days: 90,
                    jalan_min_price: 10_000 + request.numGuests * 1_000 + facilityIndex * 300,
                    jalan_min_price_status: "available"
                },
                {
                    date: "2026-08-11",
                    lead_time_days: 1,
                    jalan_min_price: 11_000 + request.numGuests * 1_000 + facilityIndex * 300,
                    jalan_min_price_status: "available"
                }
            ],
            yad_no: yadNo
        }))
    };
}

function createRecord({
    fetchedAt = "2026-07-23T01:00:00.000Z",
    guestCount,
    key,
    mealType,
    priceOffset = 0,
    roomType = null,
    stayDate = "20260812"
}) {
    const guestOffset = (guestCount - 1) * 4_000;
    return {
        endpoint: "/api/v1/price_trends",
        facilities: [
            { yadNo: "own", name: "施設A（mock）", role: "own" },
            { yadNo: "competitor-a", name: "競合A（mock）", role: "competitor" }
        ],
        facilityId: "yad:fixture",
        fetchedAt,
        mealType,
        numGuests: guestCount,
        payload: {
            latestSourceUpdatedAt: "2026-07-23T00:30:00.000Z",
            stayDate,
            yads: [
                {
                    points: [
                        {
                            date: "2026-05-14",
                            leadTimeDays: 90,
                            priceIncludingTax: 10_000 + guestOffset + priceOffset,
                            status: "available"
                        },
                        {
                            date: "2026-08-11",
                            leadTimeDays: 1,
                            priceIncludingTax: 11_400 + guestOffset + priceOffset,
                            status: "available"
                        }
                    ],
                    yadNo: "own"
                },
                {
                    points: [
                        {
                            date: "2026-05-14",
                            leadTimeDays: 90,
                            priceIncludingTax: 9_700 + guestOffset + priceOffset,
                            status: "available"
                        },
                        {
                            date: "2026-08-11",
                            leadTimeDays: 1,
                            priceIncludingTax: 10_900 + guestOffset + priceOffset,
                            status: "available"
                        }
                    ],
                    yadNo: "competitor-a"
                }
            ]
        },
        query: `fixture:${key}`,
        recordKey: key,
        roomType,
        roomTypeLabel: roomType === "TWIN" ? "ツイン" : null,
        schemaVersion: "price_trend:v1",
        scope: {
            mealType,
            numGuests: guestCount,
            roomType,
            roomTypeLabel: roomType === "TWIN" ? "ツイン" : null,
            source: "price-trends-tab",
            stayDate,
            yadNos: ["own", "competitor-a"]
        },
        stayDate
    };
}
