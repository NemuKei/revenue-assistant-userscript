import { positionViewportTooltip } from "../analyze/viewportTooltipPosition";
import { NEXT_UI } from "./designTokens";

/** Holds the explanation of an element. The same sentence must also be part of its accessible name. */
export const TEXT_TOOLTIP_TRIGGER_ATTRIBUTE = "data-ra-next-tip";
export const TEXT_TOOLTIP_ATTRIBUTE = "data-ra-next-text-tooltip";
/** For triggers side by side, so moving the pointer over them does not cover what is read. */
export const TEXT_TOOLTIP_DELAY_ATTRIBUTE = "data-ra-next-tip-delay";

const VIEWPORT_OFFSET = 8;
const TRIGGER_GAP = 6;
const DELAY_MS = 400;

/** Explains the hovered or focused trigger inside the host. The tooltip is removed together with the host. */
export function attachTextTooltip(host: HTMLElement): void {
    const tooltip = host.ownerDocument.createElement("div");
    tooltip.setAttribute(TEXT_TOOLTIP_ATTRIBUTE, "");
    tooltip.setAttribute("role", "tooltip");
    tooltip.setAttribute("aria-hidden", "true");
    tooltip.hidden = true;
    host.append(tooltip);

    /** The trigger that is explained now or after the delay. */
    let active: Element | null = null;
    let timer: number | undefined;
    const hide = (): void => {
        host.ownerDocument.defaultView?.clearTimeout(timer);
        active = null;
        tooltip.hidden = true;
    };
    const show = (event: Event): void => {
        const trigger = event.target instanceof Element
            ? event.target.closest(`[${TEXT_TOOLTIP_TRIGGER_ATTRIBUTE}]`)
            : null;
        const text = trigger?.getAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE) ?? "";
        if (trigger !== null && trigger === active && (tooltip.hidden || tooltip.textContent === text)) {
            return;
        }
        hide();
        if (trigger === null || text === "") {
            return;
        }
        active = trigger;
        if (event.type === "pointerover" && trigger.hasAttribute(TEXT_TOOLTIP_DELAY_ATTRIBUTE)) {
            timer = host.ownerDocument.defaultView?.setTimeout(() => {
                showFor(trigger);
            }, DELAY_MS);
        } else {
            showFor(trigger);
        }
    };
    const showFor = (trigger: Element): void => {
        const text = trigger.getAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE) ?? "";
        if (text === "" || !trigger.isConnected) {
            return;
        }
        tooltip.textContent = text;
        tooltip.hidden = false;
        const box = trigger.getBoundingClientRect();
        positionViewportTooltip(tooltip, {
            anchorClientX: box.left - VIEWPORT_OFFSET,
            offset: VIEWPORT_OFFSET,
            preferredClientTop: box.bottom + TRIGGER_GAP
        });
    };
    host.addEventListener("pointerover", show);
    host.addEventListener("pointerleave", hide);
    host.addEventListener("focusin", show);
    host.addEventListener("focusout", hide);
    host.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
            hide();
        }
    });
}

/** Only a name that is cut needs its full text. This depends on the page width, so it is decided on demand. */
export function explainCutNames(host: HTMLElement, nameSelector: string, textSelector = ""): void {
    const explain = (event: Event): void => {
        const name = event.target instanceof Element ? event.target.closest<HTMLElement>(nameSelector) : null;
        if (name === null) {
            return;
        }
        const text = textSelector === "" ? name : name.querySelector<HTMLElement>(textSelector) ?? name;
        if (text.scrollWidth > text.clientWidth) {
            name.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, text.textContent);
        } else {
            name.removeAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE);
        }
    };
    host.addEventListener("pointerover", explain);
    host.addEventListener("focusin", explain);
}

export function getTextTooltipStyles(hostSelector: string): string {
    return `
${hostSelector} [${TEXT_TOOLTIP_ATTRIBUTE}] {
    position: fixed; z-index: 11; box-sizing: border-box; width: max-content; max-width: 280px;
    padding: 6px 10px; border: 1px solid ${NEXT_UI.line}; border-radius: ${NEXT_UI.radius}px; background: #fff;
    box-shadow: 0 4px 8px rgba(204, 204, 204, .5); color: ${NEXT_UI.ink}; font-size: 12px; font-weight: 400;
    line-height: 18px; text-align: left; white-space: normal; pointer-events: none;
}
${hostSelector} [${TEXT_TOOLTIP_ATTRIBUTE}][hidden] { display: none; }
`;
}
