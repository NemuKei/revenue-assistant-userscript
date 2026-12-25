import type { BookingCurveApiResponse } from "../../curveCore";
import {
    NextReadHttpError,
    createBrowserNextReadTransport,
    type NextReadTransport
} from "../live/nextReadTransport";
import {
    NEXT_BOOKING_CURVE_BOOTSTRAP_REQUEST_LIMIT,
    NEXT_BOOKING_CURVE_CONCURRENCY,
    NEXT_BOOKING_CURVE_DAILY_REQUEST_LIMIT,
    NEXT_BOOKING_CURVE_INTERACTIVE_CONCURRENCY,
    NEXT_BOOKING_CURVE_INTERACTIVE_REQUEST_INTERVAL_MS,
    NEXT_BOOKING_CURVE_REQUEST_INTERVAL_MS,
    buildNextBookingCurveBackgroundTasks,
    buildNextBookingCurveCurrentTasks,
    buildNextBookingCurveReferenceTasks,
    buildNextBookingCurveVisibleHotelCurrentTasks,
    compactNextBookingCurveResponse,
    createNextBookingCurveSourceRecord,
    selectNextBookingCurveDueTasks,
    selectNextBookingCurveGapRepairTasks,
    type NextBookingCurveAcquisitionContext,
    type NextBookingCurveAcquisitionTask
} from "./bookingCurveAcquisitionModel";
import {
    NEXT_BOOKING_CURVE_SOURCE_BATCH_LIMIT,
    createBrowserNextBookingCurveSourceStore,
    isNextBookingCurveSourceRecord,
    toNextBookingCurveSourceHeader,
    type NextBookingCurveSourceHeader,
    type NextBookingCurveSourceRecord,
    type NextBookingCurveSourceStore
} from "./bookingCurveSourceStore";
import {
    createNextBookingCurveLegacySeedReader,
    type NextBookingCurveLegacySeedReader
} from "./bookingCurveLegacySeedReader";
import type {
    NextPerformancePhaseName,
    NextPerformanceRecorder,
    NextPerformanceStopClassification
} from "../performance/nextPerformanceRecorder";

const NEXT_BOOKING_CURVE_BOOTSTRAP_COVERAGE_THRESHOLD = 0.8;
const NEXT_BOOKING_CURVE_CONSECUTIVE_ERROR_LIMIT = 3;
const NEXT_BOOKING_CURVE_GAP_SCAN_BATCH_SIZE = 32;

export type NextBookingCurveAcquisitionMode = "bootstrap" | "daily-delta";

export type NextBookingCurveCurrentPriority = "critical-current" | "visible-current";
export type NextBookingCurveReferencePriority = "selected-reference" | "visible-reference";
type NextBookingCurveTaskPriority =
    | NextBookingCurveCurrentPriority
    | NextBookingCurveReferencePriority
    | "background";
type NextBookingCurveTaskActivity = "background" | "interactive";
const NEXT_BOOKING_CURVE_PRIORITY_ORDER: Readonly<Record<NextBookingCurveTaskPriority, number>> = {
    "critical-current": 0,
    "visible-current": 1,
    "selected-reference": 2,
    "visible-reference": 3,
    background: 4
};

export type NextBookingCurveAcquisitionStopReason =
    | "aborted"
    | "budget-reached"
    | "consecutive-errors"
    | "document-hidden"
    | "facility-context-changed"
    | "http-401"
    | "http-403"
    | "http-429"
    | "inactive-route"
    | "stopped";

/** HTTP stops that block every later acquisition request until the page is reloaded. */
export type NextBookingCurveAcquisitionBlockingStopReason = "http-401" | "http-403" | "http-429";

export function isNextBookingCurveAcquisitionBlockingStopReason(
    reason: NextBookingCurveAcquisitionStopReason | null
): reason is NextBookingCurveAcquisitionBlockingStopReason {
    return reason === "http-401" || reason === "http-403" || reason === "http-429";
}

export interface NextBookingCurveAcquisitionState {
    errorCount: number;
    mode: NextBookingCurveAcquisitionMode | null;
    processedCount: number;
    requestCount: number;
    skippedCount: number;
    status: "idle" | "planning" | "running" | "complete" | "stopped";
    stopReason: NextBookingCurveAcquisitionStopReason | null;
    storedCount: number;
    totalCount: number;
}

export interface NextBookingCurveAcquisitionCoordinator {
    ensureCurrent(options: {
        context: NextBookingCurveAcquisitionContext;
        priority?: NextBookingCurveCurrentPriority;
        repairInternalGaps?: boolean;
        scopeKeys?: readonly string[];
        signal: AbortSignal;
        stayDate: string;
        waitForCompletion?: boolean;
    }): Promise<NextBookingCurveAcquisitionDiagnostics>;
    ensureVisibleHotelCurrent(options: {
        context: NextBookingCurveAcquisitionContext;
        signal: AbortSignal;
    }): Promise<NextBookingCurveAcquisitionDiagnostics>;
    /** Returns the 401 / 403 / 429 stop that blocks every request until reload, if any. */
    getBlockingStopReason(): NextBookingCurveAcquisitionBlockingStopReason | null;
    /**
     * Moves due current sources of the active visible context to the front of the queue.
     * Returns null when no context is active, such as before startup or after a stop guard.
     */
    prioritizeVisibleCurrent(options: {
        scopeKey: string;
        stayDates: readonly string[];
    }): Promise<NextBookingCurvePrioritizedSources | null>;
    readLatest(sourceKeys: readonly string[]): Promise<NextBookingCurveSourceRecord[]>;
    startBackground(context: NextBookingCurveAcquisitionContext): Promise<void>;
    startReference(options: {
        context: NextBookingCurveAcquisitionContext;
        priority?: NextBookingCurveReferencePriority;
        scopeKey: string;
        /** Planning stops without queueing when the caller no longer needs the reference. */
        signal?: AbortSignal;
        targetStayDate: string;
    }): Promise<NextBookingCurveAcquisitionDiagnostics>;
    subscribeStored(listener: (event: NextBookingCurveStoredSourceEvent) => void): () => void;
    subscribe(listener: (state: NextBookingCurveAcquisitionState) => void): () => void;
    suspend(reason: NextBookingCurveAcquisitionStopReason): void;
    stop(): void;
}

export interface NextBookingCurvePrioritizedSources {
    /** Settles after every prioritized source was stored, failed or aborted. */
    completion: Promise<void>;
    pendingStayDates: readonly string[];
}

export interface NextBookingCurveStoredSourceEvent {
    scopeKey: string;
    stayDate: string;
}

export interface NextBookingCurveAcquisitionDiagnostics {
    candidateTaskCount: number;
    /** Settles after every due source was stored, failed or aborted. */
    completion?: Promise<void>;
    dueTaskCount: number;
    outcome: "aborted" | "ready";
}

interface QueuedTask {
    activity: NextBookingCurveTaskActivity;
    backgroundPerformanceGeneration: number | null;
    completion: Promise<void>;
    interactivePerformanceGeneration: number | null;
    priority: NextBookingCurveTaskPriority;
    performanceGeneration: number | null;
    reject: (reason?: unknown) => void;
    repairInternalGaps: boolean;
    resolve: () => void;
    task: NextBookingCurveAcquisitionTask;
    taskKey: string;
}

/** A response that waits to be stored. */
interface WaitingWrite {
    asOfDate: string;
    facilityId: string;
    performanceGeneration: number | null;
    queued: QueuedTask;
    reject: (reason: unknown) => void;
    /** Receives false for a source that was already there, which is not announced. */
    resolve: (isStored: boolean) => void;
    response: BookingCurveApiResponse;
    signal: AbortSignal;
}

type WritesOfOneTransaction = readonly [WaitingWrite, ...WaitingWrite[]];

export interface CreateNextBookingCurveAcquisitionCoordinatorOptions {
    backgroundRequestLimits?: Partial<Record<NextBookingCurveAcquisitionMode, number>>;
    legacySeedReader?: NextBookingCurveLegacySeedReader;
    now?: () => Date;
    performanceRecorder?: NextPerformanceRecorder;
    store?: NextBookingCurveSourceStore;
    transport?: NextReadTransport;
    windowHost?: Window;
}

export function createNextBookingCurveAcquisitionCoordinator(
    options: CreateNextBookingCurveAcquisitionCoordinatorOptions = {}
): NextBookingCurveAcquisitionCoordinator {
    const windowHost = options.windowHost ?? window;
    const transport = options.transport ?? createBrowserNextReadTransport(windowHost);
    const store = options.store ?? createBrowserNextBookingCurveSourceStore(windowHost);
    const legacySeedReader = options.legacySeedReader
        ?? createNextBookingCurveLegacySeedReader();
    const now = options.now ?? (() => new Date());
    const listeners = new Set<(state: NextBookingCurveAcquisitionState) => void>();
    const storedSourceListeners = new Set<(event: NextBookingCurveStoredSourceEvent) => void>();
    const legacySeedBySourceKey = new Map<string, NextBookingCurveSourceRecord>();
    const attemptedGapRepairTaskKeys = new Set<string>();
    const pendingByTaskKey = new Map<string, QueuedTask>();
    const pendingBackgroundCountByPerformanceGeneration = new Map<number, number>();
    const invalidBackgroundSettlementGenerations = new Set<number>();
    const queue: QueuedTask[] = [];
    const waitingWrites: WaitingWrite[] = [];
    let isWriting = false;
    let state: NextBookingCurveAcquisitionState = createInitialState();
    let activeController = new AbortController();
    let activeRequestCount = 0;
    let currentContext: NextBookingCurveAcquisitionContext | null = null;
    let currentContextKey: string | null = null;
    let currentFacilityId: string | null = null;
    let backgroundRequestCount = 0;
    let drainTimer: number | null = null;
    let lastRequestStartedAt = 0;
    let stopped = false;
    let planningGeneration = 0;
    let backgroundRequestLimit = NEXT_BOOKING_CURVE_DAILY_REQUEST_LIMIT;
    // Consecutive errors are counted per context, so one context's stop never shortens another's.
    let consecutiveErrorCount = 0;
    let consecutiveErrorContextKey: string | null = null;
    let latestPrioritizedSelection = 0;
    // 401 / 403 / 429 stay in force for the page session; only a reload clears them.
    let blockingStopReason: NextBookingCurveAcquisitionBlockingStopReason | null = null;
    // A context stopped by consecutive errors is not retried within the same page session.
    const consecutiveErrorStoppedContextKeys = new Set<string>();

    return {
        async ensureCurrent({
            context,
            priority = "critical-current",
            repairInternalGaps = false,
            scopeKeys,
            signal,
            stayDate,
            waitForCompletion = true
        }) {
            const tasks = buildNextBookingCurveCurrentTasks({
                context,
                ...(scopeKeys === undefined ? {} : { scopeKeys }),
                stayDate
            });
            return planInteractiveTasks({
                context,
                priority,
                repairInternalGaps,
                signal,
                tasks,
                waitForCompletion
            });
        },
        async ensureVisibleHotelCurrent({ context, signal }) {
            return planInteractiveTasks({
                context,
                priority: "visible-current",
                repairInternalGaps: false,
                signal,
                tasks: buildNextBookingCurveVisibleHotelCurrentTasks(context),
                waitForCompletion: false
            });
        },
        getBlockingStopReason() {
            return blockingStopReason;
        },
        async prioritizeVisibleCurrent({ scopeKey, stayDates }) {
            const context = currentContext;
            if (stopped || context === null || isAcquisitionBlocked(context)) {
                return null;
            }
            const selection = ++latestPrioritizedSelection;
            const visibleStayDates = new Set(context.visibleStayDates);
            const tasks = stayDates
                .filter((stayDate) => visibleStayDates.has(stayDate))
                .flatMap((stayDate) => buildNextBookingCurveCurrentTasks({
                    context,
                    scopeKeys: [scopeKey],
                    stayDate
                }));
            const existingSources = await readExistingHeadersForTasks({ context, tasks });
            if (stopped || !matchesContext(context)) {
                return null;
            }
            const dueTasks = selectNextBookingCurveDueTasks({
                asOfDate: context.asOfDate,
                existingSources,
                limit: tasks.length,
                tasks
            });
            // The latest selection goes first, even when an earlier one finishes reading later.
            const isLatestSelection = selection === latestPrioritizedSelection;
            if (isLatestSelection) {
                for (const queued of queue) {
                    if (queued.priority === "critical-current") {
                        queued.priority = "visible-current";
                    }
                }
            }
            const pending = dueTasks.map((task) => enqueueTask(
                task,
                isLatestSelection ? "critical-current" : "visible-current",
                "interactive"
            ));
            if (pending.length > 0) {
                emit();
            }
            return {
                completion: Promise.allSettled(pending).then(() => undefined),
                pendingStayDates: dueTasks.map((task) => task.stayDate)
            };
        },
        async readLatest(sourceKeys) {
            const nextRecords = await safeReadLatest(sourceKeys);
            const nextSourceKeys = new Set(nextRecords.map((record) => record.sourceKey));
            return [
                ...nextRecords,
                ...Array.from(new Set(sourceKeys)).flatMap((sourceKey) => {
                    if (nextSourceKeys.has(sourceKey)) {
                        return [];
                    }
                    const legacySeed = legacySeedBySourceKey.get(sourceKey);
                    return legacySeed === undefined ? [] : [legacySeed];
                })
            ];
        },
        async startBackground(context) {
            if (stopped || isAcquisitionBlocked(context)) {
                return;
            }
            const performanceGeneration = getPerformanceGeneration();
            await ensureContext(context);
            const generation = ++planningGeneration;
            state = {
                ...state,
                status: "planning",
                stopReason: null
            };
            emit();
            const isCurrentPlan = (): boolean => (
                !stopped && generation === planningGeneration && matchesContext(context)
            );
            const tasks = buildNextBookingCurveBackgroundTasks(context);
            const existingSources = await readExistingHeadersForTasks({ context, tasks });
            if (!isCurrentPlan()) {
                return;
            }
            const coverage = tasks.length === 0 ? 1 : existingSources.length / tasks.length;
            const mode: NextBookingCurveAcquisitionMode =
                coverage < NEXT_BOOKING_CURVE_BOOTSTRAP_COVERAGE_THRESHOLD
                    ? "bootstrap"
                    : "daily-delta";
            backgroundRequestLimit = normalizeRequestLimit(
                options.backgroundRequestLimits?.[mode],
                mode === "bootstrap"
                    ? NEXT_BOOKING_CURVE_BOOTSTRAP_REQUEST_LIMIT
                    : NEXT_BOOKING_CURVE_DAILY_REQUEST_LIMIT
            );
            const queuedBackgroundCount = queue.filter(
                (queued) => queued.activity === "background"
            ).length;
            const backgroundLimit = Math.max(
                0,
                backgroundRequestLimit - backgroundRequestCount - queuedBackgroundCount
            );
            const dueTasks = selectNextBookingCurveDueTasks({
                asOfDate: context.asOfDate,
                existingSources,
                limit: backgroundLimit,
                tasks
            });
            // Keep settlement open while stored curves are scanned for repairable gaps.
            registerBackgroundTask(performanceGeneration);
            state = { ...state, mode };
            enqueueBackgroundTasks(dueTasks, performanceGeneration, false);
            const dueTaskSourceKeys = new Set(dueTasks.map((task) => task.sourceKey));
            const currentSourceKeys = new Set(existingSources
                .filter((source) => source.asOfDate === context.asOfDate)
                .map((source) => source.sourceKey));
            const repairTasks = await findBackgroundGapRepairTasks({
                asOfDate: context.asOfDate,
                isCurrentPlan,
                limit: Math.max(0, backgroundLimit - dueTasks.length),
                tasks: tasks.filter((task) => (
                    task.role === "current"
                    && currentSourceKeys.has(task.sourceKey)
                    && !dueTaskSourceKeys.has(task.sourceKey)
                ))
            });
            if (!isCurrentPlan()) {
                invalidateBackgroundSettlement(performanceGeneration);
                settleBackgroundTask(performanceGeneration);
                return;
            }
            enqueueBackgroundTasks(repairTasks, performanceGeneration, true);
            settleBackgroundTask(performanceGeneration);
            if (state.status === "planning") {
                state = {
                    ...state,
                    status: activeRequestCount === 0 && queue.length === 0 ? "complete" : "running",
                    stopReason: null,
                    totalCount: state.processedCount + queue.length + activeRequestCount
                };
                emit();
            }
        },
        async startReference({
            context,
            priority = "selected-reference",
            scopeKey,
            signal,
            targetStayDate
        }) {
            // Read through a function so each check sees the signal after the preceding await.
            const isCallerAborted = (): boolean => signal?.aborted === true;
            if (stopped || isCallerAborted() || isAcquisitionBlocked(context)) {
                return createAcquisitionDiagnostics(0, 0, "aborted");
            }
            await ensureContext(context);
            const tasks = buildNextBookingCurveReferenceTasks({
                context,
                scopeKey,
                targetStayDate
            });
            if (isCallerAborted()) {
                return createAcquisitionDiagnostics(tasks.length, 0, "aborted");
            }
            const existing = await readExistingForTasks({ context, tasks });
            if (stopped || isCallerAborted() || !matchesContext(context)) {
                return createAcquisitionDiagnostics(tasks.length, 0, "aborted");
            }
            const dueTasks = selectNextBookingCurveDueTasks({
                asOfDate: context.asOfDate,
                existingSources: existing.map(toNextBookingCurveSourceHeader),
                limit: tasks.length,
                tasks
            });
            if (dueTasks.length === 0) {
                return createAcquisitionDiagnostics(tasks.length, 0, "ready");
            }
            const completion = Promise.allSettled(
                dueTasks.map((task) => enqueueTask(task, priority, "interactive"))
            ).then(() => undefined);
            state = {
                ...state,
                status: "running",
                stopReason: null,
                totalCount: state.processedCount + queue.length + activeRequestCount
            };
            emit();
            drain();
            return {
                ...createAcquisitionDiagnostics(tasks.length, dueTasks.length, "ready"),
                completion
            };
        },
        subscribe(listener) {
            listeners.add(listener);
            listener(state);
            return () => {
                listeners.delete(listener);
            };
        },
        subscribeStored(listener) {
            storedSourceListeners.add(listener);
            return () => {
                storedSourceListeners.delete(listener);
            };
        },
        suspend(reason) {
            suspendRun(reason);
        },
        stop() {
            stopped = true;
            suspendRun("stopped");
            attemptedGapRepairTaskKeys.clear();
            legacySeedBySourceKey.clear();
            listeners.clear();
            storedSourceListeners.clear();
        }
    };

    async function planInteractiveTasks(options: {
        context: NextBookingCurveAcquisitionContext;
        priority: NextBookingCurveCurrentPriority;
        repairInternalGaps: boolean;
        signal: AbortSignal;
        tasks: readonly NextBookingCurveAcquisitionTask[];
        waitForCompletion: boolean;
    }): Promise<NextBookingCurveAcquisitionDiagnostics> {
        if (stopped || options.signal.aborted || isAcquisitionBlocked(options.context)) {
            return createAcquisitionDiagnostics(0, 0, "aborted");
        }
        await ensureContext(options.context);
        const existing = options.repairInternalGaps
            ? await readExistingForTasks({ context: options.context, tasks: options.tasks })
            : [];
        const existingSources = options.repairInternalGaps
            ? existing.map(toNextBookingCurveSourceHeader)
            : await readExistingHeadersForTasks({ context: options.context, tasks: options.tasks });
        if (stopped || options.signal.aborted || !matchesContext(options.context)) {
            return createAcquisitionDiagnostics(options.tasks.length, 0, "aborted");
        }
        const dueTasks = selectNextBookingCurveDueTasks({
            asOfDate: options.context.asOfDate,
            existingSources,
            limit: options.tasks.length,
            tasks: options.tasks
        });
        const dueTaskSourceKeys = new Set(dueTasks.map((task) => task.sourceKey));
        const repairTasks = options.repairInternalGaps
            ? selectGapRepairTasks({
                asOfDate: options.context.asOfDate,
                existingRecords: existing,
                limit: Math.max(0, options.tasks.length - dueTasks.length),
                tasks: options.tasks.filter((task) => !dueTaskSourceKeys.has(task.sourceKey))
            })
            : [];
        const pending = [
            ...dueTasks.map((task) => enqueueTask(
                task,
                options.priority,
                "interactive",
                undefined,
                false
            )),
            ...repairTasks.map((task) => enqueueTask(
                task,
                options.priority,
                "interactive",
                undefined,
                true
            ))
        ];
        const completion = Promise.all(pending.map((promise) => (
            raceWithAbort(promise, options.signal).catch(() => undefined)
        ))).then(() => undefined);
        if (options.waitForCompletion) {
            await completion;
        }
        return {
            ...createAcquisitionDiagnostics(
                options.tasks.length,
                pending.length,
                options.signal.aborted ? "aborted" : "ready"
            ),
            ...(pending.length === 0 || options.waitForCompletion ? {} : { completion })
        };
    }

    /**
     * Returns true when the context must not start any request: after 401 / 403 / 429 for the
     * rest of the page session, or after consecutive errors for the same context. The stop is
     * republished so the UI keeps showing its reason instead of a later suspend reason.
     */
    function isAcquisitionBlocked(context: NextBookingCurveAcquisitionContext): boolean {
        const reason: NextBookingCurveAcquisitionStopReason | null = blockingStopReason
            ?? (consecutiveErrorStoppedContextKeys.has(buildContextKey(context))
                ? "consecutive-errors"
                : null);
        if (reason === null) {
            return false;
        }
        if (state.status !== "stopped" || state.stopReason !== reason) {
            state = { ...state, status: "stopped", stopReason: reason };
            emit();
        }
        return true;
    }

    async function ensureContext(context: NextBookingCurveAcquisitionContext): Promise<void> {
        const contextKey = buildContextKey(context);
        if (currentContextKey === contextKey || blockingStopReason !== null) {
            return;
        }
        const facilityChanged = currentFacilityId !== null
            && currentFacilityId !== context.facilityId;
        planningGeneration += 1;
        abortPending("facility-context-changed");
        activeController = new AbortController();
        currentContext = context;
        currentContextKey = contextKey;
        currentFacilityId = context.facilityId;
        if (consecutiveErrorContextKey !== contextKey) {
            consecutiveErrorCount = 0;
            consecutiveErrorContextKey = contextKey;
        }
        legacySeedBySourceKey.clear();
        if (facilityChanged) {
            state = createInitialState();
            backgroundRequestCount = 0;
        } else {
            state = {
                ...createInitialState(),
                requestCount: state.requestCount
            };
        }
        emit();
    }

    function enqueueBackgroundTasks(
        tasks: readonly NextBookingCurveAcquisitionTask[],
        performanceGeneration: number | null,
        repairInternalGaps: boolean
    ): void {
        if (tasks.length === 0) {
            return;
        }
        state = {
            ...state,
            status: "running",
            stopReason: null,
            totalCount: state.processedCount + queue.length + activeRequestCount + tasks.length
        };
        for (const task of tasks) {
            void enqueueTask(
                task,
                task.role === "current" ? "visible-current" : "background",
                "background",
                performanceGeneration,
                repairInternalGaps
            ).catch(() => undefined);
        }
        emit();
        drain();
    }

    function matchesContext(context: NextBookingCurveAcquisitionContext): boolean {
        return currentContextKey === buildContextKey(context);
    }

    function enqueueTask(
        task: NextBookingCurveAcquisitionTask,
        priority: QueuedTask["priority"],
        activity: NextBookingCurveTaskActivity,
        performanceGenerationOverride?: number | null,
        repairInternalGaps = false
    ): Promise<void> {
        const taskKey = `${task.sourceKey}|asOf:${currentContextKey?.split("|")[1] ?? ""}`;
        const pending = pendingByTaskKey.get(taskKey);
        if (pending !== undefined) {
            if (queue.includes(pending)) {
                const priorityRaised = isHigherPriority(priority, pending.priority);
                if (priorityRaised) {
                    pending.priority = priority;
                }
                if (
                    activity === "interactive"
                    && (pending.activity === "background" || priorityRaised)
                ) {
                    pending.activity = "interactive";
                    pending.interactivePerformanceGeneration = getPerformanceGeneration();
                    recordInteractiveQueued(pending.interactivePerformanceGeneration, 1);
                }
            }
            return pending.completion;
        }
        let resolveTask = (): void => undefined;
        let rejectTask: (reason?: unknown) => void = () => undefined;
        const completion = new Promise<void>((resolve, reject) => {
            resolveTask = resolve;
            rejectTask = reject;
        });
        const performanceGeneration = performanceGenerationOverride === undefined
            ? getPerformanceGeneration()
            : performanceGenerationOverride;
        const queued: QueuedTask = {
            activity,
            backgroundPerformanceGeneration: activity === "background"
                ? performanceGeneration
                : null,
            completion,
            interactivePerformanceGeneration: activity === "interactive"
                ? performanceGeneration
                : null,
            performanceGeneration,
            priority,
            reject: rejectTask,
            repairInternalGaps,
            resolve: resolveTask,
            task,
            taskKey
        };
        pendingByTaskKey.set(taskKey, queued);
        queue.push(queued);
        registerBackgroundTask(queued.backgroundPerformanceGeneration);
        recordForGeneration(queued.performanceGeneration, { count: 1, event: "planned" });
        if (activity === "interactive") {
            recordInteractiveQueued(queued.performanceGeneration, 1);
        }
        state = {
            ...state,
            status: "running",
            stopReason: null,
            totalCount: Math.max(
                state.totalCount,
                state.processedCount + queue.length + activeRequestCount
            )
        };
        drain();
        return completion;
    }

    function drain(): void {
        const interactivePending = queue.some((queued) => queued.activity === "interactive");
        const concurrencyLimit = interactivePending
            ? NEXT_BOOKING_CURVE_INTERACTIVE_CONCURRENCY
            : NEXT_BOOKING_CURVE_CONCURRENCY;
        const requestIntervalMs = interactivePending
            ? NEXT_BOOKING_CURVE_INTERACTIVE_REQUEST_INTERVAL_MS
            : NEXT_BOOKING_CURVE_REQUEST_INTERVAL_MS;
        if (
            stopped
            || blockingStopReason !== null
            || state.status === "stopped"
            || drainTimer !== null
            || activeRequestCount >= concurrencyLimit
            || queue.length === 0
        ) {
            maybeComplete();
            return;
        }
        const delay = Math.max(
            0,
            requestIntervalMs - (Date.now() - lastRequestStartedAt)
        );
        if (lastRequestStartedAt > 0 && delay > 0) {
            drainTimer = windowHost.setTimeout(() => {
                drainTimer = null;
                drain();
            }, delay);
            return;
        }
        const next = takeNextTask();
        if (next === null) {
            maybeComplete();
            return;
        }
        activeRequestCount += 1;
        if (next.activity === "background") {
            backgroundRequestCount += 1;
        }
        state = {
            ...state,
            requestCount: state.requestCount + 1,
            status: "running"
        };
        recordRequestStarted(next, activeRequestCount);
        measurePhaseForGeneration(
            getTaskActivityPerformanceGeneration(next),
            "acquisitionPublish",
            emit
        );
        void runTask(next).finally(() => {
            activeRequestCount -= 1;
            settleBackgroundTask(next.backgroundPerformanceGeneration);
            pendingByTaskKey.delete(next.taskKey);
            drain();
        });
        drain();
    }

    function takeNextTask(): QueuedTask | null {
        const interactivePending = queue.some((queued) => queued.activity === "interactive");
        let selectedIndex = -1;
        for (let index = 0; index < queue.length; index += 1) {
            const candidate = queue[index];
            if (
                candidate === undefined
                || (interactivePending && candidate.activity !== "interactive")
            ) {
                continue;
            }
            const selected = selectedIndex < 0 ? undefined : queue[selectedIndex];
            if (
                selected === undefined
                || isHigherPriority(candidate.priority, selected.priority)
            ) {
                selectedIndex = index;
            }
        }
        if (selectedIndex < 0) {
            return null;
        }
        const selected = queue.splice(selectedIndex, 1)[0] ?? null;
        return selected;
    }

    async function runTask(queued: QueuedTask): Promise<void> {
        const signal = activeController.signal;
        const performanceGeneration = getTaskActivityPerformanceGeneration(queued);
        try {
            if (queued.repairInternalGaps) {
                attemptedGapRepairTaskKeys.add(queued.taskKey);
            }
            const transportRead = transport.read({
                kind: "booking-curve",
                roomGroupId: queued.task.roomGroupId,
                stayDate: queued.task.stayDate
            }, signal, {
                recordPhase(phase, elapsedMs) {
                    recordPhaseForGeneration(performanceGeneration, phase, elapsedMs);
                }
            });
            // Start the next interval after transport.read() has handed off the
            // request. Recording it earlier can make two actual request starts one
            // millisecond closer than the selected profile at a clock boundary.
            lastRequestStartedAt = Date.now();
            const payload = await transportRead;
            const response = measurePhaseForGeneration(
                performanceGeneration,
                "responseCompact",
                () => compactNextBookingCurveResponse(payload, queued.task.stayDate)
            );
            if (response === null) {
                throw new Error("booking-curve-response-invalid");
            }
            const asOfDate = currentContextKey?.split("|")[1] ?? "";
            const facilityId = currentFacilityId ?? "";
            if (asOfDate === "" || facilityId === "" || signal.aborted) {
                throw new DOMException("aborted", "AbortError");
            }
            const isStored = await storeResponse({
                asOfDate,
                facilityId,
                performanceGeneration,
                queued,
                response,
                signal
            });
            state = {
                ...state,
                errorCount: state.errorCount,
                processedCount: state.processedCount + 1,
                skippedCount: state.skippedCount + (isStored ? 0 : 1),
                storedCount: state.storedCount + (isStored ? 1 : 0)
            };
            if (isStored) {
                measurePhaseForGeneration(
                    performanceGeneration,
                    "storedNotify",
                    () => emitStoredSource(queued.task)
                );
            }
            consecutiveErrorCount = 0;
            queued.resolve();
            measurePhaseForGeneration(performanceGeneration, "acquisitionPublish", emit);
        } catch (error: unknown) {
            if (signal.aborted || isAbortError(error)) {
                invalidateBackgroundSettlement(queued.backgroundPerformanceGeneration);
                recordForGeneration(getTaskActivityPerformanceGeneration(queued), {
                    count: 1,
                    event: "aborted"
                });
                queued.reject(error);
                return;
            }
            invalidateBackgroundSettlement(queued.backgroundPerformanceGeneration);
            state = {
                ...state,
                errorCount: state.errorCount + 1,
                processedCount: state.processedCount + 1
            };
            consecutiveErrorCount += 1;
            recordForGeneration(getTaskActivityPerformanceGeneration(queued), {
                event: "error",
                httpClassification: getPerformanceHttpClassification(error)
            });
            queued.reject(error);
            emit();
            const immediateHttpStopReason = getNextBookingCurveAcquisitionHttpStopReason(error);
            if (immediateHttpStopReason !== null) {
                suspendRun(immediateHttpStopReason, getTaskActivityPerformanceGeneration(queued));
                return;
            }
            if (consecutiveErrorCount >= NEXT_BOOKING_CURVE_CONSECUTIVE_ERROR_LIMIT) {
                if (currentContextKey !== null) {
                    consecutiveErrorStoppedContextKeys.add(currentContextKey);
                }
                suspendRun("consecutive-errors", getTaskActivityPerformanceGeneration(queued));
            }
        }
    }

    function storeResponse(write: Omit<WaitingWrite, "reject" | "resolve">): Promise<boolean> {
        return new Promise((resolve, reject) => {
            waitingWrites.push({ ...write, reject, resolve });
            if (!isWriting) {
                void writeWaiting();
            }
        });
    }

    /**
     * Responses that arrive during a write are stored together by the next one, because every
     * write counts all stored sources of the facility, however few it adds.
     */
    async function writeWaiting(): Promise<void> {
        isWriting = true;
        try {
            for (let writes = takeNextWrites(); writes !== null; writes = takeNextWrites()) {
                await writeTogether(writes);
            }
        } finally {
            isWriting = false;
        }
    }

    function takeNextWrites(): WritesOfOneTransaction | null {
        const first = waitingWrites.shift();
        if (first === undefined) {
            return null;
        }
        // A gap repair replaces a stored source under its own conditions, so it is written alone.
        const others = first.queued.repairInternalGaps ? [] : waitingWrites
            .filter((write) => !write.queued.repairInternalGaps && write.signal === first.signal)
            .slice(0, NEXT_BOOKING_CURVE_SOURCE_BATCH_LIMIT - 1);
        for (const write of others) {
            waitingWrites.splice(waitingWrites.indexOf(write), 1);
        }
        return [first, ...others];
    }

    async function writeTogether(writes: WritesOfOneTransaction): Promise<void> {
        const [{ facilityId, signal }] = writes;
        try {
            const results = await withFacilityLock(facilityId, signal, () => writeRecords(writes));
            for (const [index, write] of writes.entries()) {
                write.resolve(results[index] === true);
            }
        } catch (error: unknown) {
            if (writes.length === 1 || signal.aborted || isAbortError(error)) {
                for (const write of writes) {
                    write.reject(error);
                }
                return;
            }
            // One source that cannot be stored must not take the others with it.
            for (const write of writes) {
                await writeTogether([write]);
            }
        }
    }

    /** Tells for each write whether the store changed. Runs under the lock of the facility. */
    async function writeRecords(writes: WritesOfOneTransaction): Promise<boolean[]> {
        const [{ performanceGeneration, queued: { repairInternalGaps } }] = writes;
        const previousRecords = await measureAsyncPhaseForGeneration(
            performanceGeneration,
            "sourceRead",
            () => readNextOrCachedLegacySeeds(writes.map((write) => write.queued.task.sourceKey))
        );
        const records = writes.map((write) => measurePhaseForGeneration(
            write.performanceGeneration,
            "sourceBuild",
            () => {
                const previousRecord = previousRecords.get(write.queued.task.sourceKey);
                return createNextBookingCurveSourceRecord({
                    asOfDate: write.asOfDate,
                    facilityId: write.facilityId,
                    fetchedAt: now().toISOString(),
                    mergeMode: repairInternalGaps ? "repair-internal-gaps" : "append",
                    ...(previousRecord === undefined ? {} : { previousRecord }),
                    response: write.response,
                    task: write.queued.task
                });
            }
        ));
        const { addedCount, updatedCount = 0 } = await measureAsyncPhaseForGeneration(
            performanceGeneration,
            "sourceWrite",
            () => store.addAndPrune(
                records,
                repairInternalGaps ? { mode: "repair-internal-gaps" } : undefined
            )
        );
        return records.length === 1
            ? [addedCount + updatedCount > 0]
            // Another browser tab may have stored the same source of the same day already.
            : records.map((record) => previousRecords.get(record.sourceKey)?.recordKey !== record.recordKey);
    }

    function emitStoredSource(task: NextBookingCurveAcquisitionTask): void {
        const scopeKey = task.scope === "hotel"
            ? "hotel"
            : task.roomGroupId === null
                ? null
                : `room:${task.roomGroupId}`;
        if (scopeKey === null) {
            return;
        }
        for (const listener of storedSourceListeners) {
            try {
                listener({ scopeKey, stayDate: task.stayDate });
            } catch {
                // A UI refresh observer must never turn a successful read into an acquisition error.
            }
        }
    }

    function suspendRun(
        reason: NextBookingCurveAcquisitionStopReason,
        performanceGeneration = getPerformanceGeneration()
    ): void {
        if (isNextBookingCurveAcquisitionBlockingStopReason(reason)) {
            blockingStopReason ??= reason;
        }
        if (drainTimer !== null) {
            windowHost.clearTimeout(drainTimer);
            drainTimer = null;
        }
        invalidateOutstandingBackgroundSettlements();
        activeController.abort();
        abortPending(reason);
        recordForGeneration(performanceGeneration, {
            classification: mapStopClassification(reason),
            event: "stopped"
        });
        currentContext = null;
        currentContextKey = null;
        state = {
            ...state,
            status: "stopped",
            // Later route / hidden / context suspends must not hide a blocking HTTP stop.
            stopReason: blockingStopReason ?? reason
        };
        emit();
    }

    function abortPending(reason: NextBookingCurveAcquisitionStopReason): void {
        activeController.abort();
        const error = new DOMException(reason, "AbortError");
        for (const queued of queue.splice(0)) {
            invalidateBackgroundSettlement(queued.backgroundPerformanceGeneration);
            recordForGeneration(getTaskActivityPerformanceGeneration(queued), {
                count: 1,
                event: "aborted"
            });
            pendingByTaskKey.delete(queued.taskKey);
            settleBackgroundTask(queued.backgroundPerformanceGeneration);
            queued.reject(error);
        }
    }

    function maybeComplete(): void {
        if (
            !stopped
            && state.status === "running"
            && queue.length === 0
            && activeRequestCount === 0
        ) {
            state = {
                ...state,
                status: "complete",
                stopReason: null,
                totalCount: state.processedCount
            };
            emit();
        }
    }

    function getPerformanceGeneration(): number | null {
        return options.performanceRecorder?.currentGeneration() ?? null;
    }

    function recordInteractiveQueued(
        performanceGeneration: number | null,
        count: number
    ): void {
        recordForGeneration(performanceGeneration, { count, event: "interactive-queued" });
    }

    function recordRequestStarted(queued: QueuedTask, concurrentRequests: number): void {
        recordForGeneration(getTaskActivityPerformanceGeneration(queued), queued.activity === "interactive"
            ? { activeRequestCount: concurrentRequests, event: "interactive-started" }
            : { activeRequestCount: concurrentRequests, event: "started" });
    }

    function getTaskActivityPerformanceGeneration(queued: QueuedTask): number | null {
        return queued.interactivePerformanceGeneration ?? queued.performanceGeneration;
    }

    function recordForGeneration(
        performanceGeneration: number | null,
        event: Parameters<NextPerformanceRecorder["recordScheduler"]>[1]
    ): void {
        if (performanceGeneration === null) {
            return;
        }
        try {
            options.performanceRecorder?.recordScheduler(performanceGeneration, event);
        } catch {
            // Performance instrumentation must never affect acquisition.
        }
    }

    function recordPhaseForGeneration(
        performanceGeneration: number | null,
        name: NextPerformancePhaseName,
        elapsedMs: number
    ): void {
        if (performanceGeneration === null) {
            return;
        }
        try {
            const recorder = options.performanceRecorder;
            if (typeof recorder?.recordPhase === "function") {
                recorder.recordPhase(performanceGeneration, { elapsedMs, name });
            }
        } catch {
            // Performance instrumentation must never affect acquisition.
        }
    }

    function measurePhaseForGeneration<T>(
        performanceGeneration: number | null,
        name: NextPerformancePhaseName,
        run: () => T
    ): T {
        const recorder = options.performanceRecorder;
        if (performanceGeneration === null || typeof recorder?.measurePhase !== "function") {
            return run();
        }
        return recorder.measurePhase(performanceGeneration, name, run);
    }

    function measureAsyncPhaseForGeneration<T>(
        performanceGeneration: number | null,
        name: NextPerformancePhaseName,
        run: () => Promise<T>
    ): Promise<T> {
        const recorder = options.performanceRecorder;
        if (performanceGeneration === null || typeof recorder?.measureAsyncPhase !== "function") {
            return run();
        }
        return recorder.measureAsyncPhase(performanceGeneration, name, run);
    }

    function registerBackgroundTask(performanceGeneration: number | null): void {
        if (performanceGeneration === null) {
            return;
        }
        pendingBackgroundCountByPerformanceGeneration.set(
            performanceGeneration,
            (pendingBackgroundCountByPerformanceGeneration.get(performanceGeneration) ?? 0) + 1
        );
    }

    function settleBackgroundTask(performanceGeneration: number | null): void {
        if (performanceGeneration === null) {
            return;
        }
        const pendingCount = pendingBackgroundCountByPerformanceGeneration.get(performanceGeneration);
        if (pendingCount === undefined) {
            return;
        }
        if (pendingCount > 1) {
            pendingBackgroundCountByPerformanceGeneration.set(performanceGeneration, pendingCount - 1);
            return;
        }
        pendingBackgroundCountByPerformanceGeneration.delete(performanceGeneration);
        if (invalidBackgroundSettlementGenerations.has(performanceGeneration)) {
            return;
        }
        recordForGeneration(performanceGeneration, { event: "background-settled" });
    }

    function invalidateBackgroundSettlement(performanceGeneration: number | null): void {
        if (performanceGeneration !== null) {
            invalidBackgroundSettlementGenerations.add(performanceGeneration);
        }
    }

    function invalidateOutstandingBackgroundSettlements(): void {
        for (const performanceGeneration of pendingBackgroundCountByPerformanceGeneration.keys()) {
            invalidBackgroundSettlementGenerations.add(performanceGeneration);
        }
    }

    async function safeReadLatest(
        sourceKeys: readonly string[]
    ): Promise<NextBookingCurveSourceRecord[]> {
        try {
            return (await store.readLatestBySourceKeys(sourceKeys))
                .filter(isNextBookingCurveSourceRecord);
        } catch {
            return [];
        }
    }

    async function readExistingForTasks(options: {
        context: NextBookingCurveAcquisitionContext;
        tasks: readonly NextBookingCurveAcquisitionTask[];
    }): Promise<NextBookingCurveSourceRecord[]> {
        const nextRecords = await safeReadLatest(
            options.tasks.map((task) => task.sourceKey)
        );
        const nextSourceKeys = new Set(nextRecords.map((record) => record.sourceKey));
        return [...nextRecords, ...await readLegacySeedsForTasks({
            context: options.context,
            tasks: options.tasks.filter((task) => !nextSourceKeys.has(task.sourceKey))
        })];
    }

    async function readExistingHeadersForTasks(options: {
        context: NextBookingCurveAcquisitionContext;
        tasks: readonly NextBookingCurveAcquisitionTask[];
    }): Promise<NextBookingCurveSourceHeader[]> {
        let headers: NextBookingCurveSourceHeader[] = [];
        try {
            headers = await store.readLatestHeaders(
                options.context.facilityId,
                options.tasks.map((task) => task.sourceKey)
            );
        } catch {
            // Planning continues as if nothing were stored, matching a failed record read.
        }
        const storedSourceKeys = new Set(headers.map((header) => header.sourceKey));
        const legacySeeds = await readLegacySeedsForTasks({
            context: options.context,
            tasks: options.tasks.filter((task) => !storedSourceKeys.has(task.sourceKey))
        });
        return [...headers, ...legacySeeds.map(toNextBookingCurveSourceHeader)];
    }

    /** Reads stored curves in small batches so gap inspection never blocks one long task. */
    async function findBackgroundGapRepairTasks(options: {
        asOfDate: string;
        isCurrentPlan: () => boolean;
        limit: number;
        tasks: readonly NextBookingCurveAcquisitionTask[];
    }): Promise<NextBookingCurveAcquisitionTask[]> {
        const repairTasks: NextBookingCurveAcquisitionTask[] = [];
        for (
            let offset = 0;
            offset < options.tasks.length && repairTasks.length < options.limit;
            offset += NEXT_BOOKING_CURVE_GAP_SCAN_BATCH_SIZE
        ) {
            const batch = options.tasks.slice(offset, offset + NEXT_BOOKING_CURVE_GAP_SCAN_BATCH_SIZE);
            const existingRecords = await safeReadLatest(batch.map((task) => task.sourceKey));
            if (!options.isCurrentPlan()) {
                return [];
            }
            repairTasks.push(...selectGapRepairTasks({
                asOfDate: options.asOfDate,
                existingRecords,
                limit: options.limit - repairTasks.length,
                tasks: batch
            }));
        }
        return repairTasks;
    }

    async function readLegacySeedsForTasks(options: {
        context: NextBookingCurveAcquisitionContext;
        tasks: readonly NextBookingCurveAcquisitionTask[];
    }): Promise<NextBookingCurveSourceRecord[]> {
        const cachedLegacyRecords: NextBookingCurveSourceRecord[] = [];
        const missingTasks = options.tasks.filter((task) => {
            const cachedLegacyRecord = legacySeedBySourceKey.get(task.sourceKey);
            if (cachedLegacyRecord !== undefined) {
                cachedLegacyRecords.push(cachedLegacyRecord);
                return false;
            }
            return true;
        });
        if (missingTasks.length === 0) {
            return cachedLegacyRecords;
        }
        try {
            const requestedSourceKeys = new Set(missingTasks.map((task) => task.sourceKey));
            const legacyRecords = (await legacySeedReader.readLatest({
                asOfDate: options.context.asOfDate,
                facilityId: options.context.facilityId,
                tasks: missingTasks
            })).filter((record) => (
                requestedSourceKeys.has(record.sourceKey)
                && record.facilityId === options.context.facilityId
                && record.asOfDate <= options.context.asOfDate
                && isNextBookingCurveSourceRecord(record)
            ));
            for (const record of legacyRecords) {
                legacySeedBySourceKey.set(record.sourceKey, record);
            }
            return [...cachedLegacyRecords, ...legacyRecords];
        } catch {
            return cachedLegacyRecords;
        }
    }

    async function readNextOrCachedLegacySeeds(
        sourceKeys: readonly string[]
    ): Promise<ReadonlyMap<string, NextBookingCurveSourceRecord>> {
        // A failed read must not look like an unsaved source, or the write would drop its history.
        const nextRecords = (await store.readLatestBySourceKeys(sourceKeys))
            .filter(isNextBookingCurveSourceRecord);
        const legacySeeds = sourceKeys.flatMap((sourceKey) => legacySeedBySourceKey.get(sourceKey) ?? []);
        const recordBySourceKey = new Map<string, NextBookingCurveSourceRecord>();
        for (const record of [...nextRecords, ...legacySeeds]) {
            if (!recordBySourceKey.has(record.sourceKey)) {
                recordBySourceKey.set(record.sourceKey, record);
            }
        }
        return recordBySourceKey;
    }

    function selectGapRepairTasks(options: {
        asOfDate: string;
        existingRecords: readonly NextBookingCurveSourceRecord[];
        limit: number;
        tasks: readonly NextBookingCurveAcquisitionTask[];
    }): NextBookingCurveAcquisitionTask[] {
        const eligibleTasks = options.tasks.filter((task) => (
            !attemptedGapRepairTaskKeys.has(buildGapRepairAttemptKey(options.asOfDate, task))
            && !pendingByTaskKey.has(buildGapRepairAttemptKey(options.asOfDate, task))
        ));
        return selectNextBookingCurveGapRepairTasks({
            ...options,
            tasks: eligibleTasks
        });
    }

    function withFacilityLock<T>(
        facilityId: string,
        signal: AbortSignal,
        run: () => Promise<T>
    ): Promise<T> {
        const locks = windowHost.navigator.locks;
        if (locks === undefined) {
            return signal.aborted ? Promise.reject(new DOMException("aborted", "AbortError")) : run();
        }
        return locks.request(
            `revenue-assistant-next-booking-curve:${facilityId}`,
            { mode: "exclusive", signal },
            run
        );
    }

    function emit(): void {
        for (const listener of listeners) {
            listener(state);
        }
    }
}

function createInitialState(): NextBookingCurveAcquisitionState {
    return {
        errorCount: 0,
        mode: null,
        processedCount: 0,
        requestCount: 0,
        skippedCount: 0,
        status: "idle",
        stopReason: null,
        storedCount: 0,
        totalCount: 0
    };
}

function isHigherPriority(
    candidate: NextBookingCurveTaskPriority,
    current: NextBookingCurveTaskPriority
): boolean {
    return NEXT_BOOKING_CURVE_PRIORITY_ORDER[candidate]
        < NEXT_BOOKING_CURVE_PRIORITY_ORDER[current];
}

function createAcquisitionDiagnostics(
    candidateTaskCount: number,
    dueTaskCount: number,
    outcome: NextBookingCurveAcquisitionDiagnostics["outcome"]
): NextBookingCurveAcquisitionDiagnostics {
    return {
        candidateTaskCount: Math.max(0, Math.trunc(candidateTaskCount)),
        dueTaskCount: Math.max(0, Math.trunc(dueTaskCount)),
        outcome
    };
}

function normalizeRequestLimit(value: number | undefined, fallback: number): number {
    return Number.isFinite(value)
        ? Math.max(0, Math.floor(value ?? fallback))
        : fallback;
}

function getPerformanceHttpClassification(
    error: unknown
): "http-401" | "http-403" | "http-429" | "other" {
    const stopReason = getNextBookingCurveAcquisitionHttpStopReason(error);
    return stopReason === "http-401"
        ? "http-401"
        : stopReason === "http-403"
            ? "http-403"
            : stopReason === "http-429"
                ? "http-429"
                : "other";
}

function mapStopClassification(
    reason: NextBookingCurveAcquisitionStopReason
): NextPerformanceStopClassification {
    switch (reason) {
        case "http-401":
            return "auth";
        case "http-403":
            return "permission";
        case "http-429":
            return "rate-limit";
        case "budget-reached":
            return "budget";
        case "consecutive-errors":
            return "consecutive-errors";
        case "document-hidden":
            return "hidden";
        case "facility-context-changed":
            return "context-changed";
        case "inactive-route":
            return "inactive-route";
        case "stopped":
            return "stopped";
        case "aborted":
            return "aborted";
    }
}

function buildContextKey(context: NextBookingCurveAcquisitionContext): string {
    return [
        context.facilityId,
        context.asOfDate,
        context.visibleStayDates.join(","),
        context.roomScopes.map((scope) => scope.key).join(",")
    ].join("|");
}

function buildGapRepairAttemptKey(
    asOfDate: string,
    task: NextBookingCurveAcquisitionTask
): string {
    return `${task.sourceKey}|asOf:${asOfDate}`;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        return Promise.reject(new DOMException("aborted", "AbortError"));
    }
    return new Promise<T>((resolve, reject) => {
        const abort = (): void => {
            reject(new DOMException("aborted", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
        void promise.then(resolve, reject).finally(() => {
            signal.removeEventListener("abort", abort);
        });
    });
}

function isAbortError(error: unknown): boolean {
    return error instanceof DOMException && error.name === "AbortError";
}

/** Maps a Next read HTTP 401 / 403 / 429 failure to its blocking stop reason. */
export function getNextBookingCurveAcquisitionHttpStopReason(
    error: unknown
): NextBookingCurveAcquisitionBlockingStopReason | null {
    if (
        !(error instanceof NextReadHttpError)
        && !(
            error instanceof Error
            && error.name === "NextReadHttpError"
            && "status" in error
            && typeof error.status === "number"
        )
    ) {
        return null;
    }
    return error.status === 401 || error.status === 403 || error.status === 429
        ? `http-${error.status}`
        : null;
}
