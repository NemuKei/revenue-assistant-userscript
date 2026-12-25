import { NextReadHttpError, type NextReadTransport } from "../live/nextReadTransport";
import { createNextMonthlyProgressDataSource } from "../monthlyProgress/monthlyProgressDataSource";
import { startNextMonthlyProgressRuntime } from "../monthlyProgress/monthlyProgressRuntime";
import { createMonthlyFixtureResponse } from "./monthlyProgressFixtureData";

/**
 * Only the answers of the server are made up. Order, limits, stops and storage are those of the delivered script.
 * hold: the months wait for an event. fail / status: the month is refused. facility=other: the server names another hotel.
 */
const BATCH_DATE_KEY = "20260810";
const HOME = "/dev/fixtures/next-monthly-progress/";
const params = new URLSearchParams(window.location.search);
const requests: string[] = [];

const transport: NextReadTransport = {
    async read(request, signal) {
        if (request.kind === "facility") {
            count("facility");
            const label = document.querySelector("[data-mock-facility]")?.textContent ?? "";
            return { name: params.get("facility") === "other" ? "施設C（mock）" : label, yad_no: label.includes("B") ? "fixture-b" : "fixture" };
        }
        if (request.kind !== "monthly-booking-curve") {
            throw new Error(`Unexpected request ${request.kind}`);
        }
        const { yearMonth } = request;
        count(yearMonth);
        if (params.get("hold")?.split(",").includes(yearMonth) === true) {
            await waitForRelease(yearMonth, signal);
        }
        if (params.get("fail") === yearMonth) {
            throw new NextReadHttpError(request.kind, Number(params.get("status") ?? "500"));
        }
        return createMonthlyFixtureResponse(yearMonth, BATCH_DATE_KEY);
    }
};

startNextMonthlyProgressRuntime(document, window, {
    dataSource: createNextMonthlyProgressDataSource({ transport, windowHost: window }),
    resolveYearMonth: ({ pathname }) => {
        const month = /^(?:(\d{4})-(\d{2}))?$/u.exec(pathname.startsWith(HOME) ? pathname.slice(HOME.length) : "x");
        return month === null ? null : `${month[1] ?? "2026"}${month[2] ?? "08"}`;
    }
});

function count(name: string): void {
    requests.push(name);
    document.documentElement.setAttribute("data-mock-requests", requests.join(" "));
}

function waitForRelease(yearMonth: string, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => {
            document.documentElement.setAttribute("data-mock-aborted", yearMonth);
            reject(new DOMException("aborted", "AbortError"));
        }, { once: true });
        document.addEventListener("mock-release", () => {
            params.delete("hold");
            resolve();
        }, { once: true });
    });
}
