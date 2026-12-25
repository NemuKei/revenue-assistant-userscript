/** Made-up bookings of a made-up hotel: a running total for each day of the six months before the end of a stay month. */
const DAY_MS = 86_400_000;
const FIRST_YEAR = 2023;
/** Rooms sold in the end, from January to December. */
const FINAL_ROOMS = [3010, 2890, 3600, 3445, 3520, 3140, 3380, 3560, 3120, 3710, 3480, 3050];
const PRICES = [9400, 9900, 12300, 13100, 12600, 10200, 11800, 14200, 10900, 13400, 12100, 10700];
/** Share of the final rooms that is booked so many days before the end of the month. */
const SHARES = [[190, 0.012], [150, 0.052], [120, 0.104], [90, 0.2], [60, 0.386], [30, 0.683], [10, 0.931], [0, 1]] as const;
/** How the bookings of 2026 stand against the usual ones, by the days before the newest data. */
const TRENDS: Readonly<Record<string, readonly (readonly [daysAgo: number, change: number])[]>> = {
    "202608": [[90, -0.03], [30, 0.01], [0, 0.02]],
    "202609": [[90, 0.05], [30, 0.03], [0, -0.05]],
    "202610": [[90, 0.01], [41, 0.02], [40, 0.12], [0, 0.11]],
    "202611": [[90, 0], [0, 0.04]],
    "202612": [[90, 0], [0, -0.03]]
};

export interface MonthlyFixturePoint {
    date: string;
    last_year_sum: number;
    this_year_sum: number | null;
}

/** The answer of the standard endpoint for one stay month, with the newest data of the given day. */
export function createMonthlyFixtureResponse(yearMonth: string, batchDateKey: string): {
    room_based: MonthlyFixturePoint[];
    sales_based: MonthlyFixturePoint[];
    updated_at: string;
    year_month: string;
} {
    const year = Number(yearMonth.slice(0, 4));
    const month = Number(yearMonth.slice(4));
    const today = Date.UTC(Number(batchDateKey.slice(0, 4)), Number(batchDateKey.slice(4, 6)) - 1, Number(batchDateKey.slice(6)));
    const end = Date.UTC(year, month, 0);
    const days = Array.from({ length: (end - Date.UTC(year, month - 6, 1)) / DAY_MS + 1 }, (_, index) => {
        const daysLeft = (end - Date.UTC(year, month - 6, 1)) / DAY_MS - index;
        const time = end - daysLeft * DAY_MS;
        const isKnown = time <= today;
        const countOn = (left: number): number => {
            const change = readTrend(TRENDS[yearMonth] ?? [], (today - (end - left * DAY_MS)) / DAY_MS);
            return Math.round(countRooms(year, month, left) * (1 + change));
        };
        // The standard data is renewed every morning, so the newest day has only its first bookings.
        const rooms = time < today ? countOn(daysLeft) : countOn(daysLeft + 1) + Math.round((countOn(daysLeft) - countOn(daysLeft + 1)) * 0.05);
        const roomsBefore = countRooms(year - 1, month, daysLeft);
        const date = new Date(time).toISOString().slice(0, 10);
        return {
            rooms: { date, last_year_sum: roomsBefore, this_year_sum: isKnown ? rooms : null },
            sales: {
                date,
                last_year_sum: roomsBefore * readPrice(year - 1, month),
                // Early bookings of this year were cheaper.
                this_year_sum: isKnown ? rooms * (readPrice(year, month) - daysLeft * 2) : null
            }
        };
    });
    return {
        room_based: days.map(({ rooms }) => rooms),
        sales_based: days.map(({ sales }) => sales),
        updated_at: new Date(today).toISOString().slice(0, 10),
        year_month: yearMonth
    };
}

function countRooms(year: number, month: number, daysLeft: number): number {
    const share = interpolate(SHARES, daysLeft);
    return Math.round((FINAL_ROOMS[month - 1] ?? 0) * (1 + (year - FIRST_YEAR) * 0.015) * share);
}

function readPrice(year: number, month: number): number {
    // September sells for less than the year before, the other months for more.
    const growth = month === 9 ? -200 : 300;
    return (PRICES[month - 1] ?? 0) + (year - FIRST_YEAR) * growth;
}

function readTrend(trend: readonly (readonly [number, number])[], daysAgo: number): number {
    return trend.length === 0 ? 0 : interpolate(trend, daysAgo);
}

/** Both columns of the table are read from the highest day down to zero. */
function interpolate(table: readonly (readonly [number, number])[], day: number): number {
    const next = table.findIndex(([from]) => from <= day);
    const after = table[next];
    const before = table[next - 1];
    if (after === undefined || before === undefined) {
        return after?.[1] ?? 0;
    }
    return before[1] + ((before[0] - day) / (before[0] - after[0])) * (after[1] - before[1]);
}
