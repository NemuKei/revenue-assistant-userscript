import {
    BOOKING_CURVE_ENDPOINT,
    BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION,
    buildBookingCurveRawSourceCacheKey,
    type BookingCurveRawSourceRecord
} from "../../bookingCurveRawSourceContract";
import {
    getRecentWeighted90CandidateStayDates,
    getSeasonalComponentCandidateStayDates,
    getUtcWeekday,
    normalizeDateKey,
    shiftDate,
    toCompactDateKey,
    type BookingCurveApiResponse
} from "../../curveCore";
import { LEAD_TIME_BUCKET_TICKS } from "../../leadTimeBuckets";
import type {
    BookingCurveReferenceDataLoadResult,
    BookingCurveReferenceDataSource,
    BookingCurveReferenceScope
} from "../analyze/bookingCurveReferenceDataSource";
import type {
    BookingCurveRankStatusDataSource,
    BookingCurveRankStatusLoadResult
} from "../analyze/bookingCurveRankStatusDataSource";
import type { BookingCurveRankStatusEvent } from "../analyze/bookingCurveRankMarkerModel";
import { startBookingCurveReferenceRuntime } from "../analyze/bookingCurveReferenceRuntime";

const FACILITY_ID = "yad:fixture";
const FACILITY_LABEL = "施設A（mock）";
const STAY_DATE = "20260812";
const AS_OF_DATE = "20260723";
const FIXTURE_EVALUATION_TICKS = [30, 22, 21, 20] as const;
const SCOPES: readonly BookingCurveReferenceScope[] = [
    { key: "hotel", kind: "hotel", label: "ホテル全体", roomGroupId: null },
    { key: "room:single", kind: "roomGroup", label: "シングル（mock）", roomGroupId: "single" },
    { key: "room:twin", kind: "roomGroup", label: "ツイン（mock）", roomGroupId: "twin" }
];
type FixtureResult = Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>;
const params = new URLSearchParams(window.location.search);
const fixtureMode = params.get("state") ?? "ready";
const rankMode = params.get("rank") ?? "ready";
/** Bookings of the shown stay date against the usual ones, so the gaps can also be negative. */
const currentShare = Number(params.get("share") ?? "1");
const counts = new Map<string, number>();
let isResolved = false;
let notifyStored: (scopeKey?: string) => void = () => undefined;
/** The missing sources arrive one by one and are all there with the last one. */
let settle: () => void = () => undefined;
const completion = new Promise<void>((resolve) => {
    settle = resolve;
});
document.addEventListener("mock-stored", (event) => {
    notifyStored(event instanceof CustomEvent ? event.detail as string : undefined);
});
document.addEventListener("mock-settled", () => {
    isResolved = true;
    settle();
});
document.addEventListener("mock-failed", () => {
    settle();
});

const dataSource: BookingCurveReferenceDataSource = {
    cancel() {
        count("cancel");
    },
    async load(stayDate, asOfDate, scopeKey): Promise<BookingCurveReferenceDataLoadResult> {
        count("load");
        count(`load-${scopeKey.replace(/[^a-z0-9]+/giu, "-")}`);
        const contextKey = `${stayDate}|${asOfDate}`;
        const scope = SCOPES.find((item) => item.key === scopeKey);
        if (scope === undefined) {
            return { status: "error", contextKey, reason: "scope-invalid" };
        }
        if (fixtureMode === "error") {
            return { status: "error", contextKey, reason: "read-failed" };
        }
        if (fixtureMode === "loading" && !isResolved) {
            await new Promise((resolve) => {
                document.addEventListener("mock-settled", resolve, { once: true });
            });
        }
        const isCold = fixtureMode === "cold" && !isResolved;
        const isPartial = fixtureMode === "partial" && !isResolved;
        const records = isCold ? [] : buildFixtureRecords(scope, AS_OF_DATE);
        const shown = isPartial ? records.filter((record) => record.stayDate === STAY_DATE) : records;
        return {
            status: "ready",
            acquisitionDiagnostics: {
                current: {
                    candidateTaskCount: 1,
                    dueTaskCount: isCold ? 1 : 0,
                    outcome: "ready",
                    ...(isCold ? { completion } : {})
                },
                reference: {
                    candidateTaskCount: 40,
                    dueTaskCount: isCold || isPartial ? 40 : 0,
                    outcome: "ready",
                    ...(isCold || isPartial ? { completion } : {})
                },
                referenceDeferred: false
            },
            asOfDate: AS_OF_DATE,
            contextKey,
            facilityId: FACILITY_ID,
            facilityLabel: FACILITY_LABEL,
            readProfile: "full",
            readStatus: isCold
                ? { status: "missing", reason: "database-missing" }
                : { status: "ready", records: shown },
            records: shown,
            scope,
            scopes: SCOPES,
            stayDate: STAY_DATE
        } satisfies FixtureResult;
    },
    reset() {
        count("reset");
    },
    stop() {},
    subscribe(listener) {
        notifyStored = listener;
        return () => {
            notifyStored = () => undefined;
        };
    }
};

const rankStatusDataSource: BookingCurveRankStatusDataSource = {
    cancel() {
        count("rank-cancel");
    },
    async load(facilityId, stayDate): Promise<BookingCurveRankStatusLoadResult> {
        count("rank-load");
        const contextKey = `${facilityId}|${stayDate}`;
        if (rankMode === "error") {
            return { status: "error", contextKey, reason: "request-failed" };
        }
        const events = rankMode === "empty" ? [] : [
            createRankEvent("single", "2026-07-13", 30, "11", "12", "fixture-person"),
            createRankEvent("single", "2026-07-22", 21, "12", "11", null),
            createRankEvent("twin", "2026-07-03", 40, "10", "9", null)
        ];
        return {
            status: "ready",
            contextKey,
            facilityId,
            snapshot: { assessmentEvents: events, events, invalidEventCount: 0, stayDate },
            stayDate
        };
    },
    reset() {},
    stop() {}
};

startBookingCurveReferenceRuntime(document, window, {
    dataSource,
    rankStatusDataSource,
    resolveAsOfDate: () => AS_OF_DATE,
    resolveStayDate: (location) => location.pathname.includes("/dev/fixtures/next-analyze-booking-curve/")
        ? location.pathname.endsWith("/2026-08-13") ? "20260813" : STAY_DATE
        : null
});

function count(name: string): void {
    const value = (counts.get(name) ?? 0) + 1;
    counts.set(name, value);
    document.documentElement.setAttribute(`data-mock-${name}-count`, String(value));
}

function createRankEvent(
    roomGroupId: string,
    reflectedDate: string,
    daysBeforeStay: number,
    beforeRankName: string,
    afterRankName: string,
    reflectorName: string | null
): BookingCurveRankStatusEvent {
    return {
        afterRankName,
        beforeRankName,
        daysBeforeStay,
        reflectedAt: `${reflectedDate}T03:30:00.000Z`,
        reflectedDate,
        reflectorName,
        roomGroupId,
        signature: `${reflectedDate}:${beforeRankName}:${afterRankName}`,
        stayDate: STAY_DATE
    };
}

function buildFixtureRecords(
    scope: BookingCurveReferenceScope,
    asOfDate: string
): BookingCurveRawSourceRecord[] {
    const normalizedStayDate = normalizeDateKey(STAY_DATE);
    const normalizedAsOfDate = normalizeDateKey(asOfDate);
    const weekday = normalizedStayDate === null ? null : getUtcWeekday(normalizedStayDate);
    if (normalizedStayDate === null || normalizedAsOfDate === null || weekday === null) {
        return [];
    }
    const stayDates = new Set<string>([normalizedStayDate]);
    for (const candidate of getRecentWeighted90CandidateStayDates({
        targetStayDate: normalizedStayDate,
        asOfDate: normalizedAsOfDate,
        ticks: LEAD_TIME_BUCKET_TICKS
    })) {
        stayDates.add(candidate);
    }
    for (const candidate of getSeasonalComponentCandidateStayDates({
        targetMonth: normalizedStayDate.slice(0, 7),
        weekday
    })) {
        stayDates.add(candidate);
    }
    return Array.from(stayDates).map((stayDate) => createRawRecord(scope, stayDate, normalizedAsOfDate));
}

function createRawRecord(
    scope: BookingCurveReferenceScope,
    stayDate: string,
    asOfDate: string
): BookingCurveRawSourceRecord {
    const compactStayDate = toCompactDateKey(stayDate) ?? stayDate.replaceAll("-", "");
    const compactAsOfDate = toCompactDateKey(asOfDate) ?? asOfDate.replaceAll("-", "");
    const roomGroupId = scope.kind === "roomGroup" ? scope.roomGroupId : null;
    const query = roomGroupId === null
        ? `date=${compactStayDate}`
        : `date=${compactStayDate}&rm_room_group_id=${roomGroupId}`;
    return {
        cacheKey: buildBookingCurveRawSourceCacheKey({
            facilityId: FACILITY_ID,
            stayDate: compactStayDate,
            asOfDate: compactAsOfDate,
            scope: scope.kind,
            ...(roomGroupId === null ? {} : { roomGroupId }),
            endpoint: BOOKING_CURVE_ENDPOINT,
            query
        }),
        facilityId: FACILITY_ID,
        stayDate: compactStayDate,
        asOfDate: compactAsOfDate,
        scope: scope.kind,
        roomGroupId,
        endpoint: BOOKING_CURVE_ENDPOINT,
        query,
        fetchedAt: "2026-07-23T01:30:00.000Z",
        schemaVersion: BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION,
        response: createBookingCurveResponse(scope, stayDate, asOfDate)
    };
}

function createBookingCurveResponse(
    scope: BookingCurveReferenceScope,
    stayDate: string,
    asOfDate: string
): BookingCurveApiResponse {
    const roomScale = scope.kind === "hotel" ? 3 : scope.roomGroupId === "twin" ? 1.25 : 1;
    const staySeed = Number(stayDate.slice(-2)) % 7;
    const share = toCompactDateKey(stayDate) === STAY_DATE ? currentShare : 1;
    const finalRooms = Math.round((14 + staySeed) * roomScale * share);
    const bookingCurve = Array.from(new Set([
        ...LEAD_TIME_BUCKET_TICKS,
        ...FIXTURE_EVALUATION_TICKS
    ])).flatMap((tick) => {
        const observedDate = tick === "ACT" ? stayDate : shiftDate(stayDate, -tick);
        if (observedDate === null || observedDate > asOfDate) {
            return [];
        }
        const leadDays = tick === "ACT" ? 0 : tick;
        const progress = Math.max(0, Math.min(1, 1 - (leadDays / 390)));
        const all = Math.max(0, Math.round(finalRooms * progress));
        const group = Math.max(0, Math.round(all * (0.12 + ((staySeed % 3) * 0.04))));
        return [{
            date: observedDate,
            all: { this_year_room_sum: all },
            transient: { this_year_room_sum: Math.max(0, all - group) },
            group: { this_year_room_sum: group }
        }];
    });
    return {
        stay_date: toCompactDateKey(stayDate) ?? stayDate,
        max_room_count: Math.round(26 * roomScale),
        booking_curve: bookingCurve
    };
}
