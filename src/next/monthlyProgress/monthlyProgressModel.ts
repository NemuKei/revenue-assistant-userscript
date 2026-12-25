const VISIBLE_MONTH_COUNT = 5;

export type NextMonthlyProgressCompareYearsAgo = 1 | 2 | 3;

export interface NextMonthlyProgressSnapshotPoint {
    date: string;
    thisYearSum: number | null;
    lastYearSum: number | null;
}

export interface NextMonthlyProgressSnapshotPayload {
    yearMonth: string;
    updatedAt: string | null;
    salesBased: NextMonthlyProgressSnapshotPoint[];
    roomBased: NextMonthlyProgressSnapshotPoint[];
}

export interface NextMonthlyProgressSnapshotRecord {
    recordKey: string;
    facilityId: string;
    yearMonth: string;
    batchDateKey: string;
    fetchedAt: string;
    endpoint: "/api/v1/booking_curve/monthly";
    query: string;
    schemaVersion: 1;
    source: "next-bounded-monthly-progress" | "classic-readonly-seed";
    payload: NextMonthlyProgressSnapshotPayload;
}

export type NextMonthlyProgressAcquisitionPhase =
    | "idle"
    | "loading-current"
    | "background"
    | "complete"
    | "stopped";

export interface NextMonthlyProgressAcquisitionProgress {
    phase: NextMonthlyProgressAcquisitionPhase;
    targetYearMonths: string[];
    processedCount: number;
    failedCount: number;
    currentYearMonth: string | null;
    networkRequestCount: number;
    stopReason: string | null;
}

export interface NextMonthlyProgressDataSnapshot {
    facilityId: string;
    facilityLabel: string;
    routeYearMonth: string;
    batchDateKey: string;
    compareYearsAgo: NextMonthlyProgressCompareYearsAgo;
    records: NextMonthlyProgressSnapshotRecord[];
    progress: NextMonthlyProgressAcquisitionProgress;
}

export function normalizeNextMonthlyProgressYearMonth(value: string): string | null {
    const normalized = value.replace("-", "");
    if (!/^\d{6}$/u.test(normalized)) {
        return null;
    }
    const year = Number(normalized.slice(0, 4));
    const month = Number(normalized.slice(4, 6));
    return Number.isInteger(year) && month >= 1 && month <= 12 ? normalized : null;
}

export function parseNextMonthlyProgressRoute(pathname: string): string | null {
    const match = /^\/monthly-progress\/(\d{4})-(\d{2})\/?$/u.exec(pathname.trim());
    return match === null
        ? null
        : normalizeNextMonthlyProgressYearMonth(`${match[1]}${match[2]}`);
}

export function resolveNextMonthlyProgressBatchDateKeyFromUpdatedAt(
    value: unknown
): string | null {
    if (typeof value !== "string") {
        return null;
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/u.exec(value.trim());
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
        ? `${match[1]}${match[2]}${match[3]}`
        : null;
}

export function shiftNextMonthlyProgressYearMonth(
    yearMonth: string,
    offsetMonths: number
): string | null {
    const normalized = normalizeNextMonthlyProgressYearMonth(yearMonth);
    if (normalized === null) {
        return null;
    }
    const year = Number(normalized.slice(0, 4));
    const month = Number(normalized.slice(4, 6));
    const shifted = new Date(Date.UTC(year, month - 1 + offsetMonths, 1));
    return `${shifted.getUTCFullYear()}${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function buildNextMonthlyProgressFocusYearMonths(routeYearMonth: string): string[] {
    return Array.from({ length: VISIBLE_MONTH_COUNT }, (_, index) => (
        shiftNextMonthlyProgressYearMonth(routeYearMonth, index)
    )).filter((value): value is string => value !== null);
}

export function buildNextMonthlyProgressTargetYearMonths(
    routeYearMonth: string,
    compareYearsAgo: NextMonthlyProgressCompareYearsAgo
): string[] {
    const focusYearMonths = buildNextMonthlyProgressFocusYearMonths(routeYearMonth);
    const targets = new Set(focusYearMonths);
    if (compareYearsAgo > 1) {
        for (const focusYearMonth of focusYearMonths) {
            const comparisonSourceMonth = shiftNextMonthlyProgressYearMonth(
                focusYearMonth,
                -12 * (compareYearsAgo - 1)
            );
            if (comparisonSourceMonth !== null) {
                targets.add(comparisonSourceMonth);
            }
        }
    }
    return Array.from(targets);
}

export function compactNextMonthlyProgressResponse(
    value: unknown,
    expectedYearMonth: string
): NextMonthlyProgressSnapshotPayload | null {
    const normalizedExpected = normalizeNextMonthlyProgressYearMonth(expectedYearMonth);
    if (
        !isRecord(value)
        || normalizedExpected === null
        || !Array.isArray(value.sales_based)
        || !Array.isArray(value.room_based)
    ) {
        return null;
    }
    const responseYearMonth = typeof value.year_month === "string"
        ? normalizeNextMonthlyProgressYearMonth(value.year_month)
        : normalizedExpected;
    if (responseYearMonth !== normalizedExpected) {
        return null;
    }
    const updatedAt = value.updated_at === null || value.updated_at === undefined
        ? null
        : typeof value.updated_at === "string"
            ? value.updated_at
            : null;
    if (value.updated_at !== null && value.updated_at !== undefined && updatedAt === null) {
        return null;
    }
    return {
        yearMonth: normalizedExpected,
        updatedAt,
        salesBased: compactSnapshotPoints(value.sales_based),
        roomBased: compactSnapshotPoints(value.room_based)
    };
}

function compactSnapshotPoints(value: unknown): NextMonthlyProgressSnapshotPoint[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.flatMap((item) => {
        if (!isRecord(item) || typeof item.date !== "string") {
            return [];
        }
        const date = normalizeDateKey(item.date);
        if (date === null) {
            return [];
        }
        const thisYearSum = normalizeNullableNumber(item.this_year_sum);
        const lastYearSum = normalizeNullableNumber(item.last_year_sum);
        if (thisYearSum === undefined || lastYearSum === undefined) {
            return [];
        }
        return [{ date, thisYearSum, lastYearSum }];
    });
}

function normalizeNullableNumber(value: unknown): number | null | undefined {
    return value === null || value === undefined
        ? null
        : typeof value === "number" && Number.isFinite(value)
            ? value
            : undefined;
}

function normalizeDateKey(value: string): string | null {
    const compact = value.replaceAll("-", "");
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

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
