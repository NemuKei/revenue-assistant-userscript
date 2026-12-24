import { normalizeDateKey, shiftDate, type CurveSegment, type CurveTick } from "../../curveCore";
import { LEAD_TIME_BUCKET_TICKS } from "../../leadTimeBuckets";
import { createChartSquareMarker, isIsolatedChartValue } from "../charts/chartSquareMarker";
import { NEXT_UI } from "../ui/designTokens";
import { getSegmentLabel } from "../ui/segmentButtons";
import { describeChange, formatRooms } from "../ui/tableCell";
import {
    resolveBookingCurveComparison,
    type BookingCurveComparison,
    type BookingCurveReferenceId
} from "./bookingCurveComparison";
import type {
    BookingCurveReferencePanel,
    BookingCurveReferenceRankMarker,
    BookingCurveReferenceSeries,
    BookingCurveReferenceSeriesPoint,
    BookingCurveReferenceViewModel,
    BookingCurveReferenceVisibility
} from "./bookingCurveReferenceModel";
import { formatMonthDay, formatRankChange } from "./bookingCurveTables";
import { positionViewportTooltip } from "./viewportTooltipPosition";

export const BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE = "data-ra-next-booking-curve-reference-visibility";
const CHART_ATTRIBUTE = "data-ra-next-booking-curve-chart";
const SVG_ATTRIBUTE = "data-ra-next-booking-curve-reference-svg";
const SERIES_ATTRIBUTE = "data-ra-next-booking-curve-reference-series";
const ISOLATED_POINT_ATTRIBUTE = "data-ra-next-booking-curve-reference-isolated-point";
const AXIS_LABEL_ATTRIBUTE = "data-ra-next-booking-curve-reference-x-axis-label";
const RANK_MARKER_ATTRIBUTE = "data-ra-next-booking-curve-rank-marker";
const CURSOR_ATTRIBUTE = "data-ra-next-booking-curve-cursor";
const TOOLTIP_ATTRIBUTE = "data-ra-next-booking-curve-reference-tooltip";

export const BOOKING_CURVE_REFERENCES: readonly { help: string; id: BookingCurveReferenceId; label: string }[] = [
    { help: "直近90日の同じ曜日の平均です。新しい日ほど重く数えます。", id: "recent", label: "直近型" },
    { help: "前年と2年前の、同じ月の同じ曜日の平均です。", id: "seasonal", label: "季節型" }
];

/** The usual lines stay grey, so colour is left for this stay date and for increases and decreases. */
const SERIES_STYLE = {
    current: { color: NEXT_UI.accent, dash: "", width: 3 },
    recent: { color: "#5F6F7F", dash: "8 5", width: 2 },
    seasonal: { color: "#7D8B99", dash: "2 5", width: 2 }
} as const;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 26;
const DEFAULT_LEFT = 36;
const DEFAULT_RIGHT = 12;
const AXIS_CAPTION = "宿泊の何日前";
const AXIS_CAPTION_WIDTH = 76;
const AXIS_LABEL_GAP = 10;
/** From the day a user looks for first to the one that is missed least. */
const AXIS_DAYS: readonly CurveTick[] = ["ACT", 30, 90, 7, 60, 14, 180, 45, 3, 120, 21, 270, 360];
const LINE_LABEL_HEIGHT = 16;
const MARK_SIZE = 9;

export interface BookingCurveChartArea {
    left: number;
    right: number;
    width: number;
}

export interface BookingCurveChartOptions {
    /** Room for names on the left and at the line ends on the right. Both ends stay narrow without it. */
    area?: BookingCurveChartArea;
    /** Days with numbers under the chart. The axis then names no other day before today. */
    columns?: readonly number[];
    curve: BookingCurveReferenceViewModel;
    height: number;
    /** Names the lines at their ends and writes rank changes beside their marks. Needs a wide chart. */
    labelled?: boolean;
    segment: CurveSegment;
    visibility: BookingCurveReferenceVisibility;
    width: number;
}

interface PositionedValue {
    value: number | null;
    x: number;
}

interface ChartStop {
    changes: BookingCurveReferenceRankMarker[];
    day: CurveTick;
    rows: { gap: number | null; label: string; text: string }[];
    title: string;
    x: number;
    y: number | null;
}

export interface TakenSpan {
    from: number;
    to: number;
}

/** Positions of days on the axis, also between two drawn days. Earlier days than the axis stand at its start. */
export function createBookingCurveScale(
    points: readonly Pick<BookingCurveReferenceSeriesPoint, "tick">[],
    area: BookingCurveChartArea
): (day: CurveTick) => number {
    const position = (index: number): number => (
        area.left + (index / Math.max(1, points.length - 1)) * (area.width - area.left - area.right)
    );
    return (day) => {
        if (day === "ACT" || day < 0) {
            return position(points.length - 1);
        }
        let earlier: { index: number; tick: number } | null = null;
        for (const [index, { tick }] of points.entries()) {
            if (tick === "ACT") {
                continue;
            }
            if (tick === day) {
                return position(index);
            }
            if (tick < day) {
                return earlier === null
                    ? position(index)
                    : position(earlier.index + (index - earlier.index) * ((earlier.tick - day) / (earlier.tick - tick)));
            }
            earlier = { index, tick };
        }
        return position(points.length - 1);
    };
}

/** Takes days in the given order and leaves out each one that would touch something already placed. */
export function pickDays<T extends CurveTick>(options: {
    days: readonly T[];
    taken: readonly TakenSpan[];
    widthOf(day: T): number;
    xOf(day: T): number;
}): T[] {
    const taken = [...options.taken];
    return options.days.filter((day) => {
        const half = options.widthOf(day) / 2;
        const center = options.xOf(day);
        const span = { from: center - half, to: center + half };
        if (taken.some((other) => span.from < other.to && span.to > other.from)) {
            return false;
        }
        taken.push(span);
        return true;
    });
}

export function createBookingCurveChart(documentHost: Document, options: BookingCurveChartOptions): HTMLElement {
    const { curve, height, segment, visibility, width } = options;
    const area = options.area ?? { left: DEFAULT_LEFT, right: DEFAULT_RIGHT, width };
    const chart = documentHost.createElement("div");
    chart.setAttribute(CHART_ATTRIBUTE, "");
    const panel = curve.panels.find((item) => item.segment === segment);
    if (panel === undefined) {
        return chart;
    }
    const comparison = resolveBookingCurveComparison(curve, segment);
    const xOf = createBookingCurveScale(panel.current.points, area);
    const today = comparison.leadDays;
    const currentLine = createCurrentLine(panel, comparison, xOf);
    const usualSeries = BOOKING_CURVE_REFERENCES.filter(({ id }) => visibility[id]).map(({ id }) => panel[id]);
    const maximum = Math.max(1, ...[
        curve.capacityRooms,
        ...currentLine.map((point) => point.value),
        ...panel.rankMarkers.map((marker) => marker.value),
        ...usualSeries.flatMap((series) => series.points.map((point) => point.value))
    ].filter((value): value is number => value !== null));
    const plotHeight = height - PLOT_TOP - PLOT_BOTTOM;
    const yOf = (value: number): number => PLOT_TOP + (1 - value / maximum) * plotHeight;

    const svg = createSvg(documentHost, "svg", {
        "aria-label": describeChart(curve, segment, comparison),
        [SVG_ATTRIBUTE]: segment,
        height,
        role: "img",
        viewBox: `0 0 ${width} ${height}`,
        width: "100%"
    });
    const line = (y: number, name: string): SVGLineElement => createSvg(documentHost, "line", {
        [name]: "",
        x1: area.left,
        x2: width - area.right,
        y1: y.toFixed(1),
        y2: y.toFixed(1)
    });
    for (const value of listWholeSteps(maximum)) {
        svg.append(line(yOf(value), "data-grid"), createText(documentHost, String(value), area.left - 8, yOf(value) + 4, "end"));
    }
    if (curve.capacityRooms !== null) {
        svg.append(line(yOf(curve.capacityRooms), "data-capacity"));
    }

    // The seasonal line is the lightest and this stay date matters most, so it is drawn last.
    for (const series of [...usualSeries].reverse()) {
        svg.append(...drawLine(documentHost, series.id, series.points.map((point) => ({
            value: point.value,
            x: xOf(point.tick)
        })), yOf));
    }
    svg.append(...drawLine(documentHost, "current", currentLine, yOf));

    for (const marker of panel.rankMarkers) {
        const mark = createChartSquareMarker(documentHost, {
            color: SERIES_STYLE.current.color,
            size: MARK_SIZE,
            x: xOf(marker.daysBeforeStay),
            y: yOf(marker.value)
        });
        mark.setAttribute(RANK_MARKER_ATTRIBUTE, marker.signature);
        svg.append(mark);
    }
    if (comparison.current !== null && today !== null) {
        const mark = createChartSquareMarker(documentHost, {
            color: SERIES_STYLE.current.color,
            size: MARK_SIZE,
            x: xOf(today),
            y: yOf(comparison.current)
        });
        mark.setAttribute("data-today", "");
        svg.append(mark);
    }
    svg.append(...drawAxis(documentHost, { area, columns: options.columns ?? null, height, today, xOf }));
    if (options.labelled === true) {
        svg.append(
            ...drawRankChanges(documentHost, panel.rankMarkers, xOf, yOf, area),
            ...drawLineNames(documentHost, curve.capacityRooms, usualSeries, yOf, width - area.right + 8)
        );
    }

    const stops = listStops(curve, panel, usualSeries, comparison, xOf, yOf);
    chart.append(svg, ...createCursor(documentHost, { area, height, stops, svg, today, width }));
    return chart;
}

/** Stands where the chart will be. The days are known before the rooms, so they do not have to wait. */
export function createBookingCurvePlaceholder(documentHost: Document, options: {
    area: BookingCurveChartArea;
    columns: readonly number[];
    height: number;
    leadDays: number;
}): HTMLElement {
    const { area, columns, height, leadDays } = options;
    const chart = documentHost.createElement("div");
    chart.setAttribute(CHART_ATTRIBUTE, "");
    const svg = createSvg(documentHost, "svg", {
        "aria-hidden": "true",
        height,
        viewBox: `0 0 ${area.width} ${height}`,
        width: "100%"
    });
    svg.append(
        createSvg(documentHost, "line", {
            "data-grid": "",
            x1: area.left,
            x2: area.width - area.right,
            y1: height - PLOT_BOTTOM,
            y2: height - PLOT_BOTTOM
        }),
        ...drawAxis(documentHost, {
            area,
            columns,
            height,
            today: leadDays,
            xOf: createBookingCurveScale(LEAD_TIME_BUCKET_TICKS.map((tick) => ({ tick })), area)
        })
    );
    chart.append(svg);
    return chart;
}

/** Draws the same stroke as the chart, so a name elsewhere cannot drift from its line. */
export function createBookingCurveLineSample(
    documentHost: Document,
    seriesId: BookingCurveReferenceSeries["id"]
): SVGSVGElement {
    const style = SERIES_STYLE[seriesId];
    const svg = createSvg(documentHost, "svg", { "aria-hidden": "true", height: 8, viewBox: "0 0 24 8", width: 24 });
    svg.append(createSvg(documentHost, "line", {
        stroke: style.color,
        "stroke-dasharray": style.dash,
        "stroke-width": style.width,
        x1: 0,
        x2: 24,
        y1: 4,
        y2: 4
    }));
    return svg;
}

/** The drawn days end before today when today lies between two of them, so the line is completed with today. */
function createCurrentLine(
    panel: BookingCurveReferencePanel,
    comparison: BookingCurveComparison,
    xOf: (day: CurveTick) => number
): PositionedValue[] {
    const line = panel.current.points.map((point) => ({ tick: point.tick, value: point.value, x: xOf(point.tick) }));
    const { current, leadDays } = comparison;
    if (current === null || leadDays === null || leadDays < 0) {
        return line;
    }
    const position = line.findIndex((point) => point.tick === "ACT" || point.tick <= leadDays);
    const next = line[position];
    if (next === undefined) {
        return line;
    }
    if (next.tick === leadDays) {
        return line.map((point) => point === next ? { ...point, value: point.value ?? current } : point);
    }
    return [...line.slice(0, position), { tick: leadDays, value: current, x: xOf(leadDays) }, ...line.slice(position)];
}

function drawLine(
    documentHost: Document,
    id: BookingCurveReferenceSeries["id"],
    points: readonly PositionedValue[],
    yOf: (value: number) => number
): SVGElement[] {
    const style = SERIES_STYLE[id];
    let isOpen = false;
    const steps = points.map(({ value, x }) => {
        if (value === null) {
            isOpen = false;
            return "";
        }
        const step = `${isOpen ? "L" : "M"}${x.toFixed(1)} ${yOf(value).toFixed(1)}`;
        isOpen = true;
        return step;
    });
    const path = createSvg(documentHost, "path", {
        [SERIES_ATTRIBUTE]: id,
        d: steps.filter((step) => step !== "").join(" "),
        fill: "none",
        stroke: style.color,
        "stroke-dasharray": style.dash,
        "stroke-linejoin": "round",
        "stroke-width": style.width
    });
    const values = points.map((point) => point.value);
    const lonePoints = points.flatMap(({ value, x }, index) => {
        if (value === null || !isIsolatedChartValue(values, index)) {
            return [];
        }
        const marker = createChartSquareMarker(documentHost, { color: style.color, x, y: yOf(value) });
        marker.setAttribute(ISOLATED_POINT_ATTRIBUTE, id);
        return [marker];
    });
    return [path, ...lonePoints];
}

function drawAxis(documentHost: Document, options: {
    area: BookingCurveChartArea;
    columns: readonly number[] | null;
    height: number;
    today: number | null;
    xOf: (day: CurveTick) => number;
}): SVGElement[] {
    const { area, columns, height, today, xOf } = options;
    const y = height - 8;
    const isAhead = today !== null && today >= 0;
    const centerOf = (day: CurveTick): number => Math.min(xOf(day), area.width - 12);
    const days = pickDays({
        days: [
            ...columns ?? [],
            ...AXIS_DAYS.filter((day) => day !== today && (columns === null || day === "ACT" || day < (today ?? 0)))
        ],
        taken: [
            { from: 0, to: AXIS_CAPTION_WIDTH },
            ...(isAhead ? [{ from: centerOf(today) - 17, to: centerOf(today) + 17 }] : [])
        ],
        widthOf: (day) => (day === "ACT" ? 24 : String(day).length * 7) + AXIS_LABEL_GAP,
        xOf: centerOf
    });
    const labels = days.map((day) => {
        const label = createText(documentHost, day === "ACT" ? "着地" : String(day), centerOf(day), y, "middle");
        label.setAttribute(AXIS_LABEL_ATTRIBUTE, String(day));
        return label;
    });
    if (isAhead) {
        const label = createText(documentHost, "今日", centerOf(today), y, "middle");
        label.setAttribute(AXIS_LABEL_ATTRIBUTE, "today");
        labels.push(label);
    }
    return [createText(documentHost, AXIS_CAPTION, 0, y, "start"), ...labels];
}

/** The latest change is named first. An older name that would cover it is left to the tooltip. */
function drawRankChanges(
    documentHost: Document,
    markers: readonly BookingCurveReferenceRankMarker[],
    xOf: (day: CurveTick) => number,
    yOf: (value: number) => number,
    area: BookingCurveChartArea
): SVGElement[] {
    const placed: { bottom: number; left: number; right: number; top: number }[] = [];
    return [...markers].sort((left, right) => left.daysBeforeStay - right.daysBeforeStay).flatMap((marker) => {
        const text = formatRankChange(marker);
        const right = xOf(marker.daysBeforeStay) - 8;
        const bottom = yOf(marker.value) - 8;
        const box = { bottom, left: right - text.length * 10, right, top: bottom - 14 };
        const isCovered = placed.some((other) => (
            box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top
        ));
        if (isCovered || box.left < area.left || box.top < 0) {
            return [];
        }
        placed.push(box);
        const label = createText(documentHost, text, right, bottom, "end");
        label.setAttribute("data-rank-change", "");
        return [label];
    });
}

function drawLineNames(
    documentHost: Document,
    capacityRooms: number | null,
    usualSeries: readonly BookingCurveReferenceSeries[],
    yOf: (value: number) => number,
    x: number
): SVGElement[] {
    const names = [
        ...(capacityRooms === null ? [] : [{ text: `全${formatRooms(capacityRooms)}室`, y: yOf(capacityRooms) }]),
        ...usualSeries.flatMap((series) => {
            const landing = series.points.find((point) => point.tick === "ACT")?.value ?? null;
            return landing === null ? [] : [{ text: `${series.label} ${formatRooms(landing)}`, y: yOf(landing) }];
        })
    ].sort((left, right) => left.y - right.y);
    let lowest = Number.NEGATIVE_INFINITY;
    return names.map((name) => {
        lowest = Math.max(name.y, lowest + LINE_LABEL_HEIGHT);
        return createText(documentHost, name.text, x, lowest + 4, "start");
    });
}

function listStops(
    curve: BookingCurveReferenceViewModel,
    panel: BookingCurveReferencePanel,
    usualSeries: readonly BookingCurveReferenceSeries[],
    comparison: BookingCurveComparison,
    xOf: (day: CurveTick) => number,
    yOf: (value: number) => number
): ChartStop[] {
    const { current: roomsToday, leadDays } = comparison;
    const createStop = (
        day: CurveTick,
        current: number | null,
        usual: readonly { interpolated: boolean; label: string; value: number | null }[]
    ): ChartStop[] => {
        const rows = [
            ...(current === null ? [] : [{ gap: null, label: "現在", text: `${formatRooms(current)}室` }]),
            ...usual.flatMap(({ interpolated, label, value }) => value === null ? [] : [{
                gap: current === null ? null : current - value,
                label,
                text: `${formatRooms(value)}室${interpolated ? "（補間）" : ""}`
            }]),
            ...(current === null || curve.capacityRooms === null || curve.capacityRooms === 0 || panel.segment !== "all"
                ? []
                : [{ gap: null, label: "稼働率", text: `${Math.round((current / curve.capacityRooms) * 100)}%` }])
        ];
        return rows.length === 0 ? [] : [{
            changes: [],
            day,
            rows,
            title: describeDay(day, curve.stayDate, day === leadDays),
            x: xOf(day),
            y: current === null ? null : yOf(current)
        }];
    };
    const stops = panel.current.points.flatMap((point, index) => createStop(
        point.tick,
        point.tick === leadDays ? point.value ?? roomsToday : point.value,
        usualSeries.map((series) => ({
            interpolated: series.points[index]?.interpolated ?? false,
            label: series.label,
            value: series.points[index]?.value ?? null
        }))
    ));
    if (leadDays !== null && leadDays >= 0 && roomsToday !== null && !stops.some((stop) => stop.day === leadDays)) {
        stops.push(...createStop(leadDays, roomsToday, usualSeries.map((series) => {
            const { gap } = series.id === "current" ? { gap: null } : comparison[series.id];
            return { interpolated: false, label: series.label, value: gap === null ? null : roomsToday - gap };
        })));
        stops.sort((left, right) => left.x - right.x);
    }
    for (const marker of panel.rankMarkers) {
        findNearestStop(stops, xOf(marker.daysBeforeStay))?.changes.push(marker);
    }
    return stops;
}

function findNearestStop(stops: readonly ChartStop[], x: number): ChartStop | undefined {
    return stops.reduce<ChartStop | undefined>((nearest, stop) => (
        nearest === undefined || Math.abs(stop.x - x) < Math.abs(nearest.x - x) ? stop : nearest
    ), undefined);
}

/** One control over the whole plot: the pointer picks the nearest day, the arrow keys move by one day. */
function createCursor(documentHost: Document, options: {
    area: BookingCurveChartArea;
    height: number;
    stops: readonly ChartStop[];
    svg: SVGSVGElement;
    today: number | null;
    width: number;
}): HTMLElement[] {
    const { area, height, stops, svg, today, width } = options;
    if (stops.length === 0) {
        return [];
    }
    const guide = createSvg(documentHost, "line", { "data-guide": "", y1: PLOT_TOP, y2: height - PLOT_BOTTOM });
    const active = createSvg(documentHost, "rect", { "data-active": "", height: MARK_SIZE, width: MARK_SIZE });
    svg.append(guide, active);
    const tooltip = documentHost.createElement("div");
    tooltip.setAttribute(TOOLTIP_ATTRIBUTE, "");
    tooltip.setAttribute("aria-hidden", "true");

    const cursor = documentHost.createElement("div");
    cursor.setAttribute(CURSOR_ATTRIBUTE, "");
    cursor.setAttribute("role", "slider");
    cursor.setAttribute("aria-label", AXIS_CAPTION);
    cursor.setAttribute("aria-valuemin", "0");
    cursor.setAttribute("aria-valuemax", String(stops.length - 1));
    cursor.tabIndex = 0;
    cursor.style.left = `${(area.left / width) * 100}%`;
    cursor.style.right = `${(area.right / width) * 100}%`;
    cursor.style.top = `${PLOT_TOP}px`;
    cursor.style.height = `${height - PLOT_TOP - PLOT_BOTTOM}px`;

    let selected = Math.max(0, stops.findIndex((stop) => stop.day === today || (stop.day === "ACT" && (today ?? 0) < 0)));
    const select = (index: number): ChartStop | undefined => {
        selected = Math.min(stops.length - 1, Math.max(0, index));
        const stop = stops[selected];
        cursor.setAttribute("aria-valuenow", String(selected));
        cursor.setAttribute("aria-valuetext", stop === undefined ? "" : describeStop(stop));
        return stop;
    };
    const hide = (): void => {
        tooltip.hidden = true;
        guide.setAttribute("visibility", "hidden");
        active.setAttribute("visibility", "hidden");
    };
    const show = (index: number, pointerX: number | null): void => {
        const stop = select(index);
        if (stop === undefined) {
            return;
        }
        guide.setAttribute("visibility", "visible");
        guide.setAttribute("x1", stop.x.toFixed(1));
        guide.setAttribute("x2", stop.x.toFixed(1));
        active.setAttribute("visibility", stop.y === null ? "hidden" : "visible");
        if (stop.y !== null) {
            active.setAttribute("x", (stop.x - MARK_SIZE / 2).toFixed(1));
            active.setAttribute("y", (stop.y - MARK_SIZE / 2).toFixed(1));
        }
        fillTooltip(tooltip, stop);
        tooltip.hidden = false;
        const box = svg.getBoundingClientRect();
        positionViewportTooltip(tooltip, {
            anchorClientX: pointerX ?? box.left + stop.x * (box.width / width),
            preferredClientTop: box.top + PLOT_TOP
        });
    };
    const showAtPointer = (event: PointerEvent): void => {
        const box = svg.getBoundingClientRect();
        const nearest = findNearestStop(stops, (event.clientX - box.left) * (width / Math.max(1, box.width)));
        if (nearest !== undefined) {
            show(stops.indexOf(nearest), event.clientX);
        }
    };
    cursor.addEventListener("pointermove", showAtPointer);
    cursor.addEventListener("pointerdown", showAtPointer);
    cursor.addEventListener("pointerleave", hide);
    cursor.addEventListener("focus", () => {
        // A press already shows the pressed day. Only the keyboard starts from the day selected before.
        if (tooltip.hidden) {
            show(selected, null);
        }
    });
    cursor.addEventListener("blur", hide);
    cursor.addEventListener("keydown", (event) => {
        const target = resolveKeyTarget(event.key, selected, stops.length - 1);
        if (target !== null) {
            event.preventDefault();
            show(target, null);
        } else if (event.key === "Escape") {
            hide();
        }
    });
    select(selected);
    hide();
    return [cursor, tooltip];
}

function resolveKeyTarget(key: string, selected: number, last: number): number | null {
    switch (key) {
        case "ArrowRight":
        case "ArrowUp":
            return selected + 1;
        case "ArrowLeft":
        case "ArrowDown":
            return selected - 1;
        case "Home":
            return 0;
        case "End":
            return last;
        default:
            return null;
    }
}

function fillTooltip(tooltip: HTMLElement, stop: ChartStop): void {
    const documentHost = tooltip.ownerDocument;
    const title = documentHost.createElement("strong");
    title.textContent = stop.title;
    const values = documentHost.createElement("div");
    for (const row of stop.rows) {
        const label = documentHost.createElement("span");
        label.textContent = row.label;
        const value = documentHost.createElement("span");
        value.textContent = row.text;
        const gap = documentHost.createElement("span");
        if (row.gap !== null) {
            const { text, tone } = describeChange(row.gap, 1);
            gap.textContent = text;
            if (tone !== undefined) {
                gap.setAttribute("data-tone", tone);
            }
        }
        values.append(label, value, gap);
    }
    tooltip.replaceChildren(title, values, ...stop.changes.map((marker) => {
        const change = documentHost.createElement("p");
        change.textContent = describeRankChange(marker, stop.day);
        return change;
    }));
}

function describeStop(stop: ChartStop): string {
    return [
        stop.title,
        ...stop.rows.map((row) => (
            `${row.label}${row.text}${row.gap === null ? "" : `、差は${describeChange(row.gap, 1).text}`}`
        )),
        ...stop.changes.map((marker) => describeRankChange(marker, stop.day))
    ].join("、");
}

function describeRankChange(marker: BookingCurveReferenceRankMarker, day: CurveTick): string {
    const notes = [
        ...(marker.daysBeforeStay === day ? [] : [`宿泊${marker.daysBeforeStay}日前`]),
        ...(marker.reflectorName === null ? [] : [marker.reflectorName])
    ];
    return `調整 ${formatRankChange(marker)}${notes.length === 0 ? "" : `（${notes.join("、")}）`}`;
}

function describeDay(day: CurveTick, stayDate: string, isToday: boolean): string {
    if (day === "ACT") {
        return "着地";
    }
    const name = day === 0 ? "宿泊当日" : `宿泊${day}日前`;
    if (isToday) {
        return `今日（${name}）`;
    }
    const date = shiftDate(normalizeDateKey(stayDate) ?? stayDate, -day);
    return date === null ? name : `${name}（${formatMonthDay(date)}）`;
}

function describeChart(
    curve: BookingCurveReferenceViewModel,
    segment: CurveSegment,
    comparison: BookingCurveComparison
): string {
    const gaps = BOOKING_CURVE_REFERENCES.flatMap(({ id, label }) => {
        const { gap } = comparison[id];
        return gap === null ? [] : [`${label}との差は${describeChange(gap, 1).text}`];
    });
    return [
        `${curve.scope.label}の${getSegmentLabel(segment)}の予約`,
        ...(comparison.current === null ? [] : [`現在${formatRooms(comparison.current)}室`]),
        ...gaps
    ].join("、");
}

/** At most five steps, always whole rooms. */
function listWholeSteps(maximum: number): number[] {
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((size) => maximum / size <= 5) ?? 1_000;
    return Array.from({ length: Math.floor(maximum / step) + 1 }, (_, index) => index * step);
}

function createText(
    documentHost: Document,
    content: string,
    x: number,
    y: number,
    anchor: "end" | "middle" | "start"
): SVGTextElement {
    const text = createSvg(documentHost, "text", { "text-anchor": anchor, x: x.toFixed(1), y: y.toFixed(1) });
    text.textContent = content;
    return text;
}

function createSvg<K extends keyof SVGElementTagNameMap>(
    documentHost: Document,
    name: K,
    attributes: Readonly<Record<string, number | string>>
): SVGElementTagNameMap[K] {
    const element = documentHost.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [attribute, value] of Object.entries(attributes)) {
        if (value !== "" || attribute.startsWith("data-")) {
            element.setAttribute(attribute, String(value));
        }
    }
    return element;
}

export function getBookingCurveChartStyles(hostSelector: string): string {
    const chart = `${hostSelector} [${CHART_ATTRIBUTE}]`;
    return `
${chart} { position: relative; min-width: 0; }
${chart} > svg { display: block; overflow: visible; }
${chart} text { fill: ${NEXT_UI.sub}; font-family: inherit; font-size: 12px; }
${chart} text:is([${AXIS_LABEL_ATTRIBUTE}="today"], [data-rank-change]) { fill: ${NEXT_UI.ink}; }
${chart} text[${AXIS_LABEL_ATTRIBUTE}="today"] { font-weight: 600; }
${chart} text[data-rank-change] { paint-order: stroke; stroke: #fff; stroke-width: 3px; }
${chart} [data-grid] { stroke: ${NEXT_UI.lineSoft}; }
${chart} [data-capacity] { stroke: ${SERIES_STYLE.seasonal.color}; stroke-dasharray: 2 4; }
${chart} :is([${RANK_MARKER_ATTRIBUTE}], [data-today]) { stroke: #fff; stroke-width: 1.5; }
${chart} [data-guide] { stroke: ${SERIES_STYLE.seasonal.color}; }
${chart} [data-active] { fill: #fff; stroke: ${SERIES_STYLE.current.color}; stroke-width: 2; }
${chart} [${CURSOR_ATTRIBUTE}] { position: absolute; cursor: crosshair; touch-action: pan-y; }
${chart} [${CURSOR_ATTRIBUTE}]:focus { outline: none; }
${chart} [${CURSOR_ATTRIBUTE}]:focus-visible { outline: 2px solid ${NEXT_UI.accent}; outline-offset: 2px; }
${chart} [${TOOLTIP_ATTRIBUTE}] {
    position: fixed; z-index: 11; box-sizing: border-box; width: max-content; max-width: 280px;
    padding: 6px 10px; border: 1px solid ${NEXT_UI.line}; border-radius: ${NEXT_UI.radius}px; background: #fff;
    box-shadow: 0 4px 8px rgba(204, 204, 204, .5); color: ${NEXT_UI.ink}; font-size: 12px; line-height: 18px;
    pointer-events: none;
}
${chart} [${TOOLTIP_ATTRIBUTE}][hidden] { display: none; }
${chart} [${TOOLTIP_ATTRIBUTE}] strong { font-weight: 600; }
${chart} [${TOOLTIP_ATTRIBUTE}] p { margin: 0; }
${chart} [${TOOLTIP_ATTRIBUTE}] > div {
    display: grid; grid-template-columns: repeat(3, max-content); column-gap: 12px; font-variant-numeric: tabular-nums;
}
${chart} [${TOOLTIP_ATTRIBUTE}] > div > :not(:nth-child(3n + 1)) { text-align: right; }
`;
}
