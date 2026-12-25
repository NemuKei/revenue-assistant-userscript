import { describeAmountChange, formatAmount } from "../ui/amount";
import { createChoiceButtons, getChoiceButtonStyles } from "../ui/choiceButtons";
import { MISSING_VALUE, NEXT_UI } from "../ui/designTokens";
import { getTableCellStyles, setCell, type CellContent } from "../ui/tableCell";
import { attachTextTooltip, getTextTooltipStyles, TEXT_TOOLTIP_TRIGGER_ATTRIBUTE } from "../ui/textTooltip";
import { createMonthlyProgressChart, getMonthlyProgressChartStyles } from "./monthlyProgressChart";
import {
    formatMonthlyProgressDay,
    GAP_DAYS,
    readMonthlyProgressRatio,
    type MonthlyProgressMetric,
    type MonthlyProgressMonth,
    type MonthlyProgressRow
} from "./monthlyProgressFigures";
import type { NextMonthlyProgressCompareYearsAgo } from "./monthlyProgressModel";

export const NEXT_MONTHLY_PROGRESS_ROOT_ATTRIBUTE = "data-ra-next-monthly-progress-root";
const STYLE_ATTRIBUTE = "data-ra-next-monthly-progress-style";
const ROW_ATTRIBUTE = "data-ra-next-monthly-progress-row";
const YEARS_ATTRIBUTE = "data-ra-next-monthly-progress-years";

const COMPARE_NAMES: Readonly<Record<NextMonthlyProgressCompareYearsAgo, string>> = { 1: "前年", 2: "前々年", 3: "3年前" };
const COMPARE_CHOICES = ([1, 2, 3] as const).map((years) => ({ label: COMPARE_NAMES[years], value: String(years) }));
const ROWS: readonly { id: MonthlyProgressRow; name: string }[] = [
    { id: "rooms", name: "販売客室数（室）" },
    { id: "week", name: "直近7日の増加（室）" },
    { id: "price", name: "平均客室単価（円）" },
    { id: "sales", name: "売上（万円）" }
];
const UNTIL_HELP = "標準のデータは毎朝更新され、今日の予約はまだほとんど入っていません。前の年も、同じ日までの予約で比べます。";
const MONTH_COUNT = 5;
const CHART_HEIGHT = 112;
/** Wide enough in Meiryo, the widest font of the page, for "13,782" in bold, "106.2%" and "直近7日の増加（室）". */
const VALUE_WIDTH = 57;
const RATIO_WIDTH = 60;
const NAME_WIDTH = 144;
const MAXIMUM_NAME_WIDTH = 200;
const HEADER_LETTER_WIDTH = 12;
const HEADER_PADDING = 8;
/** Below this the title, the buttons and a notice no longer fit in one line. */
const ONE_LINE_WIDTH = 900;

export interface MonthlyProgressLayout {
    gapTitle: string;
    gapWidth: number;
    monthWidth: number;
    nameWidth: number;
    ratioWidth: number;
    valueWidth: number;
}

export interface MonthlyProgressViewState {
    /** Day of the newest data. Null until it is known. */
    batchDateKey: string | null;
    compareYearsAgo: NextMonthlyProgressCompareYearsAgo;
    /** Nothing more will come, so what is missing now stays missing. */
    isSettled: boolean;
    metric: MonthlyProgressMetric;
    /** The displayed month comes first. */
    months: readonly MonthlyProgressMonth[];
    notice: string | null;
    width: number;
}

export interface MonthlyProgressView {
    readonly root: HTMLElement;
    render(state: MonthlyProgressViewState): void;
}

/** The list keeps its size from the first moment, so the standard page below it never moves. */
export function createMonthlyProgressView(documentHost: Document, handlers: {
    onMetric(metric: MonthlyProgressMetric): void;
    onYears(years: NextMonthlyProgressCompareYearsAgo): void;
}): MonthlyProgressView {
    const part = <K extends keyof HTMLElementTagNameMap>(
        tagName: K,
        name: string,
        ...children: (Node | string)[]
    ): HTMLElementTagNameMap[K] => {
        const element = documentHost.createElement(tagName);
        element.setAttribute("data-part", name);
        element.append(...children);
        return element;
    };
    const header = (scope: "col" | "colgroup" | "row", name: string, ...children: (Node | string)[]): HTMLTableCellElement => {
        const cell = part("th", name, ...children);
        cell.scope = scope;
        return cell;
    };
    const forEachMonth = <T>(create: (index: number) => T): T[] => Array.from({ length: MONTH_COUNT }, (_, index) => create(index));

    const years = createChoiceButtons(documentHost, YEARS_ATTRIBUTE, "比べる年");
    const yearsName = part("span", "choice-name", "比べる年");
    // The group of buttons already carries the name.
    yearsName.setAttribute("aria-hidden", "true");
    const until = part("span", "until");
    until.tabIndex = 0;
    until.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, UNTIL_HELP);
    const notice = part("p", "notice");
    notice.setAttribute("role", "status");

    const columns = part("colgroup", "columns", ...Array.from({ length: 1 + MONTH_COUNT * 3 }, () => documentHost.createElement("col")));
    const monthHeads = forEachMonth(() => {
        const cell = header("colgroup", "month");
        cell.colSpan = 3;
        return cell;
    });
    const chartName = header("row", "chart-name", part("span", "chart-title", "差の動き"), part("span", "chart-title", `過去${GAP_DAYS}日`));
    const chartScale = part("div", "scale");
    chartName.append(chartScale);
    const chartCell = part("td", "chart");
    chartCell.colSpan = MONTH_COUNT * 3;
    const columnNames = forEachMonth(() => (["now", "gap", "ratio"] as const).map((name) => header("col", name)));
    const tableHead = documentHost.createElement("thead");
    tableHead.append(
        createRow(documentHost, "months", header("col", "corner", "宿泊月"), ...monthHeads),
        createRow(documentHost, "chart-row", chartName, chartCell),
        createRow(documentHost, "names", part("td", "corner"), ...columnNames.flat())
    );

    const rows = ROWS.map(({ id, name }) => {
        const metric = id === "week" ? null : id;
        const button = metric === null ? null : part("button", "metric", name);
        if (button !== null) {
            button.type = "button";
        }
        const cells = forEachMonth(() => (["now", "gap", "ratio"] as const).map((kind) => part("td", kind)));
        const element = createRow(documentHost, "row", header("row", "row-name", button ?? name), ...cells.flat());
        element.setAttribute(ROW_ATTRIBUTE, id);
        if (metric !== null) {
            element.setAttribute("data-pressable", "");
            element.addEventListener("click", () => {
                handlers.onMetric(metric);
            });
        }
        return { button, cells, element, id };
    });
    const tableBody = documentHost.createElement("tbody");
    tableBody.append(...rows.map(({ element }) => element));
    const table = part("table", "table", columns, tableHead, tableBody);
    table.setAttribute("aria-label", "宿泊月ごとの予約と、前の年との差");

    const root = documentHost.createElement("section");
    root.setAttribute(NEXT_MONTHLY_PROGRESS_ROOT_ATTRIBUTE, "");
    root.setAttribute("aria-label", "5か月の予約状況");
    root.append(
        part(
            "div",
            "head",
            part("strong", "title", "5か月の予約状況"),
            part("div", "compare", yearsName, years.element),
            until,
            notice
        ),
        part("div", "table-wrap", table)
    );
    attachTextTooltip(root);
    years.element.addEventListener("click", (event) => {
        const value = event.target instanceof Element
            ? event.target.closest(`[${YEARS_ATTRIBUTE}]`)?.getAttribute(YEARS_ATTRIBUTE)
            : null;
        const chosen = ([1, 2, 3] as const).find((item) => String(item) === value);
        if (chosen !== undefined) {
            handlers.onYears(chosen);
        }
    });

    let drawnMonths = "";
    let drawnChart: readonly unknown[] = [];
    return {
        root,
        render(state) {
            const { compareYearsAgo, isSettled, metric, months, width } = state;
            const compareName = COMPARE_NAMES[compareYearsAgo];
            const layout = resolveMonthlyProgressLayout(width, compareName);
            root.setAttribute("aria-busy", String(!isSettled));
            root.toggleAttribute("data-narrow", width < ONE_LINE_WIDTH);
            years.show(COMPARE_CHOICES, String(compareYearsAgo));
            setText(notice, state.notice ?? "");
            const untilText = state.batchDateKey === null ? "" : `${formatMonthlyProgressDay(state.batchDateKey, 0)}まで`;
            setText(until, untilText);
            until.setAttribute("aria-label", `${untilText}。${UNTIL_HELP}`);
            until.hidden = untilText === "";
            setColumns(columns, layout);
            table.style.width = `${layout.nameWidth + layout.monthWidth * MONTH_COUNT}px`;

            const monthKeys = months.map(({ yearMonth }) => yearMonth).join(" ");
            if (monthKeys !== drawnMonths) {
                drawnMonths = monthKeys;
                for (const [index, cell] of monthHeads.entries()) {
                    const yearMonth = months[index]?.yearMonth ?? "";
                    cell.replaceChildren(index === 0
                        ? part("span", "month-name", formatYearMonth(yearMonth))
                        : createMonthLink(documentHost, yearMonth));
                }
            }
            for (const names of columnNames) {
                for (const [index, name] of ["今年", layout.gapTitle, `${compareName}比`].entries()) {
                    setText(names[index], name);
                }
            }
            for (const { button, cells, element, id } of rows) {
                const isSelected = id === metric;
                element.toggleAttribute("data-selected", isSelected);
                button?.setAttribute("aria-pressed", String(isSelected));
                for (const [index, monthCells] of cells.entries()) {
                    const month = months[index];
                    const contents = month === undefined ? [] : describeFigure(month, id, isSettled);
                    for (const [position, cell] of monthCells.entries()) {
                        setCell(cell, contents[position] ?? { text: "" });
                    }
                }
            }

            const inputs = [
                state.batchDateKey, compareYearsAgo, isSettled, metric, layout.monthWidth, layout.nameWidth, ...months
            ];
            if (inputs.length !== drawnChart.length || inputs.some((input, index) => input !== drawnChart[index])) {
                drawnChart = inputs;
                const hadFocus = chartCell.contains(documentHost.activeElement);
                drawChart(state, compareName, layout);
                if (hadFocus) {
                    chartCell.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
                }
            }
        }
    };

    /** Drawn once for all months, because each further month could change the scale. */
    function drawChart(
        { batchDateKey, isSettled, metric, months }: MonthlyProgressViewState,
        compareName: string,
        { monthWidth, nameWidth }: MonthlyProgressLayout
    ): void {
        if (!isSettled) {
            chartScale.replaceChildren();
            chartCell.replaceChildren(part("div", "waiting", ...forEachMonth(() => part("i", "placeholder"))));
            return;
        }
        if (batchDateKey === null || months.every(({ days }) => days.length === 0)) {
            chartScale.replaceChildren();
            chartCell.replaceChildren();
            return;
        }
        const { chart, scale } = createMonthlyProgressChart(documentHost, {
            batchDateKey,
            compareName,
            height: CHART_HEIGHT,
            metric,
            months,
            monthWidth,
            nameOf: formatYearMonth,
            scaleWidth: nameWidth
        });
        chartScale.replaceChildren(scale);
        chartCell.replaceChildren(chart);
    }
}

export function resolveMonthlyProgressLayout(width: number, compareName: string): MonthlyProgressLayout {
    const widthOf = (title: string): number => title.length * HEADER_LETTER_WIDTH + HEADER_PADDING;
    const minimumOf = (title: string): number => VALUE_WIDTH + widthOf(title) + RATIO_WIDTH;
    // The longest of the short names decides, so the list keeps its size when another year is chosen.
    const minimumWidth = NAME_WIDTH + MONTH_COUNT * Math.max(...Object.values(COMPARE_NAMES).map((name) => minimumOf(`${name}との差`)));
    const tableWidth = Math.max(minimumWidth, Math.floor(width));
    const monthWidth = Math.floor((tableWidth - Math.min(MAXIMUM_NAME_WIDTH, Math.max(NAME_WIDTH, tableWidth * 0.11))) / MONTH_COUNT);
    const fullTitle = `${compareName}同時期との差`;
    const gapTitle = monthWidth >= minimumOf(fullTitle) ? fullTitle : `${compareName}との差`;
    const spare = Math.max(0, monthWidth - minimumOf(gapTitle));
    const gapWidth = widthOf(gapTitle) + Math.floor(spare * 0.35);
    const ratioWidth = RATIO_WIDTH + Math.floor(spare * 0.35);
    return {
        gapTitle,
        gapWidth,
        monthWidth,
        nameWidth: tableWidth - monthWidth * MONTH_COUNT,
        ratioWidth,
        valueWidth: monthWidth - gapWidth - ratioWidth
    };
}

export function ensureNextMonthlyProgressStyles(documentHost: Document): void {
    if (documentHost.querySelector(`[${STYLE_ATTRIBUTE}]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(STYLE_ATTRIBUTE, "");
    style.textContent = getMonthlyProgressStyles(`[${NEXT_MONTHLY_PROGRESS_ROOT_ATTRIBUTE}]`);
    documentHost.head.append(style);
}

export function removeNextMonthlyProgressArtifacts(documentHost: Document): void {
    for (const element of documentHost.querySelectorAll(
        `[${NEXT_MONTHLY_PROGRESS_ROOT_ATTRIBUTE}], [${STYLE_ATTRIBUTE}]`
    )) {
        element.remove();
    }
}

function createRow(documentHost: Document, name: string, ...cells: Node[]): HTMLTableRowElement {
    const row = documentHost.createElement("tr");
    row.setAttribute("data-part", name);
    row.append(...cells);
    return row;
}

function createMonthLink(documentHost: Document, yearMonth: string): HTMLAnchorElement {
    const link = documentHost.createElement("a");
    link.setAttribute("data-part", "month-name");
    link.href = `/monthly-progress/${yearMonth.slice(0, 4)}-${yearMonth.slice(4)}`;
    link.textContent = formatYearMonth(yearMonth);
    return link;
}

function setColumns(columns: HTMLElement, layout: MonthlyProgressLayout): void {
    const widths = [layout.valueWidth, layout.gapWidth, layout.ratioWidth];
    for (const [index, column] of Array.from(columns.children).entries()) {
        const width = index === 0 ? layout.nameWidth : widths[(index - 1) % widths.length] ?? 0;
        (column as HTMLElement).style.width = `${width}px`;
    }
}

function describeFigure(month: MonthlyProgressMonth, id: MonthlyProgressRow, isSettled: boolean): CellContent[] {
    const figure = month.figures[id];
    const { before, now } = figure;
    const factor = id === "sales" ? 10_000 : 1;
    const missing = (isRead: boolean): CellContent => (
        isRead || isSettled ? { text: MISSING_VALUE } : { pending: true, text: "" }
    );
    const ratio = readMonthlyProgressRatio(figure);
    const isCompared = month.isNowRead && month.isBeforeRead;
    return [
        now === null
            ? missing(month.isNowRead)
            : { text: id === "week" ? describeAmountChange(now).text : formatAmount(now / factor) },
        now === null || before === null ? missing(isCompared) : describeAmountChange((now - before) / factor),
        ratio === null ? missing(isCompared) : { text: `${ratio.toFixed(1)}%` }
    ];
}

function formatYearMonth(yearMonth: string): string {
    return yearMonth === "" ? "" : `${yearMonth.slice(0, 4)}年${Number(yearMonth.slice(4))}月`;
}

function setText(element: HTMLElement | undefined, text: string): void {
    if (element !== undefined && element.textContent !== text) {
        element.textContent = text;
    }
}

function getMonthlyProgressStyles(root: string): string {
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
${root} {
    display: block; width: 100%; min-width: 0; margin: 0 0 24px; padding: 0; color: ${NEXT_UI.ink};
    font-family: inherit; font-size: 14px; line-height: 20px; text-align: left;
}
${root}, ${root} * { box-sizing: border-box; }
${root} :is(p, strong) { margin: 0; font: inherit; }
${root} button {
    margin: 0; padding: 0; border: 0; background: transparent; color: inherit;
    font: inherit; letter-spacing: inherit; cursor: pointer;
}
${root} :is(a, button):focus-visible { position: relative; z-index: 1; outline: 2px solid ${NEXT_UI.accent}; outline-offset: -2px; }
${part("head")} { display: flex; align-items: center; gap: 8px; height: ${NEXT_UI.controlHeight}px; margin-bottom: 8px; }
${part("title")} { flex: none; margin-right: 8px !important; font-size: 16px !important; font-weight: 600 !important; }
${part("compare")} { display: flex; flex: none; align-items: center; gap: 8px; }
${part("choice-name")} { flex: none; color: ${NEXT_UI.sub}; font-size: 12px; }
${part("until")} { flex: none; margin-left: 8px; font-size: 12px; text-decoration: underline dotted; text-underline-offset: 3px; cursor: help; }
${part("until")}[hidden] { display: none; }
${part("notice")} { flex: 1 1 auto; min-width: 0; color: ${NEXT_UI.notableText}; font-size: 12px !important; line-height: 16px !important; text-align: right; }
${root}[data-narrow] [data-part="head"] { flex-wrap: wrap; height: auto; }
${root}[data-narrow] [data-part="notice"] { flex-basis: 100%; min-height: 32px; text-align: left; }
${part("table-wrap")} { overflow-x: auto; overflow-y: hidden; }
${part("table")} { margin: 0; border: 0; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
${root} :is(th, td) {
    height: 34px; padding: 0 4px; border: 0; border-bottom: 1px solid ${NEXT_UI.lineSoft}; background: transparent;
    font-size: 14px; font-weight: 400; font-variant-numeric: tabular-nums; line-height: 20px;
    text-align: right; vertical-align: middle; white-space: nowrap;
}
${root} tr > :first-child { position: sticky; left: 0; z-index: 2; padding: 0 0 0 8px; background: #fff; text-align: left; }
${root} :is([data-part="month"], [data-part="now"], [data-part="chart"]) { border-left: 1px solid ${NEXT_UI.lineSoft}; }
${part("ratio")} { padding: 0 8px 0 0; }
${root} [data-part="months"] > * { border-bottom-color: ${NEXT_UI.line}; }
${part("month")} { padding: 0 8px; font-weight: 600; text-align: left; }
${part("month-name")} { display: block; margin: 0 -8px; padding: 0 8px; font-weight: 600; line-height: 33px; }
${root} a[data-part="month-name"] { color: ${NEXT_UI.accentText}; text-decoration: none; }
${root} a[data-part="month-name"]:hover { text-decoration: underline; }
${root} [data-part="names"] > * { height: 24px; border-bottom-color: ${NEXT_UI.line}; color: ${NEXT_UI.sub}; font-size: 12px; }
${root} :is([data-part="months"], [data-part="chart-row"]) > :first-child { color: ${NEXT_UI.sub}; font-size: 12px; }
${root} [data-part="chart-row"] > * { height: ${CHART_HEIGHT + 1}px; padding: 0; vertical-align: top; }
${root} [data-part="chart-row"] > :first-child { padding: 8px 0 0 8px; }
${part("chart-title")} { display: block; line-height: 18px; }
${part("scale")} { position: absolute; top: 0; right: 0; }
${part("scale")} svg { display: block; }
${part("scale")} text { fill: ${NEXT_UI.sub}; font-family: inherit; font-size: 12px; }
${part("waiting")} { display: grid; grid-template-columns: repeat(${MONTH_COUNT}, 1fr); align-items: center; justify-items: center; height: ${CHART_HEIGHT}px; }
${root} tr[data-pressable] { cursor: pointer; }
${root} tr[data-pressable]:not([data-selected]):hover > * { background: #F5F7F9; }
${root} tr[data-selected] > * { background: ${NEXT_UI.selected}; }
${part("metric")} { display: block; width: 100%; height: 33px; color: ${NEXT_UI.accentText}; text-align: left; }
${root} td[data-part="now"] { font-weight: 600; }
${getChoiceButtonStyles(root, 72)}
${getTableCellStyles(root)}
${getMonthlyProgressChartStyles(root)}
${getTextTooltipStyles(root)}
`;
}
