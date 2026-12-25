import {
    createChartCursor,
    createLinePath,
    createSvg,
    createSvgText,
    getChartStyles,
    pickSpaced,
    type ChartArea,
    type ChartStop
} from "../charts/chartParts";
import { createChartSquareMarker, isIsolatedChartValue } from "../charts/chartSquareMarker";
import { describeAmountChange, formatAmount } from "../ui/amount";
import { NEXT_UI } from "../ui/designTokens";
import { formatMonthDay } from "./bookingCurveTables";
import {
    OWN_FACILITY_ID,
    sortByPrice,
    type PriceComparison,
    type PriceDay,
    type PriceFacility,
    type PriceGuestCount
} from "./priceComparison";

/** The competitor prices are recorded on the days the tab was opened, the trends for every day. */
export type PriceAxis = "date" | "days-before-stay";

const CHART_ATTRIBUTE = "data-ra-next-price-chart";
const SERIES_ATTRIBUTE = "data-ra-next-price-series";
const NAME_ATTRIBUTE = "data-ra-next-price-name";
const AXIS_LABEL_ATTRIBUTE = "data-ra-next-price-axis-label";
const PLOT_TOP = 10;
const PLOT_BOTTOM = 24;
const LEFT = 56;
const RIGHT = 12;
/** Room for the names at the line ends. A narrow chart relies on the samples in the list. */
const NAME_ROOMS = [
    { fromWidth: 900, length: 15, right: 200 },
    { fromWidth: 560, length: 9, right: 128 }
] as const;
const NAME_HEIGHT = 16;
const MARK_SIZE = 7;
/** With more days the marks would hide the lines. */
const MARKED_DAYS = 12;
/** From the day a user looks for first to the one that is missed least. */
const AXIS_DAYS = [30, 60, 14, 7, 45, 75, 21, 3, 1] as const;

export interface PriceChart {
    element: HTMLElement;
    /** Draws one competitor dark. */
    highlight(facilityId: string | null): void;
}

export interface PriceChartOptions {
    axis: PriceAxis;
    comparison: PriceComparison;
    guestCount: PriceGuestCount;
    height: number;
    /** As in 2026-08-12. */
    today: string;
    width: number;
}

interface PriceLine {
    /** The last recorded price, where the name stands. */
    end: { x: number; y: number };
    facility: PriceFacility;
    group: SVGGElement;
}

export function createPriceChart(documentHost: Document, options: PriceChartOptions): PriceChart {
    const { axis, comparison, guestCount, height, width } = options;
    const { days } = comparison;
    const nameRoom = NAME_ROOMS.find(({ fromWidth }) => width >= fromWidth);
    const area: ChartArea = { left: LEFT, right: nameRoom?.right ?? RIGHT, width };
    const plot = { bottom: height - PLOT_BOTTOM, top: PLOT_TOP };
    const steps = listPriceSteps(days.flatMap((day) => comparison.facilities.flatMap((facility) => (
        comparison.read(guestCount, facility.id, day)?.price ?? []
    ))));
    const [lowest = 0] = steps;
    const highest = steps.at(-1) ?? 1;
    const farthest = days[0]?.daysBeforeStay ?? 0;
    const nearest = days.at(-1)?.daysBeforeStay ?? 0;
    const xOf = (day: PriceDay): number => (
        area.left + ((farthest - day.daysBeforeStay) / Math.max(1, farthest - nearest)) * (width - area.left - area.right)
    );
    const yOf = (price: number): number => (
        plot.bottom - ((price - lowest) / Math.max(1, highest - lowest)) * (plot.bottom - plot.top)
    );

    const svg = createSvg(documentHost, "svg", {
        "aria-label": `${guestCount}名の最安値の推移`,
        height,
        role: "img",
        viewBox: `0 0 ${width} ${height}`,
        width: "100%"
    });
    for (const price of steps) {
        const y = yOf(price);
        svg.append(
            createSvg(documentHost, "line", { "data-grid": "", x1: area.left, x2: width - area.right, y1: y.toFixed(1), y2: y.toFixed(1) }),
            createSvgText(documentHost, formatAmount(price), area.left - 8, y + 4, "end")
        );
    }
    svg.append(...drawAxis(documentHost, options, xOf));

    // The own line is drawn last, so no other line covers it.
    const lines = [...comparison.facilities].reverse().flatMap((facility): PriceLine[] => {
        const points = days.map((day) => {
            const price = comparison.read(guestCount, facility.id, day)?.price ?? null;
            return { x: xOf(day), y: price === null ? null : yOf(price) };
        });
        const drawn = points.flatMap(({ x, y }) => y === null ? [] : [{ x, y }]);
        const end = drawn.at(-1);
        if (end === undefined) {
            return [];
        }
        const group = createSvg(documentHost, "g", { [SERIES_ATTRIBUTE]: facility.id });
        group.toggleAttribute("data-own", facility.id === OWN_FACILITY_ID);
        group.append(createSvg(documentHost, "path", {
            d: createLinePath(points),
            fill: "none",
            stroke: "currentColor",
            "stroke-linejoin": "round"
        }));
        const heights = points.map(({ y }) => y);
        for (const [index, { x, y }] of points.entries()) {
            const isMarked = days.length <= MARKED_DAYS
                || isIsolatedChartValue(heights, index)
                || (facility.id === OWN_FACILITY_ID && x === end.x);
            if (y !== null && isMarked) {
                group.append(createChartSquareMarker(documentHost, { color: "currentColor", size: MARK_SIZE, x, y }));
            }
        }
        return [{ end, facility, group }];
    });
    svg.append(...lines.map((line) => line.group));

    const element = documentHost.createElement("div");
    element.setAttribute(CHART_ATTRIBUTE, "");
    element.append(svg, ...createChartCursor(documentHost, {
        area,
        gapTitle: "自社との差",
        label: axis === "date" ? "価格を記録した日" : "宿泊の何日前",
        plot,
        start: days.length - 1,
        stops: days.map((day) => createStop(options, day, xOf(day), yOf)),
        svg
    }));

    const ownLine = lines.find(({ facility }) => facility.id === OWN_FACILITY_ID);
    const highlight = (facilityId: string | null): void => {
        const line = lines.find(({ facility }) => facility.id === facilityId && facility.id !== OWN_FACILITY_ID);
        for (const { group } of lines) {
            group.toggleAttribute("data-highlighted", group === line?.group);
        }
        if (line !== undefined && ownLine !== undefined) {
            svg.insertBefore(line.group, ownLine.group);
        }
        for (const name of svg.querySelectorAll(`[${NAME_ATTRIBUTE}]`)) {
            name.remove();
        }
        if (nameRoom !== undefined) {
            svg.append(...drawNames(documentHost, [ownLine, line], width - area.right + 8, nameRoom.length));
        }
    };
    highlight(null);
    return { element, highlight };
}

/** Draws the same stroke as the chart, so the list can serve as its legend. */
export function createPriceLineSample(documentHost: Document): SVGSVGElement {
    const svg = createSvg(documentHost, "svg", { "aria-hidden": "true", height: 8, viewBox: "0 0 20 8", width: 20 });
    svg.append(createSvg(documentHost, "line", { stroke: "currentColor", x1: 0, x2: 20, y1: 4, y2: 4 }));
    return svg;
}

function describePriceDay(day: PriceDay, today: string, axis: PriceAxis): string {
    const lead = day.daysBeforeStay === 0 ? "宿泊当日" : `宿泊${day.daysBeforeStay}日前`;
    if (day.date === today) {
        return `今日（${lead}）`;
    }
    const date = formatMonthDay(day.date);
    return axis === "date" ? `${date}（${lead}）` : `${lead}（${date}）`;
}

function drawAxis(
    documentHost: Document,
    { axis, comparison: { days }, height, today, width }: PriceChartOptions,
    xOf: (day: PriceDay) => number
): SVGElement[] {
    const nameOf = (day: PriceDay): string => (
        day.date === today ? "今日" : axis === "date" ? formatMonthDay(day.date) : String(day.daysBeforeStay)
    );
    const widthOf = (day: PriceDay): number => day.date === today ? 24 : nameOf(day).length * 7;
    // The last day may stand close to the edge of the chart.
    const centerOf = (day: PriceDay): number => Math.min(xOf(day), width - widthOf(day) / 2);
    const latest = days.slice(-1);
    const middle = axis === "date"
        ? days.slice(1, -1).reverse()
        : AXIS_DAYS.flatMap((lead) => days.filter((day) => day.daysBeforeStay === lead));
    return pickSpaced({
        items: [...latest, ...days.slice(0, 1), ...middle],
        taken: [],
        widthOf: (day) => widthOf(day) + 10,
        xOf: centerOf
    }).map((day) => {
        const label = createSvgText(documentHost, nameOf(day), centerOf(day), height - 6, "middle");
        label.setAttribute(AXIS_LABEL_ATTRIBUTE, day.date === today ? "today" : day.date);
        return label;
    });
}

function drawNames(
    documentHost: Document,
    lines: readonly (PriceLine | undefined)[],
    x: number,
    length: number
): SVGElement[] {
    const names = lines.flatMap((line) => line === undefined ? [] : [{ name: line.facility.name, y: line.end.y }])
        .sort((left, right) => left.y - right.y);
    let lowest = Number.NEGATIVE_INFINITY;
    return names.map(({ name, y }) => {
        lowest = Math.max(y, lowest + NAME_HEIGHT);
        const text = name.length > length ? `${name.slice(0, length - 1)}…` : name;
        const label = createSvgText(documentHost, text, x, lowest + 4, "start");
        label.setAttribute(NAME_ATTRIBUTE, "");
        return label;
    });
}

function createStop(
    { axis, comparison, guestCount, today }: PriceChartOptions,
    day: PriceDay,
    x: number,
    yOf: (price: number) => number
): ChartStop {
    const own = comparison.read(guestCount, OWN_FACILITY_ID, day)?.price ?? null;
    return {
        notes: [],
        rows: sortByPrice(comparison, guestCount, day).flatMap(({ id, name }) => {
            const price = comparison.read(guestCount, id, day)?.price ?? null;
            return price === null ? [] : [{
                gap: id === OWN_FACILITY_ID || own === null ? null : describeAmountChange(price - own),
                isMain: id === OWN_FACILITY_ID,
                label: name,
                text: formatAmount(price)
            }];
        }),
        title: describePriceDay(day, today, axis),
        x,
        y: own === null ? null : yOf(own)
    };
}

/** Round amounts around the prices, at most five steps apart. */
function listPriceSteps(prices: readonly number[]): number[] {
    if (prices.length === 0) {
        return [];
    }
    const lowest = Math.min(...prices);
    const highest = Math.max(...prices);
    const size = [100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000]
        .find((step) => Math.ceil(highest / step) - Math.floor(lowest / step) <= 5) ?? 100_000;
    const first = Math.floor(lowest / size);
    const last = Math.max(first + 1, Math.ceil(highest / size));
    return Array.from({ length: last - first + 1 }, (_, index) => (first + index) * size);
}

export function getPriceChartStyles(hostSelector: string): string {
    const chart = `${hostSelector} [${CHART_ATTRIBUTE}]`;
    const series = `${chart} [${SERIES_ATTRIBUTE}]`;
    return `${getChartStyles(chart)}
${chart} text:is([${AXIS_LABEL_ATTRIBUTE}="today"], [${NAME_ATTRIBUTE}]) { fill: ${NEXT_UI.ink}; }
${series} { color: #8A97A4; stroke-width: 1.5; }
${series}[data-highlighted] { color: #3D4853; stroke-width: 2.5; }
${series}[data-own] { color: ${NEXT_UI.accent}; stroke-width: 3; }
${series} > rect { stroke: #fff; stroke-width: 1; }
`;
}
