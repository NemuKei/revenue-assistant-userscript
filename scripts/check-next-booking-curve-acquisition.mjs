import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

const coordinatorSource = await readFile(
    new URL("../src/next/bookingCurve/bookingCurveAcquisitionCoordinator.ts", import.meta.url),
    "utf8"
);
const runtimeSource = await readFile(
    new URL("../src/next/bookingCurve/bookingCurveAcquisitionRuntime.ts", import.meta.url),
    "utf8"
);
const model = await importBundledTypeScript(
    "../src/next/bookingCurve/bookingCurveAcquisitionModel.ts",
    import.meta.url
);
const contractModule = await importBundledTypeScript(
    "../src/bookingCurveRawSourceContract.ts",
    import.meta.url
);
const legacySeedModule = await importBundledTypeScript(
    "../src/next/bookingCurve/bookingCurveLegacySeedReader.ts",
    import.meta.url
);
const storeModule = await importBundledTypeScript(
    "../src/next/bookingCurve/bookingCurveSourceStore.ts",
    import.meta.url
);
const coordinatorModule = await importBundledTypeScript(
    "../src/next/bookingCurve/bookingCurveAcquisitionCoordinator.ts",
    import.meta.url
);
const runtimeModule = await importBundledTypeScript(
    "../src/next/bookingCurve/bookingCurveAcquisitionRuntime.ts",
    import.meta.url
);
const transportModule = await importBundledTypeScript(
    "../src/next/live/nextReadTransport.ts",
    import.meta.url
);

assert.equal(model.NEXT_BOOKING_CURVE_BOOTSTRAP_REQUEST_LIMIT, 800);
assert.equal(model.NEXT_BOOKING_CURVE_DAILY_REQUEST_LIMIT, 200);
assert.equal(model.NEXT_BOOKING_CURVE_REQUEST_INTERVAL_MS, 50);
assert.equal(model.NEXT_BOOKING_CURVE_CONCURRENCY, 20);
assert.equal(model.NEXT_BOOKING_CURVE_INTERACTIVE_REQUEST_INTERVAL_MS, 35);
assert.equal(model.NEXT_BOOKING_CURVE_INTERACTIVE_CONCURRENCY, 20);
assert.match(
    coordinatorSource,
    /const NEXT_BOOKING_CURVE_BOOTSTRAP_COVERAGE_THRESHOLD = 0\.8;/u
);
assert.match(
    runtimeSource,
    /if \(surface\.kind === "analyze"\) \{[\s\S]*?setRuntimeState\("foreground-only"\);\s*return;\s*\}[\s\S]*void loadContext\([\s\S]*calendarSummary\?\.setContext\(context\)[\s\S]*ensureVisibleHotelCurrent\([\s\S]*await options\.coordinator\.startBackground\(context\);/u,
    "Analyze must neither repeat the context reads owned by its data source nor start the Top planner"
);
assert.equal(
    runtimeModule.NEXT_BOOKING_CURVE_ACQUISITION_OBSERVED_ATTRIBUTES.includes("data-testid"),
    true,
    "calendar date attribute replacement must trigger visible-range reconciliation"
);
assert.equal(storeModule.NEXT_BOOKING_CURVE_SOURCE_RETENTION_LIMIT, 4_096);
assert.equal(
    runtimeModule.formatNextBookingCurveAcquisitionState({
        errorCount: 0,
        mode: "bootstrap",
        processedCount: 800,
        requestCount: 800,
        skippedCount: 0,
        status: "complete",
        stopReason: null,
        storedCount: 800,
        totalCount: 800
    }),
    "今回分完了 800/800（保存 800・重複回避 0・エラー 0・残りは次回確認）",
    "bounded bootstrap completion must not imply that every source is ready"
);
assert.equal(
    runtimeModule.formatNextBookingCurveAcquisitionState({
        errorCount: 0,
        mode: "daily-delta",
        processedCount: 0,
        requestCount: 0,
        skippedCount: 0,
        status: "complete",
        stopReason: null,
        storedCount: 0,
        totalCount: 0
    }),
    "完了 0/0（保存 0・重複回避 0・エラー 0）"
);

const roomScopes = [
    { key: "hotel", kind: "hotel", roomGroupId: null },
    { key: "room:a", kind: "roomGroup", roomGroupId: "a" },
    { key: "room:b", kind: "roomGroup", roomGroupId: "b" }
];
const context = {
    asOfDate: "20260723",
    facilityId: "yad:fixture",
    roomScopes,
    visibleStayDates: ["20260723", "20260724", "20260725"]
};
assert.equal(
    runtimeModule.shouldPrioritizeNextVisibleHotelCurrent(null, context),
    false,
    "the initial calendar context must stay inside the existing Top background budget"
);
assert.equal(
    runtimeModule.shouldPrioritizeNextVisibleHotelCurrent(context, {
        ...context,
        visibleStayDates: [...context.visibleStayDates].reverse()
    }),
    false,
    "DOM order alone must not be treated as month navigation"
);
assert.equal(
    runtimeModule.shouldPrioritizeNextVisibleHotelCurrent(context, {
        ...context,
        visibleStayDates: ["20261001", "20261002"]
    }),
    true,
    "a visible-range change in the same facility and as-of context must use finite foreground"
);
assert.equal(
    runtimeModule.shouldPrioritizeNextVisibleHotelCurrent(context, {
        ...context,
        facilityId: "yad:other",
        visibleStayDates: ["20261001", "20261002"]
    }),
    false,
    "facility changes must start a fresh bounded background context"
);
const backgroundTasks = model.buildNextBookingCurveBackgroundTasks(context);
assert.equal(
    backgroundTasks.filter((task) => task.role === "current").length,
    9,
    "bootstrap must include visible stay dates across hotel and all confirmed room scopes"
);
assert.deepEqual(
    backgroundTasks
        .filter((task) => task.role === "current")
        .slice(0, context.visibleStayDates.length)
        .map((task) => ({ scope: task.scope, stayDate: task.stayDate })),
    context.visibleStayDates.map((stayDate) => ({ scope: "hotel", stayDate })),
    "Top background must fill every visible hotel date before room-level current"
);
assert.equal(
    backgroundTasks.some((task) => task.role === "recent-reference"),
    true,
    "bootstrap must include bounded hotel recent-reference sources"
);
assert.equal(new Set(backgroundTasks.map((task) => task.sourceKey)).size, backgroundTasks.length);
const visibleHotelTasks = model.buildNextBookingCurveVisibleHotelCurrentTasks({
    ...context,
    visibleStayDates: ["20260725", "invalid", "20260723", "20260725"]
});
assert.deepEqual(
    visibleHotelTasks.map((task) => ({
        role: task.role,
        roomGroupId: task.roomGroupId,
        stayDate: task.stayDate
    })),
    [
        { role: "current", roomGroupId: null, stayDate: "20260723" },
        { role: "current", roomGroupId: null, stayDate: "20260725" }
    ],
    "month navigation foreground must contain only normalized visible hotel current tasks"
);

const recentCandidates = model.getNextRecentReferenceCandidateStayDates("20260812", "20260723");
assert.equal(recentCandidates.length >= 63 && recentCandidates.length <= 65, true);
assert.equal(recentCandidates.every((stayDate) => stayDate >= "20260424" && stayDate <= "20270718"), true);
assert.equal(
    recentCandidates.some((stayDate) => stayDate > "20261021"),
    true,
    "long lead-time reference ticks require bounded sources beyond as-of +90 days"
);
assert.equal(
    recentCandidates.every((stayDate) => new Date(
        Date.UTC(
            Number(stayDate.slice(0, 4)),
            Number(stayDate.slice(4, 6)) - 1,
            Number(stayDate.slice(6, 8))
        )
    ).getUTCDay() === 3),
    true,
    "recent reference keeps the target weekday without a separate +/-7 or +/-14 queue"
);
const seasonalCandidates = model.getNextSeasonalReferenceCandidateStayDates("20260812");
assert.equal(seasonalCandidates.length, 8);
assert.equal(
    seasonalCandidates.every((stayDate) => (
        (stayDate.startsWith("202508") || stayDate.startsWith("202408"))
        && new Date(
            Date.UTC(
                Number(stayDate.slice(0, 4)),
                Number(stayDate.slice(4, 6)) - 1,
                Number(stayDate.slice(6, 8))
            )
        ).getUTCDay() === 3
    )),
    true,
    "seasonal reference is limited to the target weekday in the previous two matching months"
);
const selectedRoomReferenceTasks = model.buildNextBookingCurveReferenceTasks({
    context,
    scopeKey: "room:a",
    targetStayDate: "20260812"
});
assert.equal(
    selectedRoomReferenceTasks.filter((task) => task.role === "seasonal-reference").length,
    seasonalCandidates.length,
    "the selected Analyze scope lazily adds only its bounded seasonal sources"
);
assert.equal(
    backgroundTasks.some((task) => task.role === "seasonal-reference"),
    false,
    "calendar background bootstrap must not prefetch seasonal sources"
);

const compactResponse = model.compactNextBookingCurveResponse({
    stay_date: "2026-07-23",
    max_room_count: 30,
    secret_field: "must-not-survive",
    booking_curve: [{
        date: "2026-07-22",
        all: { this_year_room_sum: 12, this_year_sales_sum: 999_999 },
        transient: { this_year_room_sum: 10, this_year_adr: 99_999 },
        group: { this_year_room_sum: 2, customer_name: "must-not-survive" }
    }]
}, "20260723");
assert.notEqual(compactResponse, null);
assert.deepEqual(compactResponse, {
    stay_date: "20260723",
    max_room_count: 30,
    booking_curve: [{
        date: "2026-07-22",
        all: { this_year_room_sum: 12 },
        transient: { this_year_room_sum: 10 },
        group: { this_year_room_sum: 2 }
    }]
});
assert.equal(
    model.compactNextBookingCurveResponse(
        { stay_date: "20260724", booking_curve: [] },
        "20260723"
    ),
    null
);
assert.equal(
    model.compactNextBookingCurveResponse({
        stay_date: "20260723",
        booking_curve: Array.from({ length: 513 }, () => ({ date: "2026-07-22" }))
    }, "20260723"),
    null
);

const currentTask = model.buildNextBookingCurveCurrentTasks({
    context,
    scopeKeys: ["room:a"],
    stayDate: "20260723"
})[0];
assert.notEqual(currentTask, undefined);
const freshRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: compactResponse,
    task: currentTask
});
assert.equal(storeModule.isNextBookingCurveSourceRecord(freshRecord), true);
assert.equal(freshRecord.firstObservedAsOfDate, "20260723");
assert.equal(freshRecord.landing, null);
assert.equal(model.isNextBookingCurveRecordUsable(freshRecord, "20260723"), true);
assert.equal(model.isNextBookingCurveRecordUsable(freshRecord, "20260724"), false);
assert.equal(
    selectDueTasks({
        asOfDate: "20260723",
        existingRecords: [freshRecord],
        limit: 10,
        tasks: [currentTask]
    }).length,
    0
);
const classicSeedRecords = legacySeedModule.buildNextBookingCurveLegacySeedRecords({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    records: [
        buildClassicRawSourceRecord({
            asOfDate: "20260722",
            facilityId: context.facilityId,
            fetchedAt: "2026-07-22T01:00:00.000Z",
            response: compactResponse,
            task: currentTask
        }),
        buildClassicRawSourceRecord({
            asOfDate: "20260723",
            facilityId: context.facilityId,
            fetchedAt: "2026-07-23T01:00:00.000Z",
            response: {
                ...compactResponse,
                secret_field: "must-not-survive"
            },
            task: currentTask
        }),
        buildClassicRawSourceRecord({
            asOfDate: "20260723",
            facilityId: "yad:other",
            fetchedAt: "2026-07-23T01:00:00.000Z",
            response: compactResponse,
            task: currentTask
        }),
        {
            ...buildClassicRawSourceRecord({
                asOfDate: "20260723",
                facilityId: context.facilityId,
                fetchedAt: "2026-07-23T01:00:00.000Z",
                response: compactResponse,
                task: currentTask
            }),
            schemaVersion: "booking_curve_raw_source:v1"
        }
    ],
    tasks: [currentTask]
});
assert.equal(classicSeedRecords.length, 1);
assert.equal(classicSeedRecords[0].asOfDate, "20260723");
assert.equal(classicSeedRecords[0].sourceKey, currentTask.sourceKey);
assert.equal("secret_field" in classicSeedRecords[0].response, false);
assert.equal(storeModule.isNextBookingCurveSourceRecord(classicSeedRecords[0]), true);
assert.equal(
    selectDueTasks({
        asOfDate: "20260723",
        existingRecords: classicSeedRecords,
        limit: 10,
        tasks: [currentTask]
    }).length,
    0,
    "a compatible Classic source must satisfy the same-day Next acquisition plan"
);
const overdueRecord = {
    ...freshRecord,
    asOfDate: "20260701",
    firstObservedAsOfDate: "20260701",
    recordKey: storeModule.buildNextBookingCurveRecordKey(freshRecord.sourceKey, "20260701"),
    cacheKey: freshRecord.cacheKey.replace("asOf:20260723", "asOf:20260701")
};
assert.equal(
    selectDueTasks({
        asOfDate: "20260723",
        existingRecords: [overdueRecord],
        limit: 10,
        tasks: [currentTask]
    }).length,
    1
);
const completedTask = {
    ...currentTask,
    query: "date=20260722&rm_room_group_id=a",
    sourceKey: storeModule.buildNextBookingCurveSourceKey({
        facilityId: context.facilityId,
        roomGroupId: "a",
        scope: "roomGroup",
        stayDate: "20260722"
    }),
    stayDate: "20260722"
};
const completedRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: {
        stay_date: "20260722",
        booking_curve: [{
            date: "2026-07-22",
            all: { this_year_room_sum: 9 },
            transient: { this_year_room_sum: 7 },
            group: { this_year_room_sum: 2 }
        }]
    },
    task: completedTask
});
assert.deepEqual(completedRecord.response.booking_curve, []);
assert.deepEqual(completedRecord.landing, {
    all: 9,
    group: 2,
    observedAsOfDate: "20260723",
    transient: 7
});
const completedClassicSeed = legacySeedModule.buildNextBookingCurveLegacySeedRecords({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    records: [buildClassicRawSourceRecord({
        asOfDate: "20260723",
        facilityId: context.facilityId,
        fetchedAt: "2026-07-23T01:00:00.000Z",
        response: {
            stay_date: "20260722",
            booking_curve: [{
                date: "2026-07-22",
                all: { this_year_room_sum: 9 },
                transient: { this_year_room_sum: 7 },
                group: { this_year_room_sum: 2 }
            }]
        },
        task: completedTask
    })],
    tasks: [completedTask]
})[0];
assert.notEqual(completedClassicSeed, undefined);
assert.deepEqual(
    completedClassicSeed.response.booking_curve,
    [],
    "a post-stay Classic source must not recreate an exact zero-day point"
);
assert.deepEqual(completedClassicSeed.landing, completedRecord.landing);
assert.equal(model.isNextBookingCurveRecordUsable(completedRecord, "20260820"), true);
assert.equal(
    selectDueTasks({
        asOfDate: "20260820",
        existingRecords: [completedRecord],
        limit: 10,
        tasks: [completedTask]
    }).length,
    0,
    "a completed source with a separate landing is never age-refreshed"
);

const futureTask = {
    ...currentTask,
    query: "date=20260725&rm_room_group_id=a",
    sourceKey: storeModule.buildNextBookingCurveSourceKey({
        facilityId: context.facilityId,
        roomGroupId: "a",
        scope: "roomGroup",
        stayDate: "20260725"
    }),
    stayDate: "20260725"
};
const firstFutureRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: {
        stay_date: "20260725",
        booking_curve: [
            {
                date: "2026-07-22",
                all: { this_year_room_sum: 4 },
                transient: { this_year_room_sum: 3 },
                group: { this_year_room_sum: 1 }
            },
            {
                date: "2026-07-23",
                all: { this_year_room_sum: 5 },
                transient: { this_year_room_sum: 4 },
                group: { this_year_room_sum: 1 }
            }
        ]
    },
    task: futureTask
});
const appendedFutureRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260724",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-24T01:00:00.000Z",
    previousRecord: firstFutureRecord,
    response: {
        stay_date: "20260725",
        booking_curve: [
            {
                date: "2026-07-22",
                all: { this_year_room_sum: 99 },
                transient: { this_year_room_sum: 99 },
                group: { this_year_room_sum: 99 }
            },
            {
                date: "2026-07-23",
                all: { this_year_room_sum: 98 },
                transient: { this_year_room_sum: 98 },
                group: { this_year_room_sum: 98 }
            },
            {
                date: "2026-07-24",
                all: { this_year_room_sum: 7 },
                transient: { this_year_room_sum: 5 },
                group: { this_year_room_sum: 2 }
            }
        ]
    },
    task: futureTask
});
assert.deepEqual(
    appendedFutureRecord.response.booking_curve?.map((point) => [
        point.date,
        point.all?.this_year_room_sum
    ]),
    [
        ["2026-07-22", 4],
        ["2026-07-23", 5],
        ["2026-07-24", 7]
    ],
    "past observations stay immutable and only the missing tail is appended"
);
assert.equal(appendedFutureRecord.firstObservedAsOfDate, "20260723");

const stayDayNullRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: futureTask.stayDate,
    facilityId: context.facilityId,
    fetchedAt: "2026-07-25T01:00:00.000Z",
    response: {
        stay_date: futureTask.stayDate,
        booking_curve: [{
            date: "2026-07-25",
            all: { this_year_room_sum: 8 },
            transient: { this_year_room_sum: null },
            group: { this_year_room_sum: 2 }
        }]
    },
    task: futureTask
});
const postStayLandingRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260726",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-26T01:00:00.000Z",
    previousRecord: stayDayNullRecord,
    response: {
        stay_date: futureTask.stayDate,
        booking_curve: [{
            date: "2026-07-25",
            all: { this_year_room_sum: 10 },
            transient: { this_year_room_sum: 7 },
            group: { this_year_room_sum: 3 }
        }]
    },
    task: futureTask
});
assert.equal(
    postStayLandingRecord.response.booking_curve?.[0]?.transient?.this_year_room_sum,
    null,
    "post-stay landing data must not fill a missing exact zero-day segment"
);
assert.equal(postStayLandingRecord.landing?.transient, 7);

const laggingFutureRecord = {
    ...firstFutureRecord,
    response: {
        ...firstFutureRecord.response,
        booking_curve: firstFutureRecord.response.booking_curve?.slice(0, 1)
    }
};
const appendedLaggingTailRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260724",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-24T01:00:00.000Z",
    previousRecord: laggingFutureRecord,
    response: {
        stay_date: "20260725",
        booking_curve: [
            {
                date: "2026-07-22",
                all: { this_year_room_sum: 99 },
                transient: { this_year_room_sum: 99 },
                group: { this_year_room_sum: 99 }
            },
            {
                date: "2026-07-23",
                all: { this_year_room_sum: 5 },
                transient: { this_year_room_sum: 4 },
                group: { this_year_room_sum: 1 }
            },
            {
                date: "2026-07-24",
                all: { this_year_room_sum: 7 },
                transient: { this_year_room_sum: 5 },
                group: { this_year_room_sum: 2 }
            }
        ]
    },
    task: futureTask
});
assert.deepEqual(
    appendedLaggingTailRecord.response.booking_curve?.map((point) => [
        point.date,
        point.all?.this_year_room_sum
    ]),
    [
        ["2026-07-22", 4],
        ["2026-07-23", 5],
        ["2026-07-24", 7]
    ],
    "a late-arriving tail is appended after the last stored observation date, not the prior source as-of"
);

const interiorGapRecord = {
    ...appendedFutureRecord,
    response: {
        ...appendedFutureRecord.response,
        booking_curve: appendedFutureRecord.response.booking_curve?.filter((point) => point.date !== "2026-07-23")
    }
};
const filledInteriorGapRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260724",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-24T02:00:00.000Z",
    previousRecord: interiorGapRecord,
    response: {
        stay_date: "20260725",
        booking_curve: [
            {
                date: "2026-07-22",
                all: { this_year_room_sum: 99 },
                transient: { this_year_room_sum: 99 },
                group: { this_year_room_sum: 99 }
            },
            {
                date: "2026-07-23",
                all: { this_year_room_sum: 5 },
                transient: { this_year_room_sum: 4 },
                group: { this_year_room_sum: 1 }
            },
            {
                date: "2026-07-24",
                all: { this_year_room_sum: 98 },
                transient: { this_year_room_sum: 98 },
                group: { this_year_room_sum: 98 }
            }
        ]
    },
    task: futureTask
});
assert.deepEqual(
    filledInteriorGapRecord.response.booking_curve?.map((point) => [
        point.date,
        point.all?.this_year_room_sum
    ]),
    [
        ["2026-07-22", 4],
        ["2026-07-23", 5],
        ["2026-07-24", 7]
    ],
    "a later cumulative response fills an interior gap without overwriting stored observations"
);

const explicitNullTask = {
    ...futureTask,
    query: "date=20260804&rm_room_group_id=a",
    sourceKey: storeModule.buildNextBookingCurveSourceKey({
        facilityId: context.facilityId,
        roomGroupId: "a",
        scope: "roomGroup",
        stayDate: "20260804"
    }),
    stayDate: "20260804"
};
const explicitNullGapRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: {
        stay_date: explicitNullTask.stayDate,
        max_room_count: 10,
        booking_curve: [
            {
                date: "2026-07-20",
                all: { this_year_room_sum: 2 },
                transient: { this_year_room_sum: 1 },
                group: { this_year_room_sum: 1 }
            },
            {
                date: "2026-07-21",
                all: { this_year_room_sum: null },
                transient: { this_year_room_sum: null },
                group: { this_year_room_sum: 0 }
            },
            {
                date: "2026-07-22",
                all: { this_year_room_sum: 4 },
                transient: { this_year_room_sum: 3 },
                group: { this_year_room_sum: 1 }
            },
            {
                date: "2026-07-23",
                all: { this_year_room_sum: 5 },
                transient: { this_year_room_sum: 4 },
                group: { this_year_room_sum: 1 }
            }
        ]
    },
    task: explicitNullTask
});
assert.deepEqual(
    model.selectNextBookingCurveGapRepairTasks({
        asOfDate: "20260723",
        existingRecords: [explicitNullGapRecord],
        limit: 10,
        tasks: [explicitNullTask]
    }),
    [explicitNullTask],
    "a visible current source with an explicit null between finite observations needs one repair"
);
const offTickNullRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: {
        stay_date: explicitNullTask.stayDate,
        booking_curve: [
            {
                date: "2026-07-19",
                all: { this_year_room_sum: 2 },
                transient: { this_year_room_sum: 1 },
                group: { this_year_room_sum: 1 }
            },
            {
                date: "2026-07-20",
                all: { this_year_room_sum: null },
                transient: { this_year_room_sum: null },
                group: { this_year_room_sum: 0 }
            },
            {
                date: "2026-07-21",
                all: { this_year_room_sum: 4 },
                transient: { this_year_room_sum: 3 },
                group: { this_year_room_sum: 1 }
            }
        ]
    },
    task: explicitNullTask
});
assert.equal(
    model.selectNextBookingCurveGapRepairTasks({
        asOfDate: "20260723",
        existingRecords: [offTickNullRecord],
        limit: 10,
        tasks: [explicitNullTask]
    }).length,
    0,
    "an interior null that is not selected by a visible lead-time tick must not add a request"
);
const tailNullRecord = {
    ...explicitNullGapRecord,
    response: {
        ...explicitNullGapRecord.response,
        booking_curve: explicitNullGapRecord.response.booking_curve?.map((point) => (
            point.date === "2026-07-23"
                ? {
                    ...point,
                    all: { this_year_room_sum: null },
                    transient: { this_year_room_sum: null }
                }
                : point.date === "2026-07-21"
                    ? {
                        ...point,
                        all: { this_year_room_sum: 3 },
                        transient: { this_year_room_sum: 2 }
                    }
                    : point
        ))
    }
};
assert.equal(
    model.selectNextBookingCurveGapRepairTasks({
        asOfDate: "20260723",
        existingRecords: [tailNullRecord],
        limit: 10,
        tasks: [explicitNullTask]
    }).length,
    0,
    "a null tail without a later finite observation must remain visible without a repair request"
);
assert.equal(
    model.selectNextBookingCurveGapRepairTasks({
        asOfDate: "20260723",
        existingRecords: [explicitNullGapRecord],
        limit: 10,
        tasks: [{ ...explicitNullTask, role: "recent-reference" }]
    }).length,
    0,
    "reference sources must not enter the current-only repair path"
);
const repairedExplicitNullRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T02:00:00.000Z",
    mergeMode: "repair-internal-gaps",
    previousRecord: explicitNullGapRecord,
    response: {
        stay_date: explicitNullTask.stayDate,
        max_room_count: 99,
        booking_curve: [
            {
                date: "2026-07-19",
                all: { this_year_room_sum: 1 },
                transient: { this_year_room_sum: 1 },
                group: { this_year_room_sum: 0 }
            },
            {
                date: "2026-07-20",
                all: { this_year_room_sum: 99 },
                transient: { this_year_room_sum: 99 },
                group: { this_year_room_sum: 99 }
            },
            {
                date: "2026-07-21",
                all: { this_year_room_sum: 3 },
                transient: { this_year_room_sum: 2 },
                group: { this_year_room_sum: 99 }
            },
            {
                date: "2026-07-22",
                all: { this_year_room_sum: 98 },
                transient: { this_year_room_sum: 98 },
                group: { this_year_room_sum: 98 }
            }
        ]
    },
    task: explicitNullTask
});
assert.deepEqual(
    repairedExplicitNullRecord.response.booking_curve?.map((point) => [
        point.date,
        point.all?.this_year_room_sum,
        point.transient?.this_year_room_sum,
        point.group?.this_year_room_sum
    ]),
    [
        ["2026-07-20", 2, 1, 1],
        ["2026-07-21", 3, 2, 0],
        ["2026-07-22", 4, 3, 1],
        ["2026-07-23", 5, 4, 1]
    ],
    "repair mode must fill only missing same-date segments and keep finite values and dates immutable"
);
assert.equal(repairedExplicitNullRecord.response.max_room_count, 10);
const orphanRepairTask = {
    ...explicitNullTask,
    query: "date=20260804&rm_room_group_id=orphan",
    roomGroupId: "orphan",
    scopeKey: "room:orphan",
    sourceKey: storeModule.buildNextBookingCurveSourceKey({
        facilityId: context.facilityId,
        roomGroupId: "orphan",
        scope: "roomGroup",
        stayDate: explicitNullTask.stayDate
    })
};
const orphanGapRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: explicitNullGapRecord.response,
    task: orphanRepairTask
});
const orphanRepairRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T02:00:00.000Z",
    mergeMode: "repair-internal-gaps",
    previousRecord: orphanGapRecord,
    response: repairedExplicitNullRecord.response,
    task: orphanRepairTask
});
assert.equal(
    storeModule.isNextBookingCurveGapRepairReplacement(
        explicitNullGapRecord,
        repairedExplicitNullRecord
    ),
    true,
    "the store must accept a monotonic same-record null-to-finite replacement"
);
const finiteOverwriteRepairRecord = {
    ...repairedExplicitNullRecord,
    fetchedAt: "2026-07-23T03:00:00.000Z",
    response: {
        ...repairedExplicitNullRecord.response,
        booking_curve: repairedExplicitNullRecord.response.booking_curve?.map((point) => (
            point.date === "2026-07-20"
                ? { ...point, all: { this_year_room_sum: 999 } }
                : point
        ))
    }
};
assert.equal(
    storeModule.isNextBookingCurveGapRepairReplacement(
        explicitNullGapRecord,
        finiteOverwriteRepairRecord
    ),
    false,
    "a repair replacement must reject any finite-value overwrite"
);

const storeBrowser = await launchStoreFixtureBrowser();
try {
    const page = await storeBrowser.newPage();
    await page.route("http://booking-curve-store.test/", async (route) => {
        await route.fulfill({
            body: "<!doctype html><html><body></body></html>",
            contentType: "text/html",
            status: 200
        });
    });
    await page.goto("http://booking-curve-store.test/");
    const bundle = await build({
        bundle: true,
        format: "iife",
        platform: "browser",
        stdin: {
            contents: `
                import { createNextBookingCurveLegacySeedReader } from "./src/next/bookingCurve/bookingCurveLegacySeedReader.ts";
                import { createBrowserNextBookingCurveSourceStore } from "./src/next/bookingCurve/bookingCurveSourceStore.ts";
                globalThis.__createBookingCurveStore = () => createBrowserNextBookingCurveSourceStore(window);
                globalThis.__createLegacySeedReader = createNextBookingCurveLegacySeedReader;
            `,
            loader: "ts",
            resolveDir: projectRoot,
            sourcefile: "booking-curve-store-browser-fixture.ts"
        },
        target: "chrome120",
        write: false
    });
    const browserBundle = bundle.outputFiles[0]?.text;
    assert.notEqual(browserBundle, undefined);
    await page.addScriptTag({ content: browserBundle });
    const browserStoreResult = await page.evaluate(async ({ invalid, orphan, previous, repaired }) => {
        const store = globalThis.__createBookingCurveStore();
        const skippedMissing = await store.addAndPrune(
            [orphan],
            { mode: "repair-internal-gaps" }
        );
        const missingAfterRepair = await store.readLatestBySourceKeys([orphan.sourceKey]);
        const added = await store.addAndPrune([previous]);
        const updated = await store.addAndPrune(
            [repaired],
            { mode: "repair-internal-gaps" }
        );
        const afterRepair = (await store.readLatestBySourceKeys([previous.sourceKey]))[0];
        const rejected = await store.addAndPrune(
            [invalid],
            { mode: "repair-internal-gaps" }
        );
        const afterRejectedOverwrite = (
            await store.readLatestBySourceKeys([previous.sourceKey])
        )[0];
        return {
            added,
            afterRejectedOverwrite,
            afterRepair,
            missingAfterRepair,
            rejected,
            skippedMissing,
            updated
        };
    }, {
        invalid: finiteOverwriteRepairRecord,
        orphan: orphanRepairRecord,
        previous: explicitNullGapRecord,
        repaired: repairedExplicitNullRecord
    });
    assert.deepEqual(browserStoreResult.skippedMissing, {
        addedCount: 0,
        deletedCount: 0,
        updatedCount: 0
    });
    assert.deepEqual(
        browserStoreResult.missingAfterRepair,
        [],
        "repair mode must never create a record when the transaction has no existing target"
    );
    assert.deepEqual(browserStoreResult.added, {
        addedCount: 1,
        deletedCount: 0,
        updatedCount: 0
    });
    assert.deepEqual(browserStoreResult.updated, {
        addedCount: 0,
        deletedCount: 0,
        updatedCount: 1
    });
    assert.equal(
        browserStoreResult.afterRepair.response.booking_curve
            ?.find((point) => point.date === "2026-07-21")
            ?.transient?.this_year_room_sum,
        2,
        "the real IndexedDB owner must persist the bounded null-to-finite replacement"
    );
    assert.equal(browserStoreResult.rejected.updatedCount, 0);
    assert.equal(
        browserStoreResult.afterRejectedOverwrite.response.booking_curve
            ?.find((point) => point.date === "2026-07-20")
            ?.all?.this_year_room_sum,
        2,
        "the real IndexedDB owner must reject a finite-value overwrite"
    );
    await verifyAcquisitionRuntime(storeBrowser);
    const retentionResult = await page.evaluate(async ({ limit, template }) => {
        const store = globalThis.__createBookingCurveStore();
        const buildRecord = (stayDate, asOfDate) => {
            const sourceKey = template.sourceKey.replace(/stayDate:\d{8}/u, `stayDate:${stayDate}`);
            return {
                ...template,
                asOfDate,
                recordKey: `${sourceKey}|asOf:${asOfDate}|schema:${template.schemaVersion}`,
                sourceKey,
                stayDate
            };
        };
        const stayDates = Array.from({ length: limit }, (_, index) => (
            new Date(Date.UTC(2020, 0, 1 + index)).toISOString().slice(0, 10).replaceAll("-", "")
        ));
        const database = await new Promise((resolve, reject) => {
            const request = globalThis.indexedDB.open("revenue-assistant-next-booking-curve-sources");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        await new Promise((resolve, reject) => {
            const transaction = database.transaction("booking-curve-sources", "readwrite");
            const objectStore = transaction.objectStore("booking-curve-sources");
            objectStore.clear();
            stayDates.forEach((stayDate, index) => {
                objectStore.put(buildRecord(stayDate, index === 1 ? "20260701" : "20260720"));
            });
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(transaction.error);
        });
        database.close();
        let valueCursorCount = 0;
        const openCursor = globalThis.IDBIndex.prototype.openCursor;
        globalThis.IDBIndex.prototype.openCursor = function (...args) {
            valueCursorCount += 1;
            return openCursor.apply(this, args);
        };
        const added = await store.addAndPrune([buildRecord("20991231", "20260722")]);
        const addValueCursorCount = valueCursorCount;
        valueCursorCount = 0;
        const keyFor = (stayDate) => buildRecord(stayDate, "20260720").sourceKey;
        const headers = await store.readLatestHeaders(template.facilityId, [
            keyFor(stayDates[0]), keyFor(stayDates[1]), keyFor("20991231"), keyFor("20991230")
        ]);
        globalThis.IDBIndex.prototype.openCursor = openCursor;
        return { added, addValueCursorCount, headers, headerValueCursorCount: valueCursorCount, stayDates: stayDates.slice(0, 2) };
    }, {
        limit: storeModule.NEXT_BOOKING_CURVE_SOURCE_RETENTION_LIMIT,
        template: explicitNullGapRecord
    });
    assert.deepEqual(retentionResult.added, { addedCount: 1, deletedCount: 1, updatedCount: 0 });
    assert.equal(
        retentionResult.addValueCursorCount,
        1,
        "adding at the retention limit must load only the written source, not every stored curve"
    );
    assert.equal(retentionResult.headerValueCursorCount, 0, "planning headers must not load stored curves");
    assert.deepEqual(
        retentionResult.headers.map((header) => [header.asOfDate, header.hasLanding]).sort(),
        [["20260720", true], ["20260722", false]],
        "the oldest source as-of must be pruned and missing sources must stay absent"
    );
    const [oneByOne, together] = await page.evaluate(async ({ limit, template }) => {
        const store = globalThis.__createBookingCurveStore();
        const dayAfter = (from, days) => (
            new Date(Date.UTC(from, 0, 1 + days)).toISOString().slice(0, 10).replaceAll("-", "")
        );
        const buildRecord = (facilityId, stayDate, asOfDate) => {
            const sourceKey = template.sourceKey
                .replace(/stayDate:\d{8}/u, `stayDate:${stayDate}`)
                .replace(template.facilityId, facilityId);
            return {
                ...template,
                asOfDate,
                facilityId,
                recordKey: `${sourceKey}|asOf:${asOfDate}|schema:${template.schemaVersion}`,
                sourceKey,
                stayDate
            };
        };
        const open = () => new Promise((resolve, reject) => {
            const request = globalThis.indexedDB.open("revenue-assistant-next-booking-curve-sources");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const run = async (facilityId, write) => {
            const database = await open();
            await new Promise((resolve, reject) => {
                const transaction = database.transaction("booking-curve-sources", "readwrite");
                const objectStore = transaction.objectStore("booking-curve-sources");
                for (let index = 0; index < limit; index += 1) {
                    objectStore.put(buildRecord(facilityId, dayAfter(2020, index), `202607${10 + (index % 11)}`));
                }
                transaction.oncomplete = resolve;
                transaction.onerror = () => reject(transaction.error);
            });
            // Ten new days, five known days with a newer as-of and one that is stored already.
            const added = [
                ...Array.from({ length: 10 }, (_, index) => buildRecord(facilityId, dayAfter(2040, index), "20260722")),
                ...Array.from({ length: 5 }, (_, index) => buildRecord(facilityId, dayAfter(2020, index * 7), "20260722")),
                buildRecord(facilityId, dayAfter(2020, 10), "20260720")
            ];
            const results = await write(added);
            const keys = await new Promise((resolve, reject) => {
                const request = database.transaction("booking-curve-sources", "readonly")
                    .objectStore("booking-curve-sources").index("facility").getAllKeys(facilityId);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            database.close();
            const sum = (name) => results.reduce((total, result) => total + result[name], 0);
            return {
                addedCount: sum("addedCount"),
                deletedCount: sum("deletedCount"),
                keys: keys.map((key) => key.replace(facilityId, "facility"))
            };
        };
        return [
            await run("yad:one-by-one", async (records) => {
                const results = [];
                for (const record of records) {
                    results.push(await store.addAndPrune([record]));
                }
                return results;
            }),
            await run("yad:together", async (records) => [await store.addAndPrune(records)])
        ];
    }, {
        limit: storeModule.NEXT_BOOKING_CURVE_SOURCE_RETENTION_LIMIT,
        template: explicitNullGapRecord
    });
    assert.equal(oneByOne.keys.length, storeModule.NEXT_BOOKING_CURVE_SOURCE_RETENTION_LIMIT);
    assert.equal(oneByOne.addedCount, 15);
    assert.deepEqual(together, oneByOne, "writing sources together must leave the same store as writing them one by one");
    await verifyClassicSearchLoadsOnlyWhatIsNeeded(page);
} finally {
    await storeBrowser.close();
}

assert.deepEqual(
    storeModule.parseNextBookingCurveRecordKey(explicitNullGapRecord.recordKey),
    storeModule.toNextBookingCurveSourceHeader(explicitNullGapRecord),
    "record keys must carry the same planning facts as the stored record"
);
assert.equal(
    storeModule.parseNextBookingCurveRecordKey(explicitNullGapRecord.recordKey.replace(/schema:.*/u, "schema:old")),
    null,
    "another schema must not count as a usable source"
);

const longLeadReferenceTask = model.buildNextBookingCurveReferenceTasks({
    context,
    scopeKey: "room:a",
    targetStayDate: "20260812"
}).at(-1);
assert.notEqual(longLeadReferenceTask, undefined);
assert.equal(longLeadReferenceTask.role, "recent-reference");
const longLeadReferenceRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: {
        stay_date: longLeadReferenceTask.stayDate,
        booking_curve: []
    },
    task: longLeadReferenceTask
});
assert.equal(
    selectDueTasks({
        asOfDate: "20260724",
        existingRecords: [longLeadReferenceRecord],
        limit: 10,
        tasks: [longLeadReferenceTask]
    }).length,
    0,
    "a reference source is not refreshed daily before another configured lead-time tick is observable"
);
assert.equal(
    selectDueTasks({
        asOfDate: "20260820",
        existingRecords: [longLeadReferenceRecord],
        limit: 10,
        tasks: [longLeadReferenceTask]
    }).length,
    1,
    "a reference source becomes due when the next configured lead-time tick is observable"
);

const seasonalReferenceTask = selectedRoomReferenceTasks.find((task) => (
    task.role === "seasonal-reference"
));
assert.notEqual(seasonalReferenceTask, undefined);
const completedSeasonalReferenceRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: "20260723",
    facilityId: context.facilityId,
    fetchedAt: "2026-07-23T01:00:00.000Z",
    response: {
        stay_date: seasonalReferenceTask.stayDate,
        booking_curve: [{
            date: seasonalReferenceTask.stayDate,
            all: { this_year_room_sum: 9 },
            transient: { this_year_room_sum: 7 },
            group: { this_year_room_sum: 2 }
        }]
    },
    task: seasonalReferenceTask
});
assert.notEqual(completedSeasonalReferenceRecord.landing, null);
assert.equal(
    selectDueTasks({
        asOfDate: "20260820",
        existingRecords: [completedSeasonalReferenceRecord],
        limit: 10,
        tasks: [seasonalReferenceTask]
    }).length,
    0,
    "a seasonal past source with landing evidence is reused without age-based refresh"
);

const olderSameSource = {
    ...freshRecord,
    asOfDate: "20260722",
    fetchedAt: "2026-07-22T01:00:00.000Z",
    recordKey: storeModule.buildNextBookingCurveRecordKey(freshRecord.sourceKey, "20260722")
};
assert.deepEqual(
    storeModule.selectNextBookingCurveSourcePruneKeys([olderSameSource, freshRecord]),
    new Set([olderSameSource.recordKey])
);

const inMemoryRecords = [];
const fakeStore = {
    async addAndPrune(records) {
        let addedCount = 0;
        for (const record of records) {
            if (!inMemoryRecords.some((item) => item.recordKey === record.recordKey)) {
                inMemoryRecords.push(record);
                addedCount += 1;
            }
        }
        return { addedCount, deletedCount: 0 };
    },
    async readLatestBySourceKeys(sourceKeys) {
        return sourceKeys.flatMap((sourceKey) => {
            const record = inMemoryRecords
                .filter((item) => item.sourceKey === sourceKey)
                .sort((left, right) => right.asOfDate.localeCompare(left.asOfDate))[0];
            return record === undefined ? [] : [record];
        });
    }
};
const requests = [];
const fakeWindow = {
    clearTimeout,
    navigator: { locks: undefined },
    setTimeout
};
const legacySeedStoreRecords = [];
const legacySeedRequests = [];
let legacySeedReadCount = 0;
const legacySeedCoordinator = createCoordinator({
    legacySeedReader: {
        async readLatest() {
            legacySeedReadCount += 1;
            return classicSeedRecords;
        }
    },
    now: () => new Date("2026-07-23T03:00:00.000Z"),
    store: {
        async addAndPrune(records) {
            legacySeedStoreRecords.push(...records);
            return { addedCount: records.length, deletedCount: 0 };
        },
        async readLatestBySourceKeys(sourceKeys) {
            return legacySeedStoreRecords.filter((record) => sourceKeys.includes(record.sourceKey));
        }
    },
    transport: {
        async read(request) {
            legacySeedRequests.push(request);
            return {
                stay_date: request.stayDate,
                booking_curve: [{
                    date: "2026-07-23",
                    all: { this_year_room_sum: 6 },
                    transient: { this_year_room_sum: 5 },
                    group: { this_year_room_sum: 1 }
                }]
            };
        }
    },
    windowHost: fakeWindow
});
const legacySeedContext = {
    ...context,
    roomScopes: [roomScopes[1]],
    visibleStayDates: ["20260723"]
};
const signal = new AbortController().signal;
await legacySeedCoordinator.ensureCurrent({
    context: legacySeedContext,
    signal,
    stayDate: "20260723"
});
assert.equal(legacySeedRequests.length, 0, "same-day Classic seed must avoid a duplicate GET");
assert.equal(legacySeedStoreRecords.length, 0, "read-through seeding must not bulk-copy Classic data");
assert.equal(
    (await legacySeedCoordinator.readLatest([currentTask.sourceKey])).length,
    1,
    "a compatible Classic seed must remain available to the current UI without a bulk copy"
);
await legacySeedCoordinator.ensureCurrent({
    context: { ...legacySeedContext, asOfDate: "20260724" },
    signal,
    stayDate: "20260723"
});
assert.equal(legacySeedRequests.length, 1, "the next day must request only the missing tail");
assert.equal(legacySeedStoreRecords.length, 1, "a fetched delta promotes the source into the Next store");
assert.equal(legacySeedStoreRecords[0].firstObservedAsOfDate, "20260723");
assert.equal(
    legacySeedReadCount,
    2,
    "the legacy range is evaluated once per acquisition context, not once per stored delta"
);
legacySeedCoordinator.stop();

const coordinator = createCoordinator({
    now: () => new Date("2026-07-23T03:00:00.000Z"),
    store: fakeStore,
    transport: {
        async read(request) {
            requests.push(request);
            return {
                stay_date: request.stayDate,
                booking_curve: [{
                    date: "2026-07-23",
                    all: { this_year_room_sum: 5 },
                    transient: { this_year_room_sum: 4 },
                    group: { this_year_room_sum: 1 }
                }]
            };
        }
    },
    windowHost: fakeWindow
});
const oneScopeContext = { ...context, roomScopes: [roomScopes[0]], visibleStayDates: ["20260723"] };
const storedSourceEvents = [];
const unsubscribeStoredSources = coordinator.subscribeStored((event) => {
    storedSourceEvents.push(event);
});
await coordinator.ensureCurrent({
    context: oneScopeContext,
    signal,
    stayDate: "20260723"
});
await coordinator.ensureCurrent({
    context: oneScopeContext,
    signal,
    stayDate: "20260723"
});
assert.deepEqual(requests, [{
    kind: "booking-curve",
    roomGroupId: null,
    stayDate: "20260723"
}]);
assert.equal(inMemoryRecords.length, 1, "exact current record must be reused without another GET");
assert.deepEqual(
    storedSourceEvents,
    [{ scopeKey: "hotel", stayDate: "20260723" }],
    "a stored source must identify only the scope that needs an Analyze refresh"
);
const nextDayContext = { ...oneScopeContext, asOfDate: "20260724" };
await coordinator.ensureCurrent({
    context: nextDayContext,
    signal,
    stayDate: "20260723"
});
await coordinator.ensureCurrent({
    context: nextDayContext,
    signal,
    stayDate: "20260723"
});
assert.equal(requests.length, 2, "the next observation day adds one bounded tail request");
assert.deepEqual(storedSourceEvents, [
    { scopeKey: "hotel", stayDate: "20260723" },
    { scopeKey: "hotel", stayDate: "20260723" }
]);
unsubscribeStoredSources();
assert.equal(
    inMemoryRecords
        .filter((record) => record.sourceKey === inMemoryRecords[0]?.sourceKey)
        .sort((left, right) => right.asOfDate.localeCompare(left.asOfDate))[0]
        ?.landing?.observedAsOfDate,
    "20260724",
    "the first post-stay observation is stored as landing, not as a replacement for zero-day"
);
coordinator.stop();

function createGapRepairMemoryStore(initialRecords) {
    const records = initialRecords.map((record) => structuredClone(record));
    return {
        records,
        async addAndPrune(candidates, options = {}) {
            let addedCount = 0;
            let updatedCount = 0;
            for (const candidate of candidates) {
                const index = records.findIndex((record) => record.recordKey === candidate.recordKey);
                if (index < 0) {
                    records.push(candidate);
                    addedCount += 1;
                    continue;
                }
                if (
                    options.mode === "repair-internal-gaps"
                    && storeModule.isNextBookingCurveGapRepairReplacement(
                        records[index],
                        candidate
                    )
                ) {
                    records[index] = candidate;
                    updatedCount += 1;
                }
            }
            return { addedCount, deletedCount: 0, updatedCount };
        },
        async readLatestBySourceKeys(sourceKeys) {
            return sourceKeys.flatMap((sourceKey) => {
                const record = records
                    .filter((candidate) => candidate.sourceKey === sourceKey)
                    .sort((left, right) => (
                        right.asOfDate.localeCompare(left.asOfDate)
                        || right.fetchedAt.localeCompare(left.fetchedAt)
                    ))[0];
                return record === undefined ? [] : [record];
            });
        }
    };
}

const analyzeRepairStore = createGapRepairMemoryStore([explicitNullGapRecord]);
const analyzeRepairRequests = [];
const analyzeRepairEvents = [];
const analyzeRepairCoordinator = createCoordinator({
    now: () => new Date("2026-07-23T02:00:00.000Z"),
    store: analyzeRepairStore,
    transport: {
        async read(request) {
            analyzeRepairRequests.push(request);
            return {
                stay_date: request.stayDate,
                booking_curve: [
                    {
                        date: "2026-07-20",
                        all: { this_year_room_sum: 99 },
                        transient: { this_year_room_sum: 99 },
                        group: { this_year_room_sum: 99 }
                    },
                    {
                        date: "2026-07-21",
                        all: { this_year_room_sum: 3 },
                        transient: { this_year_room_sum: 2 },
                        group: { this_year_room_sum: 99 }
                    },
                    {
                        date: "2026-07-22",
                        all: { this_year_room_sum: 98 },
                        transient: { this_year_room_sum: 98 },
                        group: { this_year_room_sum: 98 }
                    }
                ]
            };
        }
    },
    windowHost: fakeWindow
});
const analyzeRepairContext = {
    ...context,
    roomScopes: [roomScopes[1]],
    visibleStayDates: [explicitNullTask.stayDate]
};
const unsubscribeAnalyzeRepair = analyzeRepairCoordinator.subscribeStored((event) => {
    analyzeRepairEvents.push(event);
});
const analyzeRepairFirst = await analyzeRepairCoordinator.ensureCurrent({
    context: analyzeRepairContext,
    repairInternalGaps: true,
    scopeKeys: ["room:a"],
    signal,
    stayDate: explicitNullTask.stayDate
});
const analyzeRepairSecond = await analyzeRepairCoordinator.ensureCurrent({
    context: analyzeRepairContext,
    repairInternalGaps: true,
    scopeKeys: ["room:a"],
    signal,
    stayDate: explicitNullTask.stayDate
});
assert.equal(analyzeRepairFirst.dueTaskCount, 1);
assert.equal(analyzeRepairSecond.dueTaskCount, 0);
assert.deepEqual(analyzeRepairRequests, [{
    kind: "booking-curve",
    roomGroupId: "a",
    stayDate: explicitNullTask.stayDate
}], "Analyze must repair the selected current source at most once per source and as-of");
assert.deepEqual(analyzeRepairEvents, [{
    scopeKey: "room:a",
    stayDate: explicitNullTask.stayDate
}], "a successful null-to-finite repair must refresh only the affected Analyze scope");
assert.equal(
    analyzeRepairStore.records[0].response.booking_curve
        ?.find((point) => point.date === "2026-07-21")
        ?.transient?.this_year_room_sum,
    2
);
unsubscribeAnalyzeRepair();
analyzeRepairCoordinator.stop();

const unresolvedRepairStore = createGapRepairMemoryStore([explicitNullGapRecord]);
const unresolvedRepairRequests = [];
const unresolvedRepairEvents = [];
const unresolvedRepairCoordinator = createCoordinator({
    now: () => new Date("2026-07-23T02:00:00.000Z"),
    store: unresolvedRepairStore,
    transport: {
        async read(request) {
            unresolvedRepairRequests.push(request);
            return explicitNullGapRecord.response;
        }
    },
    windowHost: fakeWindow
});
const unsubscribeUnresolvedRepair = unresolvedRepairCoordinator.subscribeStored((event) => {
    unresolvedRepairEvents.push(event);
});
await unresolvedRepairCoordinator.ensureCurrent({
    context: analyzeRepairContext,
    repairInternalGaps: true,
    scopeKeys: ["room:a"],
    signal,
    stayDate: explicitNullTask.stayDate
});
await unresolvedRepairCoordinator.ensureCurrent({
    context: analyzeRepairContext,
    repairInternalGaps: true,
    scopeKeys: ["room:a"],
    signal,
    stayDate: explicitNullTask.stayDate
});
assert.equal(
    unresolvedRepairRequests.length,
    1,
    "an unresolved internal null must remain visible without a same-session retry loop"
);
assert.deepEqual(unresolvedRepairEvents, []);
assert.equal(
    unresolvedRepairStore.records[0].response.booking_curve
        ?.find((point) => point.date === "2026-07-21")
        ?.transient?.this_year_room_sum,
    null
);
unsubscribeUnresolvedRepair();
unresolvedRepairCoordinator.stop();

function createCompleteBackgroundRecord(task, asOfDate, facilityId) {
    const isPast = task.stayDate < asOfDate;
    return model.createNextBookingCurveSourceRecord({
        asOfDate,
        facilityId,
        fetchedAt: "2026-07-23T00:00:00.000Z",
        response: {
            stay_date: task.stayDate,
            booking_curve: isPast
                ? [{
                    date: task.stayDate,
                    all: { this_year_room_sum: 3 },
                    transient: { this_year_room_sum: 2 },
                    group: { this_year_room_sum: 1 }
                }]
                : []
        },
        task
    });
}

const topRepairContext = {
    asOfDate: "20260723",
    facilityId: context.facilityId,
    roomScopes: [roomScopes[0]],
    visibleStayDates: [explicitNullTask.stayDate]
};
const topRepairTasks = model.buildNextBookingCurveBackgroundTasks(topRepairContext);
const topRepairCurrentTask = topRepairTasks.find((task) => task.role === "current");
assert.notEqual(topRepairCurrentTask, undefined);
const topRepairGapRecord = model.createNextBookingCurveSourceRecord({
    asOfDate: topRepairContext.asOfDate,
    facilityId: topRepairContext.facilityId,
    fetchedAt: "2026-07-23T00:00:00.000Z",
    response: explicitNullGapRecord.response,
    task: topRepairCurrentTask
});
const topRepairExistingRecords = topRepairTasks.map((task) => (
    task.sourceKey === topRepairCurrentTask.sourceKey
        ? topRepairGapRecord
        : createCompleteBackgroundRecord(
            task,
            topRepairContext.asOfDate,
            topRepairContext.facilityId
        )
));
const topRepairStore = createGapRepairMemoryStore(topRepairExistingRecords);
const topRepairRequests = [];
const topRepairCoordinator = createCoordinator({
    backgroundRequestLimits: { "daily-delta": 1 },
    now: () => new Date("2026-07-23T02:00:00.000Z"),
    store: topRepairStore,
    transport: {
        async read(request) {
            topRepairRequests.push(request);
            return {
                stay_date: request.stayDate,
                booking_curve: [{
                    date: "2026-07-21",
                    all: { this_year_room_sum: 3 },
                    transient: { this_year_room_sum: 2 },
                    group: { this_year_room_sum: 0 }
                }]
            };
        }
    },
    windowHost: fakeWindow
});
await topRepairCoordinator.startBackground(topRepairContext);
await new Promise((resolve) => setTimeout(resolve, 80));
assert.deepEqual(topRepairRequests, [{
    kind: "booking-curve",
    roomGroupId: null,
    stayDate: explicitNullTask.stayDate
}], "Top background must repair a visible current internal null inside the existing daily budget");
topRepairCoordinator.stop();

const topPriorityContext = {
    ...topRepairContext,
    roomScopes: [roomScopes[0], roomScopes[1]]
};
const topPriorityTasks = model.buildNextBookingCurveBackgroundTasks(topPriorityContext);
const missingRoomCurrentTask = topPriorityTasks.find((task) => (
    task.role === "current" && task.roomGroupId === "a"
));
const gapHotelCurrentTask = topPriorityTasks.find((task) => (
    task.role === "current" && task.roomGroupId === null
));
assert.notEqual(missingRoomCurrentTask, undefined);
assert.notEqual(gapHotelCurrentTask, undefined);
const topPriorityExistingRecords = topPriorityTasks.flatMap((task) => {
    if (task.sourceKey === missingRoomCurrentTask.sourceKey) {
        return [];
    }
    if (task.sourceKey === gapHotelCurrentTask.sourceKey) {
        return [model.createNextBookingCurveSourceRecord({
            asOfDate: topPriorityContext.asOfDate,
            facilityId: topPriorityContext.facilityId,
            fetchedAt: "2026-07-23T00:00:00.000Z",
            response: explicitNullGapRecord.response,
            task
        })];
    }
    return [createCompleteBackgroundRecord(
        task,
        topPriorityContext.asOfDate,
        topPriorityContext.facilityId
    )];
});
const topPriorityRequests = [];
const topPriorityCoordinator = createCoordinator({
    backgroundRequestLimits: { "daily-delta": 1 },
    store: createGapRepairMemoryStore(topPriorityExistingRecords),
    transport: {
        async read(request) {
            topPriorityRequests.push(request);
            return { stay_date: request.stayDate, booking_curve: [] };
        }
    },
    windowHost: fakeWindow
});
await topPriorityCoordinator.startBackground(topPriorityContext);
await new Promise((resolve) => setTimeout(resolve, 80));
assert.deepEqual(topPriorityRequests, [{
    kind: "booking-curve",
    roomGroupId: "a",
    stayDate: explicitNullTask.stayDate
}], "Top must use its remaining budget for normal missing/tail work before gap repair");
topPriorityCoordinator.stop();

let releaseDeferredCurrent;
const deferredCurrentGate = new Promise((resolve) => {
    releaseDeferredCurrent = resolve;
});
const deferredCurrentRequests = [];
const deferredCurrentCoordinator = createCoordinator({
    store: {
        async addAndPrune() {
            return { addedCount: 1, deletedCount: 0 };
        },
        async readLatestBySourceKeys() {
            return [];
        }
    },
    transport: {
        async read(request) {
            deferredCurrentRequests.push(request);
            await deferredCurrentGate;
            return {
                stay_date: request.stayDate,
                booking_curve: [{
                    date: "2026-07-23",
                    all: { this_year_room_sum: 5 },
                    transient: { this_year_room_sum: 4 },
                    group: { this_year_room_sum: 1 }
                }]
            };
        }
    },
    windowHost: fakeWindow
});
const { completion: deferredCurrentCompletion, ...deferredCurrentDiagnostics } = await Promise.race([
    deferredCurrentCoordinator.ensureCurrent({
        context: oneScopeContext,
        signal,
        stayDate: "20260723",
        waitForCompletion: false
    }),
    new Promise((_, reject) => setTimeout(
        () => reject(new Error("deferred current planning waited for network completion")),
        250
    ))
]);
assert.deepEqual(deferredCurrentDiagnostics, {
    candidateTaskCount: 1,
    dueTaskCount: 1,
    outcome: "ready"
});
assert.deepEqual(deferredCurrentRequests, [{
    kind: "booking-curve",
    roomGroupId: null,
    stayDate: "20260723"
}], "deferred current must enqueue the same finite due request before returning");
releaseDeferredCurrent();
await deferredCurrentCompletion;
deferredCurrentCoordinator.stop();

const performanceEvents = [];
const performancePhaseEvents = [];
const performanceRequests = [];
const performanceRecorder = {
    beginContext() {
        return 1;
    },
    currentGeneration() {
        return 1;
    },
    flush() {},
    mark() {},
    async measureAsyncPhase(generation, name, run) {
        try {
            return await run();
        } finally {
            performancePhaseEvents.push({ elapsedMs: 1, generation, name });
        }
    },
    measurePhase(generation, name, run) {
        try {
            return run();
        } finally {
            performancePhaseEvents.push({ elapsedMs: 1, generation, name });
        }
    },
    recordPhase(generation, input) {
        performancePhaseEvents.push({ generation, ...input });
    },
    recordScheduler(generation, event) {
        performanceEvents.push({ generation, ...event });
    },
    setCohort() {},
    snapshot() {
        return null;
    },
    stop() {}
};
const performanceCoordinator = createCoordinator({
    performanceRecorder,
    store: {
        async addAndPrune() {
            return { addedCount: 1, deletedCount: 0 };
        },
        async readLatestBySourceKeys() {
            return [];
        }
    },
    transport: {
        async read(request, _signal, diagnostics) {
            performanceRequests.push(request);
            diagnostics?.recordPhase("responseRead", 2);
            diagnostics?.recordPhase("responseParse", 3);
            return {
                stay_date: request.stayDate,
                booking_curve: [{
                    date: "2026-07-23",
                    all: { this_year_room_sum: 5 },
                    transient: { this_year_room_sum: 4 },
                    group: { this_year_room_sum: 1 }
                }]
            };
        }
    },
    windowHost: fakeWindow
});
const performanceDiagnostics = await performanceCoordinator.ensureCurrent({
    context: oneScopeContext,
    signal,
    stayDate: "20260723"
});
assert.deepEqual(performanceDiagnostics, {
    candidateTaskCount: 1,
    dueTaskCount: 1,
    outcome: "ready"
});
assert.deepEqual(performanceRequests, [{
    kind: "booking-curve",
    roomGroupId: null,
    stayDate: "20260723"
}], "instrumentation must not change the transport request");
assert.deepEqual(
    performanceEvents.map((event) => event.event),
    ["planned", "interactive-queued", "interactive-started"],
    "interactive-only work must not report a background pause or settlement"
);
assert.equal(performanceEvents[2].activeRequestCount, 1);
assert.deepEqual(
    performancePhaseEvents.map((event) => event.name),
    [
        "acquisitionPublish",
        "responseRead",
        "responseParse",
        "responseCompact",
        "sourceRead",
        "sourceBuild",
        "sourceWrite",
        "storedNotify",
        "acquisitionPublish"
    ],
    "phase instrumentation must observe the existing request without adding work"
);
assert.equal(
    performancePhaseEvents.every((event) => (
        Object.keys(event).every((key) => ["elapsedMs", "generation", "name"].includes(key))
    )),
    true,
    "phase diagnostics must not expose request or source identifiers"
);
await performanceCoordinator.startBackground({
    ...oneScopeContext,
    visibleStayDates: []
});
assert.equal(
    performanceEvents.at(-1)?.event,
    "background-settled",
    "an explicitly empty background plan may report immediate settlement"
);
performanceCoordinator.stop();

const separateBudgetRecords = [];
const separateBudgetRequests = [];
const separateBudgetCoordinator = createCoordinator({
    backgroundRequestLimits: { bootstrap: 1, "daily-delta": 1 },
    store: {
        async addAndPrune(records) {
            separateBudgetRecords.push(...records);
            return { addedCount: records.length, deletedCount: 0 };
        },
        async readLatestBySourceKeys(sourceKeys) {
            return separateBudgetRecords.filter((record) => sourceKeys.includes(record.sourceKey));
        }
    },
    transport: {
        async read(request) {
            separateBudgetRequests.push(request);
            return { stay_date: request.stayDate, booking_curve: [] };
        }
    },
    windowHost: fakeWindow
});
await separateBudgetCoordinator.startBackground(oneScopeContext);
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(
    separateBudgetRequests.length,
    1,
    "Top background must stop at its own request-count budget"
);
await separateBudgetCoordinator.ensureCurrent({
    context: oneScopeContext,
    signal: new AbortController().signal,
    stayDate: "20260724"
});
assert.equal(
    separateBudgetRequests.length,
    2,
    "Analyze foreground current must start after the Top background budget is exhausted"
);
await separateBudgetCoordinator.startBackground(oneScopeContext);
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(
    separateBudgetRequests.length,
    2,
    "foreground bypass must not replenish or expand the Top background budget"
);
const navigatedVisibleContext = {
    ...oneScopeContext,
    visibleStayDates: ["20260725", "20260726"]
};
const {
    completion: navigatedVisibleCompletion,
    ...navigatedVisibleDiagnostics
} = await separateBudgetCoordinator.ensureVisibleHotelCurrent({
    context: navigatedVisibleContext,
    signal: new AbortController().signal
});
assert.deepEqual(navigatedVisibleDiagnostics, {
    candidateTaskCount: 2,
    dueTaskCount: 2,
    outcome: "ready"
});
await navigatedVisibleCompletion;
assert.deepEqual(
    separateBudgetRequests.slice(-2).map((request) => request.stayDate),
    ["20260725", "20260726"],
    "newly visible hotel current must continue after the Top background budget is exhausted"
);
const requestCountAfterVisibleRange = separateBudgetRequests.length;
await separateBudgetCoordinator.ensureVisibleHotelCurrent({
    context: navigatedVisibleContext,
    signal: new AbortController().signal
});
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(
    separateBudgetRequests.length,
    requestCountAfterVisibleRange,
    "the same visible range must reuse stored sources without another GET"
);
separateBudgetCoordinator.stop();

for (const profile of [
    {
        concurrency: 20,
        intervalMs: 50,
        name: "Top background",
        start: (coordinator) => coordinator.startBackground({
            ...context,
            roomScopes: [
                { key: "hotel", kind: "hotel", roomGroupId: null },
                ...Array.from({ length: 24 }, (_, index) => ({
                    key: `room:${index + 1}`,
                    kind: "roomGroup",
                    roomGroupId: String(index + 1)
                }))
            ],
            visibleStayDates: ["20260723"]
        })
    },
    {
        concurrency: 20,
        intervalMs: 35,
        name: "Analyze interactive",
        start: (coordinator) => coordinator.startReference({
            context: oneScopeContext,
            priority: "selected-reference",
            scopeKey: "hotel",
            targetStayDate: "20260812"
        })
    }
]) {
    let releaseProfileRequests;
    const profileGate = new Promise((resolve) => {
        releaseProfileRequests = resolve;
    });
    const profileStartTimes = [];
    let profileActiveCount = 0;
    let profileMaxActiveCount = 0;
    const profileCoordinator = createCoordinator({
        store: {
            async addAndPrune() {
                return { addedCount: 1, deletedCount: 0 };
            },
            async readLatestBySourceKeys() {
                return [];
            }
        },
        transport: {
            async read(request) {
                profileStartTimes.push(Date.now());
                profileActiveCount += 1;
                profileMaxActiveCount = Math.max(profileMaxActiveCount, profileActiveCount);
                await profileGate;
                profileActiveCount -= 1;
                return { stay_date: request.stayDate, booking_curve: [] };
            }
        },
        windowHost: fakeWindow
    });
    await profile.start(profileCoordinator);
    const profileDeadline = Date.now() + 3_000;
    while (profileMaxActiveCount < profile.concurrency && Date.now() < profileDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(
        profileMaxActiveCount,
        profile.concurrency,
        `${profile.name} must use its bounded concurrency profile`
    );
    const profileMinimumStartInterval = Math.min(
        ...profileStartTimes.slice(1).map((startedAt, index) => (
            startedAt - (profileStartTimes[index] ?? startedAt)
        ))
    );
    assert.equal(
        profileMinimumStartInterval >= profile.intervalMs,
        true,
        `${profile.name} must retain its minimum request start interval: ${profileMinimumStartInterval}ms`
    );
    profileCoordinator.stop();
    releaseProfileRequests();
    await new Promise((resolve) => setTimeout(resolve, 0));
}

let releasePriorityRequest;
const priorityRequestGate = new Promise((resolve) => {
    releasePriorityRequest = resolve;
});
const priorityRequests = [];
const priorityPerformanceEvents = [];
let priorityPerformanceGeneration = 1;
const priorityContext = {
    ...context,
    roomScopes: roomScopes.slice(0, 3),
    visibleStayDates: ["20260723"]
};
const selectedPriorityTasks = model.buildNextBookingCurveReferenceTasks({
    context: priorityContext,
    scopeKey: "room:b",
    targetStayDate: "20260812"
});
const visiblePriorityTasks = model.buildNextBookingCurveReferenceTasks({
    context: priorityContext,
    scopeKey: "hotel",
    targetStayDate: "20260812"
});
const selectedPriorityTask = selectedPriorityTasks[0];
const visiblePriorityTask = visiblePriorityTasks[0];
assert.notEqual(selectedPriorityTask, undefined);
assert.notEqual(visiblePriorityTask, undefined);
const priorityExistingRecords = [
    ...selectedPriorityTasks.slice(1),
    ...visiblePriorityTasks.slice(1)
].map((task) => model.createNextBookingCurveSourceRecord({
    asOfDate: priorityContext.asOfDate,
    facilityId: priorityContext.facilityId,
    fetchedAt: "2026-07-23T00:00:00.000Z",
    response: { stay_date: task.stayDate, booking_curve: [] },
    task
}));
const priorityCoordinator = createCoordinator({
    performanceRecorder: {
        ...performanceRecorder,
        currentGeneration() {
            return priorityPerformanceGeneration;
        },
        recordScheduler(generation, event) {
            priorityPerformanceEvents.push({ generation, ...event });
        }
    },
    store: {
        async addAndPrune() {
            return { addedCount: 1, deletedCount: 0 };
        },
        async readLatestBySourceKeys(sourceKeys) {
            const requested = new Set(sourceKeys);
            return priorityExistingRecords.filter((record) => requested.has(record.sourceKey));
        }
    },
    transport: {
        async read(request) {
            priorityRequests.push(request);
            if (priorityRequests.length === 1) {
                await priorityRequestGate;
            }
            return {
                stay_date: request.stayDate,
                booking_curve: []
            };
        }
    },
    windowHost: fakeWindow
});
await priorityCoordinator.startBackground(priorityContext);
priorityPerformanceGeneration = 2;
const criticalCurrent = priorityCoordinator.ensureCurrent({
    context: priorityContext,
    priority: "critical-current",
    scopeKeys: ["room:b"],
    signal: new AbortController().signal,
    stayDate: "20260723"
});
await priorityCoordinator.startReference({
    context: priorityContext,
    priority: "visible-reference",
    scopeKey: "hotel",
    targetStayDate: "20260812"
});
await priorityCoordinator.startReference({
    context: priorityContext,
    priority: "selected-reference",
    scopeKey: "room:b",
    targetStayDate: "20260812"
});
assert.equal(
    priorityPerformanceEvents.some((event) => event.event === "background-paused"),
    false,
    "interactive enqueue alone must not claim that background admission paused"
);
await new Promise((resolve) => setTimeout(resolve, 520));
await criticalCurrent;
assert.equal(priorityRequests.length >= 5, true);
assert.deepEqual(
    priorityRequests.slice(0, 5),
    [
        { kind: "booking-curve", roomGroupId: null, stayDate: "20260723" },
        { kind: "booking-curve", roomGroupId: "b", stayDate: "20260723" },
        {
            kind: "booking-curve",
            roomGroupId: selectedPriorityTask.roomGroupId,
            stayDate: selectedPriorityTask.stayDate
        },
        {
            kind: "booking-curve",
            roomGroupId: visiblePriorityTask.roomGroupId,
            stayDate: visiblePriorityTask.stayDate
        },
        { kind: "booking-curve", roomGroupId: "a", stayDate: "20260723" }
    ],
    "the queue must finish queued interactive work before admitting another background request"
);
assert.equal(
    priorityPerformanceEvents.some((event) => event.event === "background-paused"),
    false,
    "the current scheduler resumes background admission at the next slot, so it must not claim a pause"
);
assert.equal(
    priorityPerformanceEvents.some((event) => event.event === "background-settled"),
    false,
    "interactive completion must not settle background work owned by an older generation"
);
priorityCoordinator.stop();
releasePriorityRequest();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
    priorityPerformanceEvents.some((event) => (
        event.generation === 1 && event.event === "background-settled"
    )),
    false,
    "stopped background work must not be reported as settled"
);

for (const roomCount of [1, 6, 12, 20]) {
    let releaseRoomBandRequest;
    const roomBandRequestGate = new Promise((resolve) => {
        releaseRoomBandRequest = resolve;
    });
    const bandRoomScopes = [
        { key: "hotel", kind: "hotel", roomGroupId: null },
        ...Array.from({ length: roomCount }, (_, index) => ({
            key: `room:${index + 1}`,
            kind: "roomGroup",
            roomGroupId: String(index + 1)
        }))
    ];
    const roomBandContext = {
        ...context,
        roomScopes: bandRoomScopes,
        visibleStayDates: ["20260723"]
    };
    const roomBandExistingRecords = model.buildNextBookingCurveBackgroundTasks(roomBandContext)
        .filter((task) => task.role !== "current")
        .map((task) => model.createNextBookingCurveSourceRecord({
            asOfDate: roomBandContext.asOfDate,
            facilityId: roomBandContext.facilityId,
            fetchedAt: "2026-07-23T00:00:00.000Z",
            response: { stay_date: task.stayDate, booking_curve: [] },
            task
        }));
    const roomBandRequests = [];
    const roomBandCoordinator = createCoordinator({
        store: {
            async addAndPrune() {
                return { addedCount: 1, deletedCount: 0 };
            },
            async readLatestBySourceKeys(sourceKeys) {
                const requested = new Set(sourceKeys);
                return roomBandExistingRecords.filter((record) => requested.has(record.sourceKey));
            }
        },
        transport: {
            async read(request) {
                roomBandRequests.push(request);
                if (roomBandRequests.length === 1) {
                    await roomBandRequestGate;
                }
                return { stay_date: request.stayDate, booking_curve: [] };
            }
        },
        windowHost: fakeWindow
    });
    await roomBandCoordinator.startBackground(roomBandContext);
    const selectedScope = `room:${roomCount}`;
    const selectedCurrent = roomBandCoordinator.ensureCurrent({
        context: roomBandContext,
        priority: "critical-current",
        scopeKeys: [selectedScope],
        signal: new AbortController().signal,
        stayDate: "20260723"
    });
    await new Promise((resolve) => setTimeout(resolve, roomCount === 1 ? 120 : 220));
    await selectedCurrent;
    assert.deepEqual(
        roomBandRequests.slice(0, roomCount === 1 ? 2 : 3).map((request) => request.roomGroupId),
        roomCount === 1 ? [null, "1"] : [null, String(roomCount), "1"],
        `${roomCount} room scopes must prioritize the selected current ahead of remaining visible current`
    );
    roomBandCoordinator.stop();
    releaseRoomBandRequest();
    await new Promise((resolve) => setTimeout(resolve, 0));
}

let releaseStaleBackgroundRequest;
const staleBackgroundRequestGate = new Promise((resolve) => {
    releaseStaleBackgroundRequest = resolve;
});
const stalePerformanceEvents = [];
let stalePerformanceGeneration = 1;
const staleRequests = [];
const staleExistingBackgroundRecords = model.buildNextBookingCurveBackgroundTasks(oneScopeContext)
    .filter((task) => task.role !== "current")
    .map((task) => model.createNextBookingCurveSourceRecord({
        asOfDate: oneScopeContext.asOfDate,
        facilityId: oneScopeContext.facilityId,
        fetchedAt: "2026-07-23T00:00:00.000Z",
        response: {
            stay_date: task.stayDate,
            booking_curve: [{
                date: task.stayDate,
                all: { this_year_room_sum: 1 },
                transient: { this_year_room_sum: 1 },
                group: { this_year_room_sum: 0 }
            }]
        },
        task
    }));
const staleCoordinator = createCoordinator({
    performanceRecorder: {
        ...performanceRecorder,
        currentGeneration() {
            return stalePerformanceGeneration;
        },
        recordScheduler(generation, event) {
            stalePerformanceEvents.push({ generation, ...event });
        }
    },
    store: {
        async addAndPrune() {
            return { addedCount: 1, deletedCount: 0 };
        },
        async readLatestBySourceKeys(sourceKeys) {
            const requested = new Set(sourceKeys);
            return staleExistingBackgroundRecords.filter((record) => requested.has(record.sourceKey));
        }
    },
    transport: {
        async read(request) {
            staleRequests.push(request);
            await staleBackgroundRequestGate;
            return {
                stay_date: request.stayDate,
                booking_curve: []
            };
        }
    },
    windowHost: fakeWindow
});
await staleCoordinator.startBackground(oneScopeContext);
assert.deepEqual(staleRequests, [{
    kind: "booking-curve",
    roomGroupId: null,
    stayDate: "20260723"
}], "background instrumentation must not alter the first admitted request");
stalePerformanceGeneration = 2;
const staleCurrentPromise = staleCoordinator.ensureCurrent({
    context: oneScopeContext,
    scopeKeys: ["hotel"],
    signal,
    stayDate: "20260723"
});
await new Promise((resolve) => setTimeout(resolve, 0));
releaseStaleBackgroundRequest();
await staleCurrentPromise;
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(
    stalePerformanceEvents.some((event) => (
        event.generation === 2 && event.event === "background-settled"
    )),
    false,
    "old background completion must not be relabelled as the latest performance generation"
);
assert.equal(
    stalePerformanceEvents.some((event) => (
        event.generation === 1 && event.event === "background-settled"
    )),
    true,
    "background settlement remains attributed to the generation that planned the work"
);
staleCoordinator.stop();

let releaseGenerationRead;
let markGenerationReadStarted;
const generationReadGate = new Promise((resolve) => {
    releaseGenerationRead = resolve;
});
const generationReadStarted = new Promise((resolve) => {
    markGenerationReadStarted = resolve;
});
const generationOwnerEvents = [];
const generationOwnerRequests = [];
let generationOwner = 1;
let firstGenerationRead = true;
const generationOwnerCoordinator = createCoordinator({
    performanceRecorder: {
        ...performanceRecorder,
        currentGeneration() {
            return generationOwner;
        },
        recordScheduler(generation, event) {
            generationOwnerEvents.push({ generation, ...event });
        }
    },
    store: {
        async addAndPrune() {
            return { addedCount: 1, deletedCount: 0 };
        },
        async readLatestBySourceKeys(sourceKeys) {
            if (firstGenerationRead) {
                firstGenerationRead = false;
                markGenerationReadStarted();
                await generationReadGate;
            }
            const requested = new Set(sourceKeys);
            return staleExistingBackgroundRecords.filter((record) => requested.has(record.sourceKey));
        }
    },
    transport: {
        async read(request) {
            generationOwnerRequests.push(request);
            return {
                stay_date: request.stayDate,
                booking_curve: []
            };
        }
    },
    windowHost: fakeWindow
});
const generationOwnerStart = generationOwnerCoordinator.startBackground(oneScopeContext);
await generationReadStarted;
generationOwner = 2;
releaseGenerationRead();
await generationOwnerStart;
await new Promise((resolve) => setTimeout(resolve, 0));
assert.deepEqual(generationOwnerRequests, [{
    kind: "booking-curve",
    roomGroupId: null,
    stayDate: "20260723"
}], "generation capture must not alter the background request");
assert.deepEqual(
    generationOwnerEvents
        .filter((event) => ["planned", "started", "background-settled"].includes(event.event))
        .map((event) => ({ event: event.event, generation: event.generation })),
    [
        { event: "planned", generation: 1 },
        { event: "started", generation: 1 },
        { event: "background-settled", generation: 1 }
    ],
    "background scheduler events must retain the generation captured before readExisting awaits"
);
generationOwnerCoordinator.stop();

const partialErrorContext = {
    ...context,
    roomScopes: roomScopes.slice(0, 2),
    visibleStayDates: ["20260723"]
};
const partialErrorExistingRecords = model.buildNextBookingCurveBackgroundTasks(partialErrorContext)
    .filter((task) => task.role !== "current")
    .map((task) => model.createNextBookingCurveSourceRecord({
        asOfDate: partialErrorContext.asOfDate,
        facilityId: partialErrorContext.facilityId,
        fetchedAt: "2026-07-23T00:00:00.000Z",
        response: {
            stay_date: task.stayDate,
            booking_curve: []
        },
        task
    }));
const partialErrorEvents = [];
const partialErrorRequests = [];
let partialErrorState = null;
const partialErrorCoordinator = createCoordinator({
    performanceRecorder: {
        ...performanceRecorder,
        recordScheduler(generation, event) {
            partialErrorEvents.push({ generation, ...event });
        }
    },
    store: {
        async addAndPrune() {
            return { addedCount: 1, deletedCount: 0 };
        },
        async readLatestBySourceKeys(sourceKeys) {
            const requested = new Set(sourceKeys);
            return partialErrorExistingRecords.filter((record) => requested.has(record.sourceKey));
        }
    },
    transport: {
        async read(request) {
            partialErrorRequests.push(request);
            if (partialErrorRequests.length === 1) {
                throw new Error("synthetic-network-error");
            }
            return {
                stay_date: request.stayDate,
                booking_curve: []
            };
        }
    },
    windowHost: fakeWindow
});
partialErrorCoordinator.subscribe((nextState) => {
    partialErrorState = { ...nextState };
});
await partialErrorCoordinator.startBackground(partialErrorContext);
for (let attempt = 0; attempt < 40 && partialErrorState?.status !== "complete"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
}
assert.equal(partialErrorState?.status, "complete", "one non-terminal error must allow remaining work to drain");
assert.equal(partialErrorState?.errorCount, 1);
assert.deepEqual(
    partialErrorRequests.map((request) => request.roomGroupId),
    [null, "a"],
    "performance invalidation must not alter request order or count"
);
assert.equal(
    partialErrorEvents.some((event) => event.event === "background-settled"),
    false,
    "a background generation with any non-abort error must not be reported as settled"
);
partialErrorCoordinator.stop();

const rateLimitedStates = [];
const rateLimitedPerformanceEvents = [];
let rateLimitedReadCount = 0;
const rateLimitedCoordinator = createCoordinator({
    performanceRecorder: {
        ...performanceRecorder,
        recordScheduler(generation, event) {
            rateLimitedPerformanceEvents.push({ generation, ...event });
        }
    },
    store: {
        async addAndPrune() {
            throw new Error("must not store after 429");
        },
        async readLatestBySourceKeys() {
            return [];
        }
    },
    transport: {
        async read() {
            rateLimitedReadCount += 1;
            throw new transportModule.NextReadHttpError("booking-curve", 429);
        }
    },
    windowHost: fakeWindow
});
rateLimitedCoordinator.subscribe((state) => {
    rateLimitedStates.push({ ...state });
});
await rateLimitedCoordinator.startBackground(oneScopeContext);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(rateLimitedStates.at(-1).status, "stopped");
assert.equal(rateLimitedStates.at(-1).stopReason, "http-429");
assert.equal(rateLimitedStates.at(-1).requestCount, 1, "429 must stop without an automatic retry");
assert.equal(
    rateLimitedPerformanceEvents.some((event) => (
        event.event === "error" && event.httpClassification === "http-429"
    )),
    true,
    "429 must use the fixed HTTP classification"
);
assert.equal(
    rateLimitedPerformanceEvents.some((event) => (
        event.event === "stopped" && event.classification === "rate-limit"
    )),
    true,
    "429 stop must use the fixed stop classification"
);
assert.equal(
    rateLimitedPerformanceEvents.some((event) => event.event === "background-settled"),
    false,
    "HTTP-stopped background work must not be reported as settled"
);
await verifyStickyHttpStop();
rateLimitedCoordinator.stop();
await verifyConsecutiveErrorStopIsNotRetriedForSameContext();
await verifyConsecutiveErrorsAreCountedPerContext();
await Promise.all([
    verifyAbortedReferenceCallerDoesNotQueue(),
    verifyReferenceCompletionWaitsForEverySource(),
    verifyWaitingResponsesAreStoredTogether()
]);

async function verifyAbortedReferenceCallerDoesNotQueue() {
    const requests = [];
    let releaseRead;
    let holdRead = false;
    const referenceCoordinator = createCoordinator({
        legacySeedReader: { async readLatest() { return []; } },
        now: () => new Date("2026-07-23T01:00:00.000Z"),
        store: {
            async addAndPrune(records) {
                return { addedCount: records.length, deletedCount: 0 };
            },
            async readLatestBySourceKeys() {
                if (holdRead) {
                    holdRead = false;
                    await new Promise((resolve) => { releaseRead = resolve; });
                }
                return [];
            }
        },
        transport: {
            async read(request) {
                requests.push(request);
                return { booking_curve: [], stay_date: request.stayDate };
            }
        },
        windowHost: fakeWindow
    });
    const abortedBefore = new AbortController();
    abortedBefore.abort();
    const before = await referenceCoordinator.startReference({
        context,
        scopeKey: "hotel",
        signal: abortedBefore.signal,
        targetStayDate: "20260723"
    });
    assert.equal(before.outcome, "aborted");
    const abortedDuring = new AbortController();
    holdRead = true;
    const during = referenceCoordinator.startReference({
        context,
        scopeKey: "hotel",
        signal: abortedDuring.signal,
        targetStayDate: "20260723"
    });
    for (let attempt = 0; attempt < 20 && releaseRead === undefined; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    abortedDuring.abort();
    releaseRead();
    assert.equal((await during).outcome, "aborted");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(requests, [], "an aborted reference caller must not queue any request");
    referenceCoordinator.stop();
}

/** A Classic record is large, so the search must find the right ones without loading the others. */
async function verifyClassicSearchLoadsOnlyWhatIsNeeded(page) {
    const stayDates = ["20260801", "20260802", "20260803", "20260804", "20260805", "20260806"];
    const [exact, older, broken, unusable, newer, unknown] = stayDates.map((stayDate) => (
        model.buildNextBookingCurveCurrentTasks({ context, scopeKeys: ["room:a"], stayDate })[0]
    ));
    const classic = (task, asOfDate, changes = {}) => ({
        ...buildClassicRawSourceRecord({
            asOfDate,
            facilityId: context.facilityId,
            fetchedAt: `2026-07-${asOfDate.slice(-2)}T01:00:00.000Z`,
            response: {
                stay_date: task.stayDate,
                max_room_count: 30,
                booking_curve: [{ date: "2026-07-01", all: { this_year_room_sum: Number(asOfDate.slice(-2)) } }]
            },
            task
        }),
        ...changes
    });
    const otherRooms = Array.from({ length: 300 }, (_, index) => classic({
        ...exact,
        query: `date=${exact.stayDate}&rm_room_group_id=other-${index}`,
        roomGroupId: `other-${index}`
    }, "20260723"));
    const result = await page.evaluate(async ({ asOfDate, facilityId, records, tasks }) => {
        const database = await new Promise((resolve, reject) => {
            const request = globalThis.indexedDB.open("revenue-assistant-booking-curve-sources", 1);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore("booking-curve-raw-sources", { keyPath: "cacheKey" });
                store.createIndex("facility-asof", ["facilityId", "asOfDate"], { unique: false });
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        await new Promise((resolve, reject) => {
            const transaction = database.transaction("booking-curve-raw-sources", "readwrite");
            for (const record of records) {
                transaction.objectStore("booking-curve-raw-sources").put(record);
            }
            transaction.oncomplete = resolve;
            transaction.onerror = () => reject(transaction.error);
        });
        database.close();
        const { IDBIndex, IDBObjectStore } = globalThis;
        const loaded = [];
        const { get } = IDBObjectStore.prototype;
        IDBObjectStore.prototype.get = function (key) {
            loaded.push(key);
            return get.call(this, key);
        };
        let wholeRecordReads = 0;
        const originals = [IDBIndex, IDBObjectStore].flatMap(({ prototype }) => (
            ["getAll", "openCursor"].map((name) => ({ name, prototype, run: prototype[name] }))
        ));
        for (const { name, prototype, run } of originals) {
            prototype[name] = function (...args) {
                wholeRecordReads += 1;
                return run.apply(this, args);
            };
        }
        const reader = globalThis.__createLegacySeedReader();
        const seeds = await reader.readLatest({ asOfDate, facilityId, tasks });
        const loadedKeys = loaded.splice(0);
        const unknownSeeds = await reader.readLatest({ asOfDate, facilityId, tasks: tasks.slice(-1) });
        IDBObjectStore.prototype.get = get;
        for (const { name, prototype, run } of originals) {
            prototype[name] = run;
        }
        return { loadedKeys, loadedLater: loaded.length, seeds, unknownSeeds, wholeRecordReads };
    }, {
        asOfDate: "20260723",
        facilityId: context.facilityId,
        records: [
            ...otherRooms,
            classic(exact, "20260721"), classic(exact, "20260722"), classic(exact, "20260723"),
            classic(older, "20260720"),
            classic(broken, "20260719"), classic(broken, "20260722", { fetchedAt: "not a date" }),
            classic(unusable, "20260722", { response: { stay_date: "20200101" } }),
            classic(newer, "20260722"), classic(newer, "20260724"),
            { ...classic(unknown, "20260723"), cacheKey: "facility:yad:other|asOf:20260723|", facilityId: "yad:other" }
        ],
        // A stay date can be asked for in two roles, and a source must still come once.
        tasks: [exact, older, broken, unusable, newer, { ...exact, role: "recent-reference" }, unknown]
    });
    assert.deepEqual(
        result.seeds.map((seed) => [seed.stayDate, seed.asOfDate, seed.response.booking_curve[0].all.this_year_room_sum]).sort(),
        [["20260801", "20260723", 23], ["20260802", "20260720", 20], ["20260803", "20260719", 19], ["20260805", "20260722", 22]],
        "each source must come from its newest usable record up to the requested day"
    );
    assert.deepEqual(
        result.loadedKeys.map((key) => /stayDate:\d{6}(\d{2})\|asOf:\d{6}(\d{2})/u.exec(key).slice(1).join("/")).sort(),
        ["01/23", "02/20", "03/19", "03/22", "04/22", "05/22"],
        "only the newest record of a wanted source may be loaded, and an older one only when that cannot be used"
    );
    assert.equal(result.wholeRecordReads, 0, "the search must read keys instead of whole records");
    assert.deepEqual([result.unknownSeeds, result.loadedLater], [[], 0], "a source that Classic never stored must cost no reading");
}

/** Every write counts all stored sources, so the answers that arrive during one are stored by the next. */
async function verifyWaitingResponsesAreStoredTogether() {
    const stayDate = "20260723";
    const waitingContext = {
        ...context,
        roomScopes: [roomScopes[0], ...["a", "b", "c", "d", "e"].map((roomGroupId) => ({
            ...roomScopes[1],
            key: `room:${roomGroupId}`,
            roomGroupId
        }))],
        visibleStayDates: [stayDate]
    };
    const tasks = model.buildNextBookingCurveCurrentTasks({ context: waitingContext, stayDate });
    const [taskOfC] = model.buildNextBookingCurveCurrentTasks({ context: waitingContext, scopeKeys: ["room:c"], stayDate });
    const allScopes = waitingContext.roomScopes.map((scope) => scope.key).sort();
    const withoutC = allScopes.filter((scopeKey) => scopeKey !== "room:c");
    const run = async ({ duringFirstWrite = () => undefined, rejectedSourceKey = null }) => {
        const announced = [];
        const calls = [];
        const records = [];
        const states = [];
        let requestCount = 0;
        let releaseFirstWrite;
        const firstWrite = new Promise((resolve) => { releaseFirstWrite = resolve; });
        const coordinator = createCoordinator({
            legacySeedReader: { async readLatest() { return []; } },
            now: () => new Date("2026-07-23T01:00:00.000Z"),
            store: {
                async addAndPrune(added) {
                    calls.push(added.length);
                    if (calls.length === 1) {
                        await firstWrite;
                    }
                    if (added.some((record) => record.sourceKey === rejectedSourceKey)) {
                        throw new Error("the source cannot be stored");
                    }
                    const fresh = added.filter((record) => !records.some((item) => item.recordKey === record.recordKey));
                    records.push(...fresh);
                    return { addedCount: fresh.length, deletedCount: 0 };
                },
                async readLatestBySourceKeys(sourceKeys) {
                    return records.filter((record) => sourceKeys.includes(record.sourceKey));
                }
            },
            transport: {
                async read(request) {
                    requestCount += 1;
                    return { booking_curve: [], stay_date: request.stayDate };
                }
            },
            windowHost: fakeWindow
        });
        coordinator.subscribe((state) => states.push(state));
        coordinator.subscribeStored((event) => announced.push(event.scopeKey));
        const { completion } = await coordinator.ensureCurrent({
            context: waitingContext,
            signal: new AbortController().signal,
            stayDate,
            waitForCompletion: false
        });
        const deadline = Date.now() + 5_000;
        while (requestCount < tasks.length && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        duringFirstWrite({ coordinator, records });
        releaseFirstWrite();
        await completion;
        await new Promise((resolve) => setTimeout(resolve, 5));
        const { errorCount, skippedCount, storedCount } = states.at(-1);
        coordinator.stop();
        return {
            announced: announced.sort(),
            calls,
            counts: { errorCount, skippedCount, storedCount },
            storedSources: new Set(records.map((record) => record.sourceKey)).size
        };
    };
    assert.equal(tasks.length, 6);
    const [normal, rejected, interrupted, storedElsewhere] = await Promise.all([
        run({}),
        run({ rejectedSourceKey: taskOfC.sourceKey }),
        run({ duringFirstWrite: ({ coordinator }) => coordinator.suspend("document-hidden") }),
        run({
            duringFirstWrite: ({ records }) => records.push(model.createNextBookingCurveSourceRecord({
                asOfDate: context.asOfDate,
                facilityId: context.facilityId,
                fetchedAt: "2026-07-23T00:59:00.000Z",
                response: { booking_curve: [], stay_date: stayDate },
                task: taskOfC
            }))
        })
    ]);
    assert.deepEqual(normal, {
        announced: allScopes,
        calls: [1, 5],
        counts: { errorCount: 0, skippedCount: 0, storedCount: 6 },
        storedSources: 6
    });
    assert.deepEqual(rejected, {
        announced: withoutC,
        calls: [1, 5, 1, 1, 1, 1, 1],
        counts: { errorCount: 1, skippedCount: 0, storedCount: 5 },
        storedSources: 5
    }, "a source that cannot be stored must not take the others with it");
    assert.deepEqual(interrupted.calls, [1], "a hidden page must not store what was still waiting");
    assert.equal(interrupted.storedSources, 1);
    assert.deepEqual(storedElsewhere, {
        announced: withoutC,
        calls: [1, 5],
        counts: { errorCount: 0, skippedCount: 1, storedCount: 5 },
        storedSources: 6
    }, "a source that another browser tab stored meanwhile must not be counted or announced");
}

/** The usual lines are read once, after the last missing source, so this end must come in every case. */
async function verifyReferenceCompletionWaitsForEverySource() {
    const records = [];
    const gates = [];
    // Like a real request, one without an answer still ends when the reading is stopped.
    const hold = (requestSignal) => new Promise((resolve, reject) => {
        gates.push(resolve);
        requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
    });
    let requestCount = 0;
    let holdsEveryRead = false;
    const referenceCoordinator = createCoordinator({
        legacySeedReader: { async readLatest() { return []; } },
        now: () => new Date("2026-07-23T01:00:00.000Z"),
        store: {
            async addAndPrune(added) {
                records.push(...added);
                return { addedCount: added.length, deletedCount: 0 };
            },
            async readLatestBySourceKeys(sourceKeys) {
                return records.filter((record) => sourceKeys.includes(record.sourceKey));
            }
        },
        transport: {
            async read(request, requestSignal) {
                requestCount += 1;
                if (requestCount === 2) {
                    throw new Error("network");
                }
                if (requestCount === 3 || holdsEveryRead) {
                    await hold(requestSignal);
                }
                return { booking_curve: [], stay_date: request.stayDate };
            }
        },
        windowHost: fakeWindow
    });
    const start = () => referenceCoordinator.startReference({
        context,
        scopeKey: "hotel",
        targetStayDate: "20260723"
    });
    const first = await start();
    let isSettled = false;
    void first.completion.then(() => { isSettled = true; });
    const deadline = Date.now() + 8_000;
    while (records.length < first.dueTaskCount - 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(records.length, first.dueTaskCount - 2, "one source failed and one has not answered yet");
    assert.equal(isSettled, false, "a source without an answer must keep the reading open");
    gates.shift()();
    await first.completion;
    assert.equal(records.length, first.dueTaskCount - 1, "a source that failed must not keep the reading open");

    holdsEveryRead = true;
    const requestsBefore = requestCount;
    const second = await start();
    assert.equal(second.dueTaskCount > 0, true);
    while (requestCount === requestsBefore && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    referenceCoordinator.suspend("document-hidden");
    await second.completion;
    assert.equal(records.length, first.dueTaskCount - 1, "a hidden page must end the reading without storing more");
    referenceCoordinator.stop();
}

async function verifyStickyHttpStop() {
    assert.equal(rateLimitedReadCount, 1);
    const stoppedStateIndex = rateLimitedStates.length;
    const otherContext = { ...oneScopeContext, asOfDate: "20260724", facilityId: "yad:other" };
    const signal = new AbortController().signal;
    for (const nextContext of [oneScopeContext, otherContext]) {
        rateLimitedCoordinator.suspend("document-hidden");
        rateLimitedCoordinator.suspend("facility-context-changed");
        const current = await rateLimitedCoordinator.ensureCurrent({
            context: nextContext,
            repairInternalGaps: true,
            signal,
            stayDate: "20260723"
        });
        assert.equal(current.outcome, "aborted", "a blocked current read must report that no request started");
        assert.equal(current.dueTaskCount, 0);
        const reference = await rateLimitedCoordinator.startReference({
            context: nextContext,
            scopeKey: "hotel",
            targetStayDate: "20260723"
        });
        assert.equal(reference.outcome, "aborted");
        await rateLimitedCoordinator.ensureVisibleHotelCurrent({ context: nextContext, signal });
        await rateLimitedCoordinator.startBackground(nextContext);
        assert.equal(
            await rateLimitedCoordinator.prioritizeVisibleCurrent({
                scopeKey: "hotel",
                stayDates: nextContext.visibleStayDates
            }),
            null
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
    }
    assert.equal(
        rateLimitedReadCount,
        1,
        "429 must block every later current, reference, background and prioritized request until reload"
    );
    assert.equal(rateLimitedStates.at(-1).status, "stopped");
    assert.equal(
        rateLimitedStates.at(-1).stopReason,
        "http-429",
        "later hidden / route / context suspends must keep showing the blocking HTTP stop"
    );
    assert.equal(rateLimitedStates.at(-1).requestCount, 1);
    assert.equal(
        rateLimitedStates.slice(stoppedStateIndex).some((state) => (
            state.status !== "stopped" || state.stopReason !== "http-429"
        )),
        false,
        "a blocked coordinator must never publish a revived run"
    );
    const readOnlyCoordinator = createCoordinator({
        store: {
            async addAndPrune() {
                throw new Error("must not store after 401");
            },
            async readLatestBySourceKeys() {
                return [];
            }
        },
        transport: {
            async read() {
                throw new Error("must not request after an external 401 stop");
            }
        },
        windowHost: fakeWindow
    });
    readOnlyCoordinator.suspend("http-401");
    readOnlyCoordinator.suspend("document-hidden");
    const readOnlyStates = [];
    readOnlyCoordinator.subscribe((state) => {
        readOnlyStates.push({ ...state });
    });
    await readOnlyCoordinator.ensureCurrent({ context: oneScopeContext, signal, stayDate: "20260723" });
    await readOnlyCoordinator.startReference({
        context: oneScopeContext,
        scopeKey: "hotel",
        targetStayDate: "20260723"
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(readOnlyStates.at(-1).stopReason, "http-401", "an external 401 stop must also be sticky");
    readOnlyCoordinator.stop();
}

async function verifyConsecutiveErrorStopIsNotRetriedForSameContext() {
    const states = [];
    const requests = [];
    const failingCoordinator = createCoordinator({
        legacySeedReader: { async readLatest() { return []; } },
        store: {
            async addAndPrune() {
                throw new Error("must not store failed reads");
            },
            async readLatestBySourceKeys() {
                return [];
            }
        },
        transport: {
            async read(request) {
                requests.push(request);
                throw new Error("booking-curve-fixture-error");
            }
        },
        windowHost: fakeWindow
    });
    failingCoordinator.subscribe((state) => {
        states.push({ ...state });
    });
    await failingCoordinator.startBackground(context);
    for (let attempt = 0; attempt < 40 && states.at(-1)?.status !== "stopped"; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(states.at(-1).stopReason, "consecutive-errors");
    const stoppedRequestCount = requests.length;
    failingCoordinator.suspend("document-hidden");
    await failingCoordinator.startBackground(context);
    await failingCoordinator.ensureCurrent({
        context,
        signal: new AbortController().signal,
        stayDate: context.visibleStayDates[0]
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(
        requests.length,
        stoppedRequestCount,
        "the same context must not be retried after a consecutive-error stop"
    );
    assert.equal(states.at(-1).stopReason, "consecutive-errors");
    await failingCoordinator.ensureCurrent({
        context: { ...context, asOfDate: "20260724" },
        signal: new AbortController().signal,
        stayDate: context.visibleStayDates[0]
    });
    assert.ok(
        requests.length > stoppedRequestCount,
        "a different context may still request after a consecutive-error stop"
    );
    failingCoordinator.stop();
}

async function verifyConsecutiveErrorsAreCountedPerContext() {
    const states = [];
    const requests = [];
    const contextB = { ...context, asOfDate: "20260724" };
    const perContextCoordinator = createCoordinator({
        legacySeedReader: { async readLatest() { return []; } },
        now: () => new Date("2026-07-24T01:00:00.000Z"),
        store: {
            async addAndPrune(records) {
                return { addedCount: records.length, deletedCount: 0 };
            },
            async readLatestBySourceKeys() {
                return [];
            }
        },
        transport: {
            async read(request) {
                requests.push(request);
                const contextBRequestIndex = requests.length - stoppedRequestCountOfA;
                if (stoppedRequestCountOfA === null || contextBRequestIndex === 1) {
                    throw new Error("booking-curve-fixture-error");
                }
                return {
                    booking_curve: [{
                        all: { this_year_room_sum: 1 },
                        date: "2026-07-24",
                        group: { this_year_room_sum: 0 },
                        transient: { this_year_room_sum: 1 }
                    }],
                    stay_date: request.stayDate
                };
            }
        },
        windowHost: fakeWindow
    });
    let stoppedRequestCountOfA = null;
    perContextCoordinator.subscribe((state) => {
        states.push({ ...state });
    });
    await perContextCoordinator.startBackground(context);
    for (let attempt = 0; attempt < 40 && states.at(-1)?.status !== "stopped"; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(states.at(-1).stopReason, "consecutive-errors");
    stoppedRequestCountOfA = requests.length;
    const stateIndexOfB = states.length;
    const currentOfB = await perContextCoordinator.ensureCurrent({
        context: contextB,
        signal: new AbortController().signal,
        stayDate: contextB.visibleStayDates[0]
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.ok(currentOfB.dueTaskCount > 1, "the fixture needs several current sources of context B");
    assert.equal(
        requests.length - stoppedRequestCountOfA,
        currentOfB.dueTaskCount,
        "context B must keep requesting after its first failure instead of inheriting A's error count"
    );
    assert.equal(
        states.slice(stateIndexOfB).some((state) => state.stopReason === "consecutive-errors"),
        false,
        "one failure of context B must not stop it as consecutive errors"
    );
    const requestCountAfterB = requests.length;
    perContextCoordinator.suspend("document-hidden");
    await perContextCoordinator.ensureCurrent({
        context: contextB,
        signal: new AbortController().signal,
        stayDate: contextB.visibleStayDates[1]
    });
    assert.ok(
        requests.length > requestCountAfterB,
        "context B must not be recorded as consecutive-error stopped for the page session"
    );
    perContextCoordinator.stop();
}

await verifyPrioritizedVisibleCurrent();
await verifyContextAndStorageGuards();

async function verifyPrioritizedVisibleCurrent() {
    const prioritizedContext = {
        asOfDate: "20260722",
        facilityId: "yad:fixture",
        roomScopes: [
            { key: "hotel", kind: "hotel", roomGroupId: null },
            { key: "room:a", kind: "roomGroup", roomGroupId: "a" },
            { key: "room:b", kind: "roomGroup", roomGroupId: "b" }
        ],
        visibleStayDates: ["20260801", "20260802", "20260803"]
    };
    const storedRecords = [];
    const requested = [];
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    const prioritizedCoordinator = createCoordinator({
        backgroundRequestLimits: { bootstrap: 1, "daily-delta": 1 },
        legacySeedReader: { async readLatest() { return []; } },
        now: () => new Date("2026-07-22T01:00:00.000Z"),
        store: {
            async addAndPrune(records) {
                storedRecords.push(...records);
                return { addedCount: records.length, deletedCount: 0 };
            },
            async readLatestBySourceKeys(sourceKeys) {
                return storedRecords.filter((record) => sourceKeys.includes(record.sourceKey));
            }
        },
        transport: {
            async read(request) {
                requested.push(`${request.roomGroupId ?? "hotel"}:${request.stayDate}`);
                if (requested.length === 1) {
                    await firstGate;
                }
                return {
                    booking_curve: [{
                        all: { this_year_room_sum: 1 },
                        date: "2026-07-22",
                        group: { this_year_room_sum: 0 },
                        transient: { this_year_room_sum: 1 }
                    }],
                    stay_date: request.stayDate
                };
            }
        },
        windowHost: fakeWindow
    });
    const stayDates = [...prioritizedContext.visibleStayDates, "20261231"];
    assert.equal(
        await prioritizedCoordinator.prioritizeVisibleCurrent({ scopeKey: "room:b", stayDates }),
        null,
        "a selection must not start requests before a verified page context exists"
    );
    await prioritizedCoordinator.startBackground(prioritizedContext);
    const roomB = await prioritizedCoordinator.prioritizeVisibleCurrent({ scopeKey: "room:b", stayDates });
    const roomA = await prioritizedCoordinator.prioritizeVisibleCurrent({ scopeKey: "room:a", stayDates });
    assert.deepEqual(
        roomB.pendingStayDates,
        prioritizedContext.visibleStayDates,
        "only due dates inside the visible calendar range may be requested"
    );
    releaseFirst();
    await Promise.all([roomA.completion, roomB.completion]);
    assert.equal(requested.length, 7, "prioritized sources must not consume the background session limit");
    assert.equal(new Set(requested).size, 7, "each prioritized source must be requested once");
    const afterSelection = requested.slice(2).map((entry) => entry.split(":")[0]);
    assert.ok(
        afterSelection.lastIndexOf("a") < afterSelection.lastIndexOf("b"),
        "the latest room selection must finish before an earlier one"
    );
    const repeated = await prioritizedCoordinator.prioritizeVisibleCurrent({ scopeKey: "room:a", stayDates });
    assert.deepEqual(repeated.pendingStayDates, [], "a source stored today must not be requested again");
    prioritizedCoordinator.suspend("http-429");
    assert.equal(
        await prioritizedCoordinator.prioritizeVisibleCurrent({ scopeKey: "room:b", stayDates }),
        null,
        "a stop guard must also block prioritized requests"
    );
    prioritizedCoordinator.stop();
}

async function verifyContextAndStorageGuards() {
    const roomScopes = [
        { key: "hotel", kind: "hotel", roomGroupId: null },
        { key: "room:a", kind: "roomGroup", roomGroupId: "a" },
        { key: "room:b", kind: "roomGroup", roomGroupId: "b" }
    ];
    const contextFor = (facilityId) => ({
        asOfDate: "20260722",
        facilityId,
        roomScopes,
        visibleStayDates: ["20260801", "20260802", "20260803"]
    });
    const createHarness = ({ limits, overrides = () => ({}) } = {}) => {
        const records = [];
        const requested = [];
        const store = {
            async addAndPrune(nextRecords) {
                records.push(...nextRecords);
                return { addedCount: nextRecords.length, deletedCount: 0 };
            },
            async readLatestBySourceKeys(sourceKeys) {
                return records.filter((record) => sourceKeys.includes(record.sourceKey));
            }
        };
        Object.assign(store, overrides(records));
        return {
            coordinator: createCoordinator({
                ...(limits === undefined ? {} : { backgroundRequestLimits: limits }),
                legacySeedReader: { async readLatest() { return []; } },
                now: () => new Date("2026-07-22T01:00:00.000Z"),
                store,
                transport: {
                    async read(request) {
                        requested.push(`${request.roomGroupId ?? "hotel"}:${request.stayDate}`);
                        return { booking_curve: [], stay_date: request.stayDate };
                    }
                },
                windowHost: fakeWindow
            }),
            records,
            requested
        };
    };
    const createGate = () => {
        let release;
        const promise = new Promise((resolve) => { release = resolve; });
        return { promise, release };
    };
    const signal = new AbortController().signal;

    const referenceGate = createGate();
    let holdReference = true;
    const reference = createHarness({
        overrides: (records) => ({
            async readLatestBySourceKeys(sourceKeys) {
                if (holdReference && sourceKeys.length > 3) {
                    holdReference = false;
                    await referenceGate.promise;
                }
                return records.filter((record) => sourceKeys.includes(record.sourceKey));
            }
        })
    });
    const staleReference = reference.coordinator.startReference({
        context: contextFor("A"),
        scopeKey: "hotel",
        targetStayDate: "20260801"
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await reference.coordinator.ensureCurrent({
        context: contextFor("B"),
        scopeKeys: ["hotel"],
        signal,
        stayDate: "20260801"
    });
    referenceGate.release();
    assert.equal((await staleReference).outcome, "aborted");
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(
        reference.records.filter((record) => !record.sourceKey.includes(`facility:${record.facilityId}|`)),
        [],
        "a reference plan of the previous facility must not be stored under the next one"
    );
    assert.deepEqual(reference.requested, ["hotel:20260801"]);
    reference.coordinator.stop();
    const taskOfFacilityA = model.buildNextBookingCurveCurrentTasks({
        context: contextFor("A"),
        scopeKeys: ["hotel"],
        stayDate: "20260801"
    })[0];
    const buildRecord = (facilityId) => model.createNextBookingCurveSourceRecord({
        asOfDate: "20260721",
        facilityId,
        fetchedAt: "2026-07-21T01:00:00.000Z",
        response: {
            booking_curve: [{ all: { this_year_room_sum: 7 }, date: "2026-07-01" }],
            stay_date: "20260801"
        },
        task: taskOfFacilityA
    });
    assert.throws(() => buildRecord("B"), /another facility/u);

    let readCount = 0;
    const failingRead = createHarness({
        overrides: (records) => ({
            async readLatestBySourceKeys(sourceKeys) {
                readCount += 1;
                if (readCount === 2) {
                    throw new Error("synthetic-transient-read-failure");
                }
                return records.filter((record) => sourceKeys.includes(record.sourceKey));
            }
        })
    });
    failingRead.records.push(buildRecord("A"));
    await failingRead.coordinator.ensureCurrent({
        context: contextFor("A"),
        scopeKeys: ["hotel"],
        signal,
        stayDate: "20260801"
    });
    assert.equal(readCount, 2);
    assert.equal(
        failingRead.records.length,
        1,
        "a failed read before writing must keep the stored history instead of replacing it"
    );
    failingRead.coordinator.stop();

    const gateByRoom = { a: createGate(), b: createGate() };
    const reversed = createHarness({
        limits: { bootstrap: 0, "daily-delta": 0 },
        overrides: () => ({
            async readLatestHeaders(_facilityId, sourceKeys) {
                const room = /roomGroup:(a|b)$/u.exec(sourceKeys.length === 3 ? sourceKeys[0] : "")?.[1];
                if (room !== undefined) {
                    await gateByRoom[room].promise;
                }
                return [];
            }
        })
    });
    await reversed.coordinator.startBackground(contextFor("A"));
    const stayDates = contextFor("A").visibleStayDates;
    const earlier = reversed.coordinator.prioritizeVisibleCurrent({ scopeKey: "room:a", stayDates });
    const latest = reversed.coordinator.prioritizeVisibleCurrent({ scopeKey: "room:b", stayDates });
    gateByRoom.b.release();
    const latestSources = await latest;
    gateByRoom.a.release();
    await Promise.all([latestSources.completion, (await earlier).completion]);
    assert.deepEqual(
        reversed.requested.map((entry) => entry.split(":")[0]),
        ["b", "b", "b", "a", "a", "a"],
        "the latest selection must stay first even when an earlier one finishes reading later"
    );
    reversed.coordinator.stop();

    const backgroundTasks = model.buildNextBookingCurveBackgroundTasks(contextFor("A"));
    assert.deepEqual(
        selectDueTasks({
            asOfDate: "20260722",
            existingRecords: backgroundTasks
                .filter((task) => task.role === "current" && task.scope === "hotel")
                .map((task) => ({ asOfDate: "20260721", landing: null, sourceKey: task.sourceKey })),
            limit: 5,
            tasks: backgroundTasks
        }).map((task) => task.roomGroupId ?? "hotel"),
        ["hotel", "hotel", "hotel", "a", "b"],
        "stale hotel sources must be refreshed before missing room sources"
    );
}

/** In-memory stores expose the same headers that the browser store derives from record keys. */
function createCoordinator(options) {
    return coordinatorModule.createNextBookingCurveAcquisitionCoordinator({
        ...options,
        store: {
            async readLatestHeaders(_facilityId, sourceKeys) {
                return (await options.store.readLatestBySourceKeys(sourceKeys))
                    .map(storeModule.toNextBookingCurveSourceHeader);
            },
            ...options.store
        }
    });
}

function selectDueTasks({ existingRecords, ...options }) {
    return model.selectNextBookingCurveDueTasks({
        ...options,
        existingSources: existingRecords.map(storeModule.toNextBookingCurveSourceHeader)
    });
}

async function verifyAcquisitionRuntime(browser) {
    const runtimeBundle = await build({
        bundle: true,
        format: "iife",
        globalName: "AcquisitionRuntimeFixture",
        platform: "browser",
        stdin: {
            contents: 'export * from "./src/next/bookingCurve/bookingCurveAcquisitionRuntime.ts";',
            loader: "ts",
            resolveDir: projectRoot
        },
        target: "chrome120",
        write: false
    });
    const page = await browser.newPage();
    try {
        await page.route("http://acquisition-runtime.test/", (route) => route.fulfill({
            body: `<!doctype html><html><head><meta charset="utf-8"></head><body><header><button>施設A（mock）</button></header>
<main><div id="strip"></div></main><p>最終データ更新: 2026年7月22日</p></body></html>`,
            contentType: "text/html; charset=utf-8"
        }));
        await page.goto("http://acquisition-runtime.test/");
        await page.addScriptTag({ content: runtimeBundle.outputFiles[0].text });
        const result = await page.evaluate(async () => {
            const wait = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));
            const renderMonths = (...months) => {
                globalThis.document.querySelector("#strip").innerHTML = months.map((month) => (
                    `<section data-testid="monthly-calendar">${Array.from({ length: 28 }, (_, index) => {
                        const stayDate = `2026-${month}-${String(index + 1).padStart(2, "0")}`;
                        return `<a data-testid="calendar-date-${stayDate}"><b data-testid="room-num-${stayDate}">1</b></a>`;
                    }).join("")}</section>`
                )).join("");
            };
            renderMonths("08", "09");
            const calls = { background: 0, clear: 0, facilityReads: 0, visibleHotel: 0 };
            let visibleHotelOutcome = "aborted";
            const listeners = new Set();
            let blockingStopReason = null;
            const emitState = (status) => {
                const stopReason = status === "stopped" ? blockingStopReason : null;
                for (const listener of listeners) {
                    listener({ errorCount: 0, mode: null, processedCount: 0, requestCount: 0, skippedCount: 0, status, stopReason, storedCount: 0, totalCount: 0 });
                }
            };
            const handle = globalThis.AcquisitionRuntimeFixture.startBookingCurveAcquisitionRuntime(
                globalThis.document,
                globalThis.window,
                {
                    calendarSummary: {
                        clear() { calls.clear += 1; },
                        setContext() {},
                        stop() {}
                    },
                    coordinator: {
                        getBlockingStopReason() { return blockingStopReason; },
                        async ensureVisibleHotelCurrent() {
                            calls.visibleHotel += 1;
                            emitState("idle");
                            return { candidateTaskCount: 1, dueTaskCount: 1, outcome: visibleHotelOutcome };
                        },
                        async startBackground() { calls.background += 1; },
                        stop() {},
                        subscribe(listener) {
                            listeners.add(listener);
                            emitState("idle");
                            return () => listeners.delete(listener);
                        },
                        suspend() { emitState("stopped"); }
                    },
                    transport: {
                        async read(request) {
                            if (request.kind === "facility") {
                                calls.facilityReads += 1;
                                return { name: "施設A（mock）", yad_no: "fixture" };
                            }
                            return { suggest_output_current_settings: [] };
                        }
                    }
                }
            );
            await wait(60);
            const initial = { ...calls };
            renderMonths("09", "10");
            await wait(60);
            const afterStoppedNavigation = { ...calls };
            visibleHotelOutcome = "ready";
            renderMonths("10", "11");
            await wait(60);
            const afterReadyNavigation = { ...calls };
            globalThis.document.querySelector("header button").firstChild.data = "施設B（mock）";
            await wait(60);
            const afterFacilityText = {
                ...calls,
                state: globalThis.document.documentElement.getAttribute("data-ra-next-booking-curve-acquisition-state")
            };
            globalThis.document.querySelector("header button").firstChild.data = "施設A（mock）";
            await wait(60);
            const beforeBlockingStop = { ...calls };
            blockingStopReason = "http-429";
            emitState("stopped");
            renderMonths("11", "12");
            await wait(60);
            const afterBlockingStop = {
                ...calls,
                text: globalThis.document.querySelector("[data-ra-next-booking-curve-acquisition-root]")?.textContent ?? ""
            };
            handle.stop();
            return {
                afterBlockingStop,
                afterFacilityText,
                afterReadyNavigation,
                afterStoppedNavigation,
                beforeBlockingStop,
                initial
            };
        });
        assert.equal(result.initial.background, 1);
        assert.equal(result.afterStoppedNavigation.visibleHotel, 1);
        assert.equal(
            result.afterStoppedNavigation.background,
            1,
            "an aborted month-navigation plan must not continue into background acquisition"
        );
        assert.equal(result.afterReadyNavigation.background, 2);
        assert.equal(
            result.afterFacilityText.facilityReads,
            result.afterReadyNavigation.facilityReads + 1,
            "a text-only facility change must revalidate the page context"
        );
        assert.ok(result.afterFacilityText.clear > result.afterReadyNavigation.clear);
        assert.equal(result.afterFacilityText.background, 2, "a mismatched facility must not start acquisition");
        assert.deepEqual(
            {
                background: result.afterBlockingStop.background,
                facilityReads: result.afterBlockingStop.facilityReads,
                visibleHotel: result.afterBlockingStop.visibleHotel
            },
            {
                background: result.beforeBlockingStop.background,
                facilityReads: result.beforeBlockingStop.facilityReads,
                visibleHotel: result.beforeBlockingStop.visibleHotel
            },
            "a 429 stop must block later context reads and acquisition until reload"
        );
        assert.match(result.afterBlockingStop.text, /停止 アクセス頻度制限/u);
        await verifyContextReadHttpStop(page);
    } finally {
        await page.close();
    }
}

/** A 429 on the Top context reads must become the sticky acquisition stop. */
async function verifyContextReadHttpStop(page) {
    const result = await page.evaluate(async () => {
        const wait = (ms) => new Promise((resolve) => globalThis.setTimeout(resolve, ms));
        const renderMonths = (...months) => {
            globalThis.document.querySelector("#strip").innerHTML = months.map((month) => (
                `<section data-testid="monthly-calendar">${Array.from({ length: 28 }, (_, index) => {
                    const stayDate = `2026-${month}-${String(index + 1).padStart(2, "0")}`;
                    return `<a data-testid="calendar-date-${stayDate}"><b data-testid="room-num-${stayDate}">1</b></a>`;
                }).join("")}</section>`
            )).join("");
        };
        globalThis.document.querySelector("header button").firstChild.data = "施設A（mock）";
        renderMonths("08", "09");
        const calls = { background: 0, transportReads: 0, visibleHotel: 0 };
        const suspendReasons = [];
        const listeners = new Set();
        let blockingStopReason = null;
        let status = "idle";
        let stopReason = null;
        const emitState = () => {
            for (const listener of listeners) {
                listener({ errorCount: 0, mode: null, processedCount: 0, requestCount: 0, skippedCount: 0, status, stopReason, storedCount: 0, totalCount: 0 });
            }
        };
        const handle = globalThis.AcquisitionRuntimeFixture.startBookingCurveAcquisitionRuntime(
            globalThis.document,
            globalThis.window,
            {
                coordinator: {
                    getBlockingStopReason() { return blockingStopReason; },
                    async ensureVisibleHotelCurrent() {
                        calls.visibleHotel += 1;
                        return { candidateTaskCount: 0, dueTaskCount: 0, outcome: "ready" };
                    },
                    async startBackground() { calls.background += 1; },
                    stop() {},
                    subscribe(listener) {
                        listeners.add(listener);
                        emitState();
                        return () => listeners.delete(listener);
                    },
                    suspend(reason) {
                        suspendReasons.push(reason);
                        if (["http-401", "http-403", "http-429"].includes(reason)) {
                            blockingStopReason ??= reason;
                        }
                        status = "stopped";
                        stopReason = blockingStopReason ?? reason;
                        emitState();
                    }
                },
                transport: {
                    async read(request) {
                        calls.transportReads += 1;
                        if (request.kind === "facility") {
                            const error = new Error("Next read request failed: facility (429)");
                            error.name = "NextReadHttpError";
                            error.status = 429;
                            throw error;
                        }
                        return { suggest_output_current_settings: [] };
                    }
                }
            }
        );
        await wait(60);
        const afterRateLimit = { ...calls };
        renderMonths("09", "10");
        await wait(60);
        globalThis.document.dispatchEvent(new Event("visibilitychange"));
        await wait(60);
        const afterNavigation = {
            ...calls,
            state: globalThis.document.documentElement.getAttribute("data-ra-next-booking-curve-acquisition-state"),
            suspendReasons,
            text: globalThis.document.querySelector("[data-ra-next-booking-curve-acquisition-root]")?.textContent ?? ""
        };
        handle.stop();
        return { afterNavigation, afterRateLimit };
    });
    assert.ok(result.afterRateLimit.transportReads > 0, "the fixture must reach the context reads once");
    assert.equal(
        result.afterNavigation.suspendReasons.includes("http-429"),
        true,
        "a 429 on a Top context read must be recorded as the acquisition HTTP stop"
    );
    assert.equal(
        result.afterNavigation.transportReads,
        result.afterRateLimit.transportReads,
        "after a context-read 429, month navigation and re-show must not read the context again"
    );
    assert.equal(result.afterNavigation.visibleHotel, 0);
    assert.equal(result.afterNavigation.background, 0);
    assert.equal(result.afterNavigation.state, "stopped");
    assert.match(result.afterNavigation.text, /停止 アクセス頻度制限/u);
}

async function launchStoreFixtureBrowser() {
    const executablePaths = [
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
        chromium.executablePath(),
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/opt/google/chrome/chrome"
    ].filter((candidate) => typeof candidate === "string" && existsSync(candidate));
    assert.notEqual(
        executablePaths.length,
        0,
        "no Chromium or Chrome executable found for booking curve store fixture"
    );
    return chromium.launch({
        args: ["--no-sandbox"],
        executablePath: executablePaths[0],
        headless: true
    });
}

function buildClassicRawSourceRecord(options) {
    const roomGroupId = options.task.roomGroupId;
    return {
        cacheKey: contractModule.buildBookingCurveRawSourceCacheKey({
            facilityId: options.facilityId,
            stayDate: options.task.stayDate,
            asOfDate: options.asOfDate,
            scope: options.task.scope,
            ...(roomGroupId === null ? {} : { roomGroupId }),
            endpoint: contractModule.BOOKING_CURVE_ENDPOINT,
            query: options.task.query
        }),
        facilityId: options.facilityId,
        stayDate: options.task.stayDate,
        asOfDate: options.asOfDate,
        scope: options.task.scope,
        roomGroupId,
        endpoint: contractModule.BOOKING_CURVE_ENDPOINT,
        query: options.task.query,
        fetchedAt: options.fetchedAt,
        schemaVersion: contractModule.BOOKING_CURVE_RAW_SOURCE_SCHEMA_VERSION,
        response: options.response
    };
}

console.log("Next booking curve acquisition checks passed");
