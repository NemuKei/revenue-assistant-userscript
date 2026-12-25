import {
    buildNextMonthlyProgressFocusYearMonths,
    shiftNextMonthlyProgressYearMonth,
    type NextMonthlyProgressCompareYearsAgo,
    type NextMonthlyProgressSnapshotPoint,
    type NextMonthlyProgressSnapshotRecord
} from "./monthlyProgressModel";

/** How far back the chart goes. */
export const GAP_DAYS = 90;
const WEEK_DAYS = 7;
/** With fewer rooms a single booking moves the average price too much to compare it. */
const MINIMUM_PRICE_ROOMS = 10;
const DAY_MS = 86_400_000;

/** What the chart can show. */
export type MonthlyProgressMetric = "price" | "rooms" | "sales";
/** The rows of the list. The increase of the last seven days is a number only. */
export type MonthlyProgressRow = MonthlyProgressMetric | "week";

export interface MonthlyProgressFigure {
    /** At the same time in the year it is compared with. */
    before: number | null;
    now: number | null;
}

/** The bookings of one stay month as they stood on one day. */
export interface MonthlyProgressDay {
    /** Counted from the day of the newest data. */
    daysAgo: number;
    figures: Readonly<Record<MonthlyProgressMetric, MonthlyProgressFigure>>;
}

export interface MonthlyProgressMonth {
    /** Oldest first, without the days before the first record of the month. */
    days: readonly MonthlyProgressDay[];
    figures: Readonly<Record<MonthlyProgressRow, MonthlyProgressFigure>>;
    /** The bookings of this year and of the year it is compared with were read. */
    isBeforeRead: boolean;
    isNowRead: boolean;
    /** As in 202701. */
    yearMonth: string;
}

/** A running total that is known for some days. */
interface Series {
    first: number;
    last: number;
    /** The newest total up to the day. */
    read(day: number): number | null;
}

const NOTHING: MonthlyProgressFigure = { before: null, now: null };

/** The displayed month and the four after it, each compared with the same time in an earlier year. */
export function buildMonthlyProgressMonths(options: {
    /** Day of the newest data. Null until it is known. */
    batchDateKey: string | null;
    compareYearsAgo: NextMonthlyProgressCompareYearsAgo;
    records: readonly NextMonthlyProgressSnapshotRecord[];
    routeYearMonth: string;
}): MonthlyProgressMonth[] {
    const records = pickRecords(options.records);
    const { batchDateKey } = options;
    return buildNextMonthlyProgressFocusYearMonths(options.routeYearMonth).map((yearMonth) => {
        // The answer for a month also holds the bookings of the year before it.
        const beforeYearMonth = shiftNextMonthlyProgressYearMonth(yearMonth, -12 * (options.compareYearsAgo - 1));
        const now = records.get(yearMonth);
        const before = records.get(beforeYearMonth ?? "");
        const isRead = { isBeforeRead: before !== undefined, isNowRead: now !== undefined };
        if (batchDateKey === null || now === undefined) {
            return { days: [], figures: { price: NOTHING, rooms: NOTHING, sales: NOTHING, week: NOTHING }, ...isRead, yearMonth };
        }

        const rooms = createSeries(now.payload.roomBased, "thisYearSum");
        const sales = createSeries(now.payload.salesBased, "thisYearSum");
        const roomsBefore = createSeries(before?.payload.roomBased ?? [], "lastYearSum");
        const salesBefore = createSeries(before?.payload.salesBased ?? [], "lastYearSum");
        const today = toDay(batchDateKey);
        const end = getLastDay(yearMonth);
        // Both years are read at the same distance from the end of the month.
        const offset = getLastDay(beforeYearMonth ?? yearMonth) - end;
        const readRooms = (day: number): MonthlyProgressFigure => ({
            before: roomsBefore?.read(day + offset) ?? null,
            now: rooms?.read(day) ?? null
        });
        const read = (day: number): MonthlyProgressDay["figures"] => {
            const roomFigure = readRooms(day);
            const saleFigure = { before: salesBefore?.read(day + offset) ?? null, now: sales?.read(day) ?? null };
            return {
                price: {
                    before: divide(saleFigure.before, roomFigure.before),
                    now: divide(saleFigure.now, roomFigure.now)
                },
                rooms: roomFigure,
                sales: saleFigure
            };
        };
        // A month that is over stays as it was on its last day.
        const newest = Math.min(today, end, rooms?.last ?? today);
        const current = read(newest);
        const weekAgo = readRooms(Math.min(newest, today - WEEK_DAYS));
        const days = Array.from({ length: GAP_DAYS + 1 }, (_, index) => GAP_DAYS - index).flatMap((daysAgo) => {
            const day = today - daysAgo;
            return rooms === null || day < rooms.first || day > newest ? [] : [{ daysAgo, figures: read(day) }];
        });
        return {
            days,
            figures: {
                ...current,
                week: {
                    before: subtract(current.rooms.before, weekAgo.before),
                    now: subtract(current.rooms.now, weekAgo.now)
                }
            },
            ...isRead,
            yearMonth
        };
    });
}

/** Null when one of the two is missing, or when a price would rest on a few rooms only. */
export function readMonthlyProgressGap({ figures }: MonthlyProgressDay, metric: MonthlyProgressMetric): number | null {
    const { rooms } = figures;
    if (metric === "price" && Math.min(rooms.before ?? 0, rooms.now ?? 0) < MINIMUM_PRICE_ROOMS) {
        return null;
    }
    return subtract(figures[metric].now, figures[metric].before);
}

/** In percent. Null when the comparison would say nothing. */
export function readMonthlyProgressRatio({ before, now }: MonthlyProgressFigure): number | null {
    return before === null || now === null || before <= 0 || now < 0 ? null : (now / before) * 100;
}

/** As in 12/25, counted back from the day of the newest data. */
export function formatMonthlyProgressDay(batchDateKey: string, daysAgo: number): string {
    const date = new Date((toDay(batchDateKey) - daysAgo) * DAY_MS);
    return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}

/** Records of this script outrank those of the Classic script, and newer ones older ones. */
function pickRecords(
    records: readonly NextMonthlyProgressSnapshotRecord[]
): Map<string, NextMonthlyProgressSnapshotRecord> {
    const rank = ({ fetchedAt, source }: NextMonthlyProgressSnapshotRecord): string => (
        `${source === "classic-readonly-seed" ? 0 : 1}${fetchedAt}`
    );
    const picked = new Map<string, NextMonthlyProgressSnapshotRecord>();
    for (const record of records) {
        const other = picked.get(record.yearMonth);
        if (other === undefined || rank(record) > rank(other)) {
            picked.set(record.yearMonth, record);
        }
    }
    return picked;
}

function createSeries(
    points: readonly NextMonthlyProgressSnapshotPoint[],
    key: "lastYearSum" | "thisYearSum"
): Series | null {
    const known = new Map(points.flatMap((point) => {
        const total = point[key];
        return total === null ? [] : [[toDay(point.date), total] as const];
    }));
    if (known.size === 0) {
        return null;
    }
    const first = Math.min(...known.keys());
    const last = Math.max(...known.keys());
    const totals: number[] = [];
    for (let day = first; day <= last; day += 1) {
        totals.push(known.get(day) ?? totals.at(-1) ?? 0);
    }
    return { first, last, read: (day) => totals[Math.min(day, last) - first] ?? null };
}

/** Whole days, so dates can be added and compared as numbers. */
function toDay(dateKey: string): number {
    return Date.UTC(Number(dateKey.slice(0, 4)), Number(dateKey.slice(4, 6)) - 1, Number(dateKey.slice(6, 8))) / DAY_MS;
}

function getLastDay(yearMonth: string): number {
    return Date.UTC(Number(yearMonth.slice(0, 4)), Number(yearMonth.slice(4, 6)), 0) / DAY_MS;
}

function divide(total: number | null, count: number | null): number | null {
    return total === null || count === null || count <= 0 ? null : total / count;
}

function subtract(value: number | null, other: number | null): number | null {
    return value === null || other === null ? null : value - other;
}
