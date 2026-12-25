import { toCompactDateKey } from "../../curveCore";

const ROOM_BUTTON_SELECTOR = '[data-testid="booking-curve-rm-room-group-list"] li';
const ALL_ROOMS_LABEL = "全て";

export type StandardRoomChoice =
    | { status: "absent" }
    /** None or several buttons look selected, as in the middle of a change. */
    | { status: "unclear" }
    /** The label is null when the standard page shows all rooms. */
    | { status: "chosen"; label: string | null; labels: readonly string[] };

/** The standard buttons carry no state for assistive tools. The chosen one is the only one with a filled background. */
export function readStandardRoomChoice(documentHost: Document): StandardRoomChoice {
    const buttons = Array.from(documentHost.querySelectorAll<HTMLElement>(ROOM_BUTTON_SELECTOR));
    if (buttons.length === 0) {
        return { status: "absent" };
    }
    const chosen = buttons.filter(isFilled);
    const [button] = chosen;
    if (button === undefined || chosen.length > 1) {
        return { status: "unclear" };
    }
    const label = normalizeRoomLabel(button.textContent ?? "");
    return {
        status: "chosen",
        label: label === ALL_ROOMS_LABEL ? null : label,
        labels: buttons.map((item) => normalizeRoomLabel(item.textContent ?? "")).filter((item) => item !== ALL_ROOMS_LABEL)
    };
}

export function isStandardRoomButton(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(ROOM_BUTTON_SELECTOR) !== null;
}

export function normalizeRoomLabel(value: string): string {
    return value.replace(/\s+/gu, " ").trim();
}

export function isVisiblyRendered(element: HTMLElement): boolean {
    if (
        element.hidden
        || element.closest('[hidden], [aria-hidden="true"], [inert]') !== null
        || element.getClientRects().length === 0
    ) {
        return false;
    }
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    return style?.display !== "none"
        && style?.visibility !== "hidden"
        && style?.visibility !== "collapse"
        && Number(style?.opacity ?? "1") > 0;
}

function isFilled(element: HTMLElement): boolean {
    const color = element.ownerDocument.defaultView?.getComputedStyle(element).backgroundColor ?? "";
    const alpha = /^rgba\(.*,\s*([\d.]+)\)$/u.exec(color)?.[1];
    return color !== "" && color !== "transparent" && Number(alpha ?? "1") > 0.5;
}

/** As in 20260812. Null on every other page. */
export function parseAnalyzeStayDate(pathname: string): string | null {
    const date = /^\/analyze\/(\d{4}-\d{2}-\d{2})\/?$/u.exec(pathname.trim())?.[1];
    return date === undefined ? null : toCompactDateKey(date);
}
