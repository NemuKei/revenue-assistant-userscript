import {
    COMPETITOR_PRICE_SNAPSHOT_SCHEMA_VERSION,
    type CompetitorPriceSnapshotPlan,
    type CompetitorPriceSnapshotRecord
} from "../../competitorPriceSnapshotContract";
import { getDaysBetweenDateKeys, normalizeDateKey } from "../../curveCore";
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
    sortPriceConditionNames,
    type PriceConditionFilters
} from "./priceConditionFilter";

/** Null when nothing was recorded for this stay date. */
export function buildCompetitorHistoryComparison(options: {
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
    const records = options.records
        .map(normalizeSnapshotRecord)
        .filter((record): record is CompetitorPriceSnapshotRecord => (
            record !== null
            && record.facilityId === facilityId
            && normalizeDateKey(record.stayDate) === stayDate
        ))
        .sort(compareFetchedAt);
    if (records.length === 0) {
        return null;
    }
    const selected = selectLatestConditionGroup(selectRecordsForRoomType(records, options.filters.roomType));
    const daily = selectLatestRecordPerDay(selected).flatMap(({ date, record }) => {
        const daysBeforeStay = getDaysBetweenDateKeys(stayDate, date);
        return daysBeforeStay === null ? [] : [{ daysBeforeStay, record }];
    });
    return createPriceComparison({
        competitors: listCompetitors(selected.length === 0 ? records : selected),
        daysBeforeStay: daily.map(({ daysBeforeStay }) => daysBeforeStay),
        mealTypes: listOfferedNames(records, (plan) => plan.mealType, formatPriceConditionMealType),
        prices: daily.flatMap(({ daysBeforeStay, record }) => (
            listPrices(record, options.filters).map((price) => ({ ...price, daysBeforeStay }))
        )),
        readOn: toJstDate(selected.at(-1)?.fetchedAt ?? ""),
        roomTypes: listOfferedNames(records, (plan) => plan.jalanFacilityRoomType, formatPriceConditionRoomType),
        stayDate
    });
}

function normalizeSnapshotRecord(value: unknown): CompetitorPriceSnapshotRecord | null {
    if (!isRecord(value)) {
        return null;
    }
    if (
        !isNonEmptyString(value.snapshotKey)
        || !isNonEmptyString(value.facilityId)
        || !isNonEmptyString(value.stayDate)
        || !isNonEmptyString(value.conditionSignature)
        || !isNonEmptyString(value.fetchedAt)
        || value.schemaVersion !== COMPETITOR_PRICE_SNAPSHOT_SCHEMA_VERSION
        || !isRecord(value.searchConditionRaw)
        || !Array.isArray(value.competitorSet)
        || !isRecord(value.payload)
    ) {
        return null;
    }
    if (
        !value.competitorSet.every((item) => (
            isRecord(item)
            && isNonEmptyString(item.yadNo)
            && isNonEmptyString(item.name)
        ))
        || !isSnapshotHotelOrNull(value.payload.own)
        || !Array.isArray(value.payload.competitors)
        || !value.payload.competitors.every(isSnapshotHotel)
    ) {
        return null;
    }
    const jalanRoomTypes = value.searchConditionRaw.jalanRoomTypes;
    if (
        jalanRoomTypes !== undefined
        && jalanRoomTypes !== null
        && (!Array.isArray(jalanRoomTypes) || !jalanRoomTypes.every(isNonEmptyString))
    ) {
        return null;
    }
    return value as unknown as CompetitorPriceSnapshotRecord;
}

function isSnapshotHotelOrNull(value: unknown): boolean {
    return value === null || isSnapshotHotel(value);
}

function isSnapshotHotel(value: unknown): boolean {
    return isRecord(value)
        && isNonEmptyString(value.yadNo)
        && Array.isArray(value.plans)
        && value.plans.every(isSnapshotPlan);
}

function isSnapshotPlan(value: unknown): boolean {
    return isRecord(value)
        && isNonEmptyString(value.yadNo)
        && isOptionalFiniteNumber(value.numGuests)
        && isOptionalFiniteNumber(value.price)
        && isOptionalString(value.mealType)
        && isOptionalString(value.jalanFacilityRoomType);
}

function selectRecordsForRoomType(
    records: readonly CompetitorPriceSnapshotRecord[],
    roomType: string | null
): CompetitorPriceSnapshotRecord[] {
    const listRequested = (record: CompetitorPriceSnapshotRecord): string[] => (
        (record.searchConditionRaw.jalanRoomTypes ?? []).map(formatPriceConditionRoomType)
    );
    const requested = roomType === null ? [] : records.filter((record) => listRequested(record).includes(roomType));
    return requested.length > 0 ? requested : records.filter((record) => listRequested(record).length === 0);
}

function selectLatestConditionGroup(
    records: readonly CompetitorPriceSnapshotRecord[]
): CompetitorPriceSnapshotRecord[] {
    const groups = new Map<string, CompetitorPriceSnapshotRecord[]>();
    for (const record of records) {
        const group = groups.get(record.conditionSignature) ?? [];
        group.push(record);
        groups.set(record.conditionSignature, group);
    }
    return Array.from(groups.values())
        .map((group) => group.sort(compareFetchedAt))
        .sort((left, right) => {
            const latestComparison = compareFetchedAt(right.at(-1), left.at(-1));
            return latestComparison !== 0 ? latestComparison : right.length - left.length;
        })[0] ?? [];
}

function selectLatestRecordPerDay(
    records: readonly CompetitorPriceSnapshotRecord[]
): { date: string; record: CompetitorPriceSnapshotRecord }[] {
    const byDate = new Map<string, CompetitorPriceSnapshotRecord>();
    for (const record of records) {
        const date = toJstDate(record.fetchedAt);
        const current = date === null ? undefined : byDate.get(date);
        if (date !== null && (current === undefined || compareFetchedAt(current, record) < 0)) {
            byDate.set(date, record);
        }
    }
    return Array.from(byDate, ([date, record]) => ({ date, record }));
}

/** The last recorded name counts, and the place in the list stays. */
function listCompetitors(records: readonly CompetitorPriceSnapshotRecord[]): { id: string; name: string }[] {
    const names = new Map<string, string>();
    for (const { competitorSet } of records) {
        for (const { name, yadNo } of competitorSet) {
            names.set(yadNo, name);
        }
    }
    return Array.from(names, ([id, name]) => ({ id, name }));
}

/** A stay date can hold a hundred thousand plans, so each different code is read once. */
function listOfferedNames(
    records: readonly CompetitorPriceSnapshotRecord[],
    codeOf: (plan: CompetitorPriceSnapshotPlan) => string | null,
    format: (code: string) => string
): string[] {
    const codes = new Set<string | null>();
    for (const { payload } of records) {
        for (const { plans } of [...(payload.own === null ? [] : [payload.own]), ...payload.competitors]) {
            for (const plan of plans) {
                codes.add(codeOf(plan));
            }
        }
    }
    return sortPriceConditionNames(Array.from(codes).flatMap((code) => nameOf(code, format) ?? []));
}

function listPrices(
    record: CompetitorPriceSnapshotRecord,
    filters: PriceConditionFilters
): Omit<ObservedPrice, "daysBeforeStay">[] {
    const { competitors, own } = record.payload;
    const hotels = [
        ...(own === null ? [] : [{ facilityId: OWN_FACILITY_ID, plans: own.plans }]),
        ...competitors.map(({ plans, yadNo }) => ({ facilityId: yadNo, plans }))
    ];
    return hotels.flatMap(({ facilityId, plans }) => plans.flatMap(({ jalanFacilityRoomType, mealType, numGuests, price }) => {
        const meal = nameOf(mealType, formatPriceConditionMealType);
        const room = nameOf(jalanFacilityRoomType, formatPriceConditionRoomType);
        if (
            !isGuestCount(numGuests)
            || price === null
            || price < 0
            || (filters.mealType !== null && meal !== filters.mealType)
            || (filters.roomType !== null && room !== filters.roomType)
        ) {
            return [];
        }
        return [{ entry: { meal, price, room }, facilityId, guestCount: numGuests }];
    }));
}

function nameOf(code: string | null, format: (code: string) => string): string | null {
    const name = code === null ? "" : format(code);
    return name === "" ? null : name;
}

function compareFetchedAt(
    left: CompetitorPriceSnapshotRecord | undefined,
    right: CompetitorPriceSnapshotRecord | undefined
): number {
    return (left?.fetchedAt ?? "").localeCompare(right?.fetchedAt ?? "");
}

function isGuestCount(value: number | null): value is PriceGuestCount {
    return PRICE_GUEST_COUNTS.includes(value as PriceGuestCount);
}

function isOptionalFiniteNumber(value: unknown): boolean {
    return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isOptionalString(value: unknown): boolean {
    return value === null || typeof value === "string";
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
