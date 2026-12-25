import { NEXT_UI } from "../ui/designTokens";
import { setCell, type CellContent } from "../ui/tableCell";
import { PACE_LABEL } from "./bookingCurveTables";

export const ROOM_CHANGES_HEIGHT = 28;
/** Room for the number of rooms, too. Without it the four changes always fit beside the standard heading. */
const COUNT_FROM_WIDTH = 330;

/** The row of a room type in the list above the cards, without what the standard card shows itself. */
export interface RoomChanges {
    /** As in 1日 and +2. */
    changes: readonly { content: CellContent; name: string }[];
    count: CellContent;
    pace: CellContent;
    rank: CellContent;
    /** As in 個人. */
    segmentName: string;
}

/** Hands the rows of the list on to the place beside each card, so nothing is read or worked out twice. */
export interface RoomChangesRelay {
    announce(changes: ReadonlyMap<HTMLElement, RoomChanges>): void;
    read(card: HTMLElement): RoomChanges | null;
    subscribe(listener: () => void): () => void;
}

export interface RoomChangesLine {
    readonly element: HTMLElement;
    render(changes: RoomChanges | null, width: number): void;
}

export function createRoomChangesRelay(): RoomChangesRelay {
    let latest: ReadonlyMap<HTMLElement, RoomChanges> = new Map();
    const listeners = new Set<() => void>();
    return {
        announce(changes) {
            latest = changes;
            for (const listener of listeners) {
                listener();
            }
        },
        read: (card) => latest.get(card) ?? null,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        }
    };
}

/** One line in the height of the standard heading. What does not fit is left out from the end, but never a change. */
export function createRoomChangesLine(documentHost: Document, roomLabel: string): RoomChangesLine {
    const element = documentHost.createElement("div");
    element.setAttribute("data-part", "changes");
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", `${roomLabel}の予約の増減`);
    const facts = new Map<string, { fact: HTMLElement; name: HTMLElement; value: HTMLElement }>();
    const show = (kind: "change" | "count" | "pace" | "rank", name: string, content: CellContent | null): void => {
        const key = kind === "change" ? name : kind;
        let shown = facts.get(key);
        if (shown === undefined) {
            const create = (part: string): HTMLElement => {
                const child = documentHost.createElement("span");
                child.setAttribute("data-part", part);
                return child;
            };
            shown = { fact: create("fact"), name: create("fact-name"), value: create("fact-value") };
            shown.fact.setAttribute("data-kind", kind);
            shown.fact.append(shown.name, shown.value);
            facts.set(key, shown);
            element.append(shown.fact);
        }
        if (shown.name.textContent !== name) {
            shown.name.textContent = name;
        }
        setCell(shown.value, content ?? { text: "" });
        shown.fact.hidden = content === null;
    };
    const unlessBlank = (content: CellContent): CellContent | null => (
        content.pending === true || content.text !== "" ? content : null
    );
    return {
        element,
        render(changes, width) {
            element.style.width = `${width}px`;
            element.toggleAttribute("data-compact", width < COUNT_FROM_WIDTH);
            if (changes === null) {
                return;
            }
            // The name also says whose changes follow, so it stays when the number has no room or is on the card.
            show("count", changes.segmentName, width < COUNT_FROM_WIDTH ? { text: "" } : changes.count);
            for (const { content, name } of changes.changes) {
                show("change", name, content);
            }
            show("rank", "前回調整", unlessBlank(changes.rank));
            show("pace", PACE_LABEL, unlessBlank(changes.pace));
        }
    };
}

export function getRoomChangesStyles(root: string): string {
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
${part("changes")} {
    display: flex; flex-wrap: wrap; gap: 0 16px; height: ${ROOM_CHANGES_HEIGHT}px; overflow: hidden;
    line-height: ${ROOM_CHANGES_HEIGHT}px; white-space: nowrap; font-variant-numeric: tabular-nums;
}
${part("changes")}[data-compact] { column-gap: 6px; }
${part("fact")} { display: inline-flex; flex: none; align-items: baseline; gap: 4px; }
${part("fact-name")} { color: ${NEXT_UI.sub}; font-size: 12px; }
/* The values of all cards stand below each other. */
${part("fact")}[data-kind="count"] { min-width: 54px; }
${part("changes")}[data-compact] [data-kind="count"] { min-width: 0; }
${part("fact")}[data-kind="change"] > [data-part="fact-value"] { min-width: 29px; }
${part("changes")}[data-compact] [data-kind="change"] > [data-part="fact-value"] { min-width: 24px; }
${part("fact-value")} > [data-part="placeholder"] { width: 24px; }
`;
}
