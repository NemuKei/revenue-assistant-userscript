import type { CompetitorPriceSnapshotRecord } from "../../competitorPriceSnapshotContract";
import { getDaysBetweenDateKeys, normalizeDateKey, shiftDate } from "../../curveCore";
import type { CompetitorHistoryDataSource } from "../analyze/competitorHistoryDataSource";
import { startCompetitorHistoryRuntime } from "../analyze/competitorHistoryRuntime";
import type { CompetitorHistoryWriter } from "../analyze/competitorHistoryWriter";
import { createPriceComparisonChoices } from "../analyze/priceComparison";
import type { PriceTrendCaptureWriter } from "../analyze/priceTrendCaptureWriter";
import type { PriceTrendComparisonDataSource } from "../analyze/priceTrendComparisonDataSource";
import { startPriceTrendComparisonRuntime } from "../analyze/priceTrendComparisonRuntime";
import { createNextPerformanceRecorder } from "../performance/nextPerformanceRecorder";

const FACILITY_ID = "yad:fixture";
const FACILITY_LABEL = "施設A（mock）";
const STAY_DATE = "20260812";
/** The checks run on this day. */
const TODAY = "2026-07-23";
const params = new URLSearchParams(window.location.search);
/** ready: stored today, stale: stored until two days ago, single: stored today only, empty: nothing stored, error: unreadable. */
const storedState = params.get("state") ?? "ready";
/** Without "hold" the prices of today are there at once. With it they wait for the event below. */
const captureState = params.get("capture") ?? "ready";
/** The stored prices take a moment, as on the real page. */
const LOAD_MS = params.has("slow-load") ? 150 : 0;
/** The source of the trends may end on the day before. */
const isTrendOfYesterday = params.get("source") === "yesterday";
/** Only the first stay date has this room type. */
const EXTRA_ROOM = params.has("extra-room") ? { code: "SEMI_DOUBLE", extra: 500 } : null;
/** The hotel got another name since the last record. */
const isRenamed = params.has("renamed");
const competitorCount = Number(params.get("competitors") ?? "5");
const priceFactor = Number(params.get("factor") ?? "1");

const HOTELS = [
    { id: "own", name: FACILITY_LABEL, prices: [[89, 12_800], [60, 12_300], [43, 11_800], [29, 11_600]] },
    { id: "a", name: "サンプルホテル中央駅前 プレミアム別館", prices: [[89, 14_900], [68, 14_400], [48, 13_900], [25, 14_900]] },
    { id: "b", name: "見本ビジネスホテル本館", prices: [[89, 11_500], [56, 10_900], [31, 11_400]] },
    { id: "c", name: "例示イン駅前南口", prices: [[89, 10_800], [64, 10_500], [38, 10_200], [22, 9_700]] },
    { id: "d", name: "サンプルホテル＆スパ リバーサイドタワー", prices: [[89, 16_800], [73, 15_800]] },
    { id: "e", name: "見本ステーションホテル東口", prices: [[89, 13_200], [53, 12_700], [34, 12_900], [20, 11_900]] },
    ...Array.from({ length: 6 }, (_, index) => ({
        id: `f${index}`,
        name: `合成ホテル${index + 1}号館`,
        prices: [[89, 12_000 + index * 700], [24, 11_600 + index * 700]]
    }))
].slice(0, competitorCount + 1);
const GUEST_FACTORS = new Map([[1, 0.67], [2, 1], [3, 1.36], [4, 1.72]]);
/** Two hotels have no rooms for larger groups. */
const MISSING_GUESTS = new Map([["b", [4]], ["c", [3, 4]]]);
const MEALS = [{ code: "NONE", extra: 0 }, { code: "BREAKFAST", extra: 1_000 }];
const ROOMS = [{ code: "SINGLE", extra: 0 }, { code: "TWIN", extra: 900 }];

const counts = new Map<string, number>();
const choices = createPriceComparisonChoices();
const resolveStayDate = (location: Location): string | null => (
    location.pathname.startsWith("/dev/fixtures/next-analyze-price/")
        ? location.pathname.endsWith("/2026-08-13") ? "20260813" : params.get("stay") ?? STAY_DATE
        : null
);

const competitorSource: CompetitorHistoryDataSource = {
    cancel() {
        count("cancel-load-competitor");
    },
    async load(stayDate) {
        count("load-competitor");
        await waitFor("load");
        const contextKey = stayDate;
        if (storedState === "error") {
            return { status: "error", contextKey, reason: "read-failed" };
        }
        const facility = { contextKey, facilityId: FACILITY_ID, facilityLabel: FACILITY_LABEL };
        return storedState === "empty"
            ? { status: "missing", ...facility, reason: "database-missing" }
            : { status: "ready", ...facility, records: createSnapshots(stayDate, listRecordedLeads(stayDate)) };
    },
    stop() {}
};

const competitorWriter: CompetitorHistoryWriter = {
    cancel() {
        count("cancel-capture-competitor");
    },
    async capture({ existingRecords, stayDate }) {
        count("capture-competitor");
        await waitFor("capture");
        if (captureState === "fail") {
            return { status: "error", reason: "request-failed" };
        }
        if (captureState === "no-competitors") {
            return { status: "skipped", reason: "no-competitors", records: [] };
        }
        return existingRecords.length > 0 && storedState !== "stale"
            ? { status: "skipped", reason: "already-stored", records: [] }
            : { status: "stored", deletedCount: 0, records: createSnapshots(stayDate, [readTodayLead(stayDate)]) };
    },
    stop() {}
};

const trendSource: PriceTrendComparisonDataSource = {
    cancel() {
        count("cancel-load-trend");
    },
    async load(stayDate) {
        count("load-trend");
        await waitFor("load");
        const contextKey = stayDate;
        if (storedState === "error") {
            return { status: "error", contextKey, reason: "read-failed" };
        }
        const facility = { contextKey, facilityId: FACILITY_ID, facilityLabel: FACILITY_LABEL };
        return storedState === "empty"
            ? { status: "missing", ...facility, reason: "database-missing" }
            : { status: "ready", ...facility, records: createTrends(stayDate, null, storedState === "stale") };
    },
    reset() {},
    stop() {}
};

const trendWriter: PriceTrendCaptureWriter = {
    cancel() {
        count("cancel-capture-trend");
    },
    async capture({ existingRecords, roomType, stayDate }) {
        count(`capture-trend-${roomType ?? "every-room"}`);
        await waitFor("capture");
        if (captureState === "fail") {
            return { status: "error", reason: "request-failed" };
        }
        if (existingRecords.length > 0 && storedState !== "stale" && roomType == null) {
            return { status: "skipped", hasPriceData: true, reason: "already-stored", records: [], requestedCount: 0 };
        }
        const records = createTrends(stayDate, roomType ?? null, false);
        return { status: "stored", addedCount: 16, deletedCount: 0, hasPriceData: true, records, requestedCount: 16 };
    },
    stop() {}
};

startCompetitorHistoryRuntime(document, window, {
    choices,
    dataSource: competitorSource,
    performanceRecorder: createNextPerformanceRecorder({
        documentHost: document,
        sourceRevision: "fixture",
        windowHost: window
    }),
    resolveStayDate,
    writer: competitorWriter
});
startPriceTrendComparisonRuntime(document, window, {
    choices,
    dataSource: trendSource,
    resolveStayDate,
    writer: trendWriter
});

function count(name: string): void {
    const value = (counts.get(name) ?? 0) + 1;
    counts.set(name, value);
    document.documentElement.setAttribute(`data-mock-${name}-count`, String(value));
}

async function waitFor(step: "capture" | "load"): Promise<void> {
    if (step === "load" && LOAD_MS > 0) {
        await new Promise((resolve) => {
            window.setTimeout(resolve, LOAD_MS);
        });
    }
    if (params.get("hold") !== step || document.documentElement.hasAttribute("data-mock-released")) {
        return;
    }
    await new Promise((resolve) => {
        document.addEventListener("mock-release", resolve, { once: true });
    });
}

/** Nothing is recorded any more once the stay date has passed. */
function readTodayLead(stayDate: string): number {
    return Math.max(0, getDaysBetweenDateKeys(normalizeDateKey(stayDate) ?? "", TODAY) ?? 0);
}

/** The competitor prices are recorded on the days the tab was opened. */
function listRecordedLeads(stayDate: string): number[] {
    const today = readTodayLead(stayDate);
    return [
        ...(storedState === "single" ? [] : [today + 7, today + 2]),
        ...(storedState === "stale" ? [] : [today])
    ];
}

function nameHotel(id: string, name: string, isOld: boolean): string {
    return isRenamed && isOld && id === "b" ? "見本ビジネスホテル（旧名）" : name;
}

function priceOf(prices: readonly (readonly number[])[], guestCount: number, lead: number): number {
    const step = prices.filter(([from = 0]) => from >= lead).at(-1)?.[1] ?? 0;
    return Math.round((step * (GUEST_FACTORS.get(guestCount) ?? 1) * priceFactor) / 100) * 100;
}

function createSnapshots(stayDate: string, leads: readonly number[]): CompetitorPriceSnapshotRecord[] {
    return leads.flatMap((lead) => [null, "TWIN"].map((roomType) => createSnapshot(stayDate, lead, roomType)));
}

function createSnapshot(stayDate: string, lead: number, roomType: string | null): CompetitorPriceSnapshotRecord {
    const competitors = HOTELS.slice(1);
    const rooms = EXTRA_ROOM !== null && stayDate === STAY_DATE ? [...ROOMS, EXTRA_ROOM] : ROOMS;
    const createHotel = ({ id, prices }: typeof HOTELS[number]) => ({
        plans: rooms.filter(({ code }) => roomType === null || code === roomType).flatMap((room) => MEALS.flatMap((meal) => (
            [1, 2, 3, 4].filter((guestCount) => MISSING_GUESTS.get(id)?.includes(guestCount) !== true).map((guestCount) => ({
                jalanFacilityRoomType: room.code,
                mealType: meal.code,
                numGuests: guestCount,
                planName: null,
                price: priceOf(prices, guestCount, lead) + room.extra + meal.extra,
                priceDiff: null,
                url: null,
                yadNo: id
            }))
        ))),
        yadNo: id
    });
    const [own] = HOTELS;
    return {
        competitorSet: competitors.map(({ id, name }) => ({ name: nameHotel(id, name, lead > readTodayLead(stayDate)), yadNo: id })),
        conditionSignature: `fixture-${roomType ?? "every-room"}`,
        endpoint: "/api/v5/competitor_prices",
        facilityId: FACILITY_ID,
        fetchedAt: `${shiftDate(stayDate, -lead)}T01:30:00.000Z`,
        payload: { competitors: competitors.map(createHotel), own: own === undefined ? null : createHotel(own) },
        query: "fixture",
        schemaVersion: "competitor_price_snapshot:v1",
        searchConditionRaw: {
            competitorYadNos: competitors.map(({ id }) => id),
            jalanRoomTypes: roomType === null ? null : [roomType],
            maxNumGuests: 6,
            mealTypes: null,
            minNumGuests: 1,
            planNameContains: null,
            planNameWords: null,
            stayDate
        },
        snapshotKey: `fixture|${stayDate}|${lead}|${roomType ?? "every-room"}`,
        source: "next-competitor-tab",
        stayDate
    };
}

function createTrends(stayDate: string, roomType: string | null, isStale: boolean): unknown[] {
    const readLead = readTodayLead(stayDate) + (isStale ? 2 : 0);
    const latestLead = storedState === "single" ? 89 : isTrendOfYesterday ? readLead + 1 : readLead;
    const fetchedAt = `${shiftDate(stayDate, -readLead)}T01:20:00.000Z`;
    const roomExtra = ROOMS.find(({ code }) => code === roomType)?.extra ?? 0;
    return [1, 2, 3, 4].flatMap((guestCount) => MEALS.map((meal) => ({
        endpoint: "/api/v1/price_trends",
        facilities: HOTELS.map(({ id, name }) => ({
            name: nameHotel(id, name, isStale),
            role: id === "own" ? "own" : "competitor",
            yadNo: id
        })),
        facilityId: FACILITY_ID,
        fetchedAt,
        mealType: meal.code,
        numGuests: guestCount,
        payload: {
            latestSourceUpdatedAt: fetchedAt,
            stayDate,
            yads: HOTELS.map(({ id, prices }) => ({
                points: Array.from({ length: 90 - latestLead }, (_, index) => ({
                    date: shiftDate(stayDate, index - 89),
                    leadTimeDays: 89 - index,
                    priceIncludingTax: MISSING_GUESTS.get(id)?.includes(guestCount) === true
                        ? null
                        : priceOf(prices, guestCount, 89 - index) + meal.extra + roomExtra,
                    status: "available"
                })),
                yadNo: id
            }))
        },
        query: null,
        recordKey: ["fixture", stayDate, guestCount, meal.code, roomType ?? "every-room"].join("|"),
        roomType,
        roomTypeLabel: null,
        schemaVersion: "price_trend:v1",
        stayDate
    })));
}
