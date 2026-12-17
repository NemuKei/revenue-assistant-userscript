import type {
    BulkRankCalendarCell,
    BulkRankCalendarMetric,
    BulkRankCalendarOverviewCell,
    BulkRankCalendarStock,
    BulkRankCalendarTone,
    BulkRankCalendarWindow
} from "./bulkRankCalendarModel";
import { BULK_RANK_CALENDAR_AVERAGE_WEEKS } from "./bulkRankCalendarModel";
import type { BulkRankCalendarDomSnapshot } from "./bulkRankCalendarDom";
import {
    BULK_RANK_CALENDAR_TOOLTIP_ACTIVE_ATTRIBUTE,
    BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE,
    ensureBulkRankCalendarTooltip,
    formatBulkRankCalendarLevel,
    formatBulkRankCalendarRooms,
    formatMonthDay,
    formatShortVerdict,
    formatStayDate,
    getBulkRankCalendarTooltipStyles,
    setBulkRankCalendarTooltipContent,
    type BulkRankCalendarTooltipContent
} from "./bulkRankCalendarTooltip";

export const BULK_RANK_CALENDAR_ATTRIBUTE = "data-ra-next-bulk-rank-calendar";
export const BULK_RANK_CALENDAR_BADGE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-badge";
export const BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-legend";
const BULK_RANK_CALENDAR_PANE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-pane";
const BULK_RANK_CALENDAR_STYLE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-style";
const MISSING_VALUE = "−";

export interface BulkRankCalendarBadgePart {
    color?: string;
    label?: string;
    name: "alert" | "days" | "fill" | "growth" | "growth-long" | "growth-short" | "rank";
    text: string;
    tone?: BulkRankCalendarTone;
}

export interface BulkRankCalendarBadge {
    detail: string;
    parts: readonly BulkRankCalendarBadgePart[];
    tooltip: BulkRankCalendarTooltipContent;
}

const signatureByBadge = new WeakMap<Element, string>();

export type BulkRankCalendarMissingReason =
    | "curve-loading"
    | "no-event"
    | "outside-range"
    | "rank-error"
    | "rank-loading"
    | "ranks-stale";

export function formatBulkRankCalendarBadge(
    cell: BulkRankCalendarCell,
    curvesReady: boolean,
    windows: readonly BulkRankCalendarWindow[],
    stock: BulkRankCalendarStock | null
): BulkRankCalendarBadge {
    const tooltip: BulkRankCalendarTooltipContent = { cell, curvesReady, kind: "cell", stock, windows };
    const transition = `${cell.beforeRankName ?? MISSING_VALUE}→${cell.afterRankName ?? MISSING_VALUE}`;
    const elapsed = cell.daysAgo === 0 ? "今日" : `${cell.daysAgo}日前`;
    const heading = `前回調整: ${elapsed}（${formatMonthDay(cell.reflectedDate)}、ランク ${transition}）`;
    const usesCompactDays = cell.daysAgo >= 100 || (cell.afterRankName?.length ?? 0) > 2;
    const days = cell.daysAgo > 0 && usesCompactDays ? `${cell.daysAgo}日` : elapsed;
    if (!curvesReady) {
        return {
            detail: `${heading}\n${formatMissingReason("curve-loading")}`,
            parts: createRoomParts(days, cell.daysAgo === 0 ? MISSING_VALUE : "…", "neutral"),
            tooltip
        };
    }
    if (cell.daysAgo === 0) {
        return {
            detail: [
                heading,
                ...formatStockDetails(stock),
                "今日の調整のため、調整後の伸びはまだ比較できません",
                ...formatWindowDetails(windows)
            ].join("\n"),
            parts: createRoomParts(days, MISSING_VALUE, "neutral"),
            tooltip
        };
    }
    const growth = cell.transient.growth === null && cell.transient.average === null
        ? MISSING_VALUE
        : `${formatBulkRankCalendarRooms(cell.transient.growth, 0)}/${formatBulkRankCalendarRooms(cell.transient.average?.value ?? null, 0)}`;
    return {
        detail: [
            heading,
            ...formatStockDetails(stock),
            `個人の伸び: ${formatMetricDetail(cell.transient)}`,
            `団体込みの伸び: ${formatMetricDetail(cell.all)}`,
            ...formatWindowDetails(windows),
            `同曜日平均は直近${BULK_RANK_CALENDAR_AVERAGE_WEEKS}週の同じ残り日数の区間`
        ].join("\n"),
        parts: createRoomParts(days, growth, cell.tone),
        tooltip
    };
}

export function formatMissingBulkRankCalendarBadge(
    stayDate: string,
    reason: BulkRankCalendarMissingReason,
    /** Null while the stored curves are still being read. */
    windows: readonly BulkRankCalendarWindow[] | null,
    stock: BulkRankCalendarStock | null
): BulkRankCalendarBadge {
    const message = formatMissingReason(reason);
    return {
        detail: [
            message,
            ...formatStockDetails(stock),
            ...formatWindowDetails(windows ?? [])
        ].join("\n"),
        parts: createRoomParts("", reason === "rank-loading" ? "…" : MISSING_VALUE, "neutral"),
        tooltip: {
            heading: formatStayDate(stayDate),
            kind: "message",
            message,
            stock,
            ...(windows === null ? {} : { windows })
        }
    };
}

export function formatBulkRankCalendarOverviewBadge(
    cell: BulkRankCalendarOverviewCell,
    options: {
        curvesReady: boolean;
        missingReason: BulkRankCalendarMissingReason | null;
        palette: ReadonlyMap<string, string>;
        ranksStale: boolean;
    }
): BulkRankCalendarBadge {
    const notice = options.ranksStale
        ? formatMissingReason("ranks-stale")
        : options.missingReason === null ? null : formatMissingReason(options.missingReason);
    const rankName = options.ranksStale ? null : cell.leadRankName;
    const shortestDaysAgo = options.ranksStale ? null : cell.shortestDaysAgo;
    const rankColor = rankName === null ? undefined : options.palette.get(rankName);
    const parts: BulkRankCalendarBadgePart[] = [];
    if (rankColor !== undefined) {
        parts.push({ color: rankColor, name: "fill", text: "" });
    }
    if (!options.ranksStale && cell.hasDifferentRank) {
        parts.push({ name: "alert", text: "!" });
    }
    if (shortestDaysAgo !== null) {
        const usesCompactDays = shortestDaysAgo >= 100 || (rankName?.length ?? 0) > 2;
        parts.push({
            name: "days",
            text: shortestDaysAgo === 0 ? "今日" : `${shortestDaysAgo}日${usesCompactDays ? "" : "前"}`
        });
    }
    if (rankName !== null) {
        parts.push({ name: "rank", text: rankName });
    }
    for (const [index, window] of cell.windows.entries()) {
        parts.push({
            label: `${window.days}日`,
            name: index === 0 ? "growth-short" : "growth-long",
            text: options.curvesReady ? formatBulkRankCalendarRooms(window.transient.growth, 0) : "…",
            tone: options.curvesReady ? window.tone : "neutral"
        });
    }
    return {
        detail: [
            ...(notice === null ? [] : [notice]),
            ...(options.ranksStale ? [] : cell.rooms.map((room) => (
                `${room.roomGroupName}: ランク ${room.rankName ?? MISSING_VALUE}、前回調整 ${
                    room.daysAgo === null ? MISSING_VALUE : room.daysAgo === 0 ? "今日" : `${room.daysAgo}日前`
                }`
            ))),
            ...(options.curvesReady
                ? [...formatStockDetails(cell.stock), ...formatWindowDetails(cell.windows)]
                : [formatMissingReason("curve-loading")])
        ].join("\n"),
        parts,
        tooltip: {
            cell,
            curvesReady: options.curvesReady,
            kind: "overview",
            notice,
            showsRooms: !options.ranksStale
        }
    };
}

function formatStockDetails(stock: BulkRankCalendarStock | null): string[] {
    return stock === null ? [] : ([
        ["合計", stock.all],
        ["個人", stock.transient]
    ] as const).map(([label, level]) => (
        `今のOH室数（${label}）: ${formatBulkRankCalendarLevel(level.rooms, 0)}室 / 同曜日・同時期の平均 ${
            level.average === null
                ? MISSING_VALUE
                : `${formatBulkRankCalendarLevel(level.average.value, 1)}室（${level.average.sampleCount}件）`
        }、${formatShortVerdict(level.rooms, level.average)}`
    ));
}

function createRoomParts(
    days: string,
    growth: string,
    tone: BulkRankCalendarTone
): BulkRankCalendarBadgePart[] {
    return [{ name: "days", text: days }, { name: "growth", text: growth, tone }];
}

export function renderBulkRankCalendar(
    dom: BulkRankCalendarDomSnapshot,
    badges: ReadonlyMap<string, BulkRankCalendarBadge>
): void {
    const documentHost = dom.calendar.ownerDocument;
    ensureStyles(documentHost);
    const mode = dom.roomGroupId === null ? "overview" : "room";
    setAttribute(dom.calendar, BULK_RANK_CALENDAR_ATTRIBUTE, mode);
    setAttribute(dom.pane, BULK_RANK_CALENDAR_PANE_ATTRIBUTE, "");
    renderLegend(dom.pane, mode);
    ensureBulkRankCalendarTooltip(documentHost);
    const activeAnchors = new Set<Element>();
    for (const cell of dom.cells) {
        const badge = badges.get(cell.stayDate);
        if (badge !== undefined) {
            activeAnchors.add(cell.anchor);
            renderBadge(cell.anchor, badge);
        }
    }
    for (const element of documentHost.querySelectorAll(`[${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`)) {
        if (element.parentElement === null || !activeAnchors.has(element.parentElement)) {
            element.remove();
        }
    }
}

export function removeBulkRankCalendarArtifacts(documentHost: Document): void {
    for (const element of documentHost.querySelectorAll([
        `[${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`,
        `[${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}]`,
        `[${BULK_RANK_CALENDAR_TOOLTIP_ATTRIBUTE}]`,
        `[${BULK_RANK_CALENDAR_STYLE_ATTRIBUTE}]`
    ].join(", "))) {
        element.remove();
    }
    for (const attribute of [BULK_RANK_CALENDAR_ATTRIBUTE, BULK_RANK_CALENDAR_PANE_ATTRIBUTE]) {
        documentHost.querySelector(`[${attribute}]`)?.removeAttribute(attribute);
    }
}

function renderBadge(anchor: HTMLElement, badge: BulkRankCalendarBadge): void {
    const existing = anchor.querySelector<HTMLElement>(`:scope > [${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`);
    const signature = JSON.stringify([badge.detail, badge.parts]);
    if (existing !== null && signatureByBadge.get(existing) === signature) {
        setBulkRankCalendarTooltipContent(existing, badge.tooltip);
        return;
    }
    const documentHost = anchor.ownerDocument;
    const element = documentHost.createElement("span");
    element.setAttribute(BULK_RANK_CALENDAR_BADGE_ATTRIBUTE, "");
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", badge.detail.replaceAll("\n", "、"));
    signatureByBadge.set(element, signature);
    setBulkRankCalendarTooltipContent(element, badge.tooltip);
    for (const part of badge.parts) {
        const node = documentHost.createElement("span");
        node.setAttribute("data-part", part.name);
        node.textContent = part.text;
        if (part.tone !== undefined) {
            node.setAttribute("data-tone", part.tone);
        }
        if (part.color !== undefined) {
            node.style.backgroundColor = part.color;
        }
        if (part.label !== undefined) {
            const label = documentHost.createElement("i");
            label.textContent = part.label;
            node.prepend(label);
        }
        element.append(node);
    }
    if (existing === null) {
        anchor.append(element);
    } else {
        existing.replaceWith(element);
    }
}

function renderLegend(pane: HTMLElement, mode: "overview" | "room"): void {
    const existing = pane.querySelector(`:scope > [${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}]`);
    if (existing?.getAttribute(BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE) === mode) {
        return;
    }
    const legend = existing ?? pane.ownerDocument.createElement("span");
    legend.setAttribute(BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE, mode);
    legend.textContent = mode === "room"
        ? "白枠: 調整後の伸び/同曜日平均"
        : "青: 平均より多い　橙: 少ない";
    setBulkRankCalendarTooltipContent(legend, mode === "room"
        ? {
            heading: "白枠の見方",
            kind: "message",
            message: "左は前回調整からの個人予約の伸び、右は同じ曜日・同じ残り日数の期間の平均です。青は平均より1室以上多く、橙は1室以上少ない日です。"
        }
        : {
            heading: "すべて表示の見方",
            kind: "message",
            message: "背景色と右下の数字は先頭の部屋グループのランクで、違うランクの部屋があると「!」が付きます。左下は最も新しい調整からの日数です。白枠は全部屋の個人予約の伸びで、青は同曜日平均より1室以上多く、橙は1室以上少ない日です。"
        });
    if (existing === null) {
        pane.append(legend);
    }
}

function ensureStyles(documentHost: Document): void {
    if (documentHost.querySelector(`[${BULK_RANK_CALENDAR_STYLE_ATTRIBUTE}]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(BULK_RANK_CALENDAR_STYLE_ATTRIBUTE, "");
    const calendar = `[${BULK_RANK_CALENDAR_ATTRIBUTE}]`;
    const badge = `[${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`;
    const overview = `[${BULK_RANK_CALENDAR_ATTRIBUTE}="overview"]`;
    style.textContent = `
${calendar} { grid-template-columns: repeat(7, minmax(0, 1fr)) !important; grid-auto-rows: 81px !important; padding-bottom: 0 !important; overflow-x: hidden !important; overflow-y: auto !important; overscroll-behavior: contain; scrollbar-width: thin !important; scrollbar-color: #8a97a5 #e8edf2 !important; }
${calendar} > div:empty, ${calendar} > div:has(> a [data-testid="day"]) { height: 81px !important; }
${calendar} > div > a:has([data-testid="day"]) { position: relative; height: 80px !important; }
${calendar} > div > a:has(> ${badge}) > span:has(> [data-testid="line-clamp"]) { position: relative; top: -4px; }
${badge} { position: absolute; inset: 0; font-family: "Segoe UI", "Yu Gothic UI", Meiryo, sans-serif; white-space: nowrap; }
${badge} > [data-part="days"] { position: absolute; bottom: 15px; left: 3px; color: #333; font-size: 9px; line-height: 14px; }
${badge} > [data-part="growth"] { position: absolute; right: 2px; bottom: 1px; left: 2px; overflow: hidden; border-radius: 3px; background: #fff; color: #444; font-size: 10px; font-weight: 700; line-height: 12px; text-align: center; }
${badge} > [data-part="growth-short"], ${badge} > [data-part="growth-long"] { position: absolute; right: 2px; left: 2px; overflow: hidden; box-sizing: border-box; padding: 0 3px; border-radius: 3px; background: #fff; color: #444; font-size: 10px; font-weight: 700; line-height: 12px; text-align: right; }
${badge} > [data-part="growth-short"] { bottom: 14px; }
${badge} > [data-part="growth-long"] { bottom: 1px; }
${badge} > [data-part] > i { float: left; color: #555; font-size: 8px; font-style: normal; font-weight: 400; }
${badge} > [data-tone="stronger"] { color: #0c447c; }
${badge} > [data-tone="weaker"] { color: #8a3b12; }
${overview} > div > a { isolation: isolate; }
${overview} ${badge} > [data-part="fill"] { position: absolute; inset: 0; z-index: -1; }
${overview} ${badge} > [data-part="days"] { bottom: 27px; }
${overview} ${badge} > [data-part="rank"] { position: absolute; right: 4px; bottom: 27px; color: #333; font-size: 10px; line-height: 14px; }
${overview} ${badge} > [data-part="alert"] { position: absolute; top: 5px; right: 4px; width: 12px; height: 12px; border-radius: 6px; background: #b3261e; color: #fff; font-size: 10px; font-weight: 700; line-height: 12px; text-align: center; }
${overview} > div > a:has([data-testid="line-clamp"]) > ${badge} > :is([data-part="fill"], [data-part="rank"]) { display: none; }
${badge}[${BULK_RANK_CALENDAR_TOOLTIP_ACTIVE_ATTRIBUTE}] { box-shadow: inset 0 0 0 2px #1d5f9f; }
[${BULK_RANK_CALENDAR_PANE_ATTRIBUTE}] { position: relative; }
[${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}] { position: absolute; top: 8px; left: 32px; color: #555; font-size: 10px; line-height: 16px; white-space: nowrap; cursor: help; }
${getBulkRankCalendarTooltipStyles()}`;
    documentHost.head.append(style);
}

function formatWindowDetails(windows: readonly BulkRankCalendarWindow[]): string[] {
    return windows.map((window) => `${window.days}日前からの個人の増減: ${formatMetricDetail(window.transient)}`);
}

function formatMetricDetail(metric: BulkRankCalendarMetric): string {
    const growth = metric.growth === null ? "データ未取得" : `${formatBulkRankCalendarRooms(metric.growth, 0)}室`;
    const average = metric.average === null
        ? "件数不足"
        : `${formatBulkRankCalendarRooms(metric.average.value, 1)}室（${metric.average.sampleCount}件）`;
    return `${growth} / 同曜日平均 ${average}`;
}

function formatMissingReason(reason: BulkRankCalendarMissingReason): string {
    switch (reason) {
        case "curve-loading": return "予約の伸びを読み込んでいます";
        case "no-event": return "取得できた範囲に調整履歴がありません";
        case "outside-range": return "トップ画面に表示中の期間外のため、ランクと調整履歴がありません";
        case "rank-error": return "調整履歴を取得できませんでした";
        case "rank-loading": return "調整履歴を読み込んでいます";
        case "ranks-stale": return "反映の操作をした日です。最新のランクと調整日は、ページを再読み込みすると表示します";
    }
}

function setAttribute(element: HTMLElement, name: string, value: string): void {
    if (element.getAttribute(name) !== value) {
        element.setAttribute(name, value);
    }
}
