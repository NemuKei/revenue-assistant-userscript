import type { CurveSegment } from "../../curveCore";
import { createChoiceButtons, getChoiceButtonStyles } from "./choiceButtons";

const SEGMENTS: readonly { label: string; value: CurveSegment }[] = [
    { label: "全体", value: "all" },
    { label: "個人", value: "transient" },
    { label: "団体", value: "group" }
];

export interface SegmentButtons {
    element: HTMLElement;
    select(segment: CurveSegment): void;
}

export function createSegmentButtons(documentHost: Document, attribute: string): SegmentButtons {
    const buttons = createChoiceButtons(documentHost, attribute, "予約の区分");
    return {
        element: buttons.element,
        select(segment) {
            buttons.show(SEGMENTS, segment);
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
    return getChoiceButtonStyles(hostSelector, 64);
}
