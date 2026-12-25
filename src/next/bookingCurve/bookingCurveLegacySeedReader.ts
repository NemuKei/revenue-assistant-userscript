import {
    BOOKING_CURVE_ENDPOINT,
    BOOKING_CURVE_RAW_SOURCE_DB_NAME,
    BOOKING_CURVE_RAW_SOURCE_DB_VERSION,
    BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION,
    BOOKING_CURVE_RAW_SOURCE_STORE_NAME,
    buildBookingCurveRawSourceCacheKey
} from "../../bookingCurveRawSourceContract";
import { toCompactDateKey } from "../../curveCore";
import {
    readExistingIndexedDbLatestPrimaryKeysByIndexRange,
    readExistingIndexedDbRecordsByPrimaryKeys
} from "../../indexedDbReadOnly";
import {
    compactNextBookingCurveResponse,
    createNextBookingCurveSourceRecord,
    type NextBookingCurveAcquisitionTask
} from "./bookingCurveAcquisitionModel";
import {
    buildNextBookingCurveSourceKey,
    type NextBookingCurveSourceRecord
} from "./bookingCurveSourceStore";

const CLASSIC_BOOKING_CURVE_FACILITY_AS_OF_INDEX = "facility-asof";
/** One Classic record holds about 0.3 MB. Reading more at once makes the page stutter. */
const CLASSIC_BOOKING_CURVE_READ_BATCH_SIZE = 4;
/** Stands for the as-of date, which is the only part of a Classic key that a task does not know. */
const ANY_AS_OF_DATE = "*";

export interface NextBookingCurveLegacySeedReadOptions {
    asOfDate: string;
    facilityId: string;
    tasks: readonly NextBookingCurveAcquisitionTask[];
}

export interface NextBookingCurveLegacySeedReader {
    readLatest(
        options: NextBookingCurveLegacySeedReadOptions
    ): Promise<NextBookingCurveSourceRecord[]>;
}

/** The stored as-of dates, newest first, by Classic key with the as-of date left open. */
type ClassicAsOfDates = ReadonlyMap<string, readonly string[]>;

interface ClassicSeedCandidate {
    /** Keys of the same source, newest as-of date first. */
    keys: readonly string[];
    task: NextBookingCurveAcquisitionTask;
}

export function createNextBookingCurveLegacySeedReader(): NextBookingCurveLegacySeedReader {
    let cachedFacilityId: string | null = null;
    let cachedAsOfDates: Promise<ClassicAsOfDates> | null = null;

    return {
        async readLatest(options) {
            const requestedAsOfDate = toCompactDateKey(options.asOfDate);
            if (options.tasks.length === 0 || requestedAsOfDate === null) {
                return [];
            }
            if (cachedFacilityId !== options.facilityId || cachedAsOfDates === null) {
                cachedFacilityId = options.facilityId;
                cachedAsOfDates = readClassicAsOfDates(options.facilityId);
            }
            const asOfDates = await cachedAsOfDates;
            const tasks = Array.from(new Map(options.tasks.map((task) => [task.sourceKey, task])).values());
            const seeds: NextBookingCurveSourceRecord[] = [];
            let candidates = tasks.map((task): ClassicSeedCandidate => ({
                keys: (asOfDates.get(buildClassicKey(options.facilityId, task, ANY_AS_OF_DATE)) ?? [])
                    .filter((asOfDate) => asOfDate <= requestedAsOfDate)
                    .map((asOfDate) => buildClassicKey(options.facilityId, task, asOfDate)),
                task
            })).filter(({ keys }) => keys.length > 0);
            while (candidates.length > 0) {
                const found = await readClassicSeeds(options, candidates);
                seeds.push(...found);
                const foundSourceKeys = new Set(found.map((seed) => seed.sourceKey));
                // A record that cannot be used gives way to the next older one of the same source.
                candidates = candidates
                    .filter(({ task }) => !foundSourceKeys.has(task.sourceKey))
                    .map(({ keys, task }) => ({ keys: keys.slice(1), task }))
                    .filter(({ keys }) => keys.length > 0);
            }
            return seeds;
        }
    };
}

/** Finds out from the keys alone which records exist, so none has to be loaded in order to be skipped. */
async function readClassicAsOfDates(facilityId: string): Promise<ClassicAsOfDates> {
    const result = await readExistingIndexedDbLatestPrimaryKeysByIndexRange({
        databaseName: BOOKING_CURVE_RAW_SOURCE_DB_NAME,
        databaseVersion: BOOKING_CURVE_RAW_SOURCE_DB_VERSION,
        storeName: BOOKING_CURVE_RAW_SOURCE_STORE_NAME,
        indexName: CLASSIC_BOOKING_CURVE_FACILITY_AS_OF_INDEX,
        lowerBound: [facilityId, ""],
        upperBound: [facilityId, "\uffff"]
    });
    const keys = result.status === "ready" ? result.records.filter((key) => typeof key === "string") : [];
    const asOfDates = new Map<string, string[]>();
    for (const key of keys) {
        const asOfDate = /\|asOf:(\d{8})\|/u.exec(key)?.[1];
        if (asOfDate === undefined) {
            continue;
        }
        const source = key.replace(`|asOf:${asOfDate}|`, `|asOf:${ANY_AS_OF_DATE}|`);
        const dates = asOfDates.get(source);
        if (dates === undefined) {
            asOfDates.set(source, [asOfDate]);
        } else {
            dates.push(asOfDate);
        }
    }
    return asOfDates;
}

/** Reads the newest record of each candidate and keeps only what a seed needs of it. */
async function readClassicSeeds(
    { asOfDate, facilityId }: NextBookingCurveLegacySeedReadOptions,
    candidates: readonly ClassicSeedCandidate[]
): Promise<NextBookingCurveSourceRecord[]> {
    const seeds: NextBookingCurveSourceRecord[] = [];
    for (let from = 0; from < candidates.length; from += CLASSIC_BOOKING_CURVE_READ_BATCH_SIZE) {
        const batch = candidates.slice(from, from + CLASSIC_BOOKING_CURVE_READ_BATCH_SIZE);
        const result = await readExistingIndexedDbRecordsByPrimaryKeys<unknown>({
            databaseName: BOOKING_CURVE_RAW_SOURCE_DB_NAME,
            databaseVersion: BOOKING_CURVE_RAW_SOURCE_DB_VERSION,
            storeName: BOOKING_CURVE_RAW_SOURCE_STORE_NAME,
            keys: batch.flatMap(({ keys }) => keys.slice(0, 1))
        });
        if (result.status === "ready") {
            seeds.push(...buildNextBookingCurveLegacySeedRecords({
                asOfDate,
                facilityId,
                records: result.records,
                tasks: batch.map(({ task }) => task)
            }));
        }
    }
    return seeds;
}

function buildClassicKey(
    facilityId: string,
    { query, roomGroupId, scope, stayDate }: NextBookingCurveAcquisitionTask,
    asOfDate: string
): string {
    return buildBookingCurveRawSourceCacheKey({
        facilityId,
        stayDate,
        asOfDate,
        scope,
        ...(roomGroupId === null ? {} : { roomGroupId }),
        endpoint: BOOKING_CURVE_ENDPOINT,
        query
    });
}

export function buildNextBookingCurveLegacySeedRecords(options: {
    asOfDate: string;
    facilityId: string;
    records: readonly unknown[];
    tasks: readonly NextBookingCurveAcquisitionTask[];
}): NextBookingCurveSourceRecord[] {
    const requestedAsOfDate = toCompactDateKey(options.asOfDate);
    if (requestedAsOfDate === null) {
        return [];
    }
    const taskBySourceKey = new Map(options.tasks.map((task) => [task.sourceKey, task]));
    const latestBySourceKey = new Map<string, CompatibleClassicBookingCurveSource>();
    for (const value of options.records) {
        const compatible = toCompatibleClassicBookingCurveSource({
            facilityId: options.facilityId,
            requestedAsOfDate,
            taskBySourceKey,
            value
        });
        if (compatible === null) {
            continue;
        }
        const previous = latestBySourceKey.get(compatible.task.sourceKey);
        if (
            previous === undefined
            || compatible.asOfDate > previous.asOfDate
            || (
                compatible.asOfDate === previous.asOfDate
                && compatible.fetchedAt > previous.fetchedAt
            )
        ) {
            latestBySourceKey.set(compatible.task.sourceKey, compatible);
        }
    }
    return Array.from(latestBySourceKey.values())
        .sort((left, right) => left.task.sourceKey.localeCompare(right.task.sourceKey))
        .flatMap((source) => {
            try {
                return [createNextBookingCurveSourceRecord({
                    asOfDate: source.asOfDate,
                    facilityId: options.facilityId,
                    fetchedAt: source.fetchedAt,
                    response: source.response,
                    task: source.task
                })];
            } catch {
                return [];
            }
        });
}

interface CompatibleClassicBookingCurveSource {
    asOfDate: string;
    fetchedAt: string;
    response: NonNullable<ReturnType<typeof compactNextBookingCurveResponse>>;
    task: NextBookingCurveAcquisitionTask;
}

function toCompatibleClassicBookingCurveSource(options: {
    facilityId: string;
    requestedAsOfDate: string;
    taskBySourceKey: ReadonlyMap<string, NextBookingCurveAcquisitionTask>;
    value: unknown;
}): CompatibleClassicBookingCurveSource | null {
    if (!isRecord(options.value)) {
        return null;
    }
    const facilityId = typeof options.value.facilityId === "string"
        ? options.value.facilityId
        : "";
    const stayDate = toCompactDateKey(
        typeof options.value.stayDate === "string" ? options.value.stayDate : ""
    );
    const asOfDate = toCompactDateKey(
        typeof options.value.asOfDate === "string" ? options.value.asOfDate : ""
    );
    const scope = options.value.scope;
    const roomGroupId = options.value.roomGroupId === null
        ? null
        : typeof options.value.roomGroupId === "string"
            ? options.value.roomGroupId.trim()
            : "";
    if (
        facilityId !== options.facilityId
        || stayDate === null
        || asOfDate === null
        || asOfDate > options.requestedAsOfDate
        || (scope !== "hotel" && scope !== "roomGroup")
        || (scope === "hotel" ? roomGroupId !== null : roomGroupId === "")
        || options.value.endpoint !== BOOKING_CURVE_ENDPOINT
        || options.value.schemaVersion !== BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION
    ) {
        return null;
    }
    const sourceKey = buildNextBookingCurveSourceKey({
        facilityId,
        roomGroupId,
        scope,
        stayDate
    });
    const task = options.taskBySourceKey.get(sourceKey);
    if (task === undefined) {
        return null;
    }
    const expectedQuery = task.query;
    const expectedCacheKey = buildClassicKey(facilityId, task, asOfDate);
    const fetchedAt = typeof options.value.fetchedAt === "string"
        && Number.isFinite(Date.parse(options.value.fetchedAt))
        ? options.value.fetchedAt
        : null;
    if (
        options.value.query !== expectedQuery
        || options.value.cacheKey !== expectedCacheKey
        || fetchedAt === null
    ) {
        return null;
    }
    const response = compactNextBookingCurveResponse(options.value.response, stayDate);
    return response === null ? null : { asOfDate, fetchedAt, response, task };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
