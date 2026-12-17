import assert from "node:assert/strict";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const review = await importBundledTypeScript(
    "../src/next/adjustmentReview/adjustmentReviewModel.ts",
    import.meta.url
);
const parsed = review.parseAdjustmentReviewEvents({
    suggest_statuses: [
        {
            accepted_at: "2026-08-10T09:00:00+09:00",
            after_price_rank_name: "2",
            before_price_rank_name: "3",
            date: "20260830",
            reflector_name: "担当 A",
            rm_room_group_id: "room-a"
        },
        {
            accepted_at: "2026-08-22T09:00:00+09:00",
            after_price_rank_name: "4",
            before_price_rank_name: "3",
            date: "20260830",
            reflector_name: "担当 B",
            rm_room_group_id: "room-b"
        },
        {
            accepted_at: "invalid",
            after_price_rank_name: "1",
            before_price_rank_name: "2",
            date: "20260830",
            rm_room_group_id: "room-invalid"
        },
        {
            accepted_at: "2026-08-10T09:00:00+09:00",
            after_price_rank_name: "1",
            before_price_rank_name: "2",
            date: "20260901",
            rm_room_group_id: "room-outside"
        }
    ]
}, {
    asOfDate: "20260825",
    rankOrder: {
        diagnostics: [],
        ranksHighToLow: ["1", "2", "3", "4"].map((name) => ({ code: name, name })),
        source: "settings_screen"
    },
    visibleStayDates: ["20260830"]
});
assert.notEqual(parsed, null);
assert.equal(parsed.length, 2, "only valid visible events belong to the review");
assert.equal(parsed[0].actorName, "担当 B");
assert.equal(parsed[0].direction, "lower");
assert.equal(parsed[0].directionSource, "settings_screen");
assert.equal(parsed[1].direction, "raise");
assert.equal(
    parsed[1].eventKey,
    review.buildAdjustmentReviewEventKey({
        afterRankName: "2",
        beforeRankName: "3",
        reflectedAt: "2026-08-10T00:00:00.000Z",
        roomGroupId: "room-a",
        stayDate: "2026-08-30"
    }),
    "event identity must be timestamp-format independent and actor-free"
);
assert.equal(review.parseAdjustmentReviewEvents({}, {
    asOfDate: "20260825",
    visibleStayDates: ["20260830"]
}), null);

const nonNumeric = review.parseAdjustmentReviewEvents({
    suggest_statuses: [{
        accepted_at: "2026-08-10T09:00:00+09:00",
        after_price_rank_name: "B",
        before_price_rank_name: "C",
        date: "20260830",
        rm_room_group_id: "room-a"
    }]
}, {
    asOfDate: "20260825",
    visibleStayDates: ["20260830"]
});
assert.equal(nonNumeric[0].direction, "unknown", "rank appearance alone must not invent direction");

const reverseOrder = review.parseAdjustmentReviewEvents({
    suggest_statuses: [{
        accepted_at: "2026-08-10T09:00:00+09:00",
        after_price_rank_name: "2",
        before_price_rank_name: "3",
        date: "20260830",
        rm_room_group_id: "room-a"
    }]
}, {
    asOfDate: "20260825",
    rankOrder: {
        diagnostics: [],
        ranksHighToLow: ["4", "3", "2", "1"].map((name) => ({ code: name, name })),
        source: "manual_override"
    },
    visibleStayDates: ["20260830"]
});
assert.equal(
    reverseOrder[0].direction,
    "lower",
    "confirmed facility rank order must override the visual direction of numeric names"
);
const numericFallback = review.parseAdjustmentReviewEvents({
    suggest_statuses: [{
        accepted_at: "2026-08-10T09:00:00+09:00",
        after_price_rank_name: "2",
        before_price_rank_name: "3",
        date: "20260830",
        rm_room_group_id: "room-a"
    }]
}, {
    asOfDate: "20260825",
    visibleStayDates: ["20260830"]
});
assert.equal(
    numericFallback[0].direction,
    "raise",
    "missing settings evidence may use only the shared numeric-rank fallback"
);
assert.equal(numericFallback[0].directionSource, "numeric_rank_name");

const readyDecrease = { afterPace: 1, beforePace: 2, delta: -1, state: "ready" };
const readyIncrease = { afterPace: 3, beforePace: 1, delta: 2, state: "ready" };
const readyUnchanged = { afterPace: 2, beforePace: 2, delta: 0, state: "ready" };
assert.deepEqual(review.assessAdjustmentReviewIntent("raise", readyDecrease), {
    followUpDirection: null,
    nextAction: "monitor",
    state: "aligned"
}, "raising rank intends a lower booking pace and may be monitored when that direction is observed");
assert.deepEqual(review.assessAdjustmentReviewIntent("lower", readyIncrease), {
    followUpDirection: null,
    nextAction: "monitor",
    state: "aligned"
}, "lowering rank intends a higher booking pace and may be monitored when that direction is observed");
assert.deepEqual(review.assessAdjustmentReviewIntent("raise", readyIncrease), {
    followUpDirection: "raise",
    nextAction: "review-adjustment",
    state: "opposed"
}, "an observed increase after raising rank must prompt a same-direction follow-up review without claiming failure");
assert.deepEqual(review.assessAdjustmentReviewIntent("lower", readyDecrease), {
    followUpDirection: "lower",
    nextAction: "review-adjustment",
    state: "opposed"
}, "an observed decrease after lowering rank must prompt a same-direction follow-up review");
assert.deepEqual(review.assessAdjustmentReviewIntent("lower", readyUnchanged), {
    followUpDirection: "lower",
    nextAction: "review-response",
    state: "unchanged"
}, "zero change stays separate from both aligned and opposed observations");
assert.deepEqual(review.assessAdjustmentReviewIntent("unknown", readyIncrease), {
    followUpDirection: null,
    nextAction: "needs-evidence",
    state: "unavailable"
}, "a ready pace comparison cannot invent intent when rank direction is unknown");
assert.deepEqual(review.assessAdjustmentReviewIntent("raise", {
    reason: "future-window",
    state: "pending"
}), {
    followUpDirection: null,
    nextAction: "needs-evidence",
    state: "unavailable"
}, "non-ready observations must never fall back to another horizon or an action recommendation");

const events = [
    event("room-a", "20260810", "2026-08-10T09:00:00+09:00", "担当 A"),
    event("room-b", "20260822", "2026-08-22T09:00:00+09:00", "担当 B"),
    event("room-c", "20260810", "2026-08-10T09:00:00+09:00", "担当 A"),
    event("room-c", "20260812", "2026-08-12T09:00:00+09:00", "担当 C"),
    event("room-d", "20260810", "2026-08-10T09:00:00+09:00", null),
    event("room-d", "20260810", "2026-08-10T18:00:00+09:00", null),
    event("room-e", "20260827", "2026-08-27T09:00:00+09:00", "担当 E"),
    event("room-f", "20260810", "2026-08-10T09:00:00+09:00", "担当 F"),
    event("room-f", "20260818", "2026-08-18T09:00:00+09:00", "担当 F")
];
const records = [
    record("room-a", {
        "20260803": 10,
        "20260807": 11,
        "20260810": 13,
        "20260813": 14,
        "20260817": 18
    }),
    record("room-b", {
        "20260819": 8,
        "20260822": 7,
        "20260825": 9
    }),
    record("room-c", {
        "20260803": 2,
        "20260807": 3,
        "20260810": 4,
        "20260812": 5,
        "20260815": 8,
        "20260817": 9,
        "20260819": 10
    }),
    record("room-d", {
        "20260803": 1,
        "20260810": 2,
        "20260817": 3
    }),
    record("room-e", {
        "20260820": 1,
        "20260827": 2
    }),
    record("room-f", {
        "20260803": 2,
        "20260810": 4,
        "20260817": 6,
        "20260818": 7
    })
];
const rooms = ["room-a", "room-b", "room-c", "room-d", "room-e", "room-f"]
    .map((roomGroupId, order) => ({
        order,
        roomGroupId,
        roomGroupName: `部屋 ${order + 1}`
    }));

const evaluated = review.evaluateAdjustmentReviewEvents({
    asOfDate: "20260825",
    events,
    records,
    rooms
});
const byKey = new Map(evaluated.map((item) => [
    `${item.roomGroupId}|${item.reflectedDate}|${item.reflectedAt}`,
    item
]));
assert.deepEqual(findEvent(evaluated, "room-a", "20260810").observations, {
    3: { afterPace: 1, beforePace: 2, delta: -1, state: "ready" },
    7: { afterPace: 5, beforePace: 3, delta: 2, state: "ready" }
}, "3-day and 7-day windows must use their own exact points without fallback");
assert.deepEqual(findEvent(evaluated, "room-a", "20260810").intentAssessments, {
    3: { followUpDirection: null, nextAction: "monitor", state: "aligned" },
    7: { followUpDirection: "raise", nextAction: "review-adjustment", state: "opposed" }
}, "intent assessment must follow the selected horizon's exact pace instead of a shared fallback");
assert.deepEqual(findEvent(evaluated, "room-b", "20260822").observations[3], {
    afterPace: 2,
    beforePace: -1,
    delta: 3,
    state: "ready"
}, "signed cancellations must stay signed instead of being clamped to zero");
assert.equal(findEvent(evaluated, "room-b", "20260822").observations[7].state, "pending");
assert.equal(findEvent(evaluated, "room-c", "20260810").observations[3].state, "censored");
assert.equal(findEvent(evaluated, "room-c", "20260810").observations[7].state, "censored");
assert.equal(findEvent(evaluated, "room-d", "20260810", 0).observations[7].state, "excluded");
assert.equal(findEvent(evaluated, "room-d", "20260810", 1).observations[7].state, "excluded");
assert.equal(findEvent(evaluated, "room-e", "20260827").observations[7].state, "excluded");
assert.equal(findEvent(evaluated, "room-f", "20260818").observations[7].state, "missing");
assert.equal(byKey.size, evaluated.length);

function event(roomGroupId, reflectedDate, reflectedAt, actorName) {
    const beforeRankName = "3";
    const afterRankName = "2";
    return {
        actorName,
        afterRankName,
        beforeRankName,
        daysBeforeStay: daysBetween("20260830", reflectedDate),
        direction: "raise",
        directionSource: "settings_screen",
        eventKey: review.buildAdjustmentReviewEventKey({
            afterRankName,
            beforeRankName,
            reflectedAt,
            roomGroupId,
            stayDate: "20260830"
        }),
        reflectedAt: new Date(reflectedAt).toISOString(),
        reflectedDate,
        roomGroupId,
        stayDate: "20260830"
    };
}

function record(roomGroupId, values) {
    return {
        asOfDate: "20260825",
        facilityId: "facility:fixture",
        firstObservedAsOfDate: "20260801",
        landing: null,
        recordKey: `record:${roomGroupId}`,
        response: {
            booking_curve: Object.entries(values).map(([date, rooms]) => ({
                date,
                transient: { this_year_room_sum: rooms }
            })),
            stay_date: "20260830"
        },
        roomGroupId,
        scope: "roomGroup",
        source: "next-bounded-booking-curve",
        sourceKey: `source:${roomGroupId}`,
        stayDate: "20260830"
    };
}

function findEvent(values, roomGroupId, reflectedDate, index = 0) {
    return values.filter((item) => (
        item.roomGroupId === roomGroupId && item.reflectedDate === reflectedDate
    ))[index];
}

function daysBetween(stayDate, reflectedDate) {
    const start = Date.UTC(
        Number(reflectedDate.slice(0, 4)),
        Number(reflectedDate.slice(4, 6)) - 1,
        Number(reflectedDate.slice(6, 8))
    );
    const end = Date.UTC(
        Number(stayDate.slice(0, 4)),
        Number(stayDate.slice(4, 6)) - 1,
        Number(stayDate.slice(6, 8))
    );
    return Math.round((end - start) / 86_400_000);
}
