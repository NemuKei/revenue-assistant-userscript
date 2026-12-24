import type { CurveSegment } from "../../curveCore";
import { NEXT_UI } from "./designTokens";

const SEGMENTS: readonly { label: string; value: CurveSegment }[] = [
    { label: "全体", value: "all" },
    { label: "個人", value: "transient" },
    { label: "団体", value: "group" }
];

export interface SegmentButtons {
    element: HTMLElement;
    select(segment: CurveSegment): void;
}

/** Each button carries its segment in the given attribute, which the runtime reads on click. */
export function createSegmentButtons(documentHost: Document, attribute: string): SegmentButtons {
    const element = documentHost.createElement("div");
    element.setAttribute("data-part", "segments");
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", "予約の区分");
    const buttons = SEGMENTS.map(({ label, value }) => {
        const button = documentHost.createElement("button");
        button.type = "button";
        button.setAttribute("data-part", "segment");
        button.setAttribute(attribute, value);
        button.textContent = label;
        return button;
    });
    element.append(...buttons);
    return {
        element,
        select(segment) {
            for (const button of buttons) {
                button.setAttribute("aria-pressed", String(button.getAttribute(attribute) === segment));
            }
        }
    };
}

export function getSegmentLabel(segment: CurveSegment): string {
    return SEGMENTS.find((item) => item.value === segment)?.label ?? "";
}

export function parseSegment(value: string | null | undefined): CurveSegment | null {
    return SEGMENTS.find((item) => item.value === value)?.value ?? null;
}

export function getSegmentButtonStyles(hostSelector: string): string {
    const button = `${hostSelector} [data-part="segment"]`;
    return `
${hostSelector} [data-part="segments"] { display: flex; flex: none; }
${button} {
    width: 64px; height: ${NEXT_UI.controlHeight}px; margin-left: -1px; border: 1px solid ${NEXT_UI.line}; background: #fff;
}
${button}:first-child { margin-left: 0; border-radius: ${NEXT_UI.radius}px 0 0 ${NEXT_UI.radius}px; }
${button}:last-child { border-radius: 0 ${NEXT_UI.radius}px ${NEXT_UI.radius}px 0; }
${button}[aria-pressed="true"] {
    position: relative; border-color: ${NEXT_UI.accent}; background: ${NEXT_UI.selected}; color: ${NEXT_UI.accentText};
}
`;
}
