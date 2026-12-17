import type { BookingCurveRawSourceRecord } from "../../bookingCurveRawSourceContract";
import {
    getDaysBetweenDateKeys,
    shiftDate,
    toCompactDateKey,
    type BookingCurveApiPoint
} from "../../curveCore";
import type { AdjustmentReviewEvent } from "../adjustmentReview/adjustmentReviewModel";

export const BULK_RANK_CALENDAR_AVERAGE_WEEKS = 12;
export const BULK_RANK_CALENDAR_MINIMUM_SAMPLES = 4;
export const BULK_RANK_CALENDAR_OVERVIEW_WINDOWS = [7, 30] as const;
export const BULK_RANK_CALENDAR_ROOM_WINDOWS = [1, 7, 30] as const;
const BULK_RANK_CALENDAR_TONE_THRESHOLD = 1;

export type BulkRankCalendarTone = "neutral" | "stronger" | "weaker";

export interface BulkRankCalendarAverage {
    sampleCount: number;
    value: number;
}

export interface BulkRankCalendarMetric {
    average: BulkRankCalendarAverage | null;
    growth: number | null;
}

export interface BulkRankCalendarCell {
    afterRankName: string | null;
    all: BulkRankCalendarMetric;
    beforeRankName: string | null;
    daysAgo: number;
    reflectedDate: string;
    stayDate: string;
    tone: BulkRankCalendarTone;
    transient: BulkRankCalendarMetric;
}

export interface BulkRankCalendarOverviewRoom {
    daysAgo: number | null;
    rankName: string | null;
    roomGroupId: string;
    roomGroupName: string;
}

export interface BulkRankCalendarWindow {
    all: BulkRankCalendarMetric;
    days: number;
    tone: BulkRankCalendarTone;
    transient: BulkRankCalendarMetric;
}

export interface BulkRankCalendarOverviewCell {
    hasDifferentRank: boolean;
    leadRankName: string | null;
    rooms: readonly BulkRankCalendarOverviewRoom[];
    shortestDaysAgo: number | null;
    stayDate: string;
    windows: readonly BulkRankCalendarWindow[];
}

type CurveSegment = "all" | "transient";
type CurveValues = Readonly<Record<CurveSegment, number | null>>;

/** Stay dates whose stored curves are needed for the cells and their same-weekday averages. */
export function buildBulkRankCalendarSourceStayDates(stayDates: readonly string[]): string[] {
    const result = new Set<string>();
    for (const value of stayDates) {
        for (let week = 0; week <= BULK_RANK_CALENDAR_AVERAGE_WEEKS; week += 1) {
            const shifted = shiftCompactDate(value, -7 * week);
            if (shifted !== null) {
                result.add(shifted);
            }
        }
    }
    return Array.from(result).sort();
}

/** Stay dates without a validated adjustment event are absent from the result. */
export function buildBulkRankCalendarCells(options: {
    asOfDate: string;
    events: readonly AdjustmentReviewEvent[];
    records: readonly BookingCurveRawSourceRecord[];
    roomGroupId: string;
    stayDates: readonly string[];
}): Map<string, BulkRankCalendarCell> {
    const cells = new Map<string, BulkRankCalendarCell>();
    const asOfDate = toCompactDateKey(options.asOfDate);
    if (asOfDate === null) {
        return cells;
    }
    const latestEvents = selectLatestEvents(options.events, options.roomGroupId);
    const curves = buildCurves(options.records, options.roomGroupId);
    for (const value of options.stayDates) {
        const stayDate = toCompactDateKey(value);
        const event = stayDate === null ? undefined : latestEvents.get(stayDate);
        if (stayDate === null || stayDate < asOfDate || event === undefined) {
            continue;
        }
        const daysAgo = getDaysBetweenDateKeys(asOfDate, event.reflectedDate);
        if (daysAgo === null || daysAgo < 0) {
            continue;
        }
        const readMetric = (segment: CurveSegment): BulkRankCalendarMetric => (
            daysAgo === 0
                ? { average: null, growth: null }
                : {
                    average: averageSameWeekdayGrowth(
                        curves, stayDate, event.reflectedDate, asOfDate, segment
                    ),
                    growth: readGrowth(curves, stayDate, event.reflectedDate, asOfDate, segment)
                }
        );
        const transient = readMetric("transient");
        cells.set(stayDate, {
            afterRankName: event.afterRankName,
            all: readMetric("all"),
            beforeRankName: event.beforeRankName,
            daysAgo,
            reflectedDate: event.reflectedDate,
            stayDate,
            tone: resolveTone(transient),
            transient
        });
    }
    return cells;
}

/** Hotel-wide cells for the standard "all room groups" selection. */
export function buildBulkRankCalendarOverviewCells(options: {
    asOfDate: string;
    currentRanks: readonly { rankName: string; roomGroupId: string; stayDate: string }[];
    events: readonly AdjustmentReviewEvent[];
    records: readonly BookingCurveRawSourceRecord[];
    roomGroups: readonly { roomGroupId: string; roomGroupName: string }[];
    stayDates: readonly string[];
}): Map<string, BulkRankCalendarOverviewCell> {
    const cells = new Map<string, BulkRankCalendarOverviewCell>();
    const asOfDate = toCompactDateKey(options.asOfDate);
    if (asOfDate === null) {
        return cells;
    }
    const curves = buildCurves(options.records, null);
    const rankByStayRoom = new Map(options.currentRanks.map((rank) => (
        [`${rank.stayDate}|${rank.roomGroupId}`, rank.rankName]
    )));
    const roomGroups = options.roomGroups.map((room) => ({
        ...room,
        latestEvents: selectLatestEvents(options.events, room.roomGroupId)
    }));
    for (const value of options.stayDates) {
        const stayDate = toCompactDateKey(value);
        if (stayDate === null || stayDate < asOfDate) {
            continue;
        }
        const rooms = roomGroups.map((room): BulkRankCalendarOverviewRoom => {
            const event = room.latestEvents.get(stayDate);
            const daysAgo = event === undefined
                ? null
                : getDaysBetweenDateKeys(asOfDate, event.reflectedDate);
            return {
                daysAgo: daysAgo === null || daysAgo < 0 ? null : daysAgo,
                rankName: rankByStayRoom.get(`${stayDate}|${room.roomGroupId}`) ?? null,
                roomGroupId: room.roomGroupId,
                roomGroupName: room.roomGroupName
            };
        });
        const elapsedDays = rooms.flatMap((room) => room.daysAgo === null ? [] : [room.daysAgo]);
        const leadRankName = rooms[0]?.rankName ?? null;
        cells.set(stayDate, {
            hasDifferentRank: leadRankName !== null && rooms.some((room) => (
                room.rankName !== null && room.rankName !== leadRankName
            )),
            leadRankName,
            rooms,
            shortestDaysAgo: elapsedDays.length === 0 ? null : Math.min(...elapsedDays),
            stayDate,
            windows: buildWindows(curves, stayDate, asOfDate, BULK_RANK_CALENDAR_OVERVIEW_WINDOWS)
        });
    }
    return cells;
}

/** Fixed-period changes for one room group, independent of whether an adjustment exists. */
export function buildBulkRankCalendarRoomWindows(options: {
    asOfDate: string;
    records: readonly BookingCurveRawSourceRecord[];
    roomGroupId: string;
    stayDates: readonly string[];
}): Map<string, readonly BulkRankCalendarWindow[]> {
    const asOfDate = toCompactDateKey(options.asOfDate);
    const curves = buildCurves(options.records, options.roomGroupId);
    return new Map(options.stayDates.flatMap((value) => {
        const stayDate = toCompactDateKey(value);
        return asOfDate === null || stayDate === null || stayDate < asOfDate
            ? []
            : [[stayDate, buildWindows(curves, stayDate, asOfDate, BULK_RANK_CALENDAR_ROOM_WINDOWS)] as const];
    }));
}

function buildWindows(
    curves: ReadonlyMap<string, ReadonlyMap<string, CurveValues>>,
    stayDate: string,
    asOfDate: string,
    periods: readonly number[]
): BulkRankCalendarWindow[] {
    return periods.map((days) => {
        const fromDate = shiftCompactDate(asOfDate, -days);
        const readMetric = (segment: CurveSegment): BulkRankCalendarMetric => fromDate === null
            ? { average: null, growth: null }
            : {
                average: averageSameWeekdayGrowth(curves, stayDate, fromDate, asOfDate, segment),
                growth: readGrowth(curves, stayDate, fromDate, asOfDate, segment)
            };
        const transient = readMetric("transient");
        return { all: readMetric("all"), days, tone: resolveTone(transient), transient };
    });
}

function averageSameWeekdayGrowth(
    curves: ReadonlyMap<string, ReadonlyMap<string, CurveValues>>,
    stayDate: string,
    fromDate: string,
    toDate: string,
    segment: CurveSegment
): BulkRankCalendarAverage | null {
    const samples: number[] = [];
    for (let week = 1; week <= BULK_RANK_CALENDAR_AVERAGE_WEEKS; week += 1) {
        const offset = -7 * week;
        const sampleStayDate = shiftCompactDate(stayDate, offset);
        const sampleFrom = shiftCompactDate(fromDate, offset);
        const sampleTo = shiftCompactDate(toDate, offset);
        if (sampleStayDate === null || sampleFrom === null || sampleTo === null) {
            continue;
        }
        const growth = readGrowth(curves, sampleStayDate, sampleFrom, sampleTo, segment);
        if (growth !== null) {
            samples.push(growth);
        }
    }
    return samples.length < BULK_RANK_CALENDAR_MINIMUM_SAMPLES
        ? null
        : {
            sampleCount: samples.length,
            value: samples.reduce((sum, sample) => sum + sample, 0) / samples.length
        };
}

function readGrowth(
    curves: ReadonlyMap<string, ReadonlyMap<string, CurveValues>>,
    stayDate: string,
    fromDate: string,
    toDate: string,
    segment: CurveSegment
): number | null {
    const curve = curves.get(stayDate);
    const from = curve?.get(fromDate)?.[segment] ?? null;
    const to = curve?.get(toDate)?.[segment] ?? null;
    return from === null || to === null ? null : to - from;
}

function resolveTone(metric: BulkRankCalendarMetric): BulkRankCalendarTone {
    if (metric.growth === null || metric.average === null) {
        return "neutral";
    }
    const difference = metric.growth - metric.average.value;
    if (difference >= BULK_RANK_CALENDAR_TONE_THRESHOLD) {
        return "stronger";
    }
    return difference <= -BULK_RANK_CALENDAR_TONE_THRESHOLD ? "weaker" : "neutral";
}

function selectLatestEvents(
    events: readonly AdjustmentReviewEvent[],
    roomGroupId: string
): Map<string, AdjustmentReviewEvent> {
    const latest = new Map<string, AdjustmentReviewEvent>();
    for (const event of events) {
        if (event.roomGroupId !== roomGroupId) {
            continue;
        }
        const previous = latest.get(event.stayDate);
        if (previous === undefined || event.reflectedAt > previous.reflectedAt) {
            latest.set(event.stayDate, event);
        }
    }
    return latest;
}

function buildCurves(
    records: readonly BookingCurveRawSourceRecord[],
    roomGroupId: string | null
): Map<string, Map<string, CurveValues>> {
    const scope = roomGroupId === null ? "hotel" : "roomGroup";
    const curves = new Map<string, Map<string, CurveValues>>();
    for (const record of records) {
        const stayDate = toCompactDateKey(record.stayDate);
        if (record.scope !== scope || record.roomGroupId !== roomGroupId || stayDate === null) {
            continue;
        }
        const points = new Map<string, CurveValues>();
        for (const point of record.response.booking_curve ?? []) {
            const observedDate = toCompactDateKey(point.date);
            if (observedDate !== null) {
                points.set(observedDate, {
                    all: readRooms(point, "all"),
                    transient: readRooms(point, "transient")
                });
            }
        }
        curves.set(stayDate, points);
    }
    return curves;
}

function readRooms(point: BookingCurveApiPoint, segment: CurveSegment): number | null {
    const rooms = point[segment]?.this_year_room_sum;
    return typeof rooms === "number" && Number.isFinite(rooms) ? rooms : null;
}

function shiftCompactDate(value: string, offsetDays: number): string | null {
    const shifted = shiftDate(value, offsetDays);
    return shifted === null ? null : toCompactDateKey(shifted);
}
