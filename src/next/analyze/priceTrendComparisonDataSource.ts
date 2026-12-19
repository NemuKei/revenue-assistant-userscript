import {
    readExistingIndexedDbRecordSeriesByIndexKey,
    type ExistingIndexedDbReadResult,
    type ExistingIndexedDbSeriesKeySelection,
    type ExistingIndexedDbSeriesReadOptions
} from "../../indexedDbReadOnly";
import { parseNextFacilityContext } from "../facilityContext";
import {
    createBrowserNextReadTransport,
    createNextReadSession,
    type NextReadTransport
} from "../live/nextReadTransport";
import {
    NEXT_PRICE_TREND_DB_NAME,
    NEXT_PRICE_TREND_DB_VERSION,
    NEXT_PRICE_TREND_STORE_NAME
} from "./priceTrendCaptureStore";

const CLASSIC_PRICE_TREND_DB_NAME = "revenue-assistant-price-trends";
const CLASSIC_PRICE_TREND_DB_VERSION = 1;
const CLASSIC_PRICE_TREND_STORE_NAME = "price-trend-records";
const PRICE_TREND_INDEX_NAME = "facility-stayDate";

export type PriceTrendComparisonDataLoadResult =
    | {
        status: "ready";
        contextKey: string;
        facilityId: string;
        facilityLabel: string;
        records: unknown[];
        /** Present when a store held more scopes than the bounded read could return. */
        truncated?: true;
    }
    | {
        status: "missing" | "unavailable";
        contextKey: string;
        facilityId: string;
        facilityLabel: string;
        reason: Extract<
            ExistingIndexedDbReadResult<unknown>,
            { status: "missing" | "unavailable" }
        >["reason"];
    }
    | {
        status: "error";
        contextKey: string;
        reason:
            | "aborted"
            | "facility-response-invalid"
            | "read-failed"
            | "stay-date-invalid";
    };

export interface PriceTrendComparisonDataSource {
    cancel(): void;
    load(stayDate: string): Promise<PriceTrendComparisonDataLoadResult>;
    reset(): void;
    stop(): void;
}

export type ExistingPriceTrendSeriesReader = <T>(
    options: ExistingIndexedDbSeriesReadOptions
) => Promise<ExistingIndexedDbReadResult<T>>;

export interface CreatePriceTrendComparisonDataSourceOptions {
    seriesReader?: ExistingPriceTrendSeriesReader;
    transport?: NextReadTransport;
    windowHost?: Window;
}

export function createPriceTrendComparisonDataSource(
    options: CreatePriceTrendComparisonDataSourceOptions = {}
): PriceTrendComparisonDataSource {
    const windowHost = options.windowHost ?? window;
    const transport = options.transport ?? createBrowserNextReadTransport(windowHost);
    const seriesReader = options.seriesReader ?? readExistingIndexedDbRecordSeriesByIndexKey;
    let activeController: AbortController | null = null;
    let activeLoad: Promise<PriceTrendComparisonDataLoadResult> | null = null;
    let activeStayDate: string | null = null;
    let stopped = false;

    const cancel = (): void => {
        activeController?.abort();
        activeController = null;
        activeLoad = null;
        activeStayDate = null;
    };

    return {
        cancel,
        load(stayDate) {
            if (stopped) {
                return Promise.resolve({
                    status: "error",
                    contextKey: "stopped",
                    reason: "aborted"
                });
            }
            const normalizedStayDate = normalizeStayDate(stayDate);
            if (normalizedStayDate === null) {
                return Promise.resolve({
                    status: "error",
                    contextKey: stayDate,
                    reason: "stay-date-invalid"
                });
            }
            if (activeStayDate === normalizedStayDate && activeLoad !== null) {
                return activeLoad;
            }
            cancel();
            const controller = new AbortController();
            activeController = controller;
            activeStayDate = normalizedStayDate;
            const load = loadPriceTrendComparisonData({
                seriesReader,
                signal: controller.signal,
                stayDate: normalizedStayDate,
                transport
            });
            activeLoad = load;
            void load.finally(() => {
                if (activeLoad !== load) {
                    return;
                }
                activeController = null;
                activeLoad = null;
                activeStayDate = null;
            });
            return load;
        },
        reset: cancel,
        stop() {
            stopped = true;
            cancel();
        }
    };
}

async function loadPriceTrendComparisonData(options: {
    seriesReader: ExistingPriceTrendSeriesReader;
    signal: AbortSignal;
    stayDate: string;
    transport: NextReadTransport;
}): Promise<PriceTrendComparisonDataLoadResult> {
    const contextKey = options.stayDate;
    try {
        const session = createNextReadSession(options.transport, options.signal);
        const facilityPayload = await session.read({ kind: "facility" });
        if (session.usedRequestCount() !== 1) {
            return { status: "error", contextKey, reason: "read-failed" };
        }
        const facility = parseNextFacilityContext(facilityPayload);
        if (facility === null) {
            return { status: "error", contextKey, reason: "facility-response-invalid" };
        }
        const [classicReadResult, nextReadResult] = await Promise.all([
            options.seriesReader<unknown>({
                databaseName: CLASSIC_PRICE_TREND_DB_NAME,
                databaseVersion: CLASSIC_PRICE_TREND_DB_VERSION,
                storeName: CLASSIC_PRICE_TREND_STORE_NAME,
                indexName: PRICE_TREND_INDEX_NAME,
                key: [facility.facilityId, options.stayDate],
                selection: CLASSIC_PRICE_TREND_KEY_SELECTION
            }),
            options.seriesReader<unknown>({
                databaseName: NEXT_PRICE_TREND_DB_NAME,
                databaseVersion: NEXT_PRICE_TREND_DB_VERSION,
                storeName: NEXT_PRICE_TREND_STORE_NAME,
                indexName: PRICE_TREND_INDEX_NAME,
                key: [facility.facilityId, options.stayDate],
                selection: NEXT_PRICE_TREND_KEY_SELECTION
            })
        ]);
        if (options.signal.aborted) {
            return { status: "error", contextKey, reason: "aborted" };
        }
        const records = [classicReadResult, nextReadResult].flatMap((result) => (
            result.status === "ready" ? result.records : []
        ));
        if (
            records.length > 0
            || classicReadResult.status === "ready"
            || nextReadResult.status === "ready"
        ) {
            const truncated = [classicReadResult, nextReadResult].some((result) => (
                result.status === "ready" && result.truncated === true
            ));
            return {
                status: "ready",
                contextKey: `${facility.facilityId}|${contextKey}`,
                facilityId: facility.facilityId,
                facilityLabel: facility.facilityLabel,
                records,
                ...(truncated ? { truncated: true as const } : {})
            };
        }
        if (classicReadResult.status === "error" || nextReadResult.status === "error") {
            return {
                status: "error",
                contextKey: `${facility.facilityId}|${contextKey}`,
                reason: "read-failed"
            };
        }
        const unavailable = [classicReadResult, nextReadResult].find(
            (result): result is Extract<
                ExistingIndexedDbReadResult<unknown>,
                { status: "unavailable" }
            > => result.status === "unavailable"
        );
        if (unavailable !== undefined) {
            return {
                status: "unavailable",
                contextKey: `${facility.facilityId}|${contextKey}`,
                facilityId: facility.facilityId,
                facilityLabel: facility.facilityLabel,
                reason: unavailable.reason
            };
        }
        const missing = [classicReadResult, nextReadResult].find(
            (result): result is Extract<
                ExistingIndexedDbReadResult<unknown>,
                { status: "missing" }
            > => result.status === "missing"
        );
        if (missing !== undefined) {
            return {
                status: "missing",
                contextKey: `${facility.facilityId}|${contextKey}`,
                facilityId: facility.facilityId,
                facilityLabel: facility.facilityLabel,
                reason: missing.reason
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

// The comparison model keeps only the newest record per guest/meal/room scope, and both
// stores encode that scope in the primary key followed by one time segment:
//   Classic: facility|stayDate|guest:N|meal:X|room:Y|fetchedAt
//   Next:    next-price-trend|facility:F|stayDate:D|guest:N|meal:X|room:Y|observedOn:O
// When a stay date holds more records than the bounded read, only the greatest primary key
// (newest time segment) of each scope is read, so old fetches cannot hide newer scopes.
const CLASSIC_PRICE_TREND_KEY_SELECTION = createPriceTrendKeySelection((parts) => (
    parts.length === 6
    && parts[2]?.startsWith("guest:") === true
    && parts[3]?.startsWith("meal:") === true
    && parts[4]?.startsWith("room:") === true
));
const NEXT_PRICE_TREND_KEY_SELECTION = createPriceTrendKeySelection((parts) => (
    parts.length === 7
    && parts[0] === "next-price-trend"
    && parts[3]?.startsWith("guest:") === true
    && parts[4]?.startsWith("meal:") === true
    && parts[5]?.startsWith("room:") === true
    && parts[6]?.startsWith("observedOn:") === true
));

function createPriceTrendKeySelection(
    isScopedKey: (parts: readonly string[]) => boolean
): ExistingIndexedDbSeriesKeySelection {
    const scopePrefixOf = (primaryKey: IDBValidKey): string | null => {
        if (typeof primaryKey !== "string" || !isScopedKey(primaryKey.split("|"))) {
            return null;
        }
        return primaryKey.slice(0, primaryKey.lastIndexOf("|") + 1);
    };
    const timeSegmentOf = (primaryKey: IDBValidKey): string => {
        const prefix = scopePrefixOf(primaryKey);
        return prefix === null || typeof primaryKey !== "string"
            ? ""
            : primaryKey.slice(prefix.length);
    };
    return {
        groupOf(primaryKey) {
            return scopePrefixOf(primaryKey) ?? (
                typeof primaryKey === "string" ? `unscoped:${primaryKey}` : null
            );
        },
        groupLowerBound(primaryKey) {
            return scopePrefixOf(primaryKey);
        },
        prioritize(primaryKeys) {
            return primaryKeys
                .slice()
                .sort((left, right) => timeSegmentOf(right).localeCompare(timeSegmentOf(left)));
        }
    };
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
