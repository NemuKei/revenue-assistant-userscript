import { normalizeDateKey } from "../../curveCore";
import { toJstDate } from "../jstToday";
import {
    createPriceComparison,
    OWN_FACILITY_ID,
    PRICE_GUEST_COUNTS,
    type ObservedPrice,
    type PriceComparison,
    type PriceGuestCount
} from "./priceComparison";
import {
    formatPriceConditionMealType,
    formatPriceConditionRoomType,
    PRICE_CONDITION_MEAL_TYPES,
    PRICE_CONDITION_PRIMARY_ROOM_TYPES,
    PRICE_CONDITION_ROOM_TYPES,
    sortPriceConditionNames,
    type PriceConditionFilters
} from "./priceConditionFilter";

/** Always offered, because a room type is only asked for once it is chosen. */
const PRICE_TREND_MEAL_TYPE_NAMES = sortPriceConditionNames(
    PRICE_CONDITION_MEAL_TYPES.map(formatPriceConditionMealType)
);
const PRICE_TREND_ROOM_TYPE_NAMES = sortPriceConditionNames(
    PRICE_CONDITION_PRIMARY_ROOM_TYPES.map(formatPriceConditionRoomType)
);

interface NormalizedPriceTrendFacility {
    id: string;
    isOwn: boolean;
    name: string;
}

interface NormalizedPriceTrendPoint {
    leadTimeDays: number;
    price: number | null;
}

interface NormalizedPriceTrendSeries {
    facilityId: string;
    points: NormalizedPriceTrendPoint[];
}

interface NormalizedPriceTrendRecord {
    facilityId: string;
    facilities: NormalizedPriceTrendFacility[];
    fetchedAt: string;
    guestCount: PriceGuestCount;
    mealType: string;
    roomType: string | null;
    series: NormalizedPriceTrendSeries[];
    stayDate: string;
}

const PRICE_TREND_SCHEMA_VERSION = "price_trend:v1";

/** Null when nothing was recorded for this stay date. */
export function buildPriceTrendComparison(options: {
    facilityId: string;
    filters: PriceConditionFilters;
    records: readonly unknown[];
    stayDate: string;
}): PriceComparison | null {
    const stayDate = normalizeDateKey(options.stayDate);
    const facilityId = options.facilityId.trim();
    if (stayDate === null) {
        return null;
    }
    const records = selectLatestRecordsByScope(
        options.records
            .map(normalizePriceTrendRecord)
            .filter((record): record is NormalizedPriceTrendRecord => (
                record !== null
                && record.facilityId === facilityId
                && normalizeDateKey(record.stayDate) === stayDate
            ))
    );
    if (records.length === 0) {
        return null;
    }
    const { mealType, roomType } = options.filters;
    const selected = selectRecordsForRoomType(records, roomType).filter((record) => (
        mealType === null || formatPriceConditionMealType(record.mealType) === mealType
    ));
    return createPriceComparison({
        competitors: listCompetitors(selected.length === 0 ? records : selected),
        daysBeforeStay: selected.flatMap(({ series }) => series.flatMap(({ points }) => (
            points.map((point) => point.leadTimeDays)
        ))),
        mealTypes: sortPriceConditionNames([
            ...PRICE_TREND_MEAL_TYPE_NAMES,
            ...records.map((record) => formatPriceConditionMealType(record.mealType))
        ]),
        prices: selected.flatMap(listPrices),
        readOn: selected.reduce<string | null>((earliest, { fetchedAt }) => {
            const date = toJstDate(fetchedAt);
            return date !== null && (earliest === null || date < earliest) ? date : earliest;
        }, null),
        roomTypes: sortPriceConditionNames([
            ...PRICE_TREND_ROOM_TYPE_NAMES,
            ...records.flatMap((record) => record.roomType === null ? [] : [formatPriceConditionRoomType(record.roomType)])
        ]),
        stayDate
    });
}

function normalizePriceTrendRecord(value: unknown): NormalizedPriceTrendRecord | null {
    if (
        !isRecord(value)
        || value.schemaVersion !== PRICE_TREND_SCHEMA_VERSION
        || !isNonEmptyString(value.recordKey)
        || !isNonEmptyString(value.facilityId)
        || !isNonEmptyString(value.stayDate)
        || !isGuestCount(value.numGuests)
        || !isNonEmptyString(value.mealType)
        || !isNullableString(value.roomType)
        || !isNullableString(value.roomTypeLabel)
        || !isNonEmptyString(value.fetchedAt)
        || !Array.isArray(value.facilities)
        || !isRecord(value.payload)
        || !Array.isArray(value.payload.yads)
        || !isNullableString(value.payload.latestSourceUpdatedAt)
    ) {
        return null;
    }
    const facilities = value.facilities
        .map(normalizeFacility)
        .filter((facility): facility is NormalizedPriceTrendFacility => facility !== null);
    const series = value.payload.yads
        .map(normalizeSeries)
        .filter((item): item is NormalizedPriceTrendSeries => item !== null);
    if (facilities.length === 0 || series.length !== value.payload.yads.length) {
        return null;
    }
    return {
        facilityId: value.facilityId.trim(),
        facilities,
        fetchedAt: value.fetchedAt,
        guestCount: value.numGuests,
        mealType: value.mealType.trim(),
        roomType: normalizeNullableString(value.roomType),
        series,
        stayDate: value.stayDate
    };
}

function normalizeFacility(value: unknown): NormalizedPriceTrendFacility | null {
    if (
        !isRecord(value)
        || !isNonEmptyString(value.yadNo)
        || !isNonEmptyString(value.name)
        || (value.role !== "own" && value.role !== "competitor")
    ) {
        return null;
    }
    return {
        id: value.yadNo.trim(),
        isOwn: value.role === "own",
        name: value.name.trim()
    };
}

function normalizeSeries(value: unknown): NormalizedPriceTrendSeries | null {
    if (!isRecord(value) || !isNonEmptyString(value.yadNo) || !Array.isArray(value.points)) {
        return null;
    }
    return {
        facilityId: value.yadNo.trim(),
        points: value.points
            .map(normalizePoint)
            .filter((point): point is NormalizedPriceTrendPoint => point !== null)
    };
}

function normalizePoint(value: unknown): NormalizedPriceTrendPoint | null {
    if (
        !isRecord(value)
        || typeof value.leadTimeDays !== "number"
        || !Number.isInteger(value.leadTimeDays)
        || value.leadTimeDays < 0
        || !isNullableFiniteNumber(value.priceIncludingTax)
        || !isNullableString(value.date)
        || !isNullableString(value.status)
    ) {
        return null;
    }
    return {
        leadTimeDays: value.leadTimeDays,
        price: value.priceIncludingTax
    };
}

function selectLatestRecordsByScope(
    records: readonly NormalizedPriceTrendRecord[]
): NormalizedPriceTrendRecord[] {
    const latest = new Map<string, NormalizedPriceTrendRecord>();
    for (const record of records) {
        const key = [
            record.guestCount,
            record.mealType,
            record.roomType ?? "unspecified"
        ].join("\u001f");
        const current = latest.get(key);
        if (current === undefined || current.fetchedAt < record.fetchedAt) {
            latest.set(key, record);
        }
    }
    return Array.from(latest.values()).sort((left, right) => (
        left.guestCount - right.guestCount
        || left.mealType.localeCompare(right.mealType)
        || (left.roomType ?? "").localeCompare(right.roomType ?? "")
    ));
}

/** All room types have a request of their own. Only when each of them was recorded one by one do they replace it. */
function selectRecordsForRoomType(
    records: readonly NormalizedPriceTrendRecord[],
    roomType: string | null
): NormalizedPriceTrendRecord[] {
    const perRoomType = records.filter((record) => record.roomType !== null);
    if (roomType !== null) {
        return perRoomType.filter((record) => formatPriceConditionRoomType(record.roomType ?? "") === roomType);
    }
    return hasEveryRoomType(perRoomType)
        ? perRoomType
        // Some of the room types alone would pass off their lowest price as the lowest of all.
        : records.filter((record) => record.roomType === null);
}

function hasEveryRoomType(records: readonly NormalizedPriceTrendRecord[]): boolean {
    const scopes = new Set(records.map((record) => `${record.guestCount}|${record.mealType}|${record.roomType}`));
    return PRICE_CONDITION_ROOM_TYPES.every((roomType) => (
        PRICE_CONDITION_MEAL_TYPES.every((mealType) => (
            PRICE_GUEST_COUNTS.every((guestCount) => scopes.has(`${guestCount}|${mealType}|${roomType}`))
        ))
    ));
}

function listCompetitors(records: readonly NormalizedPriceTrendRecord[]): { id: string; name: string }[] {
    const names = new Map<string, string>();
    for (const { id, isOwn, name } of records.flatMap((record) => record.facilities)) {
        if (!isOwn && !names.has(id)) {
            names.set(id, name);
        }
    }
    return Array.from(names, ([id, name]) => ({ id, name }))
        .sort((left, right) => left.name.localeCompare(right.name, "ja") || left.id.localeCompare(right.id));
}

function listPrices(record: NormalizedPriceTrendRecord): ObservedPrice[] {
    const ownIds = new Set(record.facilities.filter((facility) => facility.isOwn).map((facility) => facility.id));
    const meal = formatPriceConditionMealType(record.mealType);
    const room = record.roomType === null ? null : formatPriceConditionRoomType(record.roomType);
    return record.series.flatMap(({ facilityId, points }) => points.flatMap(({ leadTimeDays, price }) => (
        price === null || price < 0
            ? []
            : [{
                daysBeforeStay: leadTimeDays,
                entry: { meal, price, room },
                facilityId: ownIds.has(facilityId) ? OWN_FACILITY_ID : facilityId,
                guestCount: record.guestCount
            }]
    )));
}

function normalizeNullableString(value: string | null): string | null {
    const trimmed = value?.trim() ?? "";
    return trimmed === "" ? null : trimmed;
}

function isGuestCount(value: unknown): value is PriceGuestCount {
    return PRICE_GUEST_COUNTS.includes(value as PriceGuestCount);
}

function isNullableString(value: unknown): value is string | null {
    return value === null || typeof value === "string";
}

function isNullableFiniteNumber(value: unknown): value is number | null {
    return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
