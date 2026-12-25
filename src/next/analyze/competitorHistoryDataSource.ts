import {
    COMPETITOR_PRICE_SNAPSHOT_DB_NAME,
    COMPETITOR_PRICE_SNAPSHOT_DB_VERSION,
    COMPETITOR_PRICE_SNAPSHOT_STORE_NAME,
    NEXT_COMPETITOR_PRICE_SNAPSHOT_DB_NAME,
    NEXT_COMPETITOR_PRICE_SNAPSHOT_DB_VERSION,
    NEXT_COMPETITOR_PRICE_SNAPSHOT_STORE_NAME
} from "../../competitorPriceSnapshotContract";
import {
    readExistingIndexedDbRecordSeriesByIndexKey,
    type ExistingIndexedDbReadResult,
    type ExistingIndexedDbSeriesKeySelection,
    type ExistingIndexedDbSeriesReadOptions
} from "../../indexedDbReadOnly";
import { parseNextFacilityContext, type NextFacilityContext } from "../facilityContext";
import {
    createBrowserNextReadTransport,
    createNextReadSession,
    type NextReadTransport
} from "../live/nextReadTransport";

export type CompetitorHistoryDataLoadResult =
    | {
        status: "ready";
        contextKey: string;
        facilityId: string;
        facilityLabel: string;
        records: unknown[];
        /** Present when a store held more observations than the bounded read could return. */
        truncated?: true;
    }
    | {
        status: "missing";
        contextKey: string;
        facilityId: string;
        facilityLabel: string;
        reason: string;
    }
    | {
        status: "unavailable";
        contextKey: string;
        facilityId: string;
        facilityLabel: string;
        reason: string;
    }
    | {
        status: "error";
        contextKey: string;
        reason: "aborted" | "facility-response-invalid" | "read-failed";
    };

export interface CompetitorHistoryDataSource {
    cancel(): void;
    load(stayDate: string): Promise<CompetitorHistoryDataLoadResult>;
    stop(): void;
}

export type ExistingIndexedDbSeriesReader = <T>(
    options: ExistingIndexedDbSeriesReadOptions
) => Promise<ExistingIndexedDbReadResult<T>>;

export interface CreateCompetitorHistoryDataSourceOptions {
    /** Confirms the facility of the page. Null when the answer is not usable. */
    readFacility?: (stayDate: string, signal: AbortSignal) => Promise<NextFacilityContext | null>;
    seriesReader?: ExistingIndexedDbSeriesReader;
    transport?: NextReadTransport;
    windowHost?: Window;
}

export function createCompetitorHistoryDataSource(
    options: CreateCompetitorHistoryDataSourceOptions = {}
): CompetitorHistoryDataSource {
    const windowHost = options.windowHost ?? window;
    const transport = options.transport ?? createBrowserNextReadTransport(windowHost);
    const readFacility = options.readFacility ?? (async (_stayDate: string, signal: AbortSignal) => (
        parseNextFacilityContext(await createNextReadSession(transport, signal).read({ kind: "facility" }))
    ));
    const seriesReader = options.seriesReader ?? readExistingIndexedDbRecordSeriesByIndexKey;
    let activeController: AbortController | null = null;
    let activeKey: string | null = null;
    let activeLoad: Promise<CompetitorHistoryDataLoadResult> | null = null;
    let stopped = false;
    const cancel = (): void => {
        activeController?.abort();
        activeController = null;
        activeKey = null;
        activeLoad = null;
    };

    return {
        cancel,
        load(stayDate) {
            const normalizedStayDate = normalizeStayDate(stayDate);
            if (stopped || normalizedStayDate === null) {
                return Promise.resolve({
                    status: "error",
                    contextKey: normalizedStayDate ?? "invalid-stay-date",
                    reason: "aborted"
                });
            }
            if (activeKey === normalizedStayDate && activeLoad !== null) {
                return activeLoad;
            }
            activeController?.abort();
            const controller = new AbortController();
            activeController = controller;
            activeKey = normalizedStayDate;
            const load = loadCompetitorHistory({
                readFacility: () => readFacility(normalizedStayDate, controller.signal),
                seriesReader,
                signal: controller.signal,
                stayDate: normalizedStayDate
            });
            activeLoad = load;
            void load.finally(() => {
                if (activeLoad !== load) {
                    return;
                }
                activeController = null;
                activeKey = null;
                activeLoad = null;
            });
            return load;
        },
        stop() {
            stopped = true;
            cancel();
        }
    };
}

async function loadCompetitorHistory(options: {
    readFacility: () => Promise<NextFacilityContext | null>;
    seriesReader: ExistingIndexedDbSeriesReader;
    signal: AbortSignal;
    stayDate: string;
}): Promise<CompetitorHistoryDataLoadResult> {
    const contextKey = options.stayDate;
    try {
        const facility = await options.readFacility();
        if (options.signal.aborted) {
            return { status: "error", contextKey, reason: "aborted" };
        }
        if (facility === null) {
            return { status: "error", contextKey, reason: "facility-response-invalid" };
        }
        const readOptions = {
            indexName: "facility-stay-date",
            key: [facility.facilityId, options.stayDate]
        } satisfies Pick<ExistingIndexedDbSeriesReadOptions, "indexName" | "key">;
        const [classicReadResult, nextReadResult] = await Promise.all([
            options.seriesReader<unknown>({
                ...readOptions,
                databaseName: COMPETITOR_PRICE_SNAPSHOT_DB_NAME,
                databaseVersion: COMPETITOR_PRICE_SNAPSHOT_DB_VERSION,
                storeName: COMPETITOR_PRICE_SNAPSHOT_STORE_NAME,
                selection: CLASSIC_COMPETITOR_SNAPSHOT_KEY_SELECTION
            }),
            options.seriesReader<unknown>({
                ...readOptions,
                databaseName: NEXT_COMPETITOR_PRICE_SNAPSHOT_DB_NAME,
                databaseVersion: NEXT_COMPETITOR_PRICE_SNAPSHOT_DB_VERSION,
                storeName: NEXT_COMPETITOR_PRICE_SNAPSHOT_STORE_NAME,
                selection: NEXT_COMPETITOR_SNAPSHOT_KEY_SELECTION
            })
        ]);
        if (options.signal.aborted) {
            return { status: "error", contextKey, reason: "aborted" };
        }
        const readResults = [classicReadResult, nextReadResult] as const;
        const readyResults = readResults.filter(
            (result): result is Extract<typeof result, { status: "ready" }> => result.status === "ready"
        );
        if (readyResults.length > 0) {
            const truncated = readyResults.some((result) => result.truncated === true);
            return {
                status: "ready",
                contextKey: `${facility.facilityId}|${contextKey}`,
                facilityId: facility.facilityId,
                facilityLabel: facility.facilityLabel,
                records: mergeSnapshotRecords(readyResults.flatMap((result) => result.records)),
                ...(truncated ? { truncated: true as const } : {})
            };
        }
        if (readResults.every((result) => result.status === "missing")) {
            const missingResult = readResults.find(
                (result): result is Extract<ExistingIndexedDbReadResult<unknown>, { status: "missing" }> => (
                    result.status === "missing"
                )
            );
            return {
                status: "missing",
                contextKey: `${facility.facilityId}|${contextKey}`,
                facilityId: facility.facilityId,
                facilityLabel: facility.facilityLabel,
                reason: missingResult?.reason ?? "database-missing"
            };
        }
        const unavailableResult = readResults.find((result) => result.status === "unavailable");
        if (unavailableResult !== undefined && !readResults.some((result) => result.status === "error")) {
            return {
                status: "unavailable",
                contextKey: `${facility.facilityId}|${contextKey}`,
                facilityId: facility.facilityId,
                facilityLabel: facility.facilityLabel,
                reason: unavailableResult.reason
            };
        }
        return {
            status: "error",
            contextKey: `${facility.facilityId}|${contextKey}`,
            reason: "read-failed"
        };
    } catch (error: unknown) {
        return {
            status: "error",
            contextKey,
            reason: options.signal.aborted || isAbortError(error) ? "aborted" : "read-failed"
        };
    }
}

const JST_OFFSET_MILLISECONDS = 9 * 60 * 60 * 1000;

interface SnapshotKeyParts {
    /** Observations of one scope compete for the same history line. */
    scope: string;
    /** Records sharing a group collapse to the greatest primary key. */
    group: string;
    /** Sortable observation time; newer sorts greater. */
    recency: string;
}

// The history model plots the latest snapshot per JST observation day of the newest
// condition. When a stay date holds more snapshots than the bounded read, read only the
// newest snapshot per condition and JST day (Classic) or per observation key (Next), keep
// the newest one of every scope first and then the newest remaining days.
//   Classic: facility:F|condition:SIG|fetchedAt:T|schema:N
//   Next:    next-competitor-history|facility:F|stayDate:D|observedOn:O[|roomType:R]
const CLASSIC_COMPETITOR_SNAPSHOT_KEY_SELECTION = createSnapshotKeySelection((primaryKey) => {
    const fetchedAtStart = primaryKey.lastIndexOf("|fetchedAt:");
    const schemaStart = primaryKey.lastIndexOf("|schema:");
    if (fetchedAtStart < 0 || schemaStart < fetchedAtStart) {
        return null;
    }
    const scope = primaryKey.slice(0, fetchedAtStart);
    const fetchedAt = primaryKey.slice(fetchedAtStart + "|fetchedAt:".length, schemaStart);
    return {
        scope,
        group: `${scope}\u001f${formatFetchedAtAsJstDate(fetchedAt)}`,
        recency: fetchedAt
    };
});
const NEXT_COMPETITOR_SNAPSHOT_KEY_SELECTION = createSnapshotKeySelection((primaryKey) => {
    const parts = primaryKey.split("|");
    if (
        (parts.length !== 4 && parts.length !== 5)
        || parts[0] !== "next-competitor-history"
        || parts[3]?.startsWith("observedOn:") !== true
        || (parts.length === 5 && parts[4]?.startsWith("roomType:") !== true)
    ) {
        return null;
    }
    return {
        scope: parts[4] ?? "roomType:",
        group: primaryKey,
        recency: parts[3]
    };
});

function createSnapshotKeySelection(
    parse: (primaryKey: string) => SnapshotKeyParts | null
): ExistingIndexedDbSeriesKeySelection {
    const parseKey = (primaryKey: IDBValidKey): SnapshotKeyParts | null => (
        typeof primaryKey === "string" ? parse(primaryKey) : null
    );
    return {
        groupOf(primaryKey) {
            return parseKey(primaryKey)?.group ?? (
                typeof primaryKey === "string" ? `unparsed:${primaryKey}` : null
            );
        },
        prioritize(primaryKeys) {
            const newestFirst = primaryKeys
                .map((primaryKey) => ({ primaryKey, parts: parseKey(primaryKey) }))
                .sort((left, right) => (
                    (right.parts?.recency ?? "").localeCompare(left.parts?.recency ?? "")
                ));
            const scopeHeads: IDBValidKey[] = [];
            const rest: IDBValidKey[] = [];
            const seenScopes = new Set<string>();
            for (const entry of newestFirst) {
                const scope = entry.parts?.scope ?? null;
                if (scope !== null && !seenScopes.has(scope)) {
                    seenScopes.add(scope);
                    scopeHeads.push(entry.primaryKey);
                } else {
                    rest.push(entry.primaryKey);
                }
            }
            return [...scopeHeads, ...rest];
        }
    };
}

function formatFetchedAtAsJstDate(value: string): string {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp)
        ? new Date(timestamp + JST_OFFSET_MILLISECONDS).toISOString().slice(0, 10)
        : value.slice(0, 10);
}

function mergeSnapshotRecords(records: readonly unknown[]): unknown[] {
    const output: unknown[] = [];
    const seenSnapshotKeys = new Set<string>();
    for (const record of records) {
        const snapshotKey = isRecord(record) && typeof record.snapshotKey === "string"
            ? record.snapshotKey
            : null;
        if (snapshotKey !== null) {
            if (seenSnapshotKeys.has(snapshotKey)) {
                continue;
            }
            seenSnapshotKeys.add(snapshotKey);
        }
        output.push(record);
    }
    return output;
}

function normalizeStayDate(value: string): string | null {
    const compact = value.trim().replaceAll("-", "");
    if (!/^\d{8}$/u.test(compact)) {
        return null;
    }
    const year = Number(compact.slice(0, 4));
    const month = Number(compact.slice(4, 6));
    const day = Number(compact.slice(6, 8));
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day
        ? compact
        : null;
}

function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
