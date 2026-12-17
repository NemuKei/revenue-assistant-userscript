import assert from "node:assert/strict";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const pageContext = await importBundledTypeScript(
    "../src/next/live/liveTopPageContext.ts",
    import.meta.url
);
const transportModule = await importBundledTypeScript(
    "../src/next/live/nextReadTransport.ts",
    import.meta.url
);

const budgetCalls = [];
const session = transportModule.createNextReadSession({
    read(request) {
        budgetCalls.push(request);
        return Promise.resolve({});
    }
}, new AbortController().signal);
await session.read({ kind: "facility" });
assert.throws(
    () => session.read({ kind: "facility" }),
    /budget exceeded/u,
    "duplicate request kinds must fail before reaching transport"
);
assert.equal(budgetCalls.length, 1);

const responsePhaseEvents = [];
const responsePhaseNowValues = [10, 16, 20, 23];
let responseTextReadCount = 0;
let responseJsonReadCount = 0;
const browserTransport = transportModule.createBrowserNextReadTransport({
    fetch: async () => ({
        json: async () => {
            responseJsonReadCount += 1;
            return { unexpected: true };
        },
        ok: true,
        status: 200,
        text: async () => {
            responseTextReadCount += 1;
            return '{"yad_no":"fixture"}';
        }
    }),
    location: { origin: "https://example.test" },
    performance: {
        now() {
            return responsePhaseNowValues.shift() ?? 23;
        }
    }
});
assert.deepEqual(
    await browserTransport.read(
        { kind: "facility" },
        new AbortController().signal,
        {
            recordPhase(phase, elapsedMs) {
                responsePhaseEvents.push({ elapsedMs, phase });
            }
        }
    ),
    { yad_no: "fixture" }
);
assert.equal(responseTextReadCount, 1, "diagnostic reads must use one text body read");
assert.equal(responseJsonReadCount, 0, "diagnostic reads must not consume the response body twice");
assert.deepEqual(responsePhaseEvents, [
    { elapsedMs: 6, phase: "responseRead" },
    { elapsedMs: 3, phase: "responseParse" }
]);

let fallbackJsonReadCount = 0;
const fallbackBrowserTransport = transportModule.createBrowserNextReadTransport({
    fetch: async () => ({
        json: async () => {
            fallbackJsonReadCount += 1;
            return { yad_no: "fallback" };
        },
        ok: true,
        status: 200
    }),
    location: { origin: "https://example.test" }
});
assert.deepEqual(
    await fallbackBrowserTransport.read(
        { kind: "facility" },
        new AbortController().signal
    ),
    { yad_no: "fallback" },
    "callers without diagnostics must retain the existing response.json path"
);
assert.equal(fallbackJsonReadCount, 1);

assert.equal(
    pageContext.parseLiveAsOfDate({ body: { innerText: "更新日なし" } }),
    null,
    "as-of must not fall back to today"
);
assert.equal(
    pageContext.parseLiveAsOfDate({ body: { innerText: "最終データ更新: 2026年2月29日" } }),
    null,
    "invalid dates must fail closed"
);

assert.equal(
    pageContext.parseLiveAsOfDate({ body: { innerText: "最終データ更新: 2026年7月22日" } }),
    "20260722"
);

const settingsPayload = {
    suggest_output_current_settings: [{
        stay_date: "20260812",
        rm_room_groups: [{
            rm_room_group_id: "room-1",
            rm_room_group_name: "Fixture room",
            remaining_num_room: 3,
            max_num_room: 10
        }]
    }]
};
assert.equal(pageContext.parseLiveCurrentSettings(settingsPayload), settingsPayload);

const invalidCurrentSettingsPayloads = [
    { suggest_output_current_settings: [null] },
    {
        suggest_output_current_settings: [{
            stay_date: "20260812",
            rm_room_groups: [null]
        }]
    },
    {
        suggest_output_current_settings: [{
            stay_date: "20260812",
            rm_room_groups: [{
                rm_room_group_id: 42,
                rm_room_group_name: "Fixture room",
                remaining_num_room: 3,
                max_num_room: 10
            }]
        }]
    },
    {
        suggest_output_current_settings: [{
            stay_date: "20260812",
            rm_room_groups: { rm_room_group_id: "room-1" }
        }]
    }
];


for (const invalidPayload of invalidCurrentSettingsPayloads) {
    assert.equal(
        pageContext.parseLiveCurrentSettings(invalidPayload),
        null,
        "invalid array members must fail at the payload boundary"
    );
}

console.log("Next data source checks passed");
