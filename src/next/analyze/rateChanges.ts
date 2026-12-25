import { toCompactDateKey } from "../../curveCore";

const MINUTE_MS = 60_000;
/** The prices on the booking sites have followed a change of the rate after this time. */
const CHANGE_SETTLES_MS = 60 * MINUTE_MS;
/** The requests with which the standard page sends a rank to a site controller. Reading a rank has other addresses. */
const RATE_REQUEST_PATH = /^\/api\/v\d+\/(?:lincoln|neppan|tema)\/(?:price_ranks|suggest)$/u;

/** When the rates of a stay date were last changed, as far as this page knows. */
export interface RateChanges {
    announce(stayDate: string, changedAt: number): void;
    read(stayDate: string): number | null;
    subscribe(listener: (stayDate: string) => void): () => void;
}

/** How long the prices of the competitors, and our own among them, are good for in one place of the page. */
export interface PriceFreshness {
    /** So long the booking sites are given to follow a change before the first look. */
    changeDelayMs: number;
    /** Between two looks within the hour after a change. */
    changeRepeatMs: number;
    maximumAgeMs: number;
}

/** Right below the standard table, so both have to show the same prices. */
export const COMPETITOR_TAB_FRESHNESS: PriceFreshness = {
    changeDelayMs: 0,
    changeRepeatMs: MINUTE_MS,
    maximumAgeMs: 5 * MINUTE_MS
};
/** One fetch a day is enough as long as the rates stay the same. */
export const ROOM_CARD_FRESHNESS: PriceFreshness = {
    changeDelayMs: MINUTE_MS,
    changeRepeatMs: 5 * MINUTE_MS,
    maximumAgeMs: Number.POSITIVE_INFINITY
};

/** Prices that were fetched before this time have to be fetched again when they are shown. */
export function getOldestValidTime(
    now: number,
    changedAt: number | null,
    { changeDelayMs, changeRepeatMs, maximumAgeMs }: PriceFreshness
): number {
    const byAge = now - maximumAgeMs;
    if (changedAt === null || now < changedAt + changeDelayMs) {
        return byAge;
    }
    const byChange = Math.max(changedAt + changeDelayMs, now - changeRepeatMs);
    return Math.max(byAge, Math.min(changedAt + CHANGE_SETTLES_MS, byChange));
}

export function createRateChanges(): RateChanges {
    const latest = new Map<string, number>();
    const listeners = new Set<(stayDate: string) => void>();
    const keyOf = (stayDate: string): string => toCompactDateKey(stayDate) ?? stayDate;
    return {
        announce(stayDate, changedAt) {
            const key = keyOf(stayDate);
            if (!Number.isFinite(changedAt) || changedAt <= (latest.get(key) ?? Number.NEGATIVE_INFINITY)) {
                return;
            }
            latest.set(key, changedAt);
            for (const listener of listeners) {
                listener(key);
            }
        },
        read: (stayDate) => latest.get(keyOf(stayDate)) ?? null,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        }
    };
}

/**
 * Notices a change that is made on this page. Only the address and the end of a request are looked at, in the list the
 * browser keeps anyway. Changes made elsewhere come with the rank history.
 */
export function watchRateRequests(
    windowHost: Window & { PerformanceObserver?: typeof PerformanceObserver },
    resolveStayDate: () => string | null,
    rateChanges: RateChanges
): void {
    const { PerformanceObserver: Observer } = windowHost;
    if (Observer === undefined) {
        return;
    }
    new Observer((list) => {
        const hasChanged = list.getEntries().some((entry) => {
            const url = new URL(entry.name, windowHost.location.href);
            return url.origin === windowHost.location.origin
                && RATE_REQUEST_PATH.test(url.pathname)
                && (entry as PerformanceResourceTiming).responseStatus < 400;
        });
        const stayDate = hasChanged ? resolveStayDate() : null;
        if (stayDate !== null) {
            rateChanges.announce(stayDate, Date.now());
        }
    }).observe({ type: "resource" });
}
