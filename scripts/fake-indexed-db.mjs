// Minimal in-memory IndexedDB for Node checks of key-ordered reads. It implements only the
// surface the Next stores and the readonly helper use, fires every request as a macrotask
// and auto-commits a transaction once no request is pending, like a browser does.

export function compareKeys(left, right) {
    const leftRank = keyRank(left);
    const rightRank = keyRank(right);
    if (leftRank !== rightRank) {
        return leftRank - rightRank;
    }
    if (Array.isArray(left)) {
        for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
            const result = compareKeys(left[index], right[index]);
            if (result !== 0) {
                return result;
            }
        }
        return left.length - right.length;
    }
    if (left < right) {
        return -1;
    }
    return left > right ? 1 : 0;
}

function keyRank(key) {
    if (Array.isArray(key)) {
        return 3;
    }
    if (typeof key === "string") {
        return 2;
    }
    if (typeof key === "number") {
        return 0;
    }
    throw new TypeError(`unsupported fake IndexedDB key: ${String(key)}`);
}

export const FakeIDBKeyRange = {
    only(value) {
        return {
            includes(key) {
                return compareKeys(key, value) === 0;
            }
        };
    }
};

function readKeyPath(value, keyPath) {
    return Array.isArray(keyPath) ? keyPath.map((part) => value[part]) : value[keyPath];
}

class FakeRequest {
    constructor(transaction) {
        this.transaction = transaction;
        this.result = undefined;
        this.error = null;
        this.onsuccess = null;
        this.onerror = null;
        transaction?.pending.add(this);
    }

    succeed(result) {
        setTimeout(() => {
            this.result = result;
            this.transaction?.pending.delete(this);
            this.onsuccess?.({ target: this });
            this.transaction?.scheduleCommit();
        }, 0);
    }

    fail(name) {
        setTimeout(() => {
            this.error = new DOMException(name, name);
            this.transaction?.pending.delete(this);
            let prevented = false;
            this.onerror?.({
                preventDefault() {
                    prevented = true;
                },
                stopPropagation() {}
            });
            if (!prevented) {
                this.transaction?.abort(this.error);
                return;
            }
            this.transaction?.scheduleCommit();
        }, 0);
    }
}

class FakeTransaction {
    constructor(database, storeName, mode) {
        this.database = database;
        this.storeName = storeName;
        this.mode = mode;
        this.pending = new Set();
        this.finished = false;
        this.error = null;
        this.oncomplete = null;
        this.onerror = null;
        this.onabort = null;
        database.log.push({ kind: "transaction", storeName, mode });
        this.snapshot = new Map(database.stores.get(storeName).records);
        this.scheduleCommit();
    }

    objectStore(name) {
        if (name !== this.storeName) {
            throw new DOMException("NotFoundError", "NotFoundError");
        }
        return new FakeObjectStore(this, this.database.stores.get(name));
    }

    scheduleCommit() {
        setTimeout(() => {
            if (this.finished || this.pending.size > 0) {
                return;
            }
            this.finished = true;
            this.oncomplete?.();
        }, 0);
    }

    abort(error = null) {
        if (this.finished) {
            throw new DOMException("InvalidStateError", "InvalidStateError");
        }
        this.finished = true;
        this.error = error;
        this.database.stores.get(this.storeName).records = this.snapshot;
        setTimeout(() => {
            this.onabort?.();
        }, 0);
    }

    assertActive(write) {
        if (this.finished) {
            throw new DOMException("TransactionInactiveError", "TransactionInactiveError");
        }
        if (write && this.mode !== "readwrite") {
            throw new DOMException("ReadOnlyError", "ReadOnlyError");
        }
    }
}

class FakeObjectStore {
    constructor(transaction, definition) {
        this.transaction = transaction;
        this.definition = definition;
        this.indexNames = {
            contains: (name) => definition.indexes.has(name)
        };
    }

    log(entry) {
        this.transaction.database.log.push(entry);
    }

    index(name) {
        const keyPath = this.definition.indexes.get(name);
        if (keyPath === undefined) {
            throw new DOMException("NotFoundError", "NotFoundError");
        }
        return new FakeIndex(this, keyPath);
    }

    createIndex(name, keyPath) {
        this.definition.indexes.set(name, keyPath);
    }

    get(key) {
        this.transaction.assertActive(false);
        this.log({ kind: "get", key });
        const request = new FakeRequest(this.transaction);
        request.succeed(structuredClone(this.definition.records.get(serializeKey(key))?.value));
        return request;
    }

    add(value) {
        this.transaction.assertActive(true);
        this.log({ kind: "add" });
        const request = new FakeRequest(this.transaction);
        const primaryKey = readKeyPath(value, this.definition.keyPath);
        const serialized = serializeKey(primaryKey);
        if (this.definition.records.has(serialized)) {
            request.fail("ConstraintError");
            return request;
        }
        this.definition.records.set(serialized, { primaryKey, value: structuredClone(value) });
        request.succeed(primaryKey);
        return request;
    }

    delete(key) {
        this.transaction.assertActive(true);
        this.log({ kind: "delete", key });
        const request = new FakeRequest(this.transaction);
        this.definition.records.delete(serializeKey(key));
        request.succeed(undefined);
        return request;
    }
}

class FakeIndex {
    constructor(store, keyPath) {
        this.store = store;
        this.keyPath = keyPath;
    }

    entries(range) {
        return Array.from(this.store.definition.records.values())
            .map((entry) => ({ ...entry, indexKey: readKeyPath(entry.value, this.keyPath) }))
            .filter((entry) => range.includes(entry.indexKey))
            .sort((left, right) => (
                compareKeys(left.indexKey, right.indexKey)
                || compareKeys(left.primaryKey, right.primaryKey)
            ));
    }

    count(range) {
        this.store.transaction.assertActive(false);
        this.store.log({ kind: "count" });
        const request = new FakeRequest(this.store.transaction);
        request.succeed(this.entries(range).length);
        return request;
    }

    getAll(range, limit) {
        this.store.transaction.assertActive(false);
        const entries = this.entries(range).slice(0, limit);
        this.store.log({ kind: "getAll", count: entries.length });
        const request = new FakeRequest(this.store.transaction);
        request.succeed(entries.map((entry) => structuredClone(entry.value)));
        return request;
    }

    getAllKeys(range, limit) {
        this.store.transaction.assertActive(false);
        const entries = this.entries(range).slice(0, limit);
        this.store.log({ kind: "getAllKeys", count: entries.length });
        const request = new FakeRequest(this.store.transaction);
        request.succeed(entries.map((entry) => entry.primaryKey));
        return request;
    }

    openKeyCursor(range, direction = "next") {
        this.store.transaction.assertActive(false);
        const ordered = this.entries(range);
        if (direction === "prev") {
            ordered.reverse();
        }
        const request = new FakeRequest(this.store.transaction);
        const store = this.store;
        let position = -1;
        const advanceTo = (nextPosition) => {
            position = nextPosition;
            store.log({ kind: "keyCursorStep" });
            const entry = ordered[position];
            if (entry === undefined) {
                request.succeed(null);
                return;
            }
            request.succeed({
                key: entry.indexKey,
                primaryKey: entry.primaryKey,
                continue() {
                    store.transaction.assertActive(false);
                    store.transaction.pending.add(request);
                    advanceTo(position + 1);
                },
                continuePrimaryKey(key, primaryKey) {
                    store.transaction.assertActive(false);
                    const current = ordered[position];
                    const sign = direction === "prev" ? -1 : 1;
                    const target = compareKeys(key, current.indexKey) * sign;
                    if (
                        target < 0
                        || (target === 0 && compareKeys(primaryKey, current.primaryKey) * sign <= 0)
                    ) {
                        throw new DOMException("DataError", "DataError");
                    }
                    store.log({ kind: "continuePrimaryKey" });
                    store.transaction.pending.add(request);
                    let next = position + 1;
                    while (next < ordered.length) {
                        const candidate = ordered[next];
                        const indexOrder = compareKeys(candidate.indexKey, key) * sign;
                        if (
                            indexOrder > 0
                            || (indexOrder === 0 && compareKeys(candidate.primaryKey, primaryKey) * sign >= 0)
                        ) {
                            break;
                        }
                        next += 1;
                    }
                    advanceTo(next);
                }
            });
        };
        advanceTo(0);
        return request;
    }
}

function serializeKey(key) {
    return JSON.stringify(key);
}

class FakeDatabase {
    constructor(factory, name, version) {
        this.factory = factory;
        this.name = name;
        this.version = version;
        this.stores = new Map();
        this.log = factory.log;
        this.objectStoreNames = {
            contains: (storeName) => this.stores.has(storeName)
        };
    }

    createObjectStore(name, { keyPath }) {
        const definition = { keyPath, indexes: new Map(), records: new Map() };
        this.stores.set(name, definition);
        return new FakeObjectStore({ database: this, log: [] }, definition);
    }

    transaction(storeName, mode) {
        if (!this.stores.has(storeName)) {
            throw new DOMException("NotFoundError", "NotFoundError");
        }
        return new FakeTransaction(this, storeName, mode);
    }

    close() {}
}

export function createFakeIndexedDb() {
    const databases = new Map();
    const factory = {
        log: [],
        databases: async () => Array.from(databases.values()).map((database) => ({
            name: database.name,
            version: database.version
        })),
        cmp: compareKeys,
        open(name, version) {
            const request = new FakeRequest(null);
            request.onupgradeneeded = null;
            request.onblocked = null;
            setTimeout(() => {
                let database = databases.get(name);
                if (database === undefined) {
                    database = new FakeDatabase(factory, name, version ?? 1);
                    databases.set(name, database);
                    request.result = database;
                    request.onupgradeneeded?.({ target: request });
                } else if (version !== undefined && version > database.version) {
                    throw new Error("fake IndexedDB does not model version upgrades");
                }
                request.result = database;
                request.onsuccess?.({ target: request });
            }, 0);
            return request;
        },
        /**
         * Seeds a database directly, without going through a transaction.
         * indexes maps index name to key path.
         */
        seed({ name, version, storeName, keyPath, indexes, records }) {
            const database = databases.get(name) ?? new FakeDatabase(factory, name, version);
            databases.set(name, database);
            const definition = database.stores.get(storeName)
                ?? { keyPath, indexes: new Map(), records: new Map() };
            database.stores.set(storeName, definition);
            for (const [indexName, indexKeyPath] of Object.entries(indexes)) {
                definition.indexes.set(indexName, indexKeyPath);
            }
            for (const record of records) {
                const primaryKey = readKeyPath(record, keyPath);
                definition.records.set(serializeKey(primaryKey), {
                    primaryKey,
                    value: structuredClone(record)
                });
            }
        },
        primaryKeys(name, storeName) {
            return Array.from(databases.get(name)?.stores.get(storeName)?.records.values() ?? [])
                .map((entry) => entry.primaryKey)
                .sort(compareKeys);
        }
    };
    return factory;
}
