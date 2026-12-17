import {
    BOOKING_CURVE_ENDPOINT,
    BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION,
    type BookingCurveRawSourceRecord
} from "../../bookingCurveRawSourceContract";
import { getDaysBetweenDateKeys, normalizeDateKey } from "../../curveCore";
import type { ExistingIndexedDbReadResult } from "../../indexedDbReadOnly";
import { compactStoredObservationDate } from "../bookingCurve/bookingCurveSourceStore";

type ExistingReadMissingReason = Extract<
    ExistingIndexedDbReadResult<unknown>,
    { status: "missing" }
>["reason"];
type ExistingReadUnavailableReason = Extract<
    ExistingIndexedDbReadResult<unknown>,
    { status: "unavailable" }
>["reason"];
type ExistingReadErrorReason = Extract<
    ExistingIndexedDbReadResult<unknown>,
    { status: "error" }
>["reason"];
type LiveCalendarGroupReadFailure = Exclude<
    LiveCalendarGroupEvidenceValue<never>,
    { status: "ready" } | { status: "tail-pending" }
>;

export type LiveCalendarGroupEvidenceMissingReason =
    | ExistingReadMissingReason
    | "booking-record-missing"
    | "segment-points-missing";

export type LiveCalendarGroupEvidenceUnavailableReason = ExistingReadUnavailableReason;

export type LiveCalendarGroupEvidenceErrorReason = ExistingReadErrorReason;

export type LiveCalendarGroupEvidenceValue<T> =
    | { status: "ready"; value: T }
    | { status: "missing"; reason: LiveCalendarGroupEvidenceMissingReason }
    | {
        status: "tail-pending";
        reason: "past-as-of-prefix";
        sourceAsOfDate: string;
        fetchedAt: string;
    }
    | { status: "unavailable"; reason: LiveCalendarGroupEvidenceUnavailableReason }
    | { status: "error"; reason: LiveCalendarGroupEvidenceErrorReason };

export interface LiveCalendarGroupCurveValue {
    currentRooms: number;
    source: {
        endpoint: string;
        query: string;
        asOfDate: string;
        fetchedAt: string;
        freshnessDays: number;
    };
}

export interface LiveCalendarGroupEvidence {
    stayDate: string;
    groupCurve: LiveCalendarGroupEvidenceValue<LiveCalendarGroupCurveValue>;
}

export interface BuildLiveCalendarGroupEvidenceOptions {
    facilityId: string;
    asOfDate: string;
    visibleStayDates: readonly string[];
    bookingRawRecords: readonly BookingCurveRawSourceRecord[];
    bookingReadStatus: ExistingIndexedDbReadResult<BookingCurveRawSourceRecord>;
}

type ResolvedBookingRecord =
    | { status: "ready"; record: BookingCurveRawSourceRecord }
    | {
        status: "tail-pending";
        reason: "past-as-of-prefix";
        sourceAsOfDate: string;
        fetchedAt: string;
        record: BookingCurveRawSourceRecord;
    }
    | Exclude<
        LiveCalendarGroupEvidenceValue<never>,
        { status: "ready" } | { status: "tail-pending" }
    >;

export function buildLiveCalendarGroupEvidence(
    options: BuildLiveCalendarGroupEvidenceOptions
): LiveCalendarGroupEvidence[] {
    const asOfDate = toCompactDateKey(options.asOfDate);
    const visibleStayDates = normalizeVisibleStayDates(options.visibleStayDates);
    if (options.facilityId.trim() === "" || asOfDate === null) {
        return [];
    }
    const bookingReadFailure = convertReadFailure(options.bookingReadStatus);
    const recordsByStayDate = new Map<string, BookingCurveRawSourceRecord[]>();
    for (const record of options.bookingRawRecords) {
        const stayDate = toCompactDateKey(record.stayDate) ?? "";
        const records = recordsByStayDate.get(stayDate) ?? [];
        records.push(record);
        recordsByStayDate.set(stayDate, records);
    }
    return visibleStayDates.map((stayDate): LiveCalendarGroupEvidence => {
        const bookingRecord = bookingReadFailure ?? resolveBookingRecord({
            facilityId: options.facilityId,
            stayDate,
            asOfDate,
            expectedQuery: `date=${stayDate}`,
            records: recordsByStayDate.get(stayDate) ?? []
        });
        return {
            stayDate,
            groupCurve: resolveGroupCurveEvidence(bookingRecord, stayDate, asOfDate)
        };
    });
}

function resolveBookingRecord(options: {
    facilityId: string;
    stayDate: string;
    asOfDate: string;
    expectedQuery: string;
    records: readonly BookingCurveRawSourceRecord[];
}): ResolvedBookingRecord {
    const matchingRecords = options.records.filter((record) => isMatchingBookingRecord(
        record,
        options.facilityId,
        options.stayDate,
        options.expectedQuery
    ));
    const exactRecords = matchingRecords.filter((record) => toCompactDateKey(record.asOfDate) === options.asOfDate);
    const exactRecord = selectLatestFetchedRecord(exactRecords);
    if (exactRecord !== null) {
        return { status: "ready", record: exactRecord };
    }

    const pastRecord = matchingRecords
        .filter((record) => {
            const recordAsOfDate = toCompactDateKey(record.asOfDate);
            return recordAsOfDate !== null && recordAsOfDate < options.asOfDate;
        })
        .sort(compareBookingRecordRecency)
        .at(-1) ?? null;
    if (pastRecord !== null) {
        const sourceAsOfDate = toCompactDateKey(pastRecord.asOfDate);
        if (sourceAsOfDate !== null) {
            return {
                status: "tail-pending",
                reason: "past-as-of-prefix",
                sourceAsOfDate,
                fetchedAt: pastRecord.fetchedAt,
                record: pastRecord
            };
        }
    }
    return { status: "missing", reason: "booking-record-missing" };
}

function isMatchingBookingRecord(
    record: BookingCurveRawSourceRecord,
    facilityId: string,
    stayDate: string,
    expectedQuery: string
): boolean {
    return record.facilityId === facilityId
        && toCompactDateKey(record.stayDate) === stayDate
        && record.scope === "hotel"
        && record.roomGroupId === null
        && record.schemaVersion === BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION
        && record.endpoint === BOOKING_CURVE_ENDPOINT
        && record.query === expectedQuery
        && typeof record.response?.stay_date === "string"
        && toCompactDateKey(record.response.stay_date) === stayDate
        && parseTimestamp(record.fetchedAt) !== null;
}

function selectLatestFetchedRecord(
    records: readonly BookingCurveRawSourceRecord[]
): BookingCurveRawSourceRecord | null {
    return records.reduce<BookingCurveRawSourceRecord | null>((latest, record) => {
        if (latest === null) {
            return record;
        }
        return compareFetchedAt(latest.fetchedAt, record.fetchedAt) <= 0 ? record : latest;
    }, null);
}

function compareBookingRecordRecency(
    left: BookingCurveRawSourceRecord,
    right: BookingCurveRawSourceRecord
): number {
    const leftAsOfDate = toCompactDateKey(left.asOfDate) ?? "";
    const rightAsOfDate = toCompactDateKey(right.asOfDate) ?? "";
    return leftAsOfDate.localeCompare(rightAsOfDate)
        || compareFetchedAt(left.fetchedAt, right.fetchedAt)
        || left.cacheKey.localeCompare(right.cacheKey);
}

function resolveGroupCurveEvidence(
    bookingRecord: ResolvedBookingRecord,
    stayDate: string,
    asOfDate: string
): LiveCalendarGroupEvidenceValue<LiveCalendarGroupCurveValue> {
    if (
        bookingRecord.status !== "ready"
        && bookingRecord.status !== "tail-pending"
    ) {
        return bookingRecord;
    }
    const sourceAsOfDate = bookingRecord.status === "ready"
        ? asOfDate
        : bookingRecord.sourceAsOfDate;
    const freshnessDays = getDaysBetweenDateKeys(asOfDate, sourceAsOfDate);
    if (bookingRecord.status === "tail-pending") {
        return {
            status: "tail-pending",
            reason: bookingRecord.reason,
            sourceAsOfDate: bookingRecord.sourceAsOfDate,
            fetchedAt: bookingRecord.fetchedAt
        };
    }
    if (freshnessDays !== 0) {
        return { status: "missing", reason: "booking-record-missing" };
    }
    const lastObservableDate = stayDate < asOfDate ? stayDate : asOfDate;
    let currentDate = "";
    let currentRooms: number | null = null;
    for (const point of bookingRecord.record.response.booking_curve ?? []) {
        const value = point.group?.this_year_room_sum;
        const observedDate = compactStoredObservationDate(point.date);
        if (
            typeof value === "number"
            && Number.isFinite(value)
            && observedDate >= currentDate
            && observedDate <= lastObservableDate
            && (stayDate < asOfDate || observedDate === asOfDate)
        ) {
            currentDate = observedDate;
            currentRooms = value;
        }
    }
    if (currentRooms === null) {
        return { status: "missing", reason: "segment-points-missing" };
    }

    return {
        status: "ready",
        value: {
            currentRooms,
            source: {
                endpoint: bookingRecord.record.endpoint,
                query: bookingRecord.record.query,
                asOfDate: sourceAsOfDate,
                fetchedAt: bookingRecord.record.fetchedAt,
                freshnessDays
            }
        }
    };
}

function convertReadFailure<T>(
    readStatus: ExistingIndexedDbReadResult<T>
): LiveCalendarGroupReadFailure | null {
    if (readStatus.status === "ready") {
        return null;
    }
    if (readStatus.status === "missing") {
        return { status: "missing", reason: readStatus.reason };
    }
    if (readStatus.status === "unavailable") {
        return { status: "unavailable", reason: readStatus.reason };
    }
    return { status: "error", reason: readStatus.reason };
}

function normalizeVisibleStayDates(stayDates: readonly string[]): string[] {
    return Array.from(new Set(stayDates
        .map(toCompactDateKey)
        .filter((stayDate): stayDate is string => stayDate !== null)))
        .sort();
}

function toCompactDateKey(value: string): string | null {
    const normalized = normalizeDateKey(value);
    return normalized === null ? null : normalized.replace(/-/gu, "");
}

function parseTimestamp(value: string): number | null {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? timestamp : null;
}

function compareFetchedAt(left: string, right: string): number {
    return (parseTimestamp(left) ?? Number.NEGATIVE_INFINITY)
        - (parseTimestamp(right) ?? Number.NEGATIVE_INFINITY);
}
