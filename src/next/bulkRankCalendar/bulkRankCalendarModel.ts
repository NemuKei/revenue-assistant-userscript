import type { BookingCurveRawSourceRecord } from "../../bookingCurveRawSourceContract";
import {
    getDaysBetweenDateKeys,
    shiftDate,
    toCompactDateKey,
    type BookingCurveApiPoint
} from "../../curveCore";
import type { AdjustmentReviewEvent } from "../adjustmentReview/adjustmentReviewModel";
import { compactStoredObservationDate } from "../bookingCurve/bookingCurveSourceStore";

export const BULK_RANK_CALENDAR_AVERAGE_WEEKS = 12;
export const BULK_RANK_CALENDAR_MINIMUM_SAMPLES = 4;
export const BULK_RANK_CALENDAR_OVERVIEW_WINDOWS = [7, 30] as const;
export const BULK_RANK_CALENDAR_ROOM_WINDOWS = [1, 7, 30] as const;
const BULK_RANK_CALENDAR_TONE_THRESHOLD = 1;
const WEEKLY_SAMPLE_DATE_CACHE_LIMIT = 512;
const weeklySampleDatesByDate = new Map<string, readonly string[]>();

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

export interface BulkRankCalendarLevel {
    average: BulkRankCalendarAverage | null;
    rooms: number | null;
    tone: BulkRankCalendarTone;
}

/** Rooms on hand as of today against the same weekday at the same lead time. */
export interface BulkRankCalendarStock {
    all: BulkRankCalendarLevel;
    transient: BulkRankCalendarLevel;
}

export interface BulkRankCalendarOverviewCell {
    hasDifferentRank: boolean;
    leadRankName: string | null;
    rooms: readonly BulkRankCalendarOverviewRoom[];
    shortestDaysAgo: number | null;
    stayDate: string;
    stock: BulkRankCalendarStock;
    windows: readonly BulkRankCalendarWindow[];
}

type CurveSegment = "all" | "transient";
type CurvePoints = ReadonlyMap<string, BookingCurveApiPoint>;

const curvesByRecords = new WeakMap<readonly BookingCurveRawSourceRecord[], {
    curves: ReadonlyMap<string, CurvePoints>;
    roomGroupId: string | null;
}>();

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
            tone: resolveTone(transient.growth, transient.average),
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
            stock: buildStock(curves, stayDate, asOfDate),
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

/** Rooms on hand for one room group, independent of whether an adjustment exists. */
export function buildBulkRankCalendarRoomStocks(options: {
    asOfDate: string;
    records: readonly BookingCurveRawSourceRecord[];
    roomGroupId: string;
    stayDates: readonly string[];
}): Map<string, BulkRankCalendarStock> {
    const asOfDate = toCompactDateKey(options.asOfDate);
    const curves = buildCurves(options.records, options.roomGroupId);
    return new Map(options.stayDates.flatMap((value) => {
        const stayDate = toCompactDateKey(value);
        return asOfDate === null || stayDate === null || stayDate < asOfDate
            ? []
            : [[stayDate, buildStock(curves, stayDate, asOfDate)] as const];
    }));
}

function buildStock(
    curves: ReadonlyMap<string, CurvePoints>,
    stayDate: string,
    asOfDate: string
): BulkRankCalendarStock {
    const sampleAsOfDates = getWeeklySampleDates(asOfDate);
    const readLevel = (segment: CurveSegment): BulkRankCalendarLevel => {
        const rooms = readRooms(curves.get(stayDate)?.get(asOfDate), segment);
        const average = averageSameWeekday(stayDate, (sampleStayDate, index) => (
            readRooms(curves.get(sampleStayDate)?.get(sampleAsOfDates[index] ?? ""), segment)
        ));
        return { average, rooms, tone: resolveTone(rooms, average) };
    };
    return { all: readLevel("all"), transient: readLevel("transient") };
}

function buildWindows(
    curves: ReadonlyMap<string, CurvePoints>,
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
        return { all: readMetric("all"), days, tone: resolveTone(transient.growth, transient.average), transient };
    });
}

function averageSameWeekdayGrowth(
    curves: ReadonlyMap<string, CurvePoints>,
    stayDate: string,
    fromDate: string,
    toDate: string,
    segment: CurveSegment
): BulkRankCalendarAverage | null {
    const sampleFromDates = getWeeklySampleDates(fromDate);
    const sampleToDates = getWeeklySampleDates(toDate);
    return averageSameWeekday(stayDate, (sampleStayDate, index) => readGrowth(
        curves,
        sampleStayDate,
        sampleFromDates[index] ?? "",
        sampleToDates[index] ?? "",
        segment
    ));
}

function averageSameWeekday(
    stayDate: string,
    readSample: (sampleStayDate: string, index: number) => number | null
): BulkRankCalendarAverage | null {
    const samples = getWeeklySampleDates(stayDate).flatMap((sampleStayDate, index) => {
        const sample = readSample(sampleStayDate, index);
        return sample === null ? [] : [sample];
    });
    return samples.length < BULK_RANK_CALENDAR_MINIMUM_SAMPLES
        ? null
        : {
            sampleCount: samples.length,
            value: samples.reduce((sum, sample) => sum + sample, 0) / samples.length
        };
}

/** The same dates recur for every cell, period and segment, so shift each of them only once. */
function getWeeklySampleDates(value: string): readonly string[] {
    const cached = weeklySampleDatesByDate.get(value);
    if (cached !== undefined) {
        return cached;
    }
    if (weeklySampleDatesByDate.size >= WEEKLY_SAMPLE_DATE_CACHE_LIMIT) {
        weeklySampleDatesByDate.clear();
    }
    const dates = Array.from({ length: BULK_RANK_CALENDAR_AVERAGE_WEEKS }, (_, index) => (
        shiftCompactDate(value, -7 * (index + 1)) ?? ""
    ));
    weeklySampleDatesByDate.set(value, dates);
    return dates;
}

function readGrowth(
    curves: ReadonlyMap<string, CurvePoints>,
    stayDate: string,
    fromDate: string,
    toDate: string,
    segment: CurveSegment
): number | null {
    const curve = curves.get(stayDate);
    const from = readRooms(curve?.get(fromDate), segment);
    const to = readRooms(curve?.get(toDate), segment);
    return from === null || to === null ? null : to - from;
}

function resolveTone(
    value: number | null,
    average: BulkRankCalendarAverage | null
): BulkRankCalendarTone {
    if (value === null || average === null) {
        return "neutral";
    }
    const difference = value - average.value;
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
): ReadonlyMap<string, CurvePoints> {
    // One selection derives both its adjustment cells and its recent changes from the same records.
    const cached = curvesByRecords.get(records);
    if (cached?.roomGroupId === roomGroupId) {
        return cached.curves;
    }
    const scope = roomGroupId === null ? "hotel" : "roomGroup";
    const curves = new Map<string, CurvePoints>();
    for (const record of records) {
        const stayDate = toCompactDateKey(record.stayDate);
        if (record.scope !== scope || record.roomGroupId !== roomGroupId || stayDate === null) {
            continue;
        }
        curves.set(stayDate, new Map((record.response.booking_curve ?? []).map((point) => [
            compactStoredObservationDate(point.date),
            point
        ])));
    }
    curvesByRecords.set(records, { curves, roomGroupId });
    return curves;
}

function readRooms(
    point: BookingCurveApiPoint | undefined,
    segment: CurveSegment
): number | null {
    const rooms = point?.[segment]?.this_year_room_sum;
    return typeof rooms === "number" && Number.isFinite(rooms) ? rooms : null;
}

function shiftCompactDate(value: string, offsetDays: number): string | null {
    const shifted = shiftDate(value, offsetDays);
    return shifted === null ? null : toCompactDateKey(shifted);
}
