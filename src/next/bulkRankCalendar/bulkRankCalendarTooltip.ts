import { getUtcWeekday } from "../../curveCore";
import { positionViewportTooltip } from "../analyze/viewportTooltipPosition";
import { BULK_RANK_CALENDAR_NATIVE_ID } from "./bulkRankCalendarDom";
import {
    BULK_RANK_CALENDAR_AVERAGE_WEEKS,
    type BulkRankCalendarAverage,
    type BulkRankCalendarCell,
    type BulkRankCalendarMetric,
    type BulkRankCalendarOverviewCell,
    type BulkRankCalendarStock,
    type BulkRankCalendarWindow
} from "./bulkRankCalendarModel";

export const BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-tooltip";
export const BULK_RANK_CALENDAR_TOOLTIP_ACTIVE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-active";
const TOOLTIP_GAP = 12;
const MISSING_VALUE = "−";
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export type BulkRankCalendarTooltipContent =
    | {
        cell: BulkRankCalendarCell;
        curvesReady: boolean;
        kind: "cell";
        stock: BulkRankCalendarStock | null;
        windows: readonly BulkRankCalendarWindow[];
    }
    | {
        heading: string;
        kind: "message";
        message: string;
        stock?: BulkRankCalendarStock | null;
        windows?: readonly BulkRankCalendarWindow[];
    }
    | {
        cell: BulkRankCalendarOverviewCell;
        curvesReady: boolean;
        kind: "overview";
        notice: string | null;
        showsRooms: boolean;
    };

const contentByTrigger = new WeakMap<Element, BulkRankCalendarTooltipContent>();

export function setBulkRankCalendarTooltipContent(
    trigger: Element,
    content: BulkRankCalendarTooltipContent
): void {
    contentByTrigger.set(trigger, content);
}

export interface BulkRankCalendarTooltipController {
    hide(): void;
    /** Re-resolves the active trigger after its content or element was replaced. */
    refresh(): void;
    stop(): void;
}

export function createBulkRankCalendarTooltipController(
    documentHost: Document,
    windowHost: Window,
    options: { triggerSelector: string }
): BulkRankCalendarTooltipController {
    const abortController = new AbortController();
    const listenerOptions = { capture: true, passive: true, signal: abortController.signal };
    let host: Element | null = null;
    let active: Element | null = null;

    documentHost.addEventListener("pointerover", (event) => activate(event.target), listenerOptions);
    documentHost.addEventListener("pointerout", (event) => {
        if (event.relatedTarget === null) {
            hide();
        }
    }, listenerOptions);
    documentHost.addEventListener("focusin", (event) => activate(event.target), listenerOptions);
    documentHost.addEventListener("scroll", hide, listenerOptions);
    documentHost.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            hide();
        }
    }, listenerOptions);
    windowHost.addEventListener("resize", hide, listenerOptions);

    return { hide, refresh, stop };

    function activate(target: EventTarget | null): void {
        const element = target instanceof Element ? target : null;
        const trigger = element?.closest(options.triggerSelector)
            ?? element?.closest("a")?.querySelector(`:scope > ${options.triggerSelector}`)
            ?? null;
        if (trigger === null) {
            hide();
        } else if (trigger !== active) {
            show(trigger);
        }
    }

    function refresh(): void {
        if (host === null) {
            return;
        }
        const trigger = host.matches(options.triggerSelector)
            ? host
            : host.querySelector(`:scope > ${options.triggerSelector}`);
        if (!host.isConnected || trigger === null) {
            hide();
        } else {
            show(trigger);
        }
    }

    function show(trigger: Element): void {
        const content = contentByTrigger.get(trigger);
        const tooltip = documentHost.querySelector<HTMLElement>(`[${BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE}]`);
        if (content === undefined || tooltip === null) {
            hide();
            return;
        }
        active?.removeAttribute(BULK_RANK_CALENDAR_TOOLTIP_ACTIVE_ATTRIBUTE);
        active = trigger;
        host = trigger.closest("a") ?? trigger;
        trigger.setAttribute(BULK_RANK_CALENDAR_TOOLTIP_ACTIVE_ATTRIBUTE, "");
        tooltip.replaceChildren(...createContent(documentHost, content));
        tooltip.hidden = false;
        placeTooltip(tooltip, trigger);
    }

    function hide(): void {
        if (active === null) {
            return;
        }
        active.removeAttribute(BULK_RANK_CALENDAR_TOOLTIP_ACTIVE_ATTRIBUTE);
        active = null;
        host = null;
        const tooltip = documentHost.querySelector<HTMLElement>(`[${BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE}]`);
        if (tooltip !== null) {
            tooltip.hidden = true;
        }
    }

    function stop(): void {
        hide();
        abortController.abort();
    }
}

export function ensureBulkRankCalendarTooltip(documentHost: Document): void {
    if (documentHost.querySelector(`[${BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE}]`) !== null) {
        return;
    }
    const tooltip = documentHost.createElement("div");
    tooltip.setAttribute(BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE, "");
    tooltip.setAttribute("role", "tooltip");
    // The trigger already exposes the same facts through its accessible label.
    tooltip.setAttribute("aria-hidden", "true");
    tooltip.hidden = true;
    documentHost.body.append(tooltip);
}

/** Keeps the calendar readable by preferring the space beside it over the neighbouring dates. */
function placeTooltip(tooltip: HTMLElement, trigger: Element): void {
    const viewportWidth = tooltip.ownerDocument.documentElement.clientWidth;
    const triggerRect = trigger.getBoundingClientRect();
    const calendarRect = tooltip.ownerDocument.getElementById(BULK_RANK_CALENDAR_NATIVE_ID)
        ?.getBoundingClientRect() ?? triggerRect;
    const tooltipRect = tooltip.getBoundingClientRect();
    const fitsRight = calendarRect.right + TOOLTIP_GAP * 2 + tooltipRect.width <= viewportWidth;
    const fitsLeft = calendarRect.left - TOOLTIP_GAP * 2 - tooltipRect.width >= 0;
    if (fitsRight || fitsLeft) {
        positionViewportTooltip(tooltip, {
            anchorClientX: fitsRight
                ? calendarRect.right
                : calendarRect.left - tooltipRect.width - TOOLTIP_GAP * 2,
            offset: TOOLTIP_GAP,
            preferredClientTop: triggerRect.top + (triggerRect.height - tooltipRect.height) / 2
        });
        return;
    }
    const above = triggerRect.top - TOOLTIP_GAP - tooltipRect.height;
    positionViewportTooltip(tooltip, {
        anchorClientX: triggerRect.left,
        offset: TOOLTIP_GAP,
        preferredClientTop: above >= TOOLTIP_GAP ? above : triggerRect.bottom + TOOLTIP_GAP
    });
}

function createContent(
    documentHost: Document,
    content: BulkRankCalendarTooltipContent
): HTMLElement[] {
    const element = (part: string, text = "", ...children: Element[]): HTMLElement => {
        const node = documentHost.createElement("div");
        node.setAttribute("data-part", part);
        node.textContent = text;
        node.append(...children);
        return node;
    };
    if (content.kind === "message") {
        return [
            element("header", "", element("date", content.heading)),
            element("message", content.message),
            ...createStockSection(element, content.stock ?? null),
            ...(content.windows === undefined ? [] : [
                ...createWindowSections(element, "個人予約の増減（室） / 同曜日平均", content.windows),
                createAverageNote(element)
            ])
        ];
    }
    if (content.kind === "overview") {
        return createOverviewContent(element, content);
    }
    const { cell } = content;
    const header = element(
        "header",
        "",
        element("date", formatStayDate(cell.stayDate)),
        element("elapsed", cell.daysAgo === 0 ? "今日調整" : `${cell.daysAgo}日前に調整`)
    );
    const rank = element(
        "rank",
        "",
        element("label", "ランク"),
        element("rank-name", cell.beforeRankName ?? MISSING_VALUE),
        element("arrow", "→"),
        element("rank-name", cell.afterRankName ?? MISSING_VALUE),
        element("adjusted-on", formatMonthDay(cell.reflectedDate))
    );
    if (!content.curvesReady) {
        return [header, rank, element("message", "予約の伸びを読み込んでいます")];
    }
    const stockSection = createStockSection(element, content.stock);
    const windowSections = createWindowSections(
        element,
        "個人予約の増減（室） / 同曜日平均",
        content.windows
    );
    if (cell.daysAgo === 0) {
        return [
            header,
            rank,
            ...stockSection,
            element("message", "今日の調整のため、調整後の伸びはまだ比較できません"),
            ...windowSections,
            createAverageNote(element)
        ];
    }
    const verdict = element("verdict", formatBulkRankCalendarVerdict(cell.transient));
    verdict.setAttribute("data-tone", cell.tone);
    const scale = resolveBarScale(cell.transient);
    const createBarRow = (kind: "average" | "growth", label: string, value: number | null): HTMLElement => {
        const bar = documentHost.createElement("i");
        bar.setAttribute("data-kind", kind);
        bar.setAttribute("data-tone", cell.tone);
        const end = value ?? 0;
        bar.style.left = `${((Math.min(0, end) - scale.minimum) / scale.span) * 100}%`;
        bar.style.width = `${(Math.abs(end) / scale.span) * 100}%`;
        const zero = documentHost.createElement("b");
        zero.style.left = `${(-scale.minimum / scale.span) * 100}%`;
        const row = element(
            "row",
            "",
            element("label", label),
            element("track", "", bar, zero),
            element("value", formatBulkRankCalendarRooms(value, kind === "average" ? 1 : 0))
        );
        row.setAttribute("data-kind", kind);
        return row;
    };
    return [
        header,
        rank,
        ...stockSection,
        element(
            "comparison",
            "",
            element("caption", "調整後の個人予約の伸び（室）"),
            createBarRow("growth", "調整後", cell.transient.growth),
            createBarRow("average", "同曜日平均", cell.transient.average?.value ?? null),
            verdict
        ),
        element(
            "group",
            "",
            element("label", "団体込み"),
            element("value", `${formatBulkRankCalendarRooms(cell.all.growth, 0)}（平均 ${
                formatBulkRankCalendarRooms(cell.all.average?.value ?? null, 1)
            }）`)
        ),
        ...windowSections,
        createAverageNote(element)
    ];
}

type ElementFactory = (part: string, text?: string, ...children: Element[]) => HTMLElement;

function createStockSection(
    element: ElementFactory,
    stock: BulkRankCalendarStock | null
): HTMLElement[] {
    if (stock === null) {
        return [];
    }
    return [element(
        "comparison",
        "",
        element("caption", "今のOH室数 / 同曜日・同時期の平均"),
        ...([["合計", stock.all], ["個人", stock.transient]] as const).map(([label, level]) => {
            const verdict = element("verdict", formatShortVerdict(level.rooms, level.average));
            verdict.setAttribute("data-tone", level.tone);
            return element(
                "window",
                "",
                element("label", label),
                element("value", formatBulkRankCalendarLevel(level.rooms, 0)),
                element("average", `平均 ${formatBulkRankCalendarLevel(level.average?.value ?? null, 1)}`),
                verdict
            );
        })
    )];
}

function createWindowSections(
    element: ElementFactory,
    caption: string,
    windows: readonly BulkRankCalendarWindow[]
): HTMLElement[] {
    return [
        element(
            "comparison",
            "",
            element("caption", caption),
            ...windows.map((window) => {
                const verdict = element("verdict", formatShortVerdict(window.transient.growth, window.transient.average));
                verdict.setAttribute("data-tone", window.tone);
                return element(
                    "window",
                    "",
                    element("label", `${window.days}日前`),
                    element("value", formatBulkRankCalendarRooms(window.transient.growth, 0)),
                    element("average", `平均 ${
                        formatBulkRankCalendarRooms(window.transient.average?.value ?? null, 1)
                    }`),
                    verdict
                );
            })
        ),
        element(
            "group",
            "",
            element("label", "団体込み"),
            element("value", windows.map((window) => (
                `${window.days}日 ${formatBulkRankCalendarRooms(window.all.growth, 0)}`
            )).join("　"))
        )
    ];
}

function createAverageNote(element: ElementFactory): HTMLElement {
    return element("note", `平均は直近${BULK_RANK_CALENDAR_AVERAGE_WEEKS}週・同じ残り日数で計算`);
}

function createOverviewContent(
    element: ElementFactory,
    content: Extract<BulkRankCalendarTooltipContent, { kind: "overview" }>
): HTMLElement[] {
    const { cell } = content;
    const nodes = [element(
        "header",
        "",
        element("date", formatStayDate(cell.stayDate)),
        element("elapsed", !content.showsRooms || cell.shortestDaysAgo === null
            ? ""
            : cell.shortestDaysAgo === 0 ? "最短 今日調整" : `最短 ${cell.shortestDaysAgo}日前に調整`)
    )];
    if (content.notice !== null) {
        nodes.push(element("message", content.notice));
    }
    if (content.showsRooms && cell.rooms.some((room) => room.rankName !== null || room.daysAgo !== null)) {
        nodes.push(element("rooms", "", ...cell.rooms.map((room) => {
            const rank = element("rank-name", room.rankName ?? MISSING_VALUE);
            if (room.rankName !== null && cell.leadRankName !== null && room.rankName !== cell.leadRankName) {
                rank.setAttribute("data-different", "");
            }
            return element(
                "room",
                "",
                element("label", room.roomGroupName),
                element("value", room.daysAgo === null
                    ? MISSING_VALUE
                    : room.daysAgo === 0 ? "今日" : `${room.daysAgo}日前`),
                rank
            );
        })));
    }
    if (!content.curvesReady) {
        return [...nodes, element("message", "予約の伸びを読み込んでいます")];
    }
    return [
        ...nodes,
        ...createStockSection(element, cell.stock),
        ...createWindowSections(element, "全部屋の個人予約の増減（室） / 同曜日平均", cell.windows),
        createAverageNote(element)
    ];
}

export function formatShortVerdict(
    value: number | null,
    average: BulkRankCalendarAverage | null
): string {
    if (value === null || average === null) {
        return "比較不可";
    }
    const difference = value - average.value;
    return Math.abs(difference) < 1
        ? "平均並み"
        : `${Math.abs(difference).toFixed(1)}室${difference > 0 ? "多い" : "少ない"}`;
}

export function formatBulkRankCalendarVerdict(metric: BulkRankCalendarMetric): string {
    if (metric.growth === null) {
        return "伸びのデータが未取得です";
    }
    if (metric.average === null) {
        return "平均を出せる件数がありません";
    }
    const difference = metric.growth - metric.average.value;
    return Math.abs(difference) < 1
        ? "平均並み（差は1室未満）"
        : `平均より${Math.abs(difference).toFixed(1)}室${difference > 0 ? "多い" : "少ない"}`;
}

/** Rooms on hand are totals, so they carry no sign. */
export function formatBulkRankCalendarLevel(value: number | null, fractionDigits: number): string {
    return value === null ? MISSING_VALUE : value.toFixed(fractionDigits);
}

export function formatBulkRankCalendarRooms(value: number | null, fractionDigits: number): string {
    if (value === null) {
        return MISSING_VALUE;
    }
    const text = Math.abs(value).toFixed(fractionDigits);
    return Number(text) === 0 ? text : `${value > 0 ? "+" : "-"}${text}`;
}

export function formatStayDate(value: string): string {
    const weekday = WEEKDAYS[getUtcWeekday(value) ?? -1];
    return `${formatMonthDay(value)}${weekday === undefined ? "" : `（${weekday}）`}`;
}

export function formatMonthDay(value: string): string {
    return `${Number(value.slice(4, 6))}/${Number(value.slice(6, 8))}`;
}

function resolveBarScale(metric: BulkRankCalendarMetric): { minimum: number; span: number } {
    const values = [0, metric.growth ?? 0, metric.average?.value ?? 0];
    const minimum = Math.min(...values);
    return { minimum, span: Math.max(1, Math.max(...values) - minimum) };
}

export function getBulkRankCalendarTooltipStyles(): string {
    const root = `[${BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE}]`;
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
${root} { position: fixed; z-index: 2147483000; box-sizing: border-box; width: 272px; max-width: 272px; padding: 14px 16px 12px; border: 1px solid #c9d5e1; border-radius: 10px; background: #fff; box-shadow: 0 10px 28px rgba(20, 40, 62, .24); color: #1d2f41; font: 13px/1.5 "Segoe UI", "Yu Gothic UI", Meiryo, sans-serif; pointer-events: none; }
${root}[hidden] { display: none; }
${part("header")} { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
${part("date")} { font-size: 16px; font-weight: 700; }
${part("elapsed")} { font-weight: 700; }
${part("rank")} { display: flex; align-items: center; gap: 6px; margin-top: 4px; color: #4d6175; }
${part("rank-name")} { min-width: 26px; box-sizing: border-box; padding: 0 6px; border-radius: 4px; background: #eaf0f6; color: #1d2f41; font-weight: 700; text-align: center; }
${part("adjusted-on")} { margin-left: auto; }
${part("message")} { margin-top: 10px; padding-top: 10px; border-top: 1px solid #e1e8ef; color: #3c5166; }
${part("comparison")} { margin-top: 10px; padding-top: 10px; border-top: 1px solid #e1e8ef; }
${part("caption")} { color: #4d6175; font-size: 12px; }
${part("row")} { display: grid; grid-template-columns: 66px minmax(0, 1fr) 46px; align-items: center; gap: 8px; min-height: 26px; }
${part("row")} > [data-part="label"] { white-space: nowrap; }
${part("row")} > [data-part="value"] { font-size: 15px; font-variant-numeric: tabular-nums; text-align: right; }
${part("row")}[data-kind="growth"] > [data-part="value"] { font-size: 20px; font-weight: 700; line-height: 26px; }
${part("track")} { position: relative; height: 10px; }
${part("track")} > i { position: absolute; top: 0; bottom: 0; border-radius: 2px; background: #a9b6c3; }
${part("track")} > i[data-kind="growth"] { background: #5f7286; }
${part("track")} > i[data-kind="growth"][data-tone="stronger"] { background: #2575c4; }
${part("track")} > i[data-kind="growth"][data-tone="weaker"] { background: #cf6a22; }
${part("track")} > b { position: absolute; top: -4px; bottom: -4px; width: 1px; background: #7d8fa1; }
${part("verdict")} { margin-top: 6px; padding: 4px 8px; border-radius: 5px; background: #eef2f6; color: #33475b; font-weight: 700; text-align: center; }
${part("verdict")}[data-tone="stronger"] { background: #e3effb; color: #0c447c; }
${part("verdict")}[data-tone="weaker"] { background: #fcebdf; color: #82370f; }
${part("rooms")} { margin-top: 10px; padding-top: 8px; border-top: 1px solid #e1e8ef; }
${part("room")} { display: grid; grid-template-columns: minmax(0, 1fr) auto 34px; align-items: center; gap: 10px; min-height: 23px; }
${part("room")} > [data-part="label"] { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${part("room")} > [data-part="value"] { color: #3c5166; font-variant-numeric: tabular-nums; }
${part("rank-name")}[data-different] { background: #fbe3e1; color: #8c1d18; }
${part("window")} { display: grid; grid-template-columns: 40px 40px minmax(0, 1fr) 76px; align-items: center; gap: 6px; min-height: 27px; }
${part("window")} > [data-part="value"] { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; text-align: right; }
${part("window")} > [data-part="average"] { color: #3c5166; font-variant-numeric: tabular-nums; white-space: nowrap; }
${part("window")} > [data-part="verdict"] { margin: 0; box-sizing: border-box; padding: 2px 4px; font-size: 12px; white-space: nowrap; }
${part("group")} { display: flex; justify-content: space-between; margin-top: 8px; color: #3c5166; font-variant-numeric: tabular-nums; }
${part("note")} { margin-top: 4px; color: #566a7d; font-size: 11px; }
`;
}
