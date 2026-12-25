import { normalizeDateKey } from "../../curveCore";
import { getJstTodayDate, toJstDate, toJstTime } from "../jstToday";
import {
    hasLiveFacilityContextLabel,
    readLiveFacilityContextHints
} from "../live/liveCalendarDomAdapter";
import { createWaitTimer } from "../ui/waitTimer";
import type { PriceConditionFilters } from "./priceConditionFilter";

export type PriceLoadResult =
    | { status: "ready"; facilityId: string; facilityLabel: string; records: unknown[] }
    | { status: "missing" | "unavailable"; facilityId: string; facilityLabel: string }
    | { status: "error"; reason: string };

/** Reads the prices that were stored on earlier days. */
export interface PriceSource {
    cancel(): void;
    load(stayDate: string): Promise<PriceLoadResult>;
    stop(): void;
}

export interface PriceCaptureContext {
    facilityId: string;
    facilityLabel: string;
    records: readonly unknown[];
    stayDate: string;
}

export interface PriceCaptureResult {
    records: readonly unknown[];
    status: "aborted" | "failed" | "no-competitors" | "settled";
}

/** Fetches the prices of today and stores them. */
export interface PriceCapture {
    cancel(): void;
    /** Names the batch that belongs to the filters. Null when there is nothing to ask for. */
    keyOf(filters: PriceConditionFilters): string | null;
    /** Is asked again when the standard tab is opened again, and knows itself which prices are still good. */
    repeatsOnReturn: boolean;
    run(context: PriceCaptureContext, key: string): Promise<PriceCaptureResult>;
    stop(): void;
}

export type PriceCaptureStatus = "failed" | "interrupted" | "no-competitors" | "running" | "settled";

export interface PriceFeedContext {
    facilityId: string;
    facilityLabel: string;
    records: unknown[];
}

export interface PriceFeedOptions {
    capture: PriceCapture | null;
    documentHost: Document;
    /** The batch that is needed now. Null while nothing may be asked for. */
    getBatch(): string | null;
    /** Prices arrived, or the wait for them is over. */
    onChange(): void;
    /** The facility of the stored prices is known, or it is not the one the page shows. */
    onContext(): void;
    onStored?(outcome: "error" | "partial" | "ready"): void;
    /** Tells two records of the same observation. */
    recordKeyName: "recordKey" | "snapshotKey";
    source: PriceSource;
    windowHost: Window;
}

/** The prices of one stay date: first those that are stored, then those of today. */
export interface PriceFeed {
    /** Null until the stored prices were read. */
    readonly context: Readonly<PriceFeedContext> | null;
    /** The JST day of the prices. A page that stays open over midnight has to open the stay date again. */
    readonly day: string;
    readonly stayDate: string | null;
    /** Another batch may be needed now, with a wait of its own. */
    askAgain(): void;
    /** "blocked" and "moved": the page shows another facility, whose prices must not be mixed with these. */
    checkFacility(): "blocked" | "moved" | "shown";
    /** How the batch stands, given the time at which the shown prices were fetched. */
    describe(key: string | null, readAt: string | null): {
        hasFailed: boolean;
        /** The shown prices are from today. */
        isRead: boolean;
        /** As in 9:05. The shown prices are from this time today, and newer ones could not be fetched. */
        outdatedAt: string | null;
        pending: boolean;
        status: PriceCaptureStatus | null;
    };
    /** The standard tab is closed. A batch that is under way ends here unless it is kept. */
    leave(options?: { keepsBatch: boolean }): void;
    load(): void;
    open(stayDate: string | null): void;
    /** The browser tab is hidden. */
    pause(): void;
    read(): void;
    /** The prices may have changed since they were fetched. Those that are shown stay until new ones are there. */
    refresh(): void;
    /** Returns true after a pause. The wait starts anew. */
    resume(): boolean;
    stop(): void;
}

export function getPriceFeedToday(): string {
    return normalizeDateKey(getJstTodayDate()) ?? "";
}

export function createPriceFeed(options: PriceFeedOptions): PriceFeed {
    const { capture, documentHost, source } = options;
    let stopped = false;
    let stayDate: string | null = null;
    let day = "";
    /** The facility of our own requests is not the one the page shows. */
    let blockedLabel: string | null = null;
    let context: PriceFeedContext | null = null;
    let loadStatus: "failed" | "idle" | "reading" | "ready" = "idle";
    let loadGeneration = 0;
    const batches = new Map<string, { resumes: number; status: PriceCaptureStatus }>();
    let runningKey: string | null = null;
    let batchGeneration = 0;
    let isPaused = true;
    const wait = createWaitTimer(options.windowHost, options.onChange);

    return {
        get context() {
            return context;
        },
        get day() {
            return day;
        },
        get stayDate() {
            return stayDate;
        },
        askAgain() {
            wait.start();
            captureMissing();
        },
        checkFacility() {
            const hints = readLiveFacilityContextHints(documentHost);
            if (blockedLabel !== null) {
                if (!hasLiveFacilityContextLabel(hints, blockedLabel)) {
                    return "blocked";
                }
                blockedLabel = null;
            }
            // Without any name the header is only being redrawn.
            return context !== null && hints.length > 0 && !hasLiveFacilityContextLabel(hints, context.facilityLabel)
                ? "moved"
                : "shown";
        },
        describe(key, readAt) {
            const status = key === null ? "settled" : batches.get(key)?.status ?? null;
            const isUnsettled = loadStatus === "idle"
                || loadStatus === "reading"
                || status === null
                || status === "running"
                || status === "interrupted";
            const isRead = readAt !== null && toJstDate(readAt) === getPriceFeedToday();
            const pending = !isRead && loadStatus !== "failed" && isUnsettled && !wait.expired;
            return {
                hasFailed: !isRead && !pending && (loadStatus === "failed" || status === "failed" || isUnsettled),
                isRead,
                outdatedAt: isRead && status === "failed" ? toJstTime(readAt) : null,
                pending,
                status
            };
        },
        leave({ keepsBatch } = { keepsBatch: false }) {
            pauseCapture(keepsBatch);
            isPaused = true;
        },
        load,
        open(nextStayDate) {
            pause();
            stayDate = nextStayDate;
            day = getPriceFeedToday();
            blockedLabel = null;
            context = null;
            loadStatus = "idle";
            batches.clear();
        },
        pause,
        read() {
            if (loadStatus === "idle") {
                load();
            } else if (loadStatus === "ready") {
                captureMissing();
            }
        },
        refresh() {
            forgetBatches();
            captureMissing();
        },
        resume() {
            const wasPaused = isPaused;
            if (wasPaused) {
                wait.start();
                isPaused = false;
                if (capture?.repeatsOnReturn === true) {
                    forgetBatches();
                }
            }
            return wasPaused;
        },
        stop() {
            pause();
            stopped = true;
            source.stop();
            capture?.stop();
        }
    };

    function load(): void {
        if (stayDate === null) {
            return;
        }
        loadStatus = "reading";
        const generation = ++loadGeneration;
        void source.load(stayDate).then((result) => {
            if (stopped || generation !== loadGeneration || (result.status === "error" && result.reason === "aborted")) {
                return;
            }
            if (result.status === "error") {
                loadStatus = "failed";
                options.onStored?.("error");
                options.onChange();
                return;
            }
            const { facilityId, facilityLabel } = result;
            if (!hasLiveFacilityContextLabel(readLiveFacilityContextHints(documentHost), facilityLabel)) {
                blockedLabel = facilityLabel;
                loadStatus = "idle";
                options.onStored?.("error");
                options.onContext();
                return;
            }
            loadStatus = "ready";
            context = { facilityId, facilityLabel, records: result.status === "ready" ? [...result.records] : [] };
            options.onStored?.(result.status === "ready" ? "ready" : "partial");
            options.onContext();
            options.onChange();
        });
    }

    /** One batch at a time, and only the one that is needed now. */
    function captureMissing(): void {
        if (capture === null || context === null || stayDate === null || runningKey !== null) {
            return;
        }
        const key = options.getBatch();
        const known = key === null ? undefined : batches.get(key);
        if (key === null || (known !== undefined && known.status !== "interrupted")) {
            return;
        }
        const usedContext = context;
        const resumes = known === undefined ? 0 : known.resumes + 1;
        const generation = ++batchGeneration;
        runningKey = key;
        batches.set(key, { resumes, status: "running" });
        void capture.run({ ...usedContext, stayDate }, key).then(({ records, status }) => {
            if (stopped || generation !== batchGeneration) {
                return;
            }
            runningKey = null;
            batches.set(key, { resumes, status: status === "aborted" ? "failed" : status });
            usedContext.records = mergeRecords(usedContext.records, records, options.recordKeyName);
            // Another batch may be needed by now.
            captureMissing();
            options.onChange();
        });
    }

    function forgetBatches(): void {
        for (const key of batches.keys()) {
            if (key !== runningKey) {
                batches.delete(key);
            }
        }
    }

    /** An interrupted batch is not stored, so it is asked for once more, but not again and again. */
    function pauseCapture(keepsBatch: boolean): void {
        if (capture !== null && runningKey !== null && !keepsBatch) {
            const resumes = batches.get(runningKey)?.resumes ?? 0;
            batches.set(runningKey, { resumes, status: resumes === 0 ? "interrupted" : "failed" });
            runningKey = null;
            batchGeneration += 1;
            capture.cancel();
        }
    }

    function pause(): void {
        pauseCapture(false);
        if (loadStatus !== "ready") {
            loadGeneration += 1;
            loadStatus = "idle";
            source.cancel();
        }
        wait.clear();
        isPaused = true;
    }
}

/** Keeps the list as it is when nothing in it is new. */
function mergeRecords(
    current: unknown[],
    incoming: readonly unknown[],
    keyName: PriceFeedOptions["recordKeyName"]
): unknown[] {
    const keyOf = (record: unknown): string | null => {
        const key = typeof record === "object" && record !== null ? (record as Record<string, unknown>)[keyName] : null;
        return typeof key === "string" ? key : null;
    };
    if (incoming.every((record) => current.includes(record))) {
        return current;
    }
    const incomingKeys = new Set(incoming.map(keyOf));
    return [...current.filter((record) => {
        const key = keyOf(record);
        return key === null || !incomingKeys.has(key);
    }), ...incoming];
}
