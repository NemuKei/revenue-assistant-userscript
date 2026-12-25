import {
    createChartCursor,
    createLinePath,
    createSvg,
    createSvgText,
    getChartStyles,
    type ChartStop
} from "../charts/chartParts";
import { createChartSquareMarker } from "../charts/chartSquareMarker";
import { describeAmountChange, formatAmount } from "../ui/amount";
import { MISSING_VALUE, NEXT_UI } from "../ui/designTokens";
import {
    formatMonthlyProgressDay,
    GAP_DAYS,
    readMonthlyProgressGap,
    type MonthlyProgressDay,
    type MonthlyProgressMetric,
    type MonthlyProgressMonth
} from "./monthlyProgressFigures";

const CHART_ATTRIBUTE = "data-ra-next-monthly-progress-chart";
const SERIES_ATTRIBUTE = "data-ra-next-monthly-progress-series";
const PLOT_PADDING = 8;
/** Keeps the square of the newest day inside the part of its month. */
const RIGHT = 9;
const MARK_SIZE = 7;
/** Keeps the names of two steps apart. */
const STEP_DISTANCE = 18;
/** Two months that stand exactly like the year before must not look like a big change. */
const MINIMUM_SPAN = 10;
const UNITS: Readonly<Record<MonthlyProgressMetric, { factor: number; name: string }>> = {
    price: { factor: 1, name: "円" },
    rooms: { factor: 1, name: "室" },
    sales: { factor: 10_000, name: "万円" }
};

export interface MonthlyProgressChartOptions {
    batchDateKey: string;
    /** As in 前年. */
    compareName: string;
    height: number;
    metric: MonthlyProgressMetric;
    months: readonly MonthlyProgressMonth[];
    monthWidth: number;
    nameOf(yearMonth: string): string;
    scaleWidth: number;
}

/** One line for each month, side by side on one scale: above zero there are more bookings than in the other year. */
export function createMonthlyProgressChart(
    documentHost: Document,
    options: MonthlyProgressChartOptions
): { chart: HTMLElement; scale: SVGSVGElement } {
    const { height, metric, months, monthWidth } = options;
    const { factor } = UNITS[metric];
    // The first pixel of the cell is the line that parts it from the names.
    const width = monthWidth * months.length - 1;
    const readGap = (day: MonthlyProgressDay): number | null => {
        const gap = readMonthlyProgressGap(day, metric);
        return gap === null ? null : gap / factor;
    };
    const plot = { bottom: height - PLOT_PADDING, top: PLOT_PADDING };
    const { highest, lowest, steps } = resolveMonthlyProgressScale(months.flatMap(({ days }) => (
        days.flatMap((day) => readGap(day) ?? [])
    )), plot.bottom - plot.top);
    const yOf = (gap: number): number => (
        plot.bottom - ((gap - lowest) / (highest - lowest)) * (plot.bottom - plot.top)
    );
    const xOf = (index: number, daysAgo: number): number => (
        index * monthWidth + 1 + ((GAP_DAYS - daysAgo) / GAP_DAYS) * (monthWidth - 1 - RIGHT)
    );

    const svg = createSvg(documentHost, "svg", {
        "aria-label": `${options.compareName}同時期との差の動き`,
        height,
        role: "img",
        viewBox: `0 0 ${width} ${height}`,
        width
    });
    const scale = createSvg(documentHost, "svg", {
        "aria-hidden": "true",
        height,
        viewBox: `0 0 ${options.scaleWidth} ${height}`,
        width: options.scaleWidth
    });
    for (const step of steps) {
        const y = yOf(step);
        const line = createSvg(documentHost, "line", { x1: 0, x2: width, y1: y.toFixed(1), y2: y.toFixed(1) });
        line.setAttribute(step === 0 ? "data-zero" : "data-grid", "");
        const name = step === 0 ? `${options.compareName}と同じ` : describeAmountChange(step).text;
        svg.append(line);
        scale.append(createSvgText(documentHost, name, options.scaleWidth - PLOT_PADDING, y + 4, "end"));
    }

    const stops = months.flatMap((month, index): ChartStop[] => {
        if (index > 0) {
            svg.append(createSvg(documentHost, "line", {
                "data-grid": "", x1: index * monthWidth - 0.5, x2: index * monthWidth - 0.5, y1: 0, y2: height
            }));
        }
        const points = month.days.map((day) => {
            const gap = readGap(day);
            return { x: xOf(index, day.daysAgo), y: gap === null ? null : yOf(gap) };
        });
        svg.append(...drawMonth(documentHost, month.yearMonth, points, yOf(0)));
        if (month.startsOn !== null) {
            const note = createSvgText(documentHost, `${month.startsOn}から出ます`, (index + 0.5) * monthWidth, height / 2 + 4, "middle");
            note.setAttribute("data-note", "");
            svg.append(note);
        }
        const days = new Map(month.days.map((day) => [day.daysAgo, day]));
        return Array.from({ length: GAP_DAYS + 1 }, (_, position) => {
            const daysAgo = GAP_DAYS - position;
            const gap = readGapOf(days.get(daysAgo), readGap);
            return {
                ...describeDay(options, month, days.get(daysAgo), daysAgo, gap),
                x: xOf(index, daysAgo),
                y: gap === null ? null : yOf(gap)
            };
        });
    });

    const chart = documentHost.createElement("div");
    chart.setAttribute(CHART_ATTRIBUTE, metric);
    chart.append(svg, ...createChartCursor(documentHost, {
        area: { left: 0, right: 0, width },
        gapTitle: "差",
        label: `${options.compareName}同時期との差の動き`,
        plot,
        start: GAP_DAYS,
        stops,
        svg
    }));
    return { chart, scale };
}

export function getMonthlyProgressChartStyles(host: string): string {
    const chart = `${host} [${CHART_ATTRIBUTE}]`;
    return `
${getChartStyles(chart)}
${chart} [data-zero] { stroke: #8A97A4; }
${chart} [${SERIES_ATTRIBUTE}] { fill: none; stroke: ${NEXT_UI.accent}; stroke-width: 2.5; stroke-linejoin: round; }
/* The white edge keeps the lines behind it from crossing the letters. */
${chart} [data-note] { stroke: #fff; stroke-width: 8px; paint-order: stroke; }
${chart} [data-area] { fill: ${NEXT_UI.accent}; fill-opacity: .12; }
`;
}

function readGapOf(
    day: MonthlyProgressDay | undefined,
    readGap: (day: MonthlyProgressDay) => number | null
): number | null {
    return day === undefined ? null : readGap(day);
}

function drawMonth(
    documentHost: Document,
    yearMonth: string,
    points: readonly { x: number; y: number | null }[],
    zero: number
): SVGElement[] {
    const drawn = points.flatMap(({ x, y }) => y === null ? [] : [{ x, y }]);
    const first = drawn[0];
    const last = drawn.at(-1);
    if (first === undefined || last === undefined) {
        return [];
    }
    const outline = drawn.map(({ x, y }) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
    return [
        createSvg(documentHost, "path", {
            d: `M${first.x.toFixed(1)} ${zero.toFixed(1)} ${outline} L${last.x.toFixed(1)} ${zero.toFixed(1)} Z`,
            "data-area": ""
        }),
        createSvg(documentHost, "path", { d: createLinePath(points), [SERIES_ATTRIBUTE]: yearMonth }),
        createChartSquareMarker(documentHost, { color: NEXT_UI.accent, size: MARK_SIZE, ...last })
    ];
}

function describeDay(
    { batchDateKey, compareName, metric, nameOf }: MonthlyProgressChartOptions,
    month: MonthlyProgressMonth,
    day: MonthlyProgressDay | undefined,
    daysAgo: number,
    gap: number | null
): Pick<ChartStop, "notes" | "rows" | "title"> {
    const title = `${nameOf(month.yearMonth)}、${formatMonthlyProgressDay(batchDateKey, daysAgo)}まで`;
    if (day === undefined) {
        return { notes: ["記録がありません。"], rows: [], title };
    }
    const { factor, name } = UNITS[metric];
    const format = (value: number | null): string => (
        value === null ? MISSING_VALUE : `${formatAmount(value / factor)}${name}`
    );
    return {
        notes: [],
        rows: [
            {
                gap: gap === null ? null : describeAmountChange(gap),
                isMain: true,
                label: "今年",
                text: format(day.figures[metric].now)
            },
            { gap: null, label: `${compareName}同時期`, text: format(day.figures[metric].before) }
        ],
        title
    };
}

/** Round steps on both sides of zero, as many as fit, with a little room above and below the lines. */
export function resolveMonthlyProgressScale(
    gaps: readonly number[],
    plotHeight: number
): { highest: number; lowest: number; steps: number[] } {
    const top = Math.max(0, ...gaps);
    const bottom = Math.min(0, ...gaps);
    const span = Math.max(MINIMUM_SPAN, top - bottom);
    const room = span * 0.08 + (span - (top - bottom)) / 2;
    const highest = top + room;
    const lowest = bottom - room;
    const smallest = ((highest - lowest) / plotHeight) * STEP_DISTANCE;
    const size = 10 ** Math.floor(Math.log10(smallest));
    const step = ([1, 2, 5].find((factor) => factor * size >= smallest) ?? 10) * size;
    const steps: number[] = [];
    for (let index = Math.ceil(lowest / step) || 0; index * step <= highest; index += 1) {
        steps.push(index * step);
    }
    return { highest, lowest, steps };
}
