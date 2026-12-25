export type ExistingIndexedDbReadResult<T> =
    | { status: "ready"; records: T[]; truncated?: true }
    | { status: "missing"; reason: "database-missing" | "store-missing" | "index-missing" | "version-mismatch" }
    | { status: "unavailable"; reason: "indexeddb-unavailable" | "database-list-unavailable" }
    | { status: "error"; reason: "database-list-failed" | "database-open-failed" | "database-open-blocked" | "read-failed" };

export interface ExistingIndexedDbPrimaryKeyReadOptions {
    databaseName: string;
    databaseVersion: number;
    storeName: string;
    keys: readonly IDBValidKey[];
}

export interface ExistingIndexedDbSeriesReadOptions {
    databaseName: string;
    databaseVersion: number;
    storeName: string;
    indexName: string;
    key: IDBValidKey;
    selection?: ExistingIndexedDbSeriesKeySelection;
}

/**
 * Key-only selection for an index key that holds more records than the series limit.
 * The reader walks primary keys in descending order, keeps the greatest primary key of every
 * group and reads only those values, so a long append-only history cannot push the
 * newest observations out of the bounded read.
 */
export interface ExistingIndexedDbSeriesKeySelection {
    /** Group of a primary key; only the greatest primary key per group is read. null ignores the key. */
    groupOf(primaryKey: IDBValidKey): string | null;
    /**
     * Optional string primary key below the given one such that every primary key between the
     * two belongs to the same group; the descending key walk jumps there instead of visiting
     * the rest of the group.
     */
    groupLowerBound?(primaryKey: IDBValidKey): IDBValidKey | null;
    /** Orders group heads, most important first, when more heads than the series limit exist. */
    prioritize?(primaryKeys: readonly IDBValidKey[]): IDBValidKey[];
}

export interface ExistingIndexedDbLatestRangeReadOptions {
    databaseName: string;
    databaseVersion: number;
    storeName: string;
    indexName: string;
    lowerBound: IDBValidKey;
    upperBound: IDBValidKey;
}

const EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT = 512;
const EXISTING_INDEXED_DB_LATEST_RANGE_KEY_LIMIT = 4_096;
const EXISTING_INDEXED_DB_SERIES_KEY_SCAN_LIMIT = 65_536;

export async function readExistingIndexedDbRecordsByPrimaryKeys<T>(
    options: ExistingIndexedDbPrimaryKeyReadOptions
): Promise<ExistingIndexedDbReadResult<T>> {
    return readExistingIndexedDbStore<T>(options, async (store) => {
        const uniqueKeys = deduplicateKeys(options.keys);
        const records = await Promise.all(
            uniqueKeys.map((key) => readRecordByPrimaryKey<T>(store, key))
        ) as Array<T | undefined>;
        return records.filter((record): record is T => record !== undefined);
    });
}

export async function readExistingIndexedDbRecordSeriesByIndexKey<T>(
    options: ExistingIndexedDbSeriesReadOptions
): Promise<ExistingIndexedDbReadResult<T>> {
    if (typeof window === "undefined" || !("indexedDB" in window)) {
        return { status: "unavailable", reason: "indexeddb-unavailable" };
    }
    if (typeof window.indexedDB.databases !== "function") {
        return { status: "unavailable", reason: "database-list-unavailable" };
    }

    let databases: IDBDatabaseInfo[];
    try {
        databases = await window.indexedDB.databases();
    } catch {
        return { status: "error", reason: "database-list-failed" };
    }
    const databaseInfo = databases.find((database) => database.name === options.databaseName);
    if (databaseInfo === undefined) {
        return { status: "missing", reason: "database-missing" };
    }
    if (
        typeof databaseInfo.version === "number"
        && databaseInfo.version !== options.databaseVersion
    ) {
        return { status: "missing", reason: "version-mismatch" };
    }

    let databaseResult: Awaited<ReturnType<typeof openExistingDatabase>>;
    try {
        databaseResult = await openExistingDatabase(options.databaseName);
    } catch {
        return { status: "error", reason: "database-open-failed" };
    }
    if (!databaseResult.ok) {
        return databaseResult.result;
    }
    const database = databaseResult.database;
    try {
        if (database.version !== options.databaseVersion) {
            return { status: "missing", reason: "version-mismatch" };
        }
        if (!database.objectStoreNames.contains(options.storeName)) {
            return { status: "missing", reason: "store-missing" };
        }

        const transaction = database.transaction(options.storeName, "readonly");
        const completion = waitForReadonlyTransaction(transaction);
        const store = transaction.objectStore(options.storeName);
        if (!store.indexNames.contains(options.indexName)) {
            transaction.abort();
            await completion.catch(() => undefined);
            return { status: "missing", reason: "index-missing" };
        }
        const index = store.index(options.indexName);
        const seriesPromise = readRecordSeriesByKey<T>(store, index, options.key, options.selection);
        const [series] = await Promise.all([seriesPromise, completion]);
        return series.truncated
            ? { status: "ready", records: series.records, truncated: true }
            : { status: "ready", records: series.records };
    } catch {
        return { status: "error", reason: "read-failed" };
    } finally {
        database.close();
    }
}

/** Returns primary keys, newest index key first. Values can be large, so callers read only those they need. */
export async function readExistingIndexedDbLatestPrimaryKeysByIndexRange(
    options: ExistingIndexedDbLatestRangeReadOptions
): Promise<ExistingIndexedDbReadResult<IDBValidKey>> {
    if (typeof window === "undefined" || !("indexedDB" in window)) {
        return { status: "unavailable", reason: "indexeddb-unavailable" };
    }
    if (typeof window.indexedDB.databases !== "function") {
        return { status: "unavailable", reason: "database-list-unavailable" };
    }

    let databases: IDBDatabaseInfo[];
    try {
        databases = await window.indexedDB.databases();
    } catch {
        return { status: "error", reason: "database-list-failed" };
    }
    const databaseInfo = databases.find((database) => database.name === options.databaseName);
    if (databaseInfo === undefined) {
        return { status: "missing", reason: "database-missing" };
    }
    if (
        typeof databaseInfo.version === "number"
        && databaseInfo.version !== options.databaseVersion
    ) {
        return { status: "missing", reason: "version-mismatch" };
    }

    let databaseResult: Awaited<ReturnType<typeof openExistingDatabase>>;
    try {
        databaseResult = await openExistingDatabase(options.databaseName);
    } catch {
        return { status: "error", reason: "database-open-failed" };
    }
    if (!databaseResult.ok) {
        return databaseResult.result;
    }
    const database = databaseResult.database;
    try {
        if (database.version !== options.databaseVersion) {
            return { status: "missing", reason: "version-mismatch" };
        }
        if (!database.objectStoreNames.contains(options.storeName)) {
            return { status: "missing", reason: "store-missing" };
        }
        const transaction = database.transaction(options.storeName, "readonly");
        const completion = waitForReadonlyTransaction(transaction);
        const store = transaction.objectStore(options.storeName);
        if (!store.indexNames.contains(options.indexName)) {
            transaction.abort();
            await completion.catch(() => undefined);
            return { status: "missing", reason: "index-missing" };
        }
        const primaryKeysPromise = readLatestPrimaryKeysByRange(
            store.index(options.indexName),
            IDBKeyRange.bound(options.lowerBound, options.upperBound)
        );
        const [primaryKeys] = await Promise.all([primaryKeysPromise, completion]);
        return { status: "ready", records: primaryKeys };
    } catch {
        return { status: "error", reason: "read-failed" };
    } finally {
        database.close();
    }
}

async function readExistingIndexedDbStore<T>(
    options: ExistingIndexedDbPrimaryKeyReadOptions,
    read: (store: IDBObjectStore) => Promise<T[]>
): Promise<ExistingIndexedDbReadResult<T>> {
    if (typeof window === "undefined" || !("indexedDB" in window)) {
        return { status: "unavailable", reason: "indexeddb-unavailable" };
    }
    if (typeof window.indexedDB.databases !== "function") {
        return { status: "unavailable", reason: "database-list-unavailable" };
    }

    let databases: IDBDatabaseInfo[];
    try {
        databases = await window.indexedDB.databases();
    } catch {
        return { status: "error", reason: "database-list-failed" };
    }
    const databaseInfo = databases.find((database) => database.name === options.databaseName);
    if (databaseInfo === undefined) {
        return { status: "missing", reason: "database-missing" };
    }
    if (
        typeof databaseInfo.version === "number"
        && databaseInfo.version !== options.databaseVersion
    ) {
        return { status: "missing", reason: "version-mismatch" };
    }

    let databaseResult: Awaited<ReturnType<typeof openExistingDatabase>>;
    try {
        databaseResult = await openExistingDatabase(options.databaseName);
    } catch {
        return { status: "error", reason: "database-open-failed" };
    }
    if (!databaseResult.ok) {
        return databaseResult.result;
    }
    const database = databaseResult.database;
    try {
        if (database.version !== options.databaseVersion) {
            return { status: "missing", reason: "version-mismatch" };
        }
        if (!database.objectStoreNames.contains(options.storeName)) {
            return { status: "missing", reason: "store-missing" };
        }
        const transaction = database.transaction(options.storeName, "readonly");
        const completion = waitForReadonlyTransaction(transaction);
        const recordsPromise = read(transaction.objectStore(options.storeName));
        const [records] = await Promise.all([recordsPromise, completion]);
        return { status: "ready", records };
    } catch {
        return { status: "error", reason: "read-failed" };
    } finally {
        database.close();
    }
}

async function openExistingDatabase(databaseName: string): Promise<
    | { ok: true; database: IDBDatabase }
    | { ok: false; result: Extract<ExistingIndexedDbReadResult<never>, { status: "error" | "missing" }> }
> {
    return new Promise((resolve) => {
        const request = window.indexedDB.open(databaseName);
        let upgradeDetected = false;
        let settled = false;

        const finish = (
            result:
                | { ok: true; database: IDBDatabase }
                | { ok: false; result: Extract<ExistingIndexedDbReadResult<never>, { status: "error" | "missing" }> }
        ): void => {
            if (settled) {
                if (result.ok) {
                    result.database.close();
                }
                return;
            }
            settled = true;
            resolve(result);
        };

        request.onupgradeneeded = () => {
            upgradeDetected = true;
            request.transaction?.abort();
        };
        request.onsuccess = () => {
            if (upgradeDetected) {
                request.result.close();
                finish({
                    ok: false,
                    result: { status: "missing", reason: "database-missing" }
                });
                return;
            }
            finish({ ok: true, database: request.result });
        };
        request.onerror = () => {
            if (upgradeDetected) {
                finish({
                    ok: false,
                    result: { status: "missing", reason: "database-missing" }
                });
                return;
            }
            finish({
                ok: false,
                result: { status: "error", reason: "database-open-failed" }
            });
        };
        request.onblocked = () => {
            finish({
                ok: false,
                result: { status: "error", reason: "database-open-blocked" }
            });
        };
    });
}

function readLatestPrimaryKeysByRange(
    index: IDBIndex,
    range: IDBKeyRange
): Promise<IDBValidKey[]> {
    return new Promise((resolve, reject) => {
        const primaryKeys: IDBValidKey[] = [];
        const request = index.openKeyCursor(range, "prev");
        request.onsuccess = () => {
            const cursor = request.result;
            if (
                cursor === null
                || primaryKeys.length >= EXISTING_INDEXED_DB_LATEST_RANGE_KEY_LIMIT
            ) {
                resolve(primaryKeys);
                return;
            }
            primaryKeys.push(cursor.primaryKey);
            cursor.continue();
        };
        request.onerror = () => {
            reject(request.error ?? new Error("failed to read latest IndexedDB range"));
        };
    });
}

async function readRecordSeriesByKey<T>(
    store: IDBObjectStore,
    index: IDBIndex,
    key: IDBValidKey,
    selection: ExistingIndexedDbSeriesKeySelection | undefined
): Promise<{ records: T[]; truncated: boolean }> {
    const range = IDBKeyRange.only(key);
    const total = await countRecords(index, range);
    if (selection === undefined || total <= EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT) {
        const records = await readAllRecordsInRange<T>(index, range);
        return { records, truncated: total > records.length };
    }
    const walk = await readGroupHeadKeys(index, key, range, selection);
    const prioritized = walk.heads.length > EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT
        ? (selection.prioritize?.(walk.heads) ?? walk.heads)
        : walk.heads;
    const selected = new Set(
        prioritized
            .slice(0, EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT)
            .map(fingerprintIndexedDbKey)
    );
    // Heads were collected newest-first; return them in ascending primary-key order like getAll.
    const selectedKeys = walk.heads
        .filter((primaryKey) => selected.has(fingerprintIndexedDbKey(primaryKey)))
        .reverse();
    const records = await Promise.all(
        selectedKeys.map((primaryKey) => readRecordByPrimaryKey<T>(store, primaryKey))
    ) as Array<T | undefined>;
    return {
        records: records.filter((record): record is T => record !== undefined),
        truncated: walk.truncated || selected.size < walk.heads.length
    };
}

function countRecords(index: IDBIndex, range: IDBKeyRange): Promise<number> {
    return new Promise((resolve, reject) => {
        const request = index.count(range);
        request.onsuccess = () => {
            resolve(request.result);
        };
        request.onerror = () => {
            reject(request.error ?? new Error("readonly IndexedDB count request failed"));
        };
    });
}

function readAllRecordsInRange<T>(index: IDBIndex, range: IDBKeyRange): Promise<T[]> {
    return new Promise((resolve, reject) => {
        const request = index.getAll(
            range,
            EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT
        );
        request.onsuccess = () => {
            resolve(request.result as T[]);
        };
        request.onerror = () => {
            reject(request.error ?? new Error("readonly IndexedDB series request failed"));
        };
    });
}

function readGroupHeadKeys(
    index: IDBIndex,
    key: IDBValidKey,
    range: IDBKeyRange,
    selection: ExistingIndexedDbSeriesKeySelection
): Promise<{ heads: IDBValidKey[]; truncated: boolean }> {
    return new Promise((resolve, reject) => {
        const heads: IDBValidKey[] = [];
        const seenGroups = new Set<string>();
        let scanned = 0;
        const request = index.openKeyCursor(range, "prev");
        request.onsuccess = () => {
            const cursor = request.result;
            if (cursor === null) {
                resolve({ heads, truncated: false });
                return;
            }
            if (scanned >= EXISTING_INDEXED_DB_SERIES_KEY_SCAN_LIMIT) {
                resolve({ heads, truncated: true });
                return;
            }
            scanned += 1;
            const primaryKey = cursor.primaryKey;
            const group = selection.groupOf(primaryKey);
            let skipTo: string | null = null;
            if (group !== null && !seenGroups.has(group)) {
                seenGroups.add(group);
                heads.push(primaryKey);
                const lowerBound = selection.groupLowerBound?.(primaryKey) ?? null;
                // Only string keys are skipped: JS string order equals IndexedDB string order,
                // and continuePrimaryKey must move strictly below the current primary key.
                if (
                    typeof lowerBound === "string"
                    && typeof primaryKey === "string"
                    && lowerBound < primaryKey
                ) {
                    skipTo = lowerBound;
                }
            }
            if (skipTo === null) {
                cursor.continue();
            } else {
                cursor.continuePrimaryKey(key, skipTo);
            }
        };
        request.onerror = () => {
            reject(request.error ?? new Error("readonly IndexedDB key walk failed"));
        };
    });
}

function readRecordByPrimaryKey<T>(store: IDBObjectStore, key: IDBValidKey): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
        const request = store.get(key);
        request.onsuccess = () => {
            resolve(request.result as T | undefined);
        };
        request.onerror = () => {
            reject(request.error ?? new Error("readonly IndexedDB request failed"));
        };
    });
}

function deduplicateKeys(keys: readonly IDBValidKey[]): IDBValidKey[] {
    const seen = new Set<string>();
    const unique: IDBValidKey[] = [];
    for (const key of keys) {
        const fingerprint = fingerprintIndexedDbKey(key);
        if (seen.has(fingerprint)) {
            continue;
        }
        seen.add(fingerprint);
        unique.push(key);
    }
    return unique;
}

function fingerprintIndexedDbKey(key: IDBValidKey): string {
    if (Array.isArray(key)) {
        return `array:${key.map(fingerprintIndexedDbKey).join("|")}`;
    }
    if (key instanceof Date) {
        return `date:${key.toISOString()}`;
    }
    if (typeof key === "string") {
        return `string:${key}`;
    }
    if (typeof key === "number") {
        return `number:${String(key)}`;
    }
    return `binary:${String(key.byteLength)}`;
}

function waitForReadonlyTransaction(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => {
            resolve();
        };
        transaction.onerror = () => {
            reject(transaction.error ?? new Error("readonly IndexedDB transaction failed"));
        };
        transaction.onabort = () => {
            reject(transaction.error ?? new Error("readonly IndexedDB transaction aborted"));
        };
    });
}
