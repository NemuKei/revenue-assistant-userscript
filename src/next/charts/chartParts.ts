import { positionViewportTooltip } from "../analyze/viewportTooltipPosition";
import { NEXT_UI } from "../ui/designTokens";
import type { CellContent } from "../ui/tableCell";

const CURSOR_ATTRIBUTE = "data-ra-next-chart-cursor";
const TOOLTIP_ATTRIBUTE = "data-ra-next-chart-tooltip";
const GUIDE_COLOR = "#7D8B99";
const ACTIVE_MARK_SIZE = 9;

export interface ChartArea {
    left: number;
    right: number;
    width: number;
}

export interface TakenSpan {
    from: number;
    to: number;
}

export interface ChartStopRow {
    gap: CellContent | null;
    /** The row the others are compared with. */
    isMain?: boolean;
    label: string;
    text: string;
}

/** One day that can be read. */
export interface ChartStop {
    notes: readonly string[];
    rows: readonly ChartStopRow[];
    title: string;
    x: number;
    /** Null when the main line has no value on this day. */
    y: number | null;
}

/** Takes items in the given order and leaves out each one that would touch something already placed. */
export function pickSpaced<T>(options: {
    items: readonly T[];
    taken: readonly TakenSpan[];
    widthOf(item: T): number;
    xOf(item: T): number;
}): T[] {
    const taken = [...options.taken];
    return options.items.filter((item) => {
        const half = options.widthOf(item) / 2;
        const center = options.xOf(item);
        const span = { from: center - half, to: center + half };
        if (taken.some((other) => span.from < other.to && span.to > other.from)) {
            return false;
        }
        taken.push(span);
        return true;
    });
}

/** A missing value ends the line, and the next value starts a new one. */
export function createLinePath(points: readonly { x: number; y: number | null }[]): string {
    let isOpen = false;
    return points.flatMap(({ x, y }) => {
        if (y === null) {
            isOpen = false;
            return [];
        }
        const step = `${isOpen ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
        isOpen = true;
        return [step];
    }).join(" ");
}

export function findNearestStop<T extends Pick<ChartStop, "x">>(stops: readonly T[], x: number): T | undefined {
    return stops.reduce<T | undefined>((nearest, stop) => (
        nearest === undefined || Math.abs(stop.x - x) < Math.abs(nearest.x - x) ? stop : nearest
    ), undefined);
}

/** One control over the whole plot: the pointer picks the nearest day, the arrow keys move by one day. */
export function createChartCursor(documentHost: Document, options: {
    area: ChartArea;
    /** Names the gaps in the tooltip when the rows do not make it clear. */
    gapTitle?: string;
    label: string;
    plot: { bottom: number; top: number };
    /** The day the keyboard starts from. */
    start: number;
    stops: readonly ChartStop[];
    svg: SVGSVGElement;
}): HTMLElement[] {
    const { area, label, plot, stops, svg } = options;
    if (stops.length === 0) {
        return [];
    }
    const guide = createSvg(documentHost, "line", { "data-guide": "", y1: plot.top, y2: plot.bottom });
    const active = createSvg(documentHost, "rect", {
        "data-active": "",
        height: ACTIVE_MARK_SIZE,
        width: ACTIVE_MARK_SIZE
    });
    svg.append(guide, active);
    const tooltip = documentHost.createElement("div");
    tooltip.setAttribute(TOOLTIP_ATTRIBUTE, "");
    tooltip.setAttribute("aria-hidden", "true");

    const cursor = documentHost.createElement("div");
    cursor.setAttribute(CURSOR_ATTRIBUTE, "");
    cursor.setAttribute("role", "slider");
    cursor.setAttribute("aria-label", label);
    cursor.setAttribute("aria-valuemin", "0");
    cursor.setAttribute("aria-valuemax", String(stops.length - 1));
    cursor.tabIndex = 0;
    cursor.style.left = `${(area.left / area.width) * 100}%`;
    cursor.style.right = `${(area.right / area.width) * 100}%`;
    cursor.style.top = `${plot.top}px`;
    cursor.style.height = `${plot.bottom - plot.top}px`;

    let selected = Math.max(0, options.start);
    const select = (index: number): ChartStop | undefined => {
        selected = Math.min(stops.length - 1, Math.max(0, index));
        const stop = stops[selected];
        cursor.setAttribute("aria-valuenow", String(selected));
        cursor.setAttribute("aria-valuetext", stop === undefined ? "" : describeStop(stop, options.gapTitle));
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
            active.setAttribute("x", (stop.x - ACTIVE_MARK_SIZE / 2).toFixed(1));
            active.setAttribute("y", (stop.y - ACTIVE_MARK_SIZE / 2).toFixed(1));
        }
        fillTooltip(tooltip, stop, options.gapTitle);
        tooltip.hidden = false;
        const box = svg.getBoundingClientRect();
        positionViewportTooltip(tooltip, {
            anchorClientX: pointerX ?? box.left + stop.x * (box.width / area.width),
            preferredClientTop: box.top + plot.top
        });
    };
    const showAtPointer = (event: PointerEvent): void => {
        const box = svg.getBoundingClientRect();
        const nearest = findNearestStop(stops, (event.clientX - box.left) * (area.width / Math.max(1, box.width)));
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

function fillTooltip(tooltip: HTMLElement, stop: ChartStop, gapTitle: string | undefined): void {
    const documentHost = tooltip.ownerDocument;
    const cell = (content: string): HTMLSpanElement => {
        const element = documentHost.createElement("span");
        element.textContent = content;
        return element;
    };
    const title = documentHost.createElement("strong");
    title.textContent = stop.title;
    // Plain elements only, because the standard page may style a header or a heading.
    const head = documentHost.createElement("div");
    head.setAttribute("data-head", "");
    head.append(title, ...(gapTitle === undefined ? [] : [cell(gapTitle)]));
    const values = documentHost.createElement("div");
    values.setAttribute("data-values", "");
    for (const row of stop.rows) {
        const cells = [cell(row.label), cell(row.text), cell(row.gap?.text ?? "")] as const;
        if (row.gap?.tone !== undefined) {
            cells[2].setAttribute("data-tone", row.gap.tone);
        }
        for (const element of cells) {
            element.toggleAttribute("data-main", row.isMain === true);
        }
        values.append(...cells);
    }
    tooltip.replaceChildren(head, values, ...stop.notes.map((note) => {
        const element = documentHost.createElement("p");
        element.textContent = note;
        return element;
    }));
}

function describeStop(stop: ChartStop, gapTitle = "差"): string {
    return [
        stop.title,
        ...stop.rows.map((row) => `${row.label}${row.text}${row.gap === null ? "" : `、${gapTitle}は${row.gap.text}`}`),
        ...stop.notes
    ].join("、");
}

export function createSvgText(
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

export function createSvg<K extends keyof SVGElementTagNameMap>(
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

export function getChartStyles(chart: string): string {
    return `
${chart} { position: relative; min-width: 0; }
${chart} > svg { display: block; overflow: visible; }
${chart} text { fill: ${NEXT_UI.sub}; font-family: inherit; font-size: 12px; }
${chart} [data-grid] { stroke: ${NEXT_UI.lineSoft}; }
${chart} [data-guide] { stroke: ${GUIDE_COLOR}; }
${chart} [data-active] { fill: #fff; stroke: ${NEXT_UI.accent}; stroke-width: 2; }
${chart} [${CURSOR_ATTRIBUTE}] { position: absolute; cursor: crosshair; touch-action: pan-y; }
${chart} [${CURSOR_ATTRIBUTE}]:focus { outline: none; }
${chart} [${CURSOR_ATTRIBUTE}]:focus-visible { outline: 2px solid ${NEXT_UI.accent}; outline-offset: 2px; }
${chart} [${TOOLTIP_ATTRIBUTE}] {
    position: fixed; z-index: 11; box-sizing: border-box; width: max-content; max-width: 340px;
    padding: 6px 10px; border: 1px solid ${NEXT_UI.line}; border-radius: ${NEXT_UI.radius}px; background: #fff;
    box-shadow: 0 4px 8px rgba(204, 204, 204, .5); color: ${NEXT_UI.ink}; font-size: 12px; line-height: 18px;
    pointer-events: none;
}
${chart} [${TOOLTIP_ATTRIBUTE}][hidden] { display: none; }
${chart} [${TOOLTIP_ATTRIBUTE}] > [data-head] { display: flex; justify-content: space-between; gap: 16px; }
${chart} [${TOOLTIP_ATTRIBUTE}] > [data-head] > span { color: ${NEXT_UI.sub}; }
${chart} [${TOOLTIP_ATTRIBUTE}] :is(strong, [data-main]) { font-weight: 600; }
${chart} [${TOOLTIP_ATTRIBUTE}] p { margin: 0; }
${chart} [${TOOLTIP_ATTRIBUTE}] > [data-values] {
    display: grid; grid-template-columns: minmax(0, max-content) max-content minmax(max-content, 1fr); column-gap: 12px;
    font-variant-numeric: tabular-nums;
}
${chart} [${TOOLTIP_ATTRIBUTE}] > [data-values] > :nth-child(3n + 1) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${chart} [${TOOLTIP_ATTRIBUTE}] > [data-values] > :not(:nth-child(3n + 1)) { text-align: right; }
`;
}
