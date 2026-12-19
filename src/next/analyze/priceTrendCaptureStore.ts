export const NEXT_PRICE_TREND_DB_NAME = "revenue-assistant-next-price-trends";
export const NEXT_PRICE_TREND_DB_VERSION = 1;
export const NEXT_PRICE_TREND_STORE_NAME = "price-trend-records";
export const NEXT_PRICE_TREND_RETENTION_LIMIT = 11_520;
export const NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT = 16;

const NEXT_PRICE_TREND_FACILITY_INDEX = "facility";
const NEXT_PRICE_TREND_FACILITY_STAY_DATE_INDEX = "facility-stayDate";
const NEXT_PRICE_TREND_SERIES_READ_LIMIT = 512;

export interface NextPriceTrendFacility {
    name: string;
    role: "own" | "competitor";
    yadNo: string;
}

export interface NextPriceTrendPoint {
    date: string | null;
    leadTimeDays: number;
    priceIncludingTax: number | null;
    status: string | null;
}

export interface NextPriceTrendYadSeries {
    points: NextPriceTrendPoint[];
    yadNo: string;
}

export interface NextPriceTrendRecord {
    endpoint: "/api/v1/price_trends";
    facilities: NextPriceTrendFacility[];
    facilityId: string;
    fetchedAt: string;
    mealType: string;
    numGuests: 1 | 2 | 3 | 4;
    payload: {
        latestSourceUpdatedAt: string | null;
        stayDate: string;
        yads: NextPriceTrendYadSeries[];
    };
    query: null;
    recordKey: string;
    roomType: string | null;
    roomTypeLabel: string | null;
    schemaVersion: "price_trend:v1";
    scope: {
        mealType: string;
        numGuests: 1 | 2 | 3 | 4;
        roomType: string | null;
        roomTypeLabel: string | null;
        source: "next-price-trends-tab";
        stayDate: string;
        yadNos: string[];
    };
    stayDate: string;
}

export interface PriceTrendCaptureRetentionWindow {
    maxStayDate: string;
    minStayDate: string;
}

export interface PriceTrendCaptureStoreWriteResult {
    addedCount: number;
    deletedCount: number;
    records: NextPriceTrendRecord[];
}

export interface PriceTrendCaptureStore {
    addAndPrune(
        records: readonly NextPriceTrendRecord[],
        retentionWindow: PriceTrendCaptureRetentionWindow
    ): Promise<PriceTrendCaptureStoreWriteResult>;
    readByFacilityStayDate(
        facilityId: string,
        stayDate: string
    ): Promise<NextPriceTrendRecord[]>;
}

export function createBrowserPriceTrendCaptureStore(
    windowHost: Window = window
): PriceTrendCaptureStore {
    return {
        async addAndPrune(records, retentionWindow) {
            const firstRecord = records[0];
            if (firstRecord === undefined) {
                return { addedCount: 0, deletedCount: 0, records: [] };
            }
            if (!records.every((record) => record.facilityId === firstRecord.facilityId)) {
                throw new Error("Next price trend batch contains multiple facilities");
            }

            const database = await openNextPriceTrendDatabase(windowHost);
            try {
                const transaction = database.transaction(NEXT_PRICE_TREND_STORE_NAME, "readwrite");
                const completion = waitForTransaction(transaction);
                try {
                    const store = transaction.objectStore(NEXT_PRICE_TREND_STORE_NAME);
                    const added = await Promise.all(records.map((record) => addRecord(store, record)));
                    const facilityIndex = store.index(NEXT_PRICE_TREND_FACILITY_INDEX);
                    // Prune from primary keys: they already encode stay date and scope, so
                    // only the few records whose fetchedAt decides retention are loaded.
                    const facilityRecordKeys = await readRecordKeysByIndex(
                        facilityIndex,
                        firstRecord.facilityId,
                        NEXT_PRICE_TREND_RETENTION_LIMIT + NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT + 1
                    );
                    const loadedRecords = new Map<string, NextPriceTrendRecord>();
                    const loadRecord = async (
                        recordKey: string
                    ): Promise<NextPriceTrendRecord | undefined> => {
                        const loaded = loadedRecords.get(recordKey);
                        if (loaded !== undefined) {
                            return loaded;
                        }
                        const record = await readRecord(store, recordKey);
                        if (record !== undefined) {
                            loadedRecords.set(recordKey, record);
                        }
                        return record;
                    };
                    const prune = await selectNextPriceTrendPruneKeysByRecordKey(
                        facilityRecordKeys,
                        retentionWindow,
                        loadRecord
                    );
                    const deletedKeys = prune.deletedKeys;
                    await Promise.all(Array.from(deletedKeys, (recordKey) => (
                        deleteRecord(store, recordKey)
                    )));
                    const sameStayDateRecords = await Promise.all(
                        prune.headers
                            .filter((header) => (
                                header.stayDate === firstRecord.stayDate
                                && !deletedKeys.has(header.recordKey)
                            ))
                            .map((header) => loadRecord(header.recordKey))
                    );
                    await completion;
                    return {
                        addedCount: added.filter(Boolean).length,
                        deletedCount: deletedKeys.size,
                        records: sameStayDateRecords.filter((record): record is NextPriceTrendRecord => (
                            record !== undefined
                        ))
                    };
                } catch (error: unknown) {
                    try {
                        transaction.abort();
                    } catch {
                        // The transaction may already have completed or aborted.
                    }
                    await completion.catch(() => undefined);
                    throw error;
                }
            } finally {
                database.close();
            }
        },
        async readByFacilityStayDate(facilityId, stayDate) {
            const database = await openNextPriceTrendDatabase(windowHost);
            try {
                const transaction = database.transaction(NEXT_PRICE_TREND_STORE_NAME, "readonly");
                const completion = waitForTransaction(transaction);
                const store = transaction.objectStore(NEXT_PRICE_TREND_STORE_NAME);
                const index = store.index(NEXT_PRICE_TREND_FACILITY_STAY_DATE_INDEX);
                const records = await readRecordsByIndex(
                    index,
                    [facilityId, stayDate],
                    NEXT_PRICE_TREND_SERIES_READ_LIMIT
                );
                await completion;
                return records;
            } finally {
                database.close();
            }
        }
    };
}

export function buildNextPriceTrendRecordKey(options: {
    facilityId: string;
    mealType: string;
    numGuests: number;
    observationDate: string;
    roomType: string | null;
    stayDate: string;
}): string {
    return [
        "next-price-trend",
        `facility:${options.facilityId}`,
        `stayDate:${options.stayDate}`,
        `guest:${options.numGuests}`,
        `meal:${options.mealType}`,
        `room:${options.roomType ?? "unspecified"}`,
        `observedOn:${options.observationDate}`
    ].join("|");
}

function openNextPriceTrendDatabase(windowHost: Window): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = windowHost.indexedDB.open(
            NEXT_PRICE_TREND_DB_NAME,
            NEXT_PRICE_TREND_DB_VERSION
        );
        let settled = false;

        const fail = (error: Error): void => {
            if (settled) {
                return;
            }
            settled = true;
            reject(error);
        };

        request.onupgradeneeded = () => {
            const database = request.result;
            if (database.objectStoreNames.contains(NEXT_PRICE_TREND_STORE_NAME)) {
                return;
            }
            const store = database.createObjectStore(NEXT_PRICE_TREND_STORE_NAME, {
                keyPath: "recordKey"
            });
            store.createIndex(NEXT_PRICE_TREND_FACILITY_INDEX, "facilityId", { unique: false });
            store.createIndex(
                NEXT_PRICE_TREND_FACILITY_STAY_DATE_INDEX,
                ["facilityId", "stayDate"],
                { unique: false }
            );
        };
        request.onsuccess = () => {
            if (settled) {
                request.result.close();
                return;
            }
            settled = true;
            resolve(request.result);
        };
        request.onerror = () => {
            fail(request.error ?? new Error("failed to open Next price trend database"));
        };
        request.onblocked = () => {
            fail(new Error("Next price trend database open blocked"));
        };
    });
}

function addRecord(
    store: IDBObjectStore,
    record: NextPriceTrendRecord
): Promise<boolean> {
    return new Promise((resolve, reject) => {
        const request = store.add(record);
        request.onsuccess = () => {
            resolve(true);
        };
        request.onerror = (event) => {
            if (request.error?.name === "ConstraintError") {
                event.preventDefault();
                event.stopPropagation();
                resolve(false);
                return;
            }
            reject(request.error ?? new Error("failed to add Next price trend record"));
        };
    });
}

function readRecordsByIndex(
    index: IDBIndex,
    key: IDBValidKey,
    limit: number
): Promise<NextPriceTrendRecord[]> {
    return new Promise((resolve, reject) => {
        const request = index.getAll(IDBKeyRange.only(key), limit);
        request.onsuccess = () => {
            resolve(request.result as NextPriceTrendRecord[]);
        };
        request.onerror = () => {
            reject(request.error ?? new Error("failed to read Next price trend records"));
        };
    });
}

function readRecordKeysByIndex(
    index: IDBIndex,
    key: IDBValidKey,
    limit: number
): Promise<string[]> {
    return new Promise((resolve, reject) => {
        const request = index.getAllKeys(IDBKeyRange.only(key), limit);
        request.onsuccess = () => {
            resolve(request.result.filter((recordKey): recordKey is string => (
                typeof recordKey === "string"
            )));
        };
        request.onerror = () => {
            reject(request.error ?? new Error("failed to read Next price trend record keys"));
        };
    });
}

function readRecord(
    store: IDBObjectStore,
    recordKey: string
): Promise<NextPriceTrendRecord | undefined> {
    return new Promise((resolve, reject) => {
        const request = store.get(recordKey);
        request.onsuccess = () => {
            resolve(request.result as NextPriceTrendRecord | undefined);
        };
        request.onerror = () => {
            reject(request.error ?? new Error("failed to read Next price trend record"));
        };
    });
}

function deleteRecord(store: IDBObjectStore, recordKey: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = store.delete(recordKey);
        request.onsuccess = () => {
            resolve();
        };
        request.onerror = () => {
            reject(request.error ?? new Error("failed to prune Next price trend record"));
        };
    });
}

export function selectNextPriceTrendPruneKeys(
    records: readonly NextPriceTrendRecord[],
    retentionWindow: PriceTrendCaptureRetentionWindow
): Set<string> {
    const deletedKeys = new Set<string>();
    const latestByScope = new Map<string, NextPriceTrendRecord>();

    for (const record of records) {
        if (
            record.stayDate < retentionWindow.minStayDate
            || record.stayDate > retentionWindow.maxStayDate
        ) {
            deletedKeys.add(record.recordKey);
            continue;
        }
        const scopeKey = buildRetentionScopeKey(record);
        const current = latestByScope.get(scopeKey);
        if (current === undefined || compareNewestFirst(record, current) < 0) {
            if (current !== undefined) {
                deletedKeys.add(current.recordKey);
            }
            latestByScope.set(scopeKey, record);
        } else {
            deletedKeys.add(record.recordKey);
        }
    }

    const retained = Array.from(latestByScope.values())
        .filter((record) => !deletedKeys.has(record.recordKey))
        .sort(compareNewestFirst);
    for (const record of retained.slice(NEXT_PRICE_TREND_RETENTION_LIMIT)) {
        deletedKeys.add(record.recordKey);
    }
    return deletedKeys;
}

export interface NextPriceTrendRecordKeyHeader {
    recordKey: string;
    scopeKey: string;
    stayDate: string;
}

/**
 * Key-based equivalent of selectNextPriceTrendPruneKeys. Stay date and retention scope come
 * from the primary key (see buildNextPriceTrendRecordKey); a record value is loaded only when
 * its key cannot be parsed, when its scope holds several records, or when it sits on the stay
 * date where the retention limit cuts, because only there does fetchedAt decide the outcome.
 */
export async function selectNextPriceTrendPruneKeysByRecordKey(
    recordKeys: readonly string[],
    retentionWindow: PriceTrendCaptureRetentionWindow,
    loadRecord: (recordKey: string) => Promise<NextPriceTrendRecord | undefined>
): Promise<{ deletedKeys: Set<string>; headers: NextPriceTrendRecordKeyHeader[] }> {
    const headers: NextPriceTrendRecordKeyHeader[] = [];
    for (const recordKey of recordKeys) {
        const parsed = parseNextPriceTrendRecordKey(recordKey);
        if (parsed !== null) {
            headers.push(parsed);
            continue;
        }
        const record = await loadRecord(recordKey);
        if (record !== undefined) {
            headers.push({
                recordKey,
                scopeKey: buildRetentionScopeKey(record),
                stayDate: record.stayDate
            });
        }
    }

    const deletedKeys = new Set<string>();
    const scopes = new Map<string, NextPriceTrendRecordKeyHeader[]>();
    for (const header of headers) {
        if (
            header.stayDate < retentionWindow.minStayDate
            || header.stayDate > retentionWindow.maxStayDate
        ) {
            deletedKeys.add(header.recordKey);
            continue;
        }
        const scope = scopes.get(header.scopeKey);
        if (scope === undefined) {
            scopes.set(header.scopeKey, [header]);
        } else {
            scope.push(header);
        }
    }

    const fetchedAtByKey = new Map<string, string>();
    const loadFetchedAt = async (candidates: readonly NextPriceTrendRecordKeyHeader[]): Promise<void> => {
        await Promise.all(candidates
            .filter((header) => !fetchedAtByKey.has(header.recordKey))
            .map(async (header) => {
                const record = await loadRecord(header.recordKey);
                fetchedAtByKey.set(header.recordKey, record?.fetchedAt ?? "");
            }));
    };
    const compareHeadersNewestFirst = (
        left: NextPriceTrendRecordKeyHeader,
        right: NextPriceTrendRecordKeyHeader
    ): number => (
        right.stayDate.localeCompare(left.stayDate)
        || (fetchedAtByKey.get(right.recordKey) ?? "").localeCompare(
            fetchedAtByKey.get(left.recordKey) ?? ""
        )
        || right.recordKey.localeCompare(left.recordKey)
    );

    const retained: NextPriceTrendRecordKeyHeader[] = [];
    for (const scope of scopes.values()) {
        if (scope.length > 1) {
            await loadFetchedAt(scope);
            scope.sort(compareHeadersNewestFirst);
            for (const header of scope.slice(1)) {
                deletedKeys.add(header.recordKey);
            }
        }
        const newest = scope[0];
        if (newest !== undefined) {
            retained.push(newest);
        }
    }

    if (retained.length > NEXT_PRICE_TREND_RETENTION_LIMIT) {
        retained.sort((left, right) => right.stayDate.localeCompare(left.stayDate));
        const cutStayDate = retained[NEXT_PRICE_TREND_RETENTION_LIMIT]?.stayDate;
        await loadFetchedAt(retained.filter((header) => header.stayDate === cutStayDate));
        retained.sort(compareHeadersNewestFirst);
        for (const header of retained.slice(NEXT_PRICE_TREND_RETENTION_LIMIT)) {
            deletedKeys.add(header.recordKey);
        }
    }
    return { deletedKeys, headers };
}

function parseNextPriceTrendRecordKey(recordKey: string): NextPriceTrendRecordKeyHeader | null {
    const parts = recordKey.split("|");
    if (parts.length !== 7 || parts[0] !== "next-price-trend") {
        return null;
    }
    const facilityId = readKeyPart(parts[1], "facility:");
    const stayDate = readKeyPart(parts[2], "stayDate:");
    const numGuests = readKeyPart(parts[3], "guest:");
    const mealType = readKeyPart(parts[4], "meal:");
    const roomType = readKeyPart(parts[5], "room:");
    const observationDate = readKeyPart(parts[6], "observedOn:");
    if (
        facilityId === null
        || stayDate === null
        || numGuests === null
        || mealType === null
        || roomType === null
        || observationDate === null
    ) {
        return null;
    }
    return {
        recordKey,
        scopeKey: [facilityId, stayDate, numGuests, mealType, roomType].join("\u001f"),
        stayDate
    };
}

function readKeyPart(part: string | undefined, prefix: string): string | null {
    return part?.startsWith(prefix) === true ? part.slice(prefix.length) : null;
}

function buildRetentionScopeKey(record: NextPriceTrendRecord): string {
    return [
        record.facilityId,
        record.stayDate,
        record.numGuests,
        record.mealType,
        record.roomType ?? "unspecified"
    ].join("\u001f");
}

function compareNewestFirst(
    left: NextPriceTrendRecord,
    right: NextPriceTrendRecord
): number {
    return right.stayDate.localeCompare(left.stayDate)
        || right.fetchedAt.localeCompare(left.fetchedAt)
        || right.recordKey.localeCompare(left.recordKey);
}

function waitForTransaction(transaction: IDBTransaction): Promise<void> {
    const completion = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => {
            resolve();
        };
        transaction.onerror = () => {
            reject(transaction.error ?? new Error("Next price trend transaction failed"));
        };
        transaction.onabort = () => {
            reject(transaction.error ?? new Error("Next price trend transaction aborted"));
        };
    });
    // A read may throw before its caller awaits completion; keep that rejection handled.
    completion.catch(() => undefined);
    return completion;
}
