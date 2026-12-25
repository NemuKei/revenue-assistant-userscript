import {
    buildCompetitorPriceConditionSignature,
    type CompetitorPriceSnapshotRecord
} from "../../competitorPriceSnapshotContract";
import { getDaysBetweenDateKeys, normalizeDateKey, shiftDate } from "../../curveCore";
import type { CompetitorHistoryDataSource } from "../analyze/competitorHistoryDataSource";
import {
    buildNextCompetitorHistorySnapshotKey,
    type CompetitorHistorySnapshotStore
} from "../analyze/competitorHistorySnapshotStore";
import {
    COMPETITOR_HISTORY_ROOM_TYPES,
    createCompetitorHistoryWriter,
    type CompetitorHistoryWriter
} from "../analyze/competitorHistoryWriter";
import { getPriceFeedToday } from "../analyze/priceFeed";
import type { PriceTrendCaptureWriter } from "../analyze/priceTrendCaptureWriter";
import type { PriceTrendComparisonDataSource } from "../analyze/priceTrendComparisonDataSource";
import { NextReadHttpError } from "../live/nextReadTransport";

/** Prices of made-up hotels for the test pages. The address of the page says in which state they are. */
export const FIXTURE_FACILITY = { facilityId: "yad:fixture", facilityLabel: "施設A（mock）" };
export const FIXTURE_STAY_DATE = "20260812";
const { facilityId: FACILITY_ID, facilityLabel: FACILITY_LABEL } = FIXTURE_FACILITY;
const STAY_DATE = FIXTURE_STAY_DATE;
/** The checks run on this day. */
const TODAY = "2026-07-23";
const params = new URLSearchParams(window.location.search);
/** ready: stored this morning, stale: stored until two days ago, single: stored today only, empty: nothing stored, error: unreadable. */
const storedState = params.get("state") ?? "ready";
/** Without "hold" the server answers at once. With it the answer waits for the event below. */
const captureState = params.get("capture") ?? "ready";
/** The stored prices take a moment, as on the real page. */
const LOAD_MS = params.has("slow-load") ? 150 : 0;
/** The source of the trends may end on the day before. */
const isTrendOfYesterday = params.get("source") === "yesterday";
/** Only the first stay date has this room type. */
const EXTRA_ROOM = params.has("extra-room") ? { code: "WASHITSU", extra: 500 } : null;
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

/** Added to our own prices once the event below says that the rates were changed. */
const RATE_RISE = 500;
let ownRise = 0;
document.addEventListener("mock-new-rate", () => {
    ownRise = RATE_RISE;
});

const counts = new Map<string, number>();
export const competitorSource: CompetitorHistoryDataSource = {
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

/** The real writer in front of a made-up server. The count goes up with every batch that is fetched. */
const writer = createCompetitorHistoryWriter({
    lockRunner: (_name, _signal, run) => run(),
    store: createMemoryStore(),
    transport: {
        async read(request) {
            if (request.kind === "competitor-prices") {
                return createPriceResponse(request.stayDate, request.jalanRoomTypes);
            }
            count("capture-competitor");
            await waitFor("capture");
            if (captureState === "fail") {
                throw new Error("made-up failure");
            }
            if (captureState === "refused") {
                throw new NextReadHttpError(request.kind, 429);
            }
            return captureState === "no-competitors" ? [] : HOTELS.slice(1).map(({ id, name }) => ({ name, yad_no: id }));
        }
    }
});
export const competitorWriter: CompetitorHistoryWriter = {
    cancel() {
        count("cancel-capture-competitor");
        writer.cancel();
    },
    capture: (options) => writer.capture(options),
    stop: () => writer.stop()
};

export const trendSource: PriceTrendComparisonDataSource = {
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

export const trendWriter: PriceTrendCaptureWriter = {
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

function listPlans(hotel: typeof HOTELS[number], stayDate: string, lead: number, roomType: string | null): {
    guestCount: number;
    meal: string;
    price: number;
    room: string;
}[] {
    const rooms = EXTRA_ROOM !== null && stayDate === STAY_DATE ? [...ROOMS, EXTRA_ROOM] : ROOMS;
    return rooms.filter(({ code }) => roomType === null || code === roomType).flatMap((room) => MEALS.flatMap((meal) => (
        [1, 2, 3, 4].filter((guestCount) => MISSING_GUESTS.get(hotel.id)?.includes(guestCount) !== true).map((guestCount) => ({
            guestCount,
            meal: meal.code,
            price: priceOf(hotel.prices, guestCount, lead) + room.extra + meal.extra,
            room: room.code
        }))
    )));
}

/** What the server says now, in its own words. Another facility has no prices. */
function createPriceResponse(stayDate: string, roomTypes: readonly string[]): unknown {
    const roomType = roomTypes[0] ?? null;
    const lead = Math.max(0, getDaysBetweenDateKeys(normalizeDateKey(stayDate) ?? "", getPriceFeedToday()) ?? 0);
    const shownFacility = document.querySelector("[data-mock-facility]")?.textContent ?? FACILITY_LABEL;
    const createHotel = (hotel: typeof HOTELS[number]): unknown => ({
        plans: shownFacility !== FACILITY_LABEL ? [] : listPlans(hotel, stayDate, lead, roomType).map((plan) => ({
            jalan_facility_room_type: plan.room,
            meal_type: plan.meal,
            num_guests: plan.guestCount,
            plan_name: "plan",
            price: plan.price + (hotel.id === "own" ? ownRise : 0),
            price_diff: 0,
            url: ""
        })),
        yad_no: hotel.id
    });
    const [own, ...competitors] = HOTELS.map(createHotel);
    return { competitors, own };
}

function createMemoryStore(): CompetitorHistorySnapshotStore {
    const records = new Map<string, CompetitorPriceSnapshotRecord>();
    return {
        async addAndPrune(record) {
            records.set(record.snapshotKey, record);
            return { status: "stored", deletedCount: 0 };
        },
        readBySnapshotKey: async (key) => records.get(key) ?? null
    };
}

function createSnapshots(stayDate: string, leads: readonly number[]): CompetitorPriceSnapshotRecord[] {
    return leads.flatMap((lead) => [null, ...COMPETITOR_HISTORY_ROOM_TYPES].map((roomType) => createSnapshot(stayDate, lead, roomType)));
}

function createSnapshot(stayDate: string, lead: number, roomType: string | null): CompetitorPriceSnapshotRecord {
    const createHotel = (hotel: typeof HOTELS[number]) => ({
        plans: listPlans(hotel, stayDate, lead, roomType).map(({ guestCount, meal, price, room }) => ({
            jalanFacilityRoomType: room,
            mealType: meal,
            numGuests: guestCount,
            planName: null,
            price,
            priceDiff: null,
            url: null,
            yadNo: hotel.id
        })),
        yadNo: hotel.id
    });
    const [own, ...competitors] = HOTELS.map(createHotel);
    const observedOn = shiftDate(stayDate, -lead) ?? "";
    const searchConditionRaw = {
        competitorYadNos: competitors.map(({ yadNo }) => yadNo),
        jalanRoomTypes: roomType === null ? null : [roomType],
        maxNumGuests: 6,
        mealTypes: null,
        minNumGuests: 1,
        planNameContains: null,
        planNameWords: null,
        stayDate
    };
    return {
        competitorSet: HOTELS.slice(1).map(({ id, name }) => ({
            name: nameHotel(id, name, lead > readTodayLead(stayDate)),
            yadNo: id
        })),
        conditionSignature: buildCompetitorPriceConditionSignature(searchConditionRaw),
        endpoint: "/api/v5/competitor_prices",
        facilityId: FACILITY_ID,
        fetchedAt: `${observedOn}T01:30:00.000Z`,
        payload: { competitors, own: own ?? null },
        query: "fixture",
        schemaVersion: "competitor_price_snapshot:v1",
        searchConditionRaw,
        snapshotKey: buildNextCompetitorHistorySnapshotKey(FACILITY_ID, stayDate, observedOn, roomType),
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
