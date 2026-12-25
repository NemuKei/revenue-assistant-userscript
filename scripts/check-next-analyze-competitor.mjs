import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { importBundledTypeScript } from "./import-typescript-module.mjs";
import { FakeIDBKeyRange, createFakeIndexedDb } from "./fake-indexed-db.mjs";

const model = await importBundledTypeScript(
    "../src/next/analyze/competitorHistoryModel.ts",
    import.meta.url
);
const dataSourceModule = await importBundledTypeScript(
    "../src/next/analyze/competitorHistoryDataSource.ts",
    import.meta.url
);
const writerModule = await importBundledTypeScript(
    "../src/next/analyze/competitorHistoryWriter.ts",
    import.meta.url
);
const snapshotStoreModule = await importBundledTypeScript(
    "../src/next/analyze/competitorHistorySnapshotStore.ts",
    import.meta.url
);
const rates = await importBundledTypeScript(
    "../src/next/analyze/rateChanges.ts",
    import.meta.url
);
const comparison = await importBundledTypeScript(
    "../src/next/analyze/priceComparison.ts",
    import.meta.url
);
const roomConditions = await importBundledTypeScript(
    "../src/next/analyze/roomPriceConditions.ts",
    import.meta.url
);
const [entrySource, storeSource] = await Promise.all([
    readFile(new URL("../src/next/entry.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/next/analyze/competitorHistorySnapshotStore.ts", import.meta.url), "utf8")
]);
const EVERYTHING = { mealType: null, roomType: null };

const records = [
    createRecord({ fetchedAt: "2026-07-20T00:30:00.000Z", key: "a-early", priceOffset: 0 }),
    createRecord({ fetchedAt: "2026-07-20T08:30:00.000Z", key: "a-late", priceOffset: 300 }),
    createRecord({ fetchedAt: "2026-07-21T00:30:00.000Z", key: "a-next", priceOffset: 600 }),
    createRecord({
        conditionSignature: "condition-twin",
        fetchedAt: "2026-07-21T01:30:00.000Z",
        key: "twin",
        priceOffset: 900,
        requestRoomTypes: ["TWIN"]
    }),
    createRecord({
        conditionSignature: "condition-old",
        fetchedAt: "2026-07-19T01:30:00.000Z",
        key: "old-condition",
        priceOffset: -200
    }),
    { invalid: true }
];

const buildComparison = (filters, usedRecords = records) => model.buildCompetitorHistoryComparison({
    facilityId: "yad:fixture",
    filters: { ...EVERYTHING, ...filters },
    records: usedRecords,
    stayDate: "20260812"
});
const readPrices = (prices, guestCount, facilityId) => prices.days.map((day) => (
    prices.read(guestCount, facilityId, day)?.price ?? null
));

const everything = buildComparison({});
assert.deepEqual(everything.days, [
    { date: "2026-07-20", daysBeforeStay: 23 },
    { date: "2026-07-21", daysBeforeStay: 22 }
], "one day of the newest search condition counts once");
assert.deepEqual(everything.facilities, [
    { id: "own", name: "自社" },
    { id: "competitor-a", name: "競合A（mock）" }
]);
assert.deepEqual(readPrices(everything, 2, "own"), [12_300, 12_600], "the last record of a day is the one that counts");
assert.deepEqual(readPrices(everything, 2, "competitor-a"), [12_800, 13_100]);
assert.deepEqual(everything.read(2, "own", everything.days[1]), { meal: "素泊まり", price: 12_600, room: "シングル" });
assert.deepEqual(everything.roomTypes, ["シングル", "ツイン"]);
assert.deepEqual(everything.mealTypes, ["素泊まり", "朝食"]);
assert.equal(everything.readAt, "2026-07-21T00:30:00.000Z");

const twin = buildComparison({ roomType: "ツイン" });
assert.deepEqual(twin.days, [{ date: "2026-07-21", daysBeforeStay: 22 }], "a room type has searches of its own");
assert.deepEqual(readPrices(twin, 2, "own"), [12_900]);
assert.equal(twin.read(2, "own", twin.days[0]).room, "ツイン");

assert.deepEqual(readPrices(buildComparison({ mealType: "朝食" }), 1, "own"), [11_050, 11_350]);
const withoutPrices = buildComparison({ mealType: "夕食" });
assert.equal(withoutPrices.hasPrices, false);
assert.equal(withoutPrices.facilities.length, 2, "the hotels are known without a price");
assert.equal(buildComparison({}, []), null);
const onlyTwin = buildComparison({}, records.filter((record) => record.snapshotKey === "twin"));
assert.equal(onlyTwin.hasPrices, false, "one room type must not pass for all of them");
const renamed = structuredClone(records[2]);
renamed.competitorSet[0].name = "新しい名前（mock）";
assert.equal(buildComparison({}, [records[0], renamed]).facilities[1].name, "新しい名前（mock）", "the last recorded name counts");
const soldOut = structuredClone(records[2]);
soldOut.payload.own = null;
assert.deepEqual(readPrices(buildComparison({}, [soldOut]), 2, "own"), [null], "the own hotel stays in the list without a price");
assert.deepEqual(buildComparison({ mealType: "夕食" }).days, [], "days without any price are left out");
const afterStay = createRecord({ fetchedAt: "2026-08-13T00:30:00.000Z", key: "after-stay", priceOffset: 0 });
assert.deepEqual(buildComparison({}, [afterStay]).days, [], "a price recorded after the stay date says nothing");

const createDays = (...leads) => leads.map((daysBeforeStay) => ({ date: `day-${daysBeforeStay}`, daysBeforeStay }));
const listBases = (...leads) => comparison.listBaseDays(createDays(...leads)).map(({ base, day }) => [base, day.daysBeforeStay]);
assert.deepEqual(listBases(...Array.from({ length: 70 }, (_, index) => 89 - index)), [[1, 21], [7, 27], [30, 50]]);
assert.deepEqual(listBases(27, 22, 20), [[1, 22], [7, 27]], "without a day that far back the oldest one is used, once");
assert.deepEqual(listBases(24, 22, 20), [[1, 22], [7, 24]]);
assert.deepEqual(listBases(20), [], "one day cannot be compared");
assert.equal(comparison.findBaseDay(createDays(27, 22, 20), "own"), null);
assert.equal(comparison.findBaseDay(createDays(27, 22, 20), 30).daysBeforeStay, 27);
assert.equal(comparison.parsePriceBase("30"), 30);
assert.equal(comparison.parsePriceBase("own"), "own");
assert.equal(comparison.parsePriceBase("2"), null);
assert.equal(comparison.parsePriceBase(null), null);

const transportRequests = [];
const seriesReads = [];
const dataSource = dataSourceModule.createCompetitorHistoryDataSource({
    seriesReader: async (options) => {
        seriesReads.push(options);
        return { status: "ready", records };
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
assert.deepEqual(seriesReads[0].key, ["yad:fixture", "20260812"]);
assert.equal(seriesReads[0].indexName, "facility-stay-date");
assert.deepEqual(
    seriesReads.map((item) => item.databaseName).sort(),
    [
        "revenue-assistant-competitor-price-snapshots",
        "revenue-assistant-next-competitor-price-snapshots"
    ]
);
assert.equal(
    loaded.records.filter((record) => typeof record?.snapshotKey === "string").length,
    records.filter((record) => typeof record?.snapshotKey === "string").length,
    "Classic and Next duplicate snapshot keys must merge once"
);
dataSource.stop();
assert.equal((await dataSource.load("20260812")).reason, "aborted");

const invalidFacilityDataSource = dataSourceModule.createCompetitorHistoryDataSource({
    seriesReader: async () => { throw new Error("invalid facility must not read IndexedDB"); },
    transport: { async read() { return { yad_no: "missing-name" }; } },
    windowHost: {}
});
assert.equal((await invalidFacilityDataSource.load("20260812")).reason, "facility-response-invalid");
invalidFacilityDataSource.stop();

const toldFacilityDataSource = dataSourceModule.createCompetitorHistoryDataSource({
    readFacility: async (stayDate) => ({ facilityId: `yad:told-${stayDate}`, facilityLabel: "施設A（mock）" }),
    seriesReader: async ({ key }) => ({ status: "ready", records: [{ snapshotKey: key.join("|") }] }),
    transport: { async read() { throw new Error("a facility that is known already must not be asked for"); } },
    windowHost: {}
});
const toldFacility = await toldFacilityDataSource.load("20260812");
assert.equal(toldFacility.facilityId, "yad:told-20260812");
assert.deepEqual(toldFacility.records, [{ snapshotKey: "yad:told-20260812|20260812" }]);
toldFacilityDataSource.stop();

assert.equal(entrySource.split("createCompetitorHistoryWriter({ windowHost: window })").length, 2);
assert.equal(
    entrySource.split("writer: competitorHistoryWriter").length,
    3,
    "the competitor tab and the room cards must share one writer, so a stay date is fetched once"
);
assert.match(entrySource, /readFacility: facilityRelay\.read/u, "the room cards must not ask for the facility themselves");
assert.match(storeSource, /NEXT_COMPETITOR_HISTORY_RETENTION_LIMIT = 720/u);
assert.match(storeSource, /store\.add\(record\)/u);
assert.match(storeSource, /store\.delete\(snapshotKey\)/u);
assert.doesNotMatch(storeSource, /deleteDatabase|\.clear\(|\.put\(/u);
assert.equal(
    snapshotStoreModule.buildNextCompetitorHistorySnapshotKey(
        "yad:fixture",
        "20260812",
        "2026-07-23"
    ),
    "next-competitor-history|facility:yad:fixture|stayDate:20260812|observedOn:2026-07-23"
);

assert.equal(
    snapshotStoreModule.buildNextCompetitorHistorySnapshotKey(
        "yad:fixture",
        "20260812",
        "2026-07-23",
        "TWIN"
    ),
    "next-competitor-history|facility:yad:fixture|stayDate:20260812|observedOn:2026-07-23|roomType:TWIN"
);

const fixedNow = new Date("2026-07-23T01:02:03.000Z");
const writerRequests = [];
const storedByKey = new Map();
const storedWrites = [];
let activePriceRequests = 0;
let maxActivePriceRequests = 0;
let completedPriceRequests = 0;
const writer = writerModule.createCompetitorHistoryWriter({
    lockRunner: async (_name, _signal, run) => run(),
    now: () => fixedNow,
    store: {
        async addAndPrune(record) {
            assert.equal(completedPriceRequests, 6, "all price responses must validate before the first write");
            if (storedByKey.has(record.snapshotKey)) {
                return { status: "already-stored", deletedCount: 0 };
            }
            storedByKey.set(record.snapshotKey, record);
            storedWrites.push(record);
            return { status: "stored", deletedCount: 0 };
        },
        async readBySnapshotKey(snapshotKey) {
            return storedByKey.get(snapshotKey) ?? null;
        }
    },
    transport: {
        async read(request) {
            writerRequests.push(request);
            if (request.kind === "competitors") {
                return [{ yad_no: "competitor-a", name: "競合A（mock）" }];
            }
            if (request.kind === "competitor-prices") {
                activePriceRequests += 1;
                maxActivePriceRequests = Math.max(maxActivePriceRequests, activePriceRequests);
                await new Promise((resolve) => setTimeout(resolve, 2));
                activePriceRequests -= 1;
                completedPriceRequests += 1;
                return createWriterPricePayload();
            }
            throw new Error(`unexpected writer request: ${request.kind}`);
        }
    },
    windowHost: {
        indexedDB: {},
        location: { origin: "https://ra.jalan.net" },
        navigator: {}
    }
});
const capture = await writer.capture({
    existingRecords: [],
    facilityId: "yad:fixture",
    stayDate: "20260812"
});
assert.equal(capture.status, "stored");
assert.deepEqual(writerRequests.map((request) => request.kind), [
    "competitors",
    "competitor-prices",
    "competitor-prices",
    "competitor-prices",
    "competitor-prices",
    "competitor-prices",
    "competitor-prices"
]);
const priceRequests = writerRequests.filter((request) => request.kind === "competitor-prices");
assert.deepEqual(priceRequests.map((request) => request.jalanRoomTypes), [
    [],
    ["SINGLE"],
    ["DOUBLE"],
    ["TWIN"],
    ["TRIPLE"],
    ["FOUR_BEDS"]
]);
assert.equal(maxActivePriceRequests, 2);
assert.equal(storedWrites.length, 6);
assert.equal(capture.records.length, 6);
assert.equal(new Set(storedWrites.map((record) => record.snapshotKey)).size, 6);
assert.equal(storedWrites[0].source, "next-competitor-tab");
assert.equal(storedWrites[0].fetchedAt, fixedNow.toISOString());
assert.equal(storedWrites[0].searchConditionRaw.jalanRoomTypes, null);
assert.equal(storedWrites[0].payload.own.plans[0].planName, null);
assert.equal(storedWrites[0].payload.own.plans[0].url, null);
assert.equal(storedWrites[0].payload.own.plans[0].priceDiff, null);
assert.match(storedWrites[0].query, /date=20260812/u);
assert.match(storedWrites[0].query, /yad_nos%5B%5D=competitor-a/u);
assert.doesNotMatch(storedWrites[0].query, /jalan_room_types/u);
for (const record of storedWrites.slice(1)) {
    assert.match(record.query, /jalan_room_types%5B%5D=/u);
}
const repeatedCapture = await writer.capture({
    existingRecords: [],
    facilityId: "yad:fixture",
    stayDate: "20260812"
});
assert.equal(repeatedCapture.status, "skipped");
assert.equal(repeatedCapture.reason, "already-stored");
assert.equal(writerRequests.length, 7, "same JST day must not issue another request");
writer.stop();

const sameDayWriterRequests = [];
const sameDayWriter = writerModule.createCompetitorHistoryWriter({
    lockRunner: async (_name, _signal, run) => run(),
    now: () => fixedNow,
    store: {
        async addAndPrune() { throw new Error("same-day record must skip storage write"); },
        async readBySnapshotKey() { throw new Error("same-day record must skip storage open"); }
    },
    transport: {
        async read(request) {
            sameDayWriterRequests.push(request);
            throw new Error("same-day record must skip network");
        }
    },
    windowHost: { indexedDB: {}, location: { origin: "https://ra.jalan.net" }, navigator: {} }
});
const sameDayResult = await sameDayWriter.capture({
    existingRecords: createSameDayCoverageRecords(),
    facilityId: "yad:fixture",
    stayDate: "20260812"
});
assert.equal(sameDayResult.status, "skipped");
assert.equal(sameDayResult.reason, "already-stored");
assert.equal(sameDayResult.records.length, 6);
assert.equal(sameDayWriterRequests.length, 0);
sameDayWriter.stop();

const partialRequests = [];
const partialWrites = [];
const partialWriter = writerModule.createCompetitorHistoryWriter({
    lockRunner: async (_name, _signal, run) => run(),
    now: () => fixedNow,
    store: {
        async addAndPrune(record) {
            partialWrites.push(record);
            return { status: "stored", deletedCount: 0 };
        },
        async readBySnapshotKey() { return null; }
    },
    transport: {
        async read(request) {
            partialRequests.push(request);
            return request.kind === "competitors"
                ? [{ yad_no: "competitor-a", name: "競合A（mock）" }]
                : createWriterPricePayload();
        }
    },
    windowHost: { indexedDB: {}, location: { origin: "https://ra.jalan.net" }, navigator: {} }
});
const partialResult = await partialWriter.capture({
    existingRecords: createSameDayCoverageRecords().slice(0, 1),
    facilityId: "yad:fixture",
    stayDate: "20260812"
});
assert.equal(partialResult.status, "stored");
assert.deepEqual(
    partialRequests.filter((request) => request.kind === "competitor-prices")
        .map((request) => request.jalanRoomTypes),
    [["SINGLE"], ["DOUBLE"], ["TWIN"], ["TRIPLE"], ["FOUR_BEDS"]]
);
assert.equal(partialWrites.length, 5, "only missing room-type scopes must be stored");
partialWriter.stop();

const invalidWrites = [];
const invalidWriter = writerModule.createCompetitorHistoryWriter({
    lockRunner: async (_name, _signal, run) => run(),
    now: () => fixedNow,
    store: {
        async addAndPrune(record) {
            invalidWrites.push(record);
            return { status: "stored", deletedCount: 0 };
        },
        async readBySnapshotKey() { return null; }
    },
    transport: {
        async read(request) {
            if (request.kind === "competitors") {
                return [{ yad_no: "competitor-a", name: "競合A（mock）" }];
            }
            return request.jalanRoomTypes[0] === "TWIN" ? null : createWriterPricePayload();
        }
    },
    windowHost: { indexedDB: {}, location: { origin: "https://ra.jalan.net" }, navigator: {} }
});
const invalidResult = await invalidWriter.capture({
    existingRecords: [],
    facilityId: "yad:fixture",
    stayDate: "20260812"
});
assert.equal(invalidResult.status, "error");
assert.equal(invalidResult.reason, "competitor-prices-response-invalid");
assert.equal(invalidWrites.length, 0, "invalid batch must not persist a partial scope set");
invalidWriter.stop();

const corruptRecordWriterRequests = [];
const corruptRecordWriter = writerModule.createCompetitorHistoryWriter({
    lockRunner: async (_name, _signal, run) => run(),
    now: () => fixedNow,
    store: {
        async addAndPrune() { throw new Error("corrupt exact record must not be overwritten"); },
        async readBySnapshotKey() { return { snapshotKey: "corrupt" }; }
    },
    transport: {
        async read(request) {
            corruptRecordWriterRequests.push(request);
            throw new Error("corrupt exact record must stop before network");
        }
    },
    windowHost: { indexedDB: {}, location: { origin: "https://ra.jalan.net" }, navigator: {} }
});
const corruptRecordResult = await corruptRecordWriter.capture({
    existingRecords: [],
    facilityId: "yad:fixture",
    stayDate: "20260812"
});
assert.equal(corruptRecordResult.status, "error");
assert.equal(corruptRecordResult.reason, "storage-failed");
assert.equal(corruptRecordWriterRequests.length, 0);
corruptRecordWriter.stop();

const sharedRequests = [];
const sharedByKey = new Map();
const sharedWriter = writerModule.createCompetitorHistoryWriter({
    lockRunner: async (_name, _signal, run) => run(),
    now: () => fixedNow,
    store: {
        async addAndPrune(record) {
            sharedByKey.set(record.snapshotKey, record);
            return { status: "stored", deletedCount: 0 };
        },
        async readBySnapshotKey(snapshotKey) { return sharedByKey.get(snapshotKey) ?? null; }
    },
    transport: {
        async read(request) {
            sharedRequests.push(request.kind);
            return request.kind === "competitors"
                ? [{ yad_no: "competitor-a", name: "競合A（mock）" }]
                : createWriterPricePayload();
        }
    },
    windowHost: { indexedDB: {}, location: { origin: "https://ra.jalan.net" }, navigator: {} }
});
const sharedCaptures = await Promise.all([1, 2].map(() => sharedWriter.capture({
    existingRecords: [],
    facilityId: "yad:fixture",
    stayDate: "20260812"
})));
assert.deepEqual(sharedCaptures.map(({ records: { length }, status }) => [status, length]), [["stored", 6], ["stored", 6]]);
assert.equal(sharedRequests.length, 7, "a second place must join the batch that is under way");
sharedWriter.stop();

for (const [status, isRefused] of [[401, true], [403, true], [429, true], [500, undefined]]) {
    let requestCount = 0;
    const refusedWriter = writerModule.createCompetitorHistoryWriter({
        lockRunner: async (_name, _signal, run) => run(),
        now: () => fixedNow,
        store: {
            async addAndPrune() { throw new Error("a refused batch must not be stored"); },
            async readBySnapshotKey() { return null; }
        },
        windowHost: {
            fetch: async () => {
                requestCount += 1;
                return { ok: false, status };
            },
            indexedDB: {},
            location: { origin: "https://ra.jalan.net" },
            navigator: {}
        }
    });
    const refused = await refusedWriter.capture({ existingRecords: [], facilityId: "yad:fixture", stayDate: "20260812" });
    assert.deepEqual([refused.status, refused.reason, refused.isRefused], ["error", "request-failed", isRefused]);
    assert.equal(requestCount, 1, "nothing more may be asked for after a failed request");
    refusedWriter.stop();
}

checkRoomConditions();
checkPriceFreshness();
checkRateChanges();
await checkFetchedAgain();
await checkStoreKeepsNewerRecord();
await checkClassicCompetitorHistoryBeyondSeriesLimit();

console.log("Next Analyze competitor history checks passed");

/** The name of a room says what it is compared with. Only another choice is kept in the browser. */
function checkRoomConditions() {
    const describe = (condition) => condition === null
        ? null
        : `${condition.roomType} ${condition.guestCount} ${condition.mealType}`;
    assert.deepEqual([
        "シングル", "禁煙シングルルーム", "セミダブル", "スタンダードダブル", "ツイン【喫煙】", "トリプル", "フォース", "4ベッドルーム", "和室10畳", "スイート", "コネクティング"
    ].map((name) => describe(roomConditions.getDefaultRoomPriceCondition(name))), [
        "シングル 1 素泊まり", "シングル 1 素泊まり", "セミダブル 1 素泊まり", "ダブル 2 素泊まり", "ツイン 2 素泊まり", "トリプル 3 素泊まり",
        "フォース 4 素泊まり", "フォース 4 素泊まり", "和室 2 素泊まり", "スイート 2 素泊まり", null
    ]);
    const items = new Map();
    const storage = {
        getItem: (key) => items.get(key) ?? null,
        removeItem: (key) => { items.delete(key); },
        setItem: (key, value) => { items.set(key, value); }
    };
    const usual = roomConditions.getDefaultRoomPriceCondition("ツイン");
    const chosen = { guestCount: 3, mealType: null, roomType: "トリプル" };
    const conditions = roomConditions.createRoomPriceConditions(storage);
    conditions.write("yad:1", "ツイン", chosen);
    conditions.write("yad:1", "シングル", roomConditions.getDefaultRoomPriceCondition("シングル"));
    assert.deepEqual([...items], [["revenue-assistant:next:room-prices:v1:yad%3A1", JSON.stringify({ ツイン: chosen })]]);
    assert.deepEqual(roomConditions.createRoomPriceConditions(storage).read("yad:1", "ツイン"), chosen);
    assert.deepEqual(conditions.read("yad:2", "ツイン"), usual, "every facility has conditions of its own");
    conditions.write("yad:1", "ツイン", usual);
    assert.equal(items.size, 0);
    for (const broken of ["{", "[]", "null", JSON.stringify({ ツイン: { guestCount: 5, mealType: null, roomType: null } })]) {
        items.set("revenue-assistant:next:room-prices:v1:yad%3A3", broken);
        assert.deepEqual(roomConditions.createRoomPriceConditions(storage).read("yad:3", "ツイン"), usual);
    }
    const withoutStorage = roomConditions.createRoomPriceConditions({
        getItem() { throw new Error("blocked"); },
        removeItem() { throw new Error("blocked"); },
        setItem() { throw new Error("blocked"); }
    });
    withoutStorage.write("yad:1", "ツイン", chosen);
    assert.deepEqual(withoutStorage.read("yad:1", "ツイン"), chosen, "without storage a choice lasts as long as the page");
}

/** Minutes before now, for prices that are just old enough to be fetched again and just new enough to be kept. */
function checkPriceFreshness() {
    const now = Date.parse("2026-07-23T03:00:00Z");
    const minute = 60_000;
    const isGood = (freshness, fetched, changed) => (
        now - fetched * minute >= rates.getOldestValidTime(now, changed === null ? null : now - changed * minute, freshness)
    );
    const tab = rates.COMPETITOR_TAB_FRESHNESS;
    const card = rates.ROOM_CARD_FRESHNESS;
    for (const [freshness, fetched, changed, expected, reason] of [
        [tab, 4, null, true, "prices of a moment ago are good"],
        [tab, 6, null, false, "the standard table has newer prices after a while"],
        [tab, 3, 2, false, "a change after the fetch counts at once"],
        [tab, 2, 10, false, "within the hour after a change the prices can still be the old ones"],
        [tab, 0.5, 10, true, "but not every click may fetch them"],
        [tab, 4, 70, true, "after an hour the usual age counts again"],
        [card, 600, null, true, "one fetch a day is enough without a change"],
        [card, 600, 0.5, true, "the booking sites need a moment to follow"],
        [card, 600, 1, false, "then the prices are fetched again"],
        [card, 0.5, 1, false, "also when somebody has looked too early"],
        [card, 0.5, 2, true, "the new prices are good"],
        [card, 4, 30, true, "and stay so for a few minutes"],
        [card, 6, 30, false, "within the hour they are looked at again"],
        [card, 100, 130, false, "the last look comes after the hour"],
        [card, 69, 130, true, "and then the prices are good for the rest of the day"]
    ]) {
        assert.equal(isGood(freshness, fetched, changed), expected, reason);
    }
}

function checkRateChanges() {
    const changes = rates.createRateChanges();
    const heard = [];
    const unsubscribe = changes.subscribe((stayDate) => heard.push(stayDate));
    changes.announce("2026-08-12", 2_000);
    changes.announce("20260812", 1_000);
    changes.announce("20260812", Number.NaN);
    changes.announce("20260813", 500);
    assert.deepEqual([changes.read("20260812"), changes.read("2026-08-13"), changes.read("20260814")], [2_000, 500, null]);
    unsubscribe();
    changes.announce("20260812", 3_000);
    assert.deepEqual([heard, changes.read("20260812")], [["20260812", "20260813"], 3_000], "an older change is no news");

    let report = null;
    let observed = null;
    const announced = [];
    rates.watchRateRequests({
        location: { href: "https://ra.jalan.net/analyze/2026-08-12", origin: "https://ra.jalan.net" },
        PerformanceObserver: class {
            constructor(callback) { report = (entries) => callback({ getEntries: () => entries }); }
            observe(options) { observed = options; }
        }
    }, () => "20260812", { announce: (stayDate) => announced.push(stayDate) });
    assert.deepEqual(observed, { type: "resource" });
    const countChanges = (name, responseStatus = 204) => {
        announced.length = 0;
        report([{ name, responseStatus }]);
        return announced.length;
    };
    for (const [path, responseStatus, expected] of [
        ["/api/v1/lincoln/suggest", 204, 1],
        ["/api/v1/lincoln/price_ranks", 200, 1],
        ["/api/v1/tema/price_ranks", 204, 1],
        ["/api/v1/lincoln/suggest", 422, 0],
        ["/api/v3/lincoln/suggest/status?filter_type=stay_date", 200, 0],
        ["/api/v1/lincoln/suggest/reflection_allow", 200, 0],
        ["/api/v1/suggest/output/current_settings", 200, 0],
        ["/api/v5/competitor_prices?date=20260812", 200, 0]
    ]) {
        assert.equal(countChanges(`https://ra.jalan.net${path}`, responseStatus), expected, path);
    }
    assert.equal(countChanges("https://example.com/api/v1/lincoln/suggest"), 0, "only requests of this site count");
    rates.watchRateRequests({}, () => "20260812", changes);
}

/** Prices of today that are too old are fetched again as a whole and take the place of the older ones. */
async function checkFetchedAgain() {
    const stored = new Map();
    let now = new Date("2026-07-23T01:00:00.000Z");
    let price = 9_000;
    let requestCount = 0;
    let isFailing = false;
    const createWriter = () => writerModule.createCompetitorHistoryWriter({
        lockRunner: async (_name, _signal, run) => run(),
        now: () => now,
        store: {
            async addAndPrune(record) {
                stored.set(record.snapshotKey, record);
                return { status: "stored", deletedCount: 0 };
            },
            async readBySnapshotKey(key) { return stored.get(key) ?? null; }
        },
        transport: {
            async read(request) {
                requestCount += 1;
                if (isFailing) {
                    throw new Error("made-up failure");
                }
                return request.kind === "competitors"
                    ? [{ yad_no: "competitor-a", name: "競合A（mock）" }]
                    : { competitors: [], own: { plans: [{ num_guests: 2, price }], yad_no: "own" } };
            }
        },
        windowHost: { indexedDB: {}, location: { origin: "https://ra.jalan.net" }, navigator: {} }
    });
    const refreshing = createWriter();
    const capture = async (writerUsed, validFrom, existingRecords = []) => {
        requestCount = 0;
        const result = await writerUsed.capture({
            existingRecords,
            facilityId: "yad:fixture",
            stayDate: "20260812",
            ...(validFrom === undefined ? {} : { validFrom: Date.parse(validFrom) })
        });
        const prices = (result.records ?? []).map(({ payload }) => payload.own.plans[0].price);
        return [result.status, requestCount, result.records?.length ?? 0, [...new Set(prices)]];
    };
    assert.deepEqual(await capture(refreshing), ["stored", 7, 6, [9_000]]);
    const morning = [...stored.values()];
    now = new Date("2026-07-23T05:00:00.000Z");
    price = 9_500;
    assert.deepEqual(await capture(refreshing), ["skipped", 0, 6, [9_000]], "without a reason one fetch a day is enough");
    assert.deepEqual(await capture(refreshing, "2026-07-23T01:00:00.000Z"), ["skipped", 0, 6, [9_000]]);
    isFailing = true;
    assert.deepEqual(await capture(refreshing, "2026-07-23T04:55:00.000Z"), ["error", 1, 0, []]);
    assert.deepEqual([...stored.values()], morning, "a failed fetch must leave the stored prices alone");
    isFailing = false;
    assert.deepEqual(await capture(refreshing, "2026-07-23T04:55:00.000Z", morning), ["stored", 7, 6, [9_500]]);
    assert.equal(stored.size, 6, "a day has one record for each room type");
    assert.deepEqual(
        await capture(refreshing, "2026-07-23T04:55:00.000Z", morning),
        ["skipped", 0, 6, [9_500]],
        "another place on the page gets the newer prices without a request"
    );
    const otherTab = createWriter();
    assert.deepEqual(
        await capture(otherTab, "2026-07-23T04:55:00.000Z", morning),
        ["skipped", 0, 6, [9_500]],
        "what another browser tab has just stored is good enough"
    );
    refreshing.stop();
    otherTab.stop();
}

async function checkStoreKeepsNewerRecord() {
    const indexedDB = createFakeIndexedDb();
    const store = snapshotStoreModule.createBrowserCompetitorHistorySnapshotStore({ indexedDB });
    const createStored = (fetchedAt, snapshotKey = "day-1") => ({ facilityId: "yad:fixture", fetchedAt, snapshotKey, stayDate: "20260812" });
    const add = async (...record) => (await store.addAndPrune(createStored(...record))).status;
    assert.equal(await add("2026-07-23T03:00:00.000Z"), "stored");
    assert.equal(await add("2026-07-23T01:00:00.000Z"), "already-stored", "an older record must not take its place");
    assert.equal((await store.readBySnapshotKey("day-1")).fetchedAt, "2026-07-23T03:00:00.000Z");
    assert.equal(await add("2026-07-23T05:00:00.000Z"), "stored");
    assert.equal(await add("2026-07-24T01:00:00.000Z", "day-2"), "stored");
    assert.deepEqual(
        [(await store.readBySnapshotKey("day-1")).fetchedAt, (await store.readBySnapshotKey("day-2")).fetchedAt],
        ["2026-07-23T05:00:00.000Z", "2026-07-24T01:00:00.000Z"]
    );
}

async function checkClassicCompetitorHistoryBeyondSeriesLimit() {
    const indexedDB = createFakeIndexedDb();
    globalThis.window = { indexedDB };
    globalThis.IDBKeyRange = FakeIDBKeyRange;
    try {
        // Classic appends a snapshot per fetch and never deletes. Six fetches a day for
        // 100 JST days put 600 snapshots under one stay date, beyond the 512-record read.
        const classicRecords = [];
        for (let day = 0; day < 100; day += 1) {
            for (let fetch = 0; fetch < 6; fetch += 1) {
                const fetchedAt = new Date(Date.UTC(2026, 4, 1 + day, fetch * 2)).toISOString();
                classicRecords.push(createRecord({
                    fetchedAt,
                    key: `facility:yad:fixture|condition:condition-main|fetchedAt:${fetchedAt}|schema:1`,
                    priceOffset: fetch === 5 ? 500 + day : fetch
                }));
            }
        }
        indexedDB.seed({
            name: "revenue-assistant-competitor-price-snapshots",
            version: 1,
            storeName: "competitor-price-snapshots",
            keyPath: "snapshotKey",
            indexes: {
                "facility-condition": ["facilityId", "conditionSignature"],
                "facility-stay-date": ["facilityId", "stayDate"]
            },
            records: classicRecords
        });
        const newestPerDay = classicRecords.filter((_, index) => index % 6 === 5);
        const historyDataSource = dataSourceModule.createCompetitorHistoryDataSource({
            transport: {
                async read() {
                    return { yad_no: "fixture", name: "施設A（mock）" };
                }
            },
            windowHost: {}
        });
        indexedDB.log.length = 0;
        const historyLoad = await historyDataSource.load("2026-08-12");
        historyDataSource.stop();
        assert.equal(historyLoad.status, "ready");
        assert.equal(historyLoad.truncated, undefined, "every observation day fits the bounded read");
        assert.deepEqual(
            historyLoad.records.map((record) => record.snapshotKey).sort(),
            newestPerDay.map((record) => record.snapshotKey).sort(),
            "the newest snapshot of every JST observation day must be read"
        );
        assert.equal(
            indexedDB.log.filter((entry) => entry.kind === "getAll").length,
            0,
            "an over-limit Classic history must not be materialized with getAll"
        );
        assert.equal(
            indexedDB.log.every((entry) => entry.kind !== "transaction" || entry.mode === "readonly"),
            true,
            "Classic competitor snapshots must only be read"
        );
        const history = buildComparison({}, historyLoad.records);
        assert.equal(history.days.length, 100);
        assert.equal(history.readAt.slice(0, 10), "2026-08-08", "the newest record decides how fresh the prices are");
    } finally {
        delete globalThis.window;
        delete globalThis.IDBKeyRange;
    }
}

function createSameDayCoverageRecords() {
    return [null, "SINGLE", "DOUBLE", "TWIN", "TRIPLE", "FOUR_BEDS"].map((roomType, index) => (
        createRecord({
            conditionSignature: `same-day-${roomType ?? "unspecified"}`,
            fetchedAt: "2026-07-23T00:30:00.000Z",
            key: `same-day-${roomType ?? "unspecified"}`,
            maxNumGuests: 6,
            priceOffset: index * 100,
            requestRoomTypes: roomType === null ? [] : [roomType]
        })
    ));
}

function createWriterPricePayload() {
    return {
        own: {
            yad_no: "own",
            plans: [{
                jalan_facility_room_type: "TWIN",
                meal_type: "BREAKFAST",
                num_guests: 2,
                plan_name: "保存しないプラン名",
                price: 12_300,
                price_diff: 500,
                url: "https://example.invalid/private"
            }]
        },
        competitors: [{
            yad_no: "competitor-a",
            plans: [{
                jalan_facility_room_type: "TWIN",
                meal_type: "BREAKFAST",
                num_guests: 2,
                price: 12_800
            }]
        }]
    };
}

function createRecord({
    conditionSignature = "condition-main",
    fetchedAt,
    key,
    maxNumGuests = 4,
    priceOffset,
    requestRoomTypes = []
}) {
    const competitorSet = [{ yadNo: "competitor-a", name: "競合A（mock）" }];
    return {
        snapshotKey: key,
        facilityId: "yad:fixture",
        stayDate: "20260812",
        conditionSignature,
        searchConditionRaw: {
            stayDate: "20260812",
            minNumGuests: 1,
            maxNumGuests,
            competitorYadNos: ["competitor-a"],
            jalanRoomTypes: requestRoomTypes,
            mealTypes: null,
            planNameWords: null,
            planNameContains: null
        },
        fetchedAt,
        source: "competitor-tab",
        endpoint: "/api/v5/competitor_prices",
        query: "fixture=true",
        schemaVersion: "competitor_price_snapshot:v1",
        competitorSet,
        payload: {
            own: { yadNo: "own", plans: buildPlans("own", priceOffset, requestRoomTypes) },
            competitors: [{
                yadNo: "competitor-a",
                plans: buildPlans("competitor-a", priceOffset + 500, requestRoomTypes)
            }]
        }
    };
}

function buildPlans(yadNo, priceOffset, requestRoomTypes) {
    const roomTypes = requestRoomTypes.length === 0 ? ["SINGLE", "TWIN"] : requestRoomTypes;
    return roomTypes.flatMap((roomType, roomIndex) => [1, 2, 3, 4].flatMap((numGuests) => ([
        {
            yadNo,
            numGuests,
            mealType: "NONE",
            planName: "fixture",
            jalanFacilityRoomType: roomType,
            url: null,
            price: 7_500 + numGuests * 2_250 + roomIndex * 500 + priceOffset,
            priceDiff: null
        },
        {
            yadNo,
            numGuests,
            mealType: "BREAKFAST",
            planName: "fixture breakfast",
            jalanFacilityRoomType: roomType,
            url: null,
            price: 8_500 + numGuests * 2_250 + roomIndex * 500 + priceOffset,
            priceDiff: null
        }
    ])));
}
