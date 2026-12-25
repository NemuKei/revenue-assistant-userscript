import { getJstTodayDate } from "../jstToday";
import { hasLiveFacilityContextLabel, readLiveFacilityContextHints } from "../live/liveCalendarDomAdapter";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import { createWaitTimer } from "../ui/waitTimer";
import { createNextMonthlyProgressDataSource, type NextMonthlyProgressDataSource } from "./monthlyProgressDataSource";
import { buildMonthlyProgressMonths, type MonthlyProgressMetric, type MonthlyProgressMonth } from "./monthlyProgressFigures";
import {
    parseNextMonthlyProgressRoute,
    type NextMonthlyProgressCompareYearsAgo,
    type NextMonthlyProgressDataSnapshot
} from "./monthlyProgressModel";
import {
    createMonthlyProgressView,
    ensureNextMonthlyProgressStyles,
    NEXT_MONTHLY_PROGRESS_ROOT_ATTRIBUTE,
    removeNextMonthlyProgressArtifacts
} from "./monthlyProgressView";

const STATE_ATTRIBUTE = "data-ra-next-monthly-progress-state";
const CHART_TABS_SELECTOR = '[data-testid="chart-tabs"]';
const PREFERENCE_PREFIX = "revenue-assistant:next:monthly-progress:v1:";
const FACILITY_CONTEXT_MISMATCH = "facility-context-mismatch";
/** The names in the header can change for other reasons, so the facility is not asked for again and again. */
const FACILITY_RETRY_LIMIT = 3;
const UNREAD_MONTHS = "取得できない月があります。時間をおいて再読み込みしてください。";
const UNKNOWN_FACILITY = "表示中の施設を確認できません。再読み込みしてください。";

export interface NextMonthlyProgressRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

export interface StartNextMonthlyProgressRuntimeOptions {
    dataSource?: NextMonthlyProgressDataSource;
    resolveBatchDateKey?: (documentHost: Document) => string | null;
    resolveYearMonth?: (location: Location) => string | null;
}

type KnownMonths = Pick<NextMonthlyProgressDataSnapshot, "batchDateKey" | "facilityId" | "facilityLabel" | "records">;

/** Shows how the bookings of the displayed month and the four after it stand against the year before. */
export function startNextMonthlyProgressRuntime(
    documentHost: Document = document,
    windowHost: Window = window,
    options: StartNextMonthlyProgressRuntimeOptions = {}
): NextMonthlyProgressRuntimeHandle {
    const dataSource = options.dataSource ?? createNextMonthlyProgressDataSource({ documentHost, windowHost });
    const resolveYearMonth = options.resolveYearMonth
        ?? ((location: Location) => parseNextMonthlyProgressRoute(location.pathname));
    const resolveBatchDateKey = options.resolveBatchDateKey ?? resolveNextMonthlyProgressBatchDateKey;
    const view = createMonthlyProgressView(documentHost, { onMetric: chooseMetric, onYears: chooseYears });
    const storage = windowHost.localStorage;
    let stopped = false;
    let yearMonth: string | null = null;
    /** The JST day on which the months were read. */
    let day = "";
    let metric: MonthlyProgressMetric = "rooms";
    /** Null until the user presses a button on this page. The stored choice of the facility counts until then. */
    let pressedYears: NextMonthlyProgressCompareYearsAgo | null = null;
    /** Months of the same facility that were read before another month was opened. */
    let known: KnownMonths | null = null;
    /** "following": the displayed month was answered, and the others follow one by one. */
    let loadStatus: "asked" | "failed" | "following" | "idle" = "idle";
    let loadGeneration = 0;
    /** The names in the header while the facility of our own request was not among them. */
    let unmatchedNames: string | null = null;
    let facilityRetryCount = 0;
    let months: readonly MonthlyProgressMonth[] = [];
    let monthInputs: readonly unknown[] = [];
    let renderedWidth = 0;
    let renderedMarker = "loading";
    let reconcileTimer: number | null = null;
    let renderTimer: number | null = null;
    const wait = createWaitTimer(windowHost, render);
    const abortController = new AbortController();
    // The callback only asks for the next frame, because redrawing changes what is observed.
    const resizeObserver = new ResizeObserver(() => windowHost.requestAnimationFrame(() => {
        if (view.root.isConnected && view.root.clientWidth !== renderedWidth) {
            render();
        }
    }));
    const observer = new MutationObserver((records) => {
        if (!shouldReconcileForDomMutations(records)) {
            return;
        }
        if (isOutOfStep()) {
            reconcile();
        } else if (yearMonth !== null) {
            scheduleReconcile();
        }
    });
    const unsubscribe = dataSource.subscribe(() => {
        wait.extend();
        scheduleRender();
    });

    const { signal } = abortController;
    documentHost.addEventListener("visibilitychange", scheduleReconcile, { signal });
    windowHost.addEventListener("load", scheduleReconcile, { signal });
    windowHost.addEventListener("pageshow", scheduleReconcile, { signal });
    windowHost.addEventListener("popstate", scheduleReconcile, { signal });
    observer.observe(documentHost.body, {
        attributeFilter: ["aria-hidden", "class", "data-testid", "hidden", "inert", "style"],
        attributes: true,
        childList: true,
        subtree: true
    });
    resizeObserver.observe(view.root);
    reconcile();

    return { reconcile, stop };

    function reconcile(): void {
        if (stopped) {
            return;
        }
        if (detectLegacyClassicRuntime(documentHost)) {
            stop("suspended-classic-detected");
            return;
        }
        const nextYearMonth = resolveYearMonth(windowHost.location);
        if (nextYearMonth === null) {
            leave();
            return;
        }
        const isNew = nextYearMonth !== yearMonth || day !== getJstTodayDate() || hasFacilityChanged();
        if (isNew) {
            open(nextYearMonth);
        }
        const isHidden = documentHost.visibilityState === "hidden";
        if (isHidden) {
            // The list stays, so the page is the same when it is shown again.
            pause();
        }
        const area = findMonthlyChartArea(documentHost);
        if (area === null) {
            // The standard page is between two months. What was asked for is of use when the charts come back.
            view.root.remove();
            setMarker("waiting-native-monthly-chart");
            return;
        }
        const isInPlace = isPlacedBefore(area);
        if (!isInPlace) {
            mount(area);
        }
        const isDue = !isHidden && loadStatus === "idle";
        if (isDue) {
            load();
        }
        if (isNew || !isInPlace || isDue) {
            render();
        }
        setMarker(isHidden ? "suspended-hidden" : renderedMarker);
    }

    /** The list comes and goes with the standard charts before the browser draws them. */
    function isOutOfStep(): boolean {
        if (resolveYearMonth(windowHost.location) !== yearMonth) {
            return true;
        }
        if (yearMonth === null) {
            return false;
        }
        const area = findMonthlyChartArea(documentHost);
        return area === null ? view.root.isConnected : !isPlacedBefore(area);
    }

    function isPlacedBefore(area: HTMLElement): boolean {
        return view.root.isConnected && view.root.nextElementSibling === area;
    }

    function mount(area: HTMLElement): void {
        for (const other of documentHost.querySelectorAll(`[${NEXT_MONTHLY_PROGRESS_ROOT_ATTRIBUTE}]`)) {
            if (other !== view.root) {
                other.remove();
            }
        }
        ensureNextMonthlyProgressStyles(documentHost);
        area.before(view.root);
    }

    /** After a change of the month four of the five months are usually known already. */
    function open(nextYearMonth: string): void {
        const today = getJstTodayDate();
        const previous = readKnownMonths();
        const isSameFacility = previous !== null
            && hasLiveFacilityContextLabel(readLiveFacilityContextHints(documentHost), previous.facilityLabel);
        known = isSameFacility && day === today ? previous : null;
        if (previous !== null && !isSameFacility) {
            pressedYears = null;
        }
        cancelLoad();
        dataSource.reset();
        unmatchedNames = null;
        yearMonth = nextYearMonth;
        day = today;
    }

    function readKnownMonths(): KnownMonths | null {
        const snapshot = dataSource.snapshot();
        if (snapshot === null) {
            return known;
        }
        const isRead = new Set(snapshot.records.map((record) => record.yearMonth));
        const others = known?.records.filter((record) => !isRead.has(record.yearMonth)) ?? [];
        return { ...snapshot, records: [...snapshot.records, ...others] };
    }

    /** True when the page shows another facility than the one that was read, or was looked for in vain. */
    function hasFacilityChanged(): boolean {
        const names = readLiveFacilityContextHints(documentHost);
        // Without any name the header is only being redrawn.
        if (names.length === 0) {
            return false;
        }
        if (unmatchedNames !== null) {
            if (names.join("\n") === unmatchedNames || facilityRetryCount >= FACILITY_RETRY_LIMIT) {
                return false;
            }
            facilityRetryCount += 1;
            return true;
        }
        const label = readKnownMonths()?.facilityLabel;
        return label !== undefined && !hasLiveFacilityContextLabel(names, label);
    }

    function load(): void {
        if (yearMonth === null) {
            return;
        }
        const years = readYears();
        const generation = ++loadGeneration;
        loadStatus = "asked";
        wait.start();
        void dataSource.load(yearMonth, resolveBatchDateKey(documentHost), years).then((result) => {
            if (stopped || generation !== loadGeneration) {
                return;
            }
            if (result.status === "error") {
                loadStatus = "failed";
                if (result.reason === FACILITY_CONTEXT_MISMATCH) {
                    // Nothing of the facility read before may stay under the name of another one.
                    known = null;
                    unmatchedNames = readLiveFacilityContextHints(documentHost).join("\n");
                }
                wait.clear();
                render();
                return;
            }
            loadStatus = "following";
            facilityRetryCount = 0;
            const { facilityId } = result.snapshot;
            if (known !== null && known.facilityId !== facilityId) {
                known = null;
            }
            if (pressedYears !== null) {
                writeMonthlyProgressYears(storage, facilityId, pressedYears);
            }
            if (readYears() !== years) {
                // The choice of the facility was not known before.
                load();
            }
            render();
        });
    }

    /** A month that was interrupted is asked for again, the stored ones are not. */
    function pause(): void {
        if (loadStatus === "asked" || (loadStatus === "following" && !hasSourceEnded())) {
            cancelLoad();
        }
    }

    function cancelLoad(): void {
        loadGeneration += 1;
        loadStatus = "idle";
        wait.clear();
        dataSource.cancel();
    }

    function hasSourceEnded(): boolean {
        const snapshot = dataSource.snapshot();
        return snapshot !== null
            && snapshot.compareYearsAgo === readYears()
            && (snapshot.progress.phase === "complete" || snapshot.progress.phase === "stopped");
    }

    function render(): void {
        if (stopped || yearMonth === null || !view.root.isConnected) {
            return;
        }
        const source = readKnownMonths();
        const compareYearsAgo = readYears();
        const inputs = [yearMonth, compareYearsAgo, source?.batchDateKey, ...source?.records ?? []];
        if (inputs.length !== monthInputs.length || inputs.some((input, index) => input !== monthInputs[index])) {
            monthInputs = inputs;
            months = buildMonthlyProgressMonths({
                batchDateKey: source?.batchDateKey ?? null,
                compareYearsAgo,
                records: source?.records ?? [],
                routeYearMonth: yearMonth
            });
        }
        const isComplete = months.every(({ isBeforeRead, isNowRead }) => isBeforeRead && isNowRead);
        const hasEnded = loadStatus === "failed"
            || (loadStatus === "following" && hasSourceEnded())
            || (loadStatus !== "idle" && wait.expired);
        if (isComplete || hasEnded) {
            wait.clear();
        }
        renderedWidth = view.root.clientWidth;
        view.render({
            batchDateKey: source?.batchDateKey ?? null,
            compareYearsAgo,
            isSettled: isComplete || hasEnded,
            metric,
            months,
            notice: isComplete || !hasEnded ? null : unmatchedNames === null ? UNREAD_MONTHS : UNKNOWN_FACILITY,
            width: renderedWidth
        });
        renderedMarker = isComplete ? "ready" : hasEnded ? "incomplete" : "loading";
        setMarker(renderedMarker);
    }

    function chooseMetric(nextMetric: MonthlyProgressMetric): void {
        metric = nextMetric;
        render();
    }

    function chooseYears(years: NextMonthlyProgressCompareYearsAgo): void {
        if (years === readYears()) {
            return;
        }
        pressedYears = years;
        const facilityId = readKnownMonths()?.facilityId;
        if (facilityId !== undefined) {
            writeMonthlyProgressYears(storage, facilityId, years);
        }
        load();
        render();
    }

    function readYears(): NextMonthlyProgressCompareYearsAgo {
        const facilityId = readKnownMonths()?.facilityId;
        return pressedYears
            ?? (facilityId === undefined ? 1 : readMonthlyProgressYears(storage, facilityId));
    }

    function scheduleReconcile(): void {
        if (stopped || reconcileTimer !== null) {
            return;
        }
        reconcileTimer = windowHost.setTimeout(() => {
            reconcileTimer = null;
            reconcile();
        }, 0);
    }

    function scheduleRender(): void {
        if (stopped || renderTimer !== null) {
            return;
        }
        renderTimer = windowHost.setTimeout(() => {
            renderTimer = null;
            render();
        }, 0);
    }

    function leave(): void {
        if (yearMonth !== null) {
            cancelLoad();
            dataSource.reset();
            yearMonth = null;
            known = null;
            pressedYears = null;
            unmatchedNames = null;
            view.root.remove();
        }
        setMarker("suspended-route");
    }

    function stop(finalState = "stopped-local-monthly-progress"): void {
        if (stopped) {
            return;
        }
        cancelLoad();
        stopped = true;
        unsubscribe();
        dataSource.stop();
        abortController.abort();
        observer.disconnect();
        resizeObserver.disconnect();
        for (const timer of [reconcileTimer, renderTimer]) {
            if (timer !== null) {
                windowHost.clearTimeout(timer);
            }
        }
        view.root.remove();
        removeNextMonthlyProgressArtifacts(documentHost);
        setMarker(finalState);
    }

    function setMarker(value: string): void {
        documentHost.documentElement.setAttribute(STATE_ATTRIBUTE, value);
    }
}

/** The standard charts with their tabs. The cards of the displayed month stand above them. */
export function findMonthlyChartArea(documentHost: Document): HTMLElement | null {
    return documentHost.querySelector(CHART_TABS_SELECTOR)?.parentElement ?? null;
}

export function resolveNextMonthlyProgressBatchDateKey(documentHost: Document): string | null {
    const text = documentHost.body?.innerText ?? "";
    const match = /最終データ更新[:：]\s*(\d{4})年(\d{1,2})月(\d{1,2})日/u.exec(text);
    if (match === null) {
        return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year
        && parsed.getUTCMonth() === month - 1
        && parsed.getUTCDate() === day
        ? `${String(year).padStart(4, "0")}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`
        : null;
}

export function readMonthlyProgressYears(
    storage: Pick<Storage, "getItem">,
    facilityId: string
): NextMonthlyProgressCompareYearsAgo {
    try {
        const stored = storage.getItem(buildYearsKey(facilityId));
        return stored === "2" ? 2 : stored === "3" ? 3 : 1;
    } catch {
        return 1;
    }
}

export function writeMonthlyProgressYears(
    storage: Pick<Storage, "setItem">,
    facilityId: string,
    years: NextMonthlyProgressCompareYearsAgo
): void {
    try {
        storage.setItem(buildYearsKey(facilityId), String(years));
    } catch {
        // The choice still counts on this page.
    }
}

function buildYearsKey(facilityId: string): string {
    return `${PREFERENCE_PREFIX}${encodeURIComponent(facilityId)}:compare-years-ago`;
}
