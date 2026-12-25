import type { NextFacilityContext } from "../facilityContext";
import {
    hasLiveFacilityContextLabel,
    readLiveFacilityContextHints
} from "../live/liveCalendarDomAdapter";

/** Hands on the facility that one part of the page has confirmed, so another part needs no request for it. */
export interface FacilityRelay {
    announce(stayDate: string, facility: NextFacilityContext): void;
    /** Waits until the facility the page shows is confirmed for the stay date. Null after an abort. */
    read(stayDate: string, signal: AbortSignal): Promise<NextFacilityContext | null>;
}

export function createFacilityRelay(documentHost: Document): FacilityRelay {
    let latest: { facility: NextFacilityContext; stayDate: string } | null = null;
    const waiting = new Set<() => void>();
    const find = (stayDate: string): NextFacilityContext | null => (
        latest !== null
        && latest.stayDate === stayDate
        // The page may show another facility by now.
        && hasLiveFacilityContextLabel(readLiveFacilityContextHints(documentHost), latest.facility.facilityLabel)
            ? latest.facility
            : null
    );
    return {
        announce(stayDate, facility) {
            latest = { facility, stayDate };
            for (const check of [...waiting]) {
                check();
            }
        },
        read: (stayDate, signal) => new Promise((resolve) => {
            const settle = (facility: NextFacilityContext | null): void => {
                waiting.delete(check);
                signal.removeEventListener("abort", handleAbort);
                resolve(facility);
            };
            const check = (): void => {
                const facility = find(stayDate);
                if (facility !== null) {
                    settle(facility);
                }
            };
            const handleAbort = (): void => {
                settle(null);
            };
            if (signal.aborted) {
                resolve(null);
                return;
            }
            waiting.add(check);
            signal.addEventListener("abort", handleAbort);
            check();
        })
    };
}
