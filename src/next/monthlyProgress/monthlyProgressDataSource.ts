import { readLiveFacilityContextHints, hasLiveFacilityContextLabel } from "../live/liveCalendarDomAdapter";
import {
    NextReadHttpError,
    createBrowserNextReadTransport,
    type NextReadTransport
} from "../live/nextReadTransport";
import { parseNextFacilityContext, type NextFacilityContext } from "../facilityContext";
import {
    buildNextMonthlyProgressTargetYearMonths,
    compactNextMonthlyProgressResponse,
    normalizeNextMonthlyProgressYearMonth,
    resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt,
    type NextMonthlyProgressAcquisitionProgress,
    type NextMonthlyProgressCompareYearsAgo,
    type NextMonthlyProgressDataSnapshot,
    type NextMonthlyProgressSnapshotPayload,
    type NextMonthlyProgressSnapshotRecord
} from "./monthlyProgressModel";
import {
    buildNextMonthlyProgressRecordKey,
    createBrowserNextMonthlyProgressStore,
    createNextMonthlyProgressSnapshotRecord,
    type NextMonthlyProgressStore
} from "./monthlyProgressStore";
import {
    createNextMonthlyProgressLegacySeedReader,
    type NextMonthlyProgressLegacySeedReader
} from "./monthlyProgressLegacySeedReader";

const MONTHLY_PROGRESS_MINIMUM_START_INTERVAL_MS = 100;
const MONTHLY_PROGRESS_SESSION_REQUEST_LIMIT = 15;

type MonthlyProgressPayloadReadResult =
    | { status: "ready"; attemptId: number; payload: NextMonthlyProgressSnapshotPayload }
    | { status: "error"; reason: string };

type MonthlyProgressBootstrapResult =
    | {
        status: "ready";
        attemptId: number;
        batchDateKey: string;
        payload: NextMonthlyProgressSnapshotPayload;
    }
    | { status: "error"; reason: string };

export type NextMonthlyProgressDataLoadResult =
    | { status: "ready"; snapshot: NextMonthlyProgressDataSnapshot }
    | {
        status: "error";
        reason:
            | "aborted"
            | "batch-date-unavailable"
            | "batch-date-invalid"
            | "facility-context-mismatch"
            | "facility-response-invalid"
            | "request-failed"
            | "stopped"
            | "year-month-invalid";
    };

export interface NextMonthlyProgressDataSource {
    cancel(): void;
    load(
        routeYearMonth: string,
        batchDateKey: string | null,
        compareYearsAgo: NextMonthlyProgressCompareYearsAgo
    ): Promise<NextMonthlyProgressDataLoadResult>;
    reset(): void;
    stop(): void;
    subscribe(listener: () => void): () => void;
    snapshot(): NextMonthlyProgressDataSnapshot | null;
}

export interface CreateNextMonthlyProgressDataSourceOptions {
    documentHost?: Document;
    legacySeedReader?: NextMonthlyProgressLegacySeedReader;
    now?: () => number;
    readFacilityContextHints?: () => readonly string[];
    schedule?: (task: () => void) => void;
    store?: NextMonthlyProgressStore;
    transport?: NextReadTransport;
    wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
    windowHost?: Window;
}

export function createNextMonthlyProgressDataSource(
    options: CreateNextMonthlyProgressDataSourceOptions = {}
): NextMonthlyProgressDataSource {
    const windowHost = options.windowHost ?? window;
    const documentHost = options.documentHost ?? document;
    const transport = options.transport ?? createBrowserNextReadTransport(windowHost);
    const store = options.store ?? createBrowserNextMonthlyProgressStore(windowHost);
    const legacySeedReader = options.legacySeedReader
        ?? createNextMonthlyProgressLegacySeedReader();
    const now = options.now ?? (() => Date.now());
    const readFacilityContextHints = options.readFacilityContextHints
        ?? (() => readLiveFacilityContextHints(documentHost));
    const schedule = options.schedule ?? ((task: () => void) => {
        windowHost.setTimeout(task, 0);
    });
    const wait = options.wait ?? waitForDelay;
    const listeners = new Set<() => void>();
    const recordsByYearMonth = new Map<string, NextMonthlyProgressSnapshotRecord>();
    // yearMonth -> id of the request attempt that claimed it in the active context.
    const attemptedYearMonths = new Map<string, number>();
    const failedYearMonthReasons = new Map<string, string>();
    let activeContextKey: string | null = null;
    let activeCompareYearsAgo: NextMonthlyProgressCompareYearsAgo = 1;
    let activeRouteYearMonth: string | null = null;
    let activeBatchDateKey: string | null = null;
    let facility: NextFacilityContext | null = null;
    let facilityRequestCount = 0;
    let monthlyRequestCount = 0;
    let lastMonthlyRequestStartedAt = 0;
    let progress = createIdleProgress();
    let activeController: AbortController | null = null;
    let loadGeneration = 0;
    let attemptSequence = 0;
    let stopped = false;

    const cancel = (): void => {
        loadGeneration += 1;
        activeController?.abort();
        activeController = null;
    };

    const reset = (): void => {
        cancel();
        activeContextKey = null;
        activeRouteYearMonth = null;
        activeBatchDateKey = null;
        facility = null;
        facilityRequestCount = 0;
        monthlyRequestCount = 0;
        lastMonthlyRequestStartedAt = 0;
        recordsByYearMonth.clear();
        attemptedYearMonths.clear();
        failedYearMonthReasons.clear();
        progress = createIdleProgress();
    };

    return {
        cancel,
        async load(routeYearMonth, batchDateKey, compareYearsAgo) {
            if (stopped) {
                return { status: "error", reason: "stopped" };
            }
            const normalizedRouteYearMonth = normalizeNextMonthlyProgressYearMonth(routeYearMonth);
            if (normalizedRouteYearMonth === null) {
                return { status: "error", reason: "year-month-invalid" };
            }
            if (batchDateKey !== null && !isValidBatchDateKey(batchDateKey)) {
                return { status: "error", reason: "batch-date-invalid" };
            }
            const contextChanged = activeContextKey === null
                || activeRouteYearMonth !== normalizedRouteYearMonth
                || (batchDateKey !== null && activeBatchDateKey !== batchDateKey);
            if (contextChanged) {
                reset();
                activeContextKey = `${normalizedRouteYearMonth}|${batchDateKey ?? "bootstrap"}`;
                activeRouteYearMonth = normalizedRouteYearMonth;
                activeBatchDateKey = batchDateKey;
            } else {
                cancel();
            }
            activeCompareYearsAgo = compareYearsAgo;
            const generation = ++loadGeneration;
            const controller = new AbortController();
            activeController = controller;
            let bootstrapPayload: NextMonthlyProgressSnapshotPayload | null = null;
            let bootstrapAttemptId: number | null = null;
            const abortLoad = (): NextMonthlyProgressDataLoadResult => {
                if (bootstrapAttemptId !== null) {
                    // The bootstrap read succeeded but may not be persisted, so a later
                    // load in this context must be allowed to read it again.
                    releaseAbortedAttempt(normalizedRouteYearMonth, bootstrapAttemptId);
                }
                return { status: "error", reason: "aborted" };
            };

            try {
                if (facility === null) {
                    if (facilityRequestCount >= 1) {
                        return { status: "error", reason: "request-failed" };
                    }
                    facilityRequestCount += 1;
                    const payload = await transport.read({ kind: "facility" }, controller.signal);
                    if (!isCurrent(generation, controller.signal)) {
                        return { status: "error", reason: "aborted" };
                    }
                    const resolvedFacility = parseNextFacilityContext(payload);
                    if (resolvedFacility === null) {
                        return { status: "error", reason: "facility-response-invalid" };
                    }
                    const facilityHints = readFacilityContextHints();
                    if (!hasLiveFacilityContextLabel(facilityHints, resolvedFacility.facilityLabel)) {
                        return { status: "error", reason: "facility-context-mismatch" };
                    }
                    facility = resolvedFacility;
                }

                const targetYearMonths = buildNextMonthlyProgressTargetYearMonths(
                    normalizedRouteYearMonth,
                    compareYearsAgo
                );
                if (activeBatchDateKey === null) {
                    progress = createProgress({
                        phase: "loading-current",
                        targetYearMonths: [normalizedRouteYearMonth]
                    });
                    progress.currentYearMonth = normalizedRouteYearMonth;
                    notify();
                    const bootstrapResult = await acquireBootstrapYearMonth(
                        normalizedRouteYearMonth,
                        controller.signal
                    );
                    if (bootstrapResult.status === "ready") {
                        bootstrapPayload = bootstrapResult.payload;
                        bootstrapAttemptId = bootstrapResult.attemptId;
                    }
                    if (!isCurrent(generation, controller.signal)) {
                        return abortLoad();
                    }
                    if (bootstrapResult.status === "error") {
                        progress.phase = "stopped";
                        progress.currentYearMonth = null;
                        progress.failedCount = 1;
                        progress.processedCount = 1;
                        progress.stopReason = bootstrapResult.reason;
                        notify();
                        return {
                            status: "error",
                            reason: bootstrapResult.reason === "batch-date-unavailable"
                                ? "batch-date-unavailable"
                                : bootstrapResult.reason === "aborted" ? "aborted" : "request-failed"
                        };
                    }
                    activeBatchDateKey = bootstrapResult.batchDateKey;
                    activeContextKey = `${normalizedRouteYearMonth}|${activeBatchDateKey}`;
                }
                const resolvedBatchDateKey = activeBatchDateKey;
                if (resolvedBatchDateKey === null) {
                    return { status: "error", reason: "batch-date-unavailable" };
                }
                await loadStoredRecords(
                    facility.facilityId,
                    resolvedBatchDateKey,
                    targetYearMonths
                );
                if (!isCurrent(generation, controller.signal)) {
                    return abortLoad();
                }
                if (
                    bootstrapPayload !== null
                    && !recordsByYearMonth.has(normalizedRouteYearMonth)
                ) {
                    const bootstrapFailure = await persistMonthlyProgressPayload({
                        batchDateKey: resolvedBatchDateKey,
                        facilityId: facility.facilityId,
                        payload: bootstrapPayload,
                        signal: controller.signal,
                        yearMonth: normalizedRouteYearMonth
                    });
                    if (!isCurrent(generation, controller.signal)) {
                        return abortLoad();
                    }
                    if (bootstrapFailure !== null) {
                        progress = createProgress({
                            phase: "stopped",
                            failedCount: 1,
                            processedCount: 1,
                            targetYearMonths: [normalizedRouteYearMonth]
                        });
                        progress.networkRequestCount = monthlyRequestCount;
                        progress.stopReason = bootstrapFailure;
                        notify();
                        return { status: "ready", snapshot: requireSnapshot() };
                    }
                }

                const unresolvedYearMonths = targetYearMonths.filter(
                    (yearMonth) => !recordsByYearMonth.has(yearMonth)
                );
                const missingYearMonths = unresolvedYearMonths.filter(
                    (yearMonth) => !attemptedYearMonths.has(yearMonth)
                );
                const priorFailureCount = unresolvedYearMonths.filter(
                    (yearMonth) => failedYearMonthReasons.has(yearMonth)
                ).length;
                progress = createProgress({
                    phase: missingYearMonths.includes(normalizedRouteYearMonth)
                        ? "loading-current"
                        : missingYearMonths.length > 0 ? "background" : "complete",
                    failedCount: priorFailureCount,
                    processedCount: unresolvedYearMonths.length - missingYearMonths.length,
                    targetYearMonths: unresolvedYearMonths
                });
                progress.networkRequestCount = monthlyRequestCount;
                notify();

                let consecutiveErrors = 0;
                if (missingYearMonths.includes(normalizedRouteYearMonth)) {
                    progress.currentYearMonth = normalizedRouteYearMonth;
                    notify();
                    const currentResult = await acquireYearMonth(
                        facility.facilityId,
                        normalizedRouteYearMonth,
                        resolvedBatchDateKey,
                        controller.signal
                    );
                    progress.processedCount += 1;
                    progress.currentYearMonth = null;
                    if (currentResult !== null) {
                        progress.failedCount += 1;
                        consecutiveErrors = 1;
                        if (shouldStopImmediately(currentResult)) {
                            progress.phase = "stopped";
                            progress.stopReason = currentResult;
                            notify();
                            return { status: "ready", snapshot: requireSnapshot() };
                        }
                    }
                    notify();
                }

                const backgroundYearMonths = missingYearMonths.filter(
                    (yearMonth) => yearMonth !== normalizedRouteYearMonth
                );
                if (backgroundYearMonths.length === 0) {
                    progress.phase = "complete";
                    progress.currentYearMonth = null;
                    notify();
                } else {
                    progress.phase = "background";
                    notify();
                    const facilityId = facility.facilityId;
                    schedule(() => {
                        if (!isCurrent(generation, controller.signal)) {
                            return;
                        }
                        void runBackgroundQueue({
                            batchDateKey: resolvedBatchDateKey,
                            controller,
                            facilityId,
                            generation,
                            initialConsecutiveErrors: consecutiveErrors,
                            yearMonths: backgroundYearMonths
                        });
                    });
                }
                return { status: "ready", snapshot: requireSnapshot() };
            } catch (error: unknown) {
                if (!isCurrent(generation, controller.signal)) {
                    return abortLoad();
                }
                progress.phase = "stopped";
                progress.stopReason = toStopReason(error);
                notify();
                return { status: "error", reason: "request-failed" };
            }
        },
        reset,
        snapshot: currentSnapshot,
        stop() {
            stopped = true;
            reset();
            listeners.clear();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        }
    };

    async function loadStoredRecords(
        facilityId: string,
        batchDateKey: string,
        targetYearMonths: readonly string[]
    ): Promise<void> {
        const recordKeys = targetYearMonths.map((yearMonth) => (
            buildNextMonthlyProgressRecordKey({ facilityId, yearMonth, batchDateKey })
        ));
        const [nextRecords, classicResult] = await Promise.all([
            store.readByRecordKeys(recordKeys).catch(() => []),
            legacySeedReader.readExact({
                facilityId,
                yearMonths: targetYearMonths,
                batchDateKey
            }).catch(() => ({ status: "error" as const, reason: "read-failed" as const }))
        ]);
        for (const record of nextRecords) {
            recordsByYearMonth.set(record.yearMonth, record);
        }
        if (classicResult.status === "ready") {
            for (const record of classicResult.records) {
                if (!recordsByYearMonth.has(record.yearMonth)) {
                    recordsByYearMonth.set(record.yearMonth, record);
                }
            }
        }
    }

    async function runBackgroundQueue(options: {
        batchDateKey: string;
        controller: AbortController;
        facilityId: string;
        generation: number;
        initialConsecutiveErrors: number;
        yearMonths: readonly string[];
    }): Promise<void> {
        let consecutiveErrors = options.initialConsecutiveErrors;
        for (const yearMonth of options.yearMonths) {
            if (!isCurrent(options.generation, options.controller.signal)) {
                return;
            }
            progress.currentYearMonth = yearMonth;
            notify();
            const failureReason = await acquireYearMonth(
                options.facilityId,
                yearMonth,
                options.batchDateKey,
                options.controller.signal
            );
            if (!isCurrent(options.generation, options.controller.signal)) {
                return;
            }
            progress.processedCount += 1;
            if (failureReason === null) {
                consecutiveErrors = 0;
            } else {
                consecutiveErrors += 1;
                progress.failedCount += 1;
                if (shouldStopImmediately(failureReason) || consecutiveErrors >= 3) {
                    progress.phase = "stopped";
                    progress.stopReason = failureReason;
                    progress.currentYearMonth = null;
                    notify();
                    return;
                }
            }
            notify();
        }
        progress.phase = "complete";
        progress.currentYearMonth = null;
        notify();
    }

    async function acquireYearMonth(
        facilityId: string,
        yearMonth: string,
        batchDateKey: string,
        signal: AbortSignal
    ): Promise<string | null> {
        if (attemptedYearMonths.has(yearMonth)) {
            return recordsByYearMonth.has(yearMonth)
                ? null
                : failedYearMonthReasons.get(yearMonth) ?? "already-attempted";
        }
        const readResult = await readMonthlyProgressPayload(yearMonth, signal);
        if (readResult.status === "error") {
            return readResult.reason;
        }
        const persistResult = await persistMonthlyProgressPayload({
            batchDateKey,
            facilityId,
            payload: readResult.payload,
            signal,
            yearMonth
        });
        if (persistResult === "aborted") {
            releaseAbortedAttempt(yearMonth, readResult.attemptId);
        }
        return persistResult;
    }

    async function acquireBootstrapYearMonth(
        yearMonth: string,
        signal: AbortSignal
    ): Promise<MonthlyProgressBootstrapResult> {
        if (attemptedYearMonths.has(yearMonth)) {
            return {
                status: "error",
                reason: failedYearMonthReasons.get(yearMonth) ?? "already-attempted"
            };
        }
        const readResult = await readMonthlyProgressPayload(yearMonth, signal);
        if (readResult.status === "error") {
            return readResult;
        }
        const batchDateKey = resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt(
            readResult.payload.updatedAt
        );
        if (batchDateKey === null) {
            return {
                status: "error",
                reason: rememberFailure(yearMonth, "batch-date-unavailable")
            };
        }
        return {
            status: "ready",
            attemptId: readResult.attemptId,
            batchDateKey,
            payload: readResult.payload
        };
    }

    async function readMonthlyProgressPayload(
        yearMonth: string,
        signal: AbortSignal
    ): Promise<MonthlyProgressPayloadReadResult> {
        const elapsed = now() - lastMonthlyRequestStartedAt;
        if (lastMonthlyRequestStartedAt > 0 && elapsed < MONTHLY_PROGRESS_MINIMUM_START_INTERVAL_MS) {
            try {
                await wait(MONTHLY_PROGRESS_MINIMUM_START_INTERVAL_MS - elapsed, signal);
            } catch {
                return { status: "error", reason: "aborted" };
            }
        }
        if (signal.aborted) {
            return { status: "error", reason: "aborted" };
        }
        // The budget counts requests actually started in this context, so a month
        // released after an abort can be retried without exceeding the cap.
        if (monthlyRequestCount >= MONTHLY_PROGRESS_SESSION_REQUEST_LIMIT) {
            return { status: "error", reason: "request-budget-exceeded" };
        }
        const attemptId = ++attemptSequence;
        attemptedYearMonths.set(yearMonth, attemptId);
        lastMonthlyRequestStartedAt = now();
        monthlyRequestCount += 1;
        progress.networkRequestCount = monthlyRequestCount;
        try {
            const payload = await transport.read({
                kind: "monthly-booking-curve",
                yearMonth
            }, signal);
            if (signal.aborted) {
                releaseAbortedAttempt(yearMonth, attemptId);
                return { status: "error", reason: "aborted" };
            }
            const compactPayload = compactNextMonthlyProgressResponse(payload, yearMonth);
            if (compactPayload === null) {
                return {
                    status: "error",
                    reason: rememberFailure(yearMonth, "response-invalid")
                };
            }
            return { status: "ready", attemptId, payload: compactPayload };
        } catch (error: unknown) {
            const reason = signal.aborted ? "aborted" : toStopReason(error);
            if (reason === "aborted") {
                releaseAbortedAttempt(yearMonth, attemptId);
                return { status: "error", reason };
            }
            return { status: "error", reason: rememberFailure(yearMonth, reason) };
        }
    }

    function releaseAbortedAttempt(yearMonth: string, attemptId: number): void {
        // Release only the claim made by this attempt: after reset() or a newer
        // load the month may already be claimed by another in-flight request.
        if (
            attemptedYearMonths.get(yearMonth) === attemptId
            && !recordsByYearMonth.has(yearMonth)
            && !failedYearMonthReasons.has(yearMonth)
        ) {
            attemptedYearMonths.delete(yearMonth);
        }
    }

    async function persistMonthlyProgressPayload(options: {
        batchDateKey: string;
        facilityId: string;
        payload: NextMonthlyProgressSnapshotPayload;
        signal: AbortSignal;
        yearMonth: string;
    }): Promise<string | null> {
        const record = createNextMonthlyProgressSnapshotRecord({
            facilityId: options.facilityId,
            yearMonth: options.yearMonth,
            batchDateKey: options.batchDateKey,
            fetchedAt: new Date(now()).toISOString(),
            payload: options.payload
        });
        let resolvedRecord = record;
        try {
            const addedCount = await store.add([record]);
            if (addedCount === 0) {
                const storedRecords = await store.readByRecordKeys([record.recordKey]);
                const storedRecord = storedRecords[0];
                if (storedRecord === undefined) {
                    return rememberFailure(options.yearMonth, "store-write-conflict");
                }
                resolvedRecord = storedRecord;
            }
        } catch {
            return rememberFailure(options.yearMonth, "store-write-failed");
        }
        if (options.signal.aborted) {
            return "aborted";
        }
        recordsByYearMonth.set(options.yearMonth, resolvedRecord);
        failedYearMonthReasons.delete(options.yearMonth);
        updateSourceCounts();
        return null;
    }

    function rememberFailure(yearMonth: string, reason: string): string {
        failedYearMonthReasons.set(yearMonth, reason);
        return reason;
    }

    function isCurrent(generation: number, signal: AbortSignal): boolean {
        return !stopped && !signal.aborted && generation === loadGeneration;
    }

    function currentSnapshot(): NextMonthlyProgressDataSnapshot | null {
        if (
            facility === null
            || activeRouteYearMonth === null
            || activeBatchDateKey === null
        ) {
            return null;
        }
        return {
            facilityId: facility.facilityId,
            facilityLabel: facility.facilityLabel,
            routeYearMonth: activeRouteYearMonth,
            batchDateKey: activeBatchDateKey,
            compareYearsAgo: activeCompareYearsAgo,
            records: Array.from(recordsByYearMonth.values()),
            progress: cloneProgress(progress)
        };
    }

    function requireSnapshot(): NextMonthlyProgressDataSnapshot {
        const snapshot = currentSnapshot();
        if (snapshot === null) {
            throw new Error("Next monthly progress snapshot unavailable");
        }
        return snapshot;
    }

    function notify(): void {
        updateSourceCounts();
        for (const listener of listeners) {
            listener();
        }
    }

    function updateSourceCounts(): void {
        progress.nextRecordCount = Array.from(recordsByYearMonth.values()).filter(
            (record) => record.source === "next-bounded-monthly-progress"
        ).length;
        progress.classicSeedCount = Array.from(recordsByYearMonth.values()).filter(
            (record) => record.source === "classic-readonly-seed"
        ).length;
    }
}

function createIdleProgress(): NextMonthlyProgressAcquisitionProgress {
    return {
        phase: "idle",
        targetYearMonths: [],
        processedCount: 0,
        failedCount: 0,
        currentYearMonth: null,
        networkRequestCount: 0,
        nextRecordCount: 0,
        classicSeedCount: 0,
        stopReason: null
    };
}

function createProgress(options: {
    failedCount?: number;
    phase: NextMonthlyProgressAcquisitionProgress["phase"];
    processedCount?: number;
    targetYearMonths: string[];
}): NextMonthlyProgressAcquisitionProgress {
    return {
        ...createIdleProgress(),
        failedCount: options.failedCount ?? 0,
        phase: options.phase,
        processedCount: options.processedCount ?? 0,
        targetYearMonths: options.targetYearMonths.slice()
    };
}

function isValidBatchDateKey(value: string): boolean {
    if (!/^\d{8}$/u.test(value)) {
        return false;
    }
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year
        && parsed.getUTCMonth() === month - 1
        && parsed.getUTCDate() === day;
}

function shouldStopImmediately(reason: string): boolean {
    return reason === "aborted"
        || reason === "http-401"
        || reason === "http-403"
        || reason === "http-429"
        || reason === "request-budget-exceeded"
        || reason === "store-write-conflict"
        || reason === "store-write-failed";
}

function cloneProgress(
    progress: NextMonthlyProgressAcquisitionProgress
): NextMonthlyProgressAcquisitionProgress {
    return {
        ...progress,
        targetYearMonths: progress.targetYearMonths.slice()
    };
}

function toStopReason(error: unknown): string {
    if (error instanceof NextReadHttpError) {
        return `http-${error.status}`;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
        return "aborted";
    }
    return "request-failed";
}

function waitForDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new DOMException("aborted", "AbortError"));
            return;
        }
        const timeout = window.setTimeout(resolve, milliseconds);
        signal.addEventListener("abort", () => {
            window.clearTimeout(timeout);
            reject(new DOMException("aborted", "AbortError"));
        }, { once: true });
    });
}
