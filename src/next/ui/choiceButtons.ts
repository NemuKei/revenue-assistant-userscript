import { NEXT_UI } from "./designTokens";

export interface Choice {
    label: string;
    value: string;
}

export interface ChoiceButtons {
    element: HTMLElement;
    show(choices: readonly Choice[], selected: string): void;
}

/** One of several, all visible. Each button carries its value in the given attribute, which the runtime reads on click. */
export function createChoiceButtons(documentHost: Document, attribute: string, name: string): ChoiceButtons {
    const element = documentHost.createElement("div");
    element.setAttribute("data-part", "choices");
    element.setAttribute("role", "group");
    element.setAttribute("aria-label", name);
    let shown = "";
    return {
        element,
        show(choices, selected) {
            const signature = JSON.stringify(choices);
            // The buttons stay as long as the choices do, so a press keeps the keyboard focus.
            if (signature !== shown) {
                shown = signature;
                element.replaceChildren(...choices.map(({ label, value }) => {
                    const button = documentHost.createElement("button");
                    button.type = "button";
                    button.setAttribute("data-part", "choice");
                    button.setAttribute(attribute, value);
                    button.textContent = label;
                    return button;
                }));
            }
            for (const button of element.children) {
                button.setAttribute("aria-pressed", String(button.getAttribute(attribute) === selected));
            }
        }
    };
}

export function getChoiceButtonStyles(hostSelector: string, width: number): string {
    const button = `${hostSelector} [data-part="choice"]`;
    return `
${hostSelector} [data-part="choices"] { display: flex; flex: none; }
${button} {
    width: ${width}px; height: ${NEXT_UI.controlHeight}px; margin-left: -1px; border: 1px solid ${NEXT_UI.line}; background: #fff;
}
${button}:first-child { margin-left: 0; border-radius: ${NEXT_UI.radius}px 0 0 ${NEXT_UI.radius}px; }
${button}:last-child { border-radius: 0 ${NEXT_UI.radius}px ${NEXT_UI.radius}px 0; }
${button}:only-child { border-radius: ${NEXT_UI.radius}px; }
${button}[aria-pressed="true"] {
    position: relative; border-color: ${NEXT_UI.accent}; background: ${NEXT_UI.selected}; color: ${NEXT_UI.accentText};
}
`;
}
