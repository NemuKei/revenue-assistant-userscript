import assert from "node:assert/strict";
import { importBundledTypeScript } from "./import-typescript-module.mjs";

const { buildLiveCalendarGroupEvidence } = await importBundledTypeScript(
    "../src/next/live/liveCalendarGroupEvidence.ts",
    import.meta.url
);

const facilityId = "yad:test";
const asOfDate = "20260722";
const stayDate = "20260812";

const ready = readGroup([bookingRecord({ group: 0 })]);
assert.equal(ready.status, "ready");
assert.equal(ready.value.points[0]?.value, 0, "group zero must remain a direct ready value");
assert.equal(ready.value.source.freshnessDays, 0);

const partial = readGroup([bookingRecord({})]);
assert.equal(partial.status, "missing");
assert.equal(partial.reason, "segment-points-missing");

for (const pastAsOfDate of ["20260721", "20260707"]) {
    const pendingTail = readGroup([bookingRecord({ asOfDate: pastAsOfDate, group: 3 })]);
    assert.equal(
        pendingTail.status,
        "tail-pending",
        "a preserved historical prefix must not masquerade as today's completed tail"
    );
    assert.equal(pendingTail.sourceAsOfDate, pastAsOfDate);
}

const wrongQuery = readGroup([{ ...bookingRecord({ group: 2 }), query: `date=${stayDate}&rm_room_group_id=room-a` }]);
assert.equal(wrongQuery.status, "missing");
assert.equal(wrongQuery.reason, "booking-record-missing");

const hotelScopeDirect = readGroup([
    { ...bookingRecord({ group: 9 }), roomGroupId: "room-a", scope: "roomGroup" },
    bookingRecord({ group: 2 })
]);
assert.equal(
    hotelScopeDirect.value.points[0]?.value,
    2,
    "calendar group rooms must use the direct hotel scope instead of summing room groups"
);

const databaseMissing = readGroup([], { status: "missing", reason: "database-missing" });
assert.equal(databaseMissing.status, "missing");
assert.equal(databaseMissing.reason, "database-missing");

console.log("Next live evidence checks passed");

function readGroup(records, bookingReadStatus = { status: "ready", records }) {
    return buildLiveCalendarGroupEvidence({
        asOfDate,
        bookingRawRecords: records,
        bookingReadStatus,
        facilityId,
        visibleStayDates: [stayDate]
    })[0].groupCurve;
}

function bookingRecord(options) {
    const recordAsOfDate = options.asOfDate ?? asOfDate;
    return {
        asOfDate: recordAsOfDate,
        cacheKey: `test:${stayDate}:hotel:${recordAsOfDate}`,
        endpoint: "/api/v4/booking_curve",
        facilityId,
        fetchedAt: "2026-07-22T05:00:00.000Z",
        query: `date=${stayDate}`,
        response: {
            booking_curve: [{
                date: "20260720",
                ...(options.group === undefined ? {} : {
                    group: { this_year_room_sum: options.group }
                })
            }],
            stay_date: stayDate
        },
        roomGroupId: null,
        schemaVersion: "booking_curve_raw_source:v2",
        scope: "hotel",
        stayDate
    };
}
