import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");
const nextSourceRoot = path.join(projectRoot, "src", "next");
const entryPath = path.join(nextSourceRoot, "entry.ts");
const transportPath = path.join(nextSourceRoot, "live", "nextReadTransport.ts");
const indexedDbPath = path.join(projectRoot, "src", "indexedDbReadOnly.ts");
const snapshotStorePath = path.join(nextSourceRoot, "analyze", "competitorHistorySnapshotStore.ts");
const priceTrendStorePath = path.join(nextSourceRoot, "analyze", "priceTrendCaptureStore.ts");
const bookingCurveStorePath = path.join(
    nextSourceRoot,
    "bookingCurve",
    "bookingCurveSourceStore.ts"
);
const monthlyProgressStorePath = path.join(
    nextSourceRoot,
    "monthlyProgress",
    "monthlyProgressStore.ts"
);
const rankLearningStorePath = path.join(
    nextSourceRoot,
    "rankLearning",
    "rankLearningStore.ts"
);
const rankLearningTypesPath = path.join(
    nextSourceRoot,
    "rankLearning",
    "rankLearningTypes.ts"
);

const expectedApiPaths = [
    "/api/v1/booking_curve/monthly",
    "/api/v1/price_trends",
    "/api/v1/suggest/output/current_settings",
    "/api/v2/competitors",
    "/api/v2/yad/info",
    "/api/v3/lincoln/suggest/status",
    "/api/v4/booking_curve",
    "/api/v5/competitor_prices"
];
const expectedRequestKinds = [
    "booking-curve",
    "competitor-prices",
    "competitors",
    "current-settings",
    "facility",
    "monthly-booking-curve",
    "price-trends",
    "rank-status"
];
const expectedFetchOptionKeys = ["credentials", "headers", "method", "signal"];
const expectedHeaderEntries = [["X-Requested-With", "XMLHttpRequest"]];
const forbiddenTransportIdentifiers = new Set([
    "EventSource",
    "GM_xmlhttpRequest",
    "SharedWorker",
    "WebSocket",
    "Worker",
    "XMLHttpRequest",
    "sendBeacon"
]);
const alwaysForbiddenIndexedDbMethods = new Set([
    "clear",
    "deleteDatabase",
    "deleteIndex",
    "deleteObjectStore",
    "put",
    "update"
]);
const allowedReadonlyIndexedDbMethods = new Set([
    "abort",
    "close",
    "continue",
    "continuePrimaryKey",
    "count",
    "databases",
    "get",
    "getAll",
    "index",
    "objectStore",
    "open",
    "openCursor",
    "openKeyCursor",
    "transaction"
]);
const allowedBoundedStoreIndexedDbMethods = new Set([
    "abort",
    "add",
    "count",
    "close",
    "createIndex",
    "createObjectStore",
    "delete",
    "get",
    "getAll",
    "index",
    "objectStore",
    "open",
    "transaction"
]);
const allowedBookingCurveStoreIndexedDbMethods = new Set([
    ...allowedBoundedStoreIndexedDbMethods,
    "continue",
    "openCursor",
    "put",
    "getAllKeys"
]);
const allowedPriceTrendStoreIndexedDbMethods = new Set([
    ...allowedBoundedStoreIndexedDbMethods,
    "getAllKeys"
]);
const allowedAppendOnlyStoreIndexedDbMethods = new Set([
    "abort",
    "add",
    "close",
    "createObjectStore",
    "get",
    "objectStore",
    "open",
    "transaction"
]);
const allowedSharedRuntimeSources = new Set([
    "src/bookingCurveRawSourceContract.ts",
    "src/competitorPriceSnapshotContract.ts",
    "src/curveCore.ts",
    "src/indexedDbReadOnly.ts",
    "src/leadTimeBuckets.ts",
    "src/rankOrder.ts",
    "src/rankRecommendation.ts"
]);
const forbiddenRuntimeSources = new Set([
    "src/bookingCurveRawSourceStore.ts",
    "src/competitorPriceSnapshotStore.ts",
    "src/main.ts",
    "src/priceTrendStore.ts",
    "src/rankRecommendationDecisionStore.ts",
    "src/rankRecommendationWriteAdapter.ts"
]);

assert.equal(existsSync(entryPath), true, "Next entry source is required");
assert.equal(existsSync(transportPath), true, "Next read transport source is required");
assert.equal(existsSync(indexedDbPath), true, "strict readonly IndexedDB source is required");
assert.equal(existsSync(snapshotStorePath), true, "bounded Next snapshot store source is required");
assert.equal(existsSync(priceTrendStorePath), true, "bounded Next price trend store source is required");
assert.equal(existsSync(bookingCurveStorePath), true, "bounded Next booking curve store source is required");
assert.equal(existsSync(monthlyProgressStorePath), true, "append-only Next monthly progress store source is required");
assert.equal(existsSync(rankLearningStorePath), true, "bounded Next rank learning store source is required");
assert.equal(existsSync(rankLearningTypesPath), true, "Next rank learning storage contract is required");

const tsconfigPath = ts.findConfigFile(projectRoot, ts.sys.fileExists, "tsconfig.json");
assert.notEqual(tsconfigPath, undefined, "tsconfig.json is required for type-aware boundary checks");
const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
assert.equal(configFile.error, undefined, formatDiagnostic(configFile.error));
const parsedConfig = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(tsconfigPath),
    { noEmit: true },
    tsconfigPath
);
assert.equal(parsedConfig.errors.length, 0, parsedConfig.errors.map(formatDiagnostic).join("\n"));
const program = ts.createProgram({
    rootNames: parsedConfig.fileNames,
    options: parsedConfig.options
});
const checker = program.getTypeChecker();

const nextCandidatePaths = collectTypeScriptFiles(nextSourceRoot)
    .filter((filePath) => !isWithinDirectory(filePath, path.join(nextSourceRoot, "dev")));
const reviewedSharedPaths = Array.from(allowedSharedRuntimeSources)
    .map((projectPath) => path.join(projectRoot, ...projectPath.split("/")))
    .filter((filePath) => existsSync(filePath));
const inspectedPaths = Array.from(new Set([...nextCandidatePaths, ...reviewedSharedPaths]));
const inspectedSources = inspectedPaths.map(getProgramSourceFile);
const transportSource = getProgramSourceFile(transportPath);

checkTransportBoundary(inspectedSources, transportSource);
checkIndexedDbBoundary(inspectedSources);
const runtimeGraph = checkRuntimeImportBoundary(inspectedPaths);

console.log(JSON.stringify({
    checkedNextSourceFiles: nextCandidatePaths.length,
    runtimeGraphFiles: runtimeGraph.size,
    rawFetchCount: 1,
    allowedApiPaths: expectedApiPaths,
    indexedDbOwner: toProjectPath(indexedDbPath),
    indexedDbMode: "readonly",
    snapshotStoreOwner: toProjectPath(snapshotStorePath),
    snapshotStoreModes: ["readonly", "readwrite"],
    snapshotRetentionLimit: 720,
    priceTrendStoreOwner: toProjectPath(priceTrendStorePath),
    priceTrendStoreModes: ["readonly", "readwrite"],
    priceTrendRetentionLimit: 11_520,
    bookingCurveStoreOwner: toProjectPath(bookingCurveStorePath),
    bookingCurveStoreModes: ["readonly", "readwrite"],
    bookingCurveRetentionLimit: 4_096,
    monthlyProgressStoreOwner: toProjectPath(monthlyProgressStorePath),
    monthlyProgressStoreModes: ["readonly", "readwrite"],
    monthlyProgressRetention: "append-only-no-automatic-prune",
    rankLearningStoreOwner: toProjectPath(rankLearningStorePath),
    rankLearningStoreModes: ["readonly", "readwrite"],
    rankLearningEventRetentionLimit: 4_096,
    rankLearningCoverageRetentionLimit: 120
}, null, 2));

function checkTransportBoundary(sources, source) {
    const fetchReferences = [];
    const forbiddenReferences = [];

    for (const currentSource of sources) {
        walk(currentSource, (node) => {
            if (isFetchReference(node)) {
                fetchReferences.push({ source: currentSource, node });
            }
            if (
                ts.isIdentifier(node)
                && forbiddenTransportIdentifiers.has(node.text)
                && isRuntimeIdentifierReference(node)
            ) {
                forbiddenReferences.push({ source: currentSource, node });
            }
            if (
                ts.isElementAccessExpression(node)
                && forbiddenTransportIdentifiers.has(getStringLiteralText(node.argumentExpression))
            ) {
                forbiddenReferences.push({ source: currentSource, node });
            }
        });
    }

    assert.equal(
        forbiddenReferences.length,
        0,
        formatNodeList("forbidden transport primitive", forbiddenReferences)
    );
    assert.equal(
        fetchReferences.length,
        1,
        `Next runtime must contain exactly one raw fetch reference; found ${fetchReferences.length}`
    );
    const fetchReference = fetchReferences[0];
    assert.equal(
        normalizePath(fetchReference.source.fileName),
        normalizePath(transportPath),
        `raw fetch must be owned by ${toProjectPath(transportPath)}`
    );
    const fetchCall = getReferenceCall(fetchReference.node);
    assert.notEqual(fetchCall, null, "raw fetch may not be aliased or passed as a value");
    assert.equal(fetchCall.arguments.length, 2, "raw fetch must receive URL and explicit GET options");
    assert.equal(
        fetchCall.arguments[0]?.getText(source),
        "url.toString()",
        "raw fetch URL must come from the closed buildNextReadUrl result"
    );

    const options = fetchCall.arguments[1];
    assert.equal(ts.isObjectLiteralExpression(options), true, "raw fetch options must be an object literal");
    const optionEntries = getObjectLiteralEntries(options);
    assert.deepEqual(
        Array.from(optionEntries.keys()).sort(),
        expectedFetchOptionKeys,
        "raw fetch options must remain the exact read-only allowlist"
    );
    assert.equal(getStringProperty(optionEntries, "method"), "GET", "raw fetch must explicitly use GET");
    assert.equal(
        getStringProperty(optionEntries, "credentials"),
        "include",
        "raw fetch must use same-session credentials"
    );
    const signalProperty = optionEntries.get("signal");
    assert.notEqual(signalProperty, undefined, "raw fetch must forward AbortSignal");
    assert.equal(
        getPropertyValueText(signalProperty, source),
        "signal",
        "raw fetch must use the selection session AbortSignal"
    );

    const headersProperty = optionEntries.get("headers");
    assert.notEqual(headersProperty, undefined, "raw fetch headers are required");
    const headersValue = getPropertyValue(headersProperty);
    assert.equal(ts.isObjectLiteralExpression(headersValue), true, "raw fetch headers must be an object literal");
    const headerEntries = getObjectLiteralEntries(headersValue);
    assert.deepEqual(
        Array.from(headerEntries.entries())
            .map(([key, property]) => [key, getStringPropertyValue(property)])
            .sort(([left], [right]) => left.localeCompare(right)),
        expectedHeaderEntries,
        "raw fetch headers must remain the exact X-Requested-With allowlist"
    );

    const apiPaths = collectStringLiterals(source)
        .filter((value) => value.startsWith("/api/"))
        .sort();
    assert.deepEqual(apiPaths, expectedApiPaths, "Next transport API path allowlist changed");
    assert.deepEqual(
        collectNextReadRequestKinds(source).sort(),
        expectedRequestKinds,
        "NextReadRequest kinds must remain the eight reviewed GET scopes"
    );

    const urlConstructions = collectNodes(source, (node) => (
        ts.isNewExpression(node)
        && ts.isIdentifier(node.expression)
        && node.expression.text === "URL"
    ));
    assert.equal(urlConstructions.length, 8, "Next transport must construct exactly eight allowlisted URLs");
    assert.deepEqual(
        urlConstructions.map((node) => node.arguments?.[0]?.getText(source) ?? "").sort(),
        [
            "NEXT_BOOKING_CURVE_ENDPOINT",
            "NEXT_COMPETITORS_ENDPOINT",
            "NEXT_COMPETITOR_PRICES_ENDPOINT",
            "NEXT_CURRENT_SETTINGS_ENDPOINT",
            "NEXT_FACILITY_ENDPOINT",
            "NEXT_MONTHLY_BOOKING_CURVE_ENDPOINT",
            "NEXT_PRICE_TRENDS_ENDPOINT",
            "NEXT_RANK_STATUS_ENDPOINT"
        ],
        "Next transport URL constructors must use the eight closed endpoint constants"
    );
    for (const construction of urlConstructions) {
        assert.equal(
            construction.arguments?.[1]?.getText(source),
            "origin",
            "Next transport URLs must be constructed against the supplied same-origin base"
        );
    }

    const urlBuilderCalls = collectNodes(source, (node) => (
        ts.isCallExpression(node)
        && ts.isIdentifier(node.expression)
        && node.expression.text === "buildNextReadUrl"
    ));
    assert.equal(urlBuilderCalls.length, 1, "browser transport must invoke buildNextReadUrl exactly once");
    assert.equal(
        urlBuilderCalls[0].arguments[1]?.getText(source),
        "windowHost.location.origin",
        "browser transport must anchor URL construction to window.location.origin"
    );

    const searchParameterCalls = collectNodes(source, isSearchParameterSetCall);
    assert.deepEqual(
        searchParameterCalls.map((call) => [
            getStringLiteralText(call.arguments[0]),
            call.arguments[1]?.getText(source) ?? ""
        ]).sort(([left], [right]) => left.localeCompare(right)),
        [
            ["date", "request.stayDate"],
            ["date", "request.stayDate"],
            ["filter_type", "\"stay_date\""],
            ["from", "request.from"],
            ["from", "request.from"],
            ["max_num_guests", "String(request.maxNumGuests)"],
            ["meal_type", "request.mealType"],
            ["min_num_guests", "String(request.minNumGuests)"],
            ["num_guests", "String(request.numGuests)"],
            ["rm_room_group_id", "request.roomGroupId"],
            ["stay_date", "request.stayDate"],
            ["to", "request.to"],
            ["to", "request.to"],
            ["year_month", "request.yearMonth"]
        ],
        "Next query parameters must remain the reviewed exact values"
    );
    const searchParameterAppendCalls = collectNodes(source, isSearchParameterAppendCall);
    assert.equal(
        searchParameterAppendCalls.length,
        4,
        "competitor prices and price trends must append only reviewed competitor and room-type filters"
    );
    assert.deepEqual(
        searchParameterAppendCalls.map((call) => [
            getStringLiteralText(call.arguments[0]),
            call.arguments[1]?.getText(source)
        ]),
        [
            ["room_type_options[]", "request.roomType"],
            ["yad_nos[]", "yadNo"],
            ["yad_nos[]", "yadNo"],
            ["jalan_room_types[]", "roomType"]
        ]
    );
}

function checkIndexedDbBoundary(sources) {
    const directReferences = [];
    const transactionCalls = [];
    const getAllCalls = [];
    const gapRepairPutCalls = [];
    const forbiddenCalls = [];
    const readwriteLiterals = [];
    const indexedDbCalls = [];
    const readonlyOwner = normalizePath(indexedDbPath);
    const snapshotStoreOwner = normalizePath(snapshotStorePath);
    const priceTrendStoreOwner = normalizePath(priceTrendStorePath);
    const bookingCurveStoreOwner = normalizePath(bookingCurveStorePath);
    const monthlyProgressStoreOwner = normalizePath(monthlyProgressStorePath);
    const rankLearningStoreOwner = normalizePath(rankLearningStorePath);
    const boundedStoreOwners = new Set([
        snapshotStoreOwner,
        priceTrendStoreOwner,
        bookingCurveStoreOwner,
        monthlyProgressStoreOwner,
        rankLearningStoreOwner
    ]);
    const allowedOwners = new Set([readonlyOwner, ...boundedStoreOwners]);

    for (const source of sources) {
        const sourcePath = normalizePath(source.fileName);
        walk(source, (node) => {
            if (isIndexedDbReference(node)) {
                directReferences.push({ source, node });
            }
            if (ts.isStringLiteralLike(node) && node.text === "readwrite") {
                readwriteLiterals.push({ source, node });
            }
            if (!ts.isCallExpression(node)) {
                return;
            }
            const member = getCalledMember(node.expression);
            if (member === null) {
                return;
            }
            const receiverType = checker.getTypeAtLocation(member.receiver);
            if (!isIndexedDbType(receiverType)) {
                if (
                    alwaysForbiddenIndexedDbMethods.has(member.name)
                    && isAnyOrUnknownType(receiverType)
                    && allowedOwners.has(sourcePath)
                ) {
                    forbiddenCalls.push({ source, node, reason: `${member.name} on untyped receiver` });
                }
                return;
            }
            indexedDbCalls.push({ source, node, member });
            if (!allowedOwners.has(sourcePath)) {
                forbiddenCalls.push({ source, node, reason: `${member.name} outside IndexedDB owners` });
                return;
            }
            const allowedMethods = sourcePath === readonlyOwner
                ? allowedReadonlyIndexedDbMethods
                : sourcePath === monthlyProgressStoreOwner
                    ? allowedAppendOnlyStoreIndexedDbMethods
                : sourcePath === bookingCurveStoreOwner
                    ? allowedBookingCurveStoreIndexedDbMethods
                : sourcePath === priceTrendStoreOwner
                    ? allowedPriceTrendStoreIndexedDbMethods
                    : allowedBoundedStoreIndexedDbMethods;
            const isReviewedGapRepairPut = sourcePath === bookingCurveStoreOwner
                && member.name === "put"
                && isWithinNamedFunction(node, "putRecord");
            if (
                !allowedMethods.has(member.name)
                || (
                    alwaysForbiddenIndexedDbMethods.has(member.name)
                    && !isReviewedGapRepairPut
                )
            ) {
                forbiddenCalls.push({ source, node, reason: `${member.name} outside owner allowlist` });
                return;
            }
            if (isReviewedGapRepairPut) {
                gapRepairPutCalls.push({ source, node });
            }
            if (member.name === "transaction") {
                transactionCalls.push({ source, node });
            }
            if (member.name === "getAll") {
                getAllCalls.push({ source, node });
            }
        });
    }

    assert.equal(directReferences.length > 0, true, "reviewed IndexedDB owners must contain direct access");
    for (const reference of directReferences) {
        assert.equal(
            allowedOwners.has(normalizePath(reference.source.fileName)),
            true,
            `direct indexedDB access is restricted to reviewed owners; found ${formatNode(reference)}`
        );
    }
    assert.deepEqual(
        Array.from(new Set(directReferences.map((reference) => toProjectPath(reference.source.fileName)))).sort(),
        [
            toProjectPath(indexedDbPath),
            toProjectPath(snapshotStorePath),
            toProjectPath(priceTrendStorePath),
            toProjectPath(bookingCurveStorePath),
            toProjectPath(monthlyProgressStorePath),
            toProjectPath(rankLearningStorePath)
        ].sort(),
        "readonly and all bounded store owners must have direct IndexedDB access"
    );
    assert.equal(readwriteLiterals.length, 5, "Next runtime must contain five reviewed readwrite modes");
    assert.deepEqual(
        readwriteLiterals.map((entry) => toProjectPath(entry.source.fileName)).sort(),
        [
            toProjectPath(snapshotStorePath),
            toProjectPath(priceTrendStorePath),
            toProjectPath(bookingCurveStorePath),
            toProjectPath(monthlyProgressStorePath),
            toProjectPath(rankLearningStorePath)
        ].sort(),
        "readwrite mode is restricted to the five reviewed Next stores"
    );
    assert.equal(forbiddenCalls.length, 0, formatReasonNodeList("forbidden IndexedDB mutation", forbiddenCalls));
    assert.equal(
        gapRepairPutCalls.length,
        1,
        "booking curve gap repair must retain exactly one reviewed IndexedDB put call"
    );
    assert.equal(transactionCalls.length, 14, "reviewed IndexedDB owners must retain fourteen explicit transactions");
    for (const transaction of transactionCalls) {
        assert.equal(transaction.node.arguments.length, 2, "IndexedDB transaction must use an explicit two-argument call");
        const mode = getStringLiteralText(transaction.node.arguments[1]);
        const owner = normalizePath(transaction.source.fileName);
        assert.equal(
            owner === readonlyOwner ? mode === "readonly" : mode === "readonly" || mode === "readwrite",
            true,
            `IndexedDB transaction mode is outside the reviewed owner contract: ${formatNode(transaction)}`
        );
    }
    const readonlyGetAllCalls = getAllCalls.filter((call) => normalizePath(call.source.fileName) === readonlyOwner);
    assert.equal(readonlyGetAllCalls.length, 1, "readonly helper must retain one bounded getAll call");
    for (const getAll of readonlyGetAllCalls) {
        assert.equal(
            getAll.node.arguments.length,
            2,
            `IndexedDB getAll must have an explicit key/range and count limit: ${formatNode(getAll)}`
        );
        assert.equal(
            new Set([
                "EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT"
            ]).has(getAll.node.arguments[1]?.getText(getAll.source)),
            true,
            `IndexedDB getAll must use the reviewed fixed count limit: ${formatNode(getAll)}`
        );
    }
    const readonlyIndexedDbCalls = indexedDbCalls.filter(
        (call) => normalizePath(call.source.fileName) === readonlyOwner
    );
    const readonlyMethodCounts = new Map();
    for (const call of readonlyIndexedDbCalls) {
        readonlyMethodCounts.set(
            call.member.name,
            (readonlyMethodCounts.get(call.member.name) ?? 0) + 1
        );
    }
    assert.equal(readonlyMethodCounts.get("openCursor"), undefined, "readonly readers must not walk whole records");
    assert.equal(
        readonlyMethodCounts.get("openKeyCursor"),
        2,
        "readonly range reader and series selection must each use one key-only cursor"
    );
    assert.equal(readonlyMethodCounts.get("count"), 1, "readonly series reader must use one count guard");
    assert.equal(
        readonlyMethodCounts.get("continue"),
        2,
        "readonly range cursor and series key cursor must each have one advance site"
    );
    assert.equal(
        readonlyMethodCounts.get("continuePrimaryKey"),
        1,
        "readonly series key cursor may skip within one index key through one reviewed site"
    );
    const readonlyKeyCursorCalls = readonlyIndexedDbCalls.filter((call) => call.member.name === "openKeyCursor");
    for (const keyCursor of readonlyKeyCursorCalls) {
        assert.equal(
            keyCursor.node.arguments[1]?.getText(keyCursor.source),
            "\"prev\"",
            "readonly key cursors must walk the newest keys first"
        );
    }
    const readonlyScanLimitChecks = collectNodes(getProgramSourceFile(indexedDbPath), (node) => (
        ts.isBinaryExpression(node)
        && node.operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken
        && node.right.getText(getProgramSourceFile(indexedDbPath)) === "EXISTING_INDEXED_DB_SERIES_KEY_SCAN_LIMIT"
    ));
    assert.equal(readonlyScanLimitChecks.length, 1, "readonly series key cursor must stop at the fixed scan limit");
    const storeGetAllCalls = getAllCalls.filter((call) => normalizePath(call.source.fileName) === snapshotStoreOwner);
    assert.equal(storeGetAllCalls.length, 1, "snapshot store must have one bounded retention read");
    assert.equal(storeGetAllCalls[0].node.arguments.length, 2);
    assert.equal(
        storeGetAllCalls[0].node.arguments[1]?.getText(storeGetAllCalls[0].source),
        "NEXT_COMPETITOR_HISTORY_RETENTION_LIMIT + 1"
    );
    const priceTrendStoreGetAllCalls = getAllCalls.filter(
        (call) => normalizePath(call.source.fileName) === priceTrendStoreOwner
    );
    assert.equal(
        priceTrendStoreGetAllCalls.length,
        1,
        "price trend store must have one shared bounded getAll site"
    );
    assert.equal(priceTrendStoreGetAllCalls[0].node.arguments.length, 2);
    assert.equal(
        priceTrendStoreGetAllCalls[0].node.arguments[1]?.getText(
            priceTrendStoreGetAllCalls[0].source
        ),
        "limit"
    );
    const priceTrendReadHelperCalls = collectNodes(
        getProgramSourceFile(priceTrendStorePath),
        (node) => (
            ts.isCallExpression(node)
            && ts.isIdentifier(node.expression)
            && node.expression.text === "readRecordsByIndex"
        )
    );
    assert.deepEqual(
        priceTrendReadHelperCalls.map((call) => (
            call.arguments[2]?.getText(getProgramSourceFile(priceTrendStorePath))
        )).sort(),
        ["NEXT_PRICE_TREND_SERIES_READ_LIMIT"]
    );
    const priceTrendKeyHelperCalls = collectNodes(
        getProgramSourceFile(priceTrendStorePath),
        (node) => (
            ts.isCallExpression(node)
            && ts.isIdentifier(node.expression)
            && node.expression.text === "readRecordKeysByIndex"
        )
    );
    assert.deepEqual(
        priceTrendKeyHelperCalls.map((call) => (
            call.arguments[2]?.getText(getProgramSourceFile(priceTrendStorePath))
        )),
        ["NEXT_PRICE_TREND_RETENTION_LIMIT + NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT + 1"],
        "price trend pruning must load only a bounded number of facility record keys"
    );
    const priceTrendKeyReads = indexedDbCalls.filter((call) => (
        normalizePath(call.source.fileName) === priceTrendStoreOwner
        && call.member.name === "getAllKeys"
    ));
    assert.deepEqual(
        priceTrendKeyReads.map((call) => [
            call.node.arguments.length,
            call.node.arguments[1]?.getText(call.source)
        ]),
        [[2, "limit"]],
        "price trend key reads must use one explicitly bounded getAllKeys site"
    );
    const rankLearningStoreGetAllCalls = getAllCalls.filter(
        (call) => normalizePath(call.source.fileName) === rankLearningStoreOwner
    );
    assert.equal(
        rankLearningStoreGetAllCalls.length,
        2,
        "rank learning store must have two bounded facility getAll helpers"
    );
    for (const getAll of rankLearningStoreGetAllCalls) {
        assert.equal(getAll.node.arguments.length, 2);
        assert.equal(
            getAll.node.arguments[1]?.getText(getAll.source),
            "limit",
            `rank learning facility reads must use an explicit bounded limit: ${formatNode(getAll)}`
        );
    }
    const bookingCurveStoreSource = getProgramSourceFile(bookingCurveStorePath);
    const bookingCurveReadHelperCalls = collectNodes(
        bookingCurveStoreSource,
        (node) => (
            ts.isCallExpression(node)
            && ts.isIdentifier(node.expression)
            && node.expression.text === "readRecordsByIndex"
        )
    );
    assert.deepEqual(
        bookingCurveReadHelperCalls.map((call) => [
            call.arguments[2]?.getText(bookingCurveStoreSource),
            call.arguments[3]?.getText(bookingCurveStoreSource) ?? null
        ]).sort(([leftLimit], [rightLimit]) => leftLimit.localeCompare(rightLimit)),
        [
            ["1", "\"prev\""],
            ["2", "\"prev\""]
        ],
        "booking curve cursor reads must retain explicit bounded limits and reverse latest reads"
    );
    const bookingCurveKeyReads = indexedDbCalls.filter((call) => (
        normalizePath(call.source.fileName) === bookingCurveStoreOwner
        && call.member.name === "getAllKeys"
    ));
    assert.deepEqual(
        bookingCurveKeyReads.map((call) => [
            call.node.arguments.length,
            call.node.arguments[1]?.getText(call.source)
        ]),
        [[2, "NEXT_BOOKING_CURVE_FACILITY_KEY_READ_LIMIT"]],
        "facility-wide booking curve reads must load only a bounded number of record keys"
    );
    const primaryKeyGetCalls = collectNodes(getProgramSourceFile(indexedDbPath), (node) => {
        if (!ts.isCallExpression(node)) {
            return false;
        }
        const member = getCalledMember(node.expression);
        return member !== null
            && member.name === "get"
            && isIndexedDbType(checker.getTypeAtLocation(member.receiver));
    });
    assert.equal(primaryKeyGetCalls.length, 1, "readonly helper must have one exact primary-key get call");
    assert.equal(
        primaryKeyGetCalls[0].arguments.length,
        1,
        "IndexedDB primary-key get must receive exactly one explicit key"
    );
    const snapshotStoreCalls = indexedDbCalls.filter(
        (call) => normalizePath(call.source.fileName) === snapshotStoreOwner
    );
    const snapshotMethodCounts = new Map();
    for (const call of snapshotStoreCalls) {
        snapshotMethodCounts.set(call.member.name, (snapshotMethodCounts.get(call.member.name) ?? 0) + 1);
    }
    assert.equal(snapshotMethodCounts.get("add"), 1, "snapshot store must use one constraint-backed add");
    assert.equal(snapshotMethodCounts.get("delete"), 1, "snapshot store may delete only through one prune site");
    assert.equal(snapshotMethodCounts.get("get"), 1, "snapshot store must use one exact primary-key read");
    assert.equal(snapshotMethodCounts.get("createObjectStore"), 1, "snapshot store must create one owned store");
    assert.equal(snapshotMethodCounts.get("createIndex"), 1, "snapshot store must create one owned index");
    const priceTrendStoreCalls = indexedDbCalls.filter(
        (call) => normalizePath(call.source.fileName) === priceTrendStoreOwner
    );
    const priceTrendMethodCounts = new Map();
    for (const call of priceTrendStoreCalls) {
        priceTrendMethodCounts.set(
            call.member.name,
            (priceTrendMethodCounts.get(call.member.name) ?? 0) + 1
        );
    }
    assert.equal(priceTrendMethodCounts.get("add"), 1, "price trend store must use one constraint-backed add");
    assert.equal(priceTrendMethodCounts.get("delete"), 1, "price trend store may delete only through one prune site");
    assert.equal(priceTrendMethodCounts.get("getAll"), 1, "price trend store must use one bounded getAll helper");
    assert.equal(priceTrendMethodCounts.get("getAllKeys"), 1, "price trend store must use one bounded key helper");
    assert.equal(priceTrendMethodCounts.get("get"), 1, "price trend store must use one exact primary-key read");
    assert.equal(priceTrendMethodCounts.get("createObjectStore"), 1, "price trend store must create one owned store");
    assert.equal(priceTrendMethodCounts.get("createIndex"), 2, "price trend store must create two owned indexes");
    const bookingCurveStoreCalls = indexedDbCalls.filter(
        (call) => normalizePath(call.source.fileName) === bookingCurveStoreOwner
    );
    const bookingCurveMethodCounts = new Map();
    for (const call of bookingCurveStoreCalls) {
        bookingCurveMethodCounts.set(
            call.member.name,
            (bookingCurveMethodCounts.get(call.member.name) ?? 0) + 1
        );
    }
    assert.equal(bookingCurveMethodCounts.get("add"), 1, "booking curve store must use one constraint-backed add");
    assert.equal(bookingCurveMethodCounts.get("delete"), 1, "booking curve store may delete only through one prune site");
    assert.equal(bookingCurveMethodCounts.get("count"), 1, "booking curve store must use one bounded count guard");
    assert.equal(bookingCurveMethodCounts.get("getAll") ?? 0, 0, "booking curve store must not materialize an unbounded getAll result");
    assert.equal(bookingCurveMethodCounts.get("openCursor"), 1, "booking curve store must use one bounded cursor helper");
    assert.equal(bookingCurveMethodCounts.get("continue"), 1, "booking curve cursor may advance through one reviewed site");
    assert.equal(bookingCurveMethodCounts.get("createObjectStore"), 1, "booking curve store must create one owned store");
    assert.equal(bookingCurveMethodCounts.get("createIndex"), 2, "booking curve store must create two owned indexes");
    const monthlyProgressStoreCalls = indexedDbCalls.filter(
        (call) => normalizePath(call.source.fileName) === monthlyProgressStoreOwner
    );
    const monthlyProgressMethodCounts = new Map();
    for (const call of monthlyProgressStoreCalls) {
        monthlyProgressMethodCounts.set(
            call.member.name,
            (monthlyProgressMethodCounts.get(call.member.name) ?? 0) + 1
        );
    }
    assert.equal(monthlyProgressMethodCounts.get("add"), 1, "monthly progress store must use one constraint-backed add");
    assert.equal(monthlyProgressMethodCounts.get("get"), 1, "monthly progress store must use one exact primary-key read");
    assert.equal(monthlyProgressMethodCounts.get("createObjectStore"), 1, "monthly progress store must create one owned store");
    assert.equal(monthlyProgressMethodCounts.get("delete") ?? 0, 0, "monthly progress store must not prune or delete records");
    assert.equal(monthlyProgressMethodCounts.get("getAll") ?? 0, 0, "monthly progress store must not materialize unbounded records");
    assert.equal(monthlyProgressMethodCounts.get("createIndex") ?? 0, 0, "monthly progress store must retain exact-key-only access");
    const rankLearningStoreCalls = indexedDbCalls.filter(
        (call) => normalizePath(call.source.fileName) === rankLearningStoreOwner
    );
    const rankLearningMethodCounts = new Map();
    for (const call of rankLearningStoreCalls) {
        rankLearningMethodCounts.set(
            call.member.name,
            (rankLearningMethodCounts.get(call.member.name) ?? 0) + 1
        );
    }
    assert.equal(rankLearningMethodCounts.get("add"), 1, "rank learning store must use one constraint-backed add helper");
    assert.equal(rankLearningMethodCounts.get("delete"), 1, "rank learning store may delete only through one prune helper");
    assert.equal(rankLearningMethodCounts.get("getAll"), 2, "rank learning store must retain two bounded getAll helpers");
    assert.equal(rankLearningMethodCounts.get("createObjectStore"), 1, "rank learning schema must use one closed store helper");
    assert.equal(rankLearningMethodCounts.get("createIndex"), 1, "rank learning schema must use one closed facility-index helper");
    const recordLimitDeclarations = collectNodes(getProgramSourceFile(indexedDbPath), (node) => (
        ts.isVariableDeclaration(node)
        && ts.isIdentifier(node.name)
        && (
                node.name.text === "EXISTING_INDEXED_DB_RECORDS_PER_INDEX_KEY_LIMIT"
                || node.name.text === "EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT"
                || node.name.text === "EXISTING_INDEXED_DB_LATEST_RANGE_KEY_LIMIT"
                || node.name.text === "EXISTING_INDEXED_DB_SERIES_KEY_SCAN_LIMIT"
        )
    ));
    const recordLimits = new Map(recordLimitDeclarations.map((declaration) => [
        declaration.name.text,
        getNumericLiteralValue(declaration.initializer)
    ]));
    assert.deepEqual(recordLimits, new Map([
        ["EXISTING_INDEXED_DB_SERIES_RECORD_LIMIT", 512],
        ["EXISTING_INDEXED_DB_LATEST_RANGE_KEY_LIMIT", 4_096],
        ["EXISTING_INDEXED_DB_SERIES_KEY_SCAN_LIMIT", 65_536]
    ]), "readonly IndexedDB reads must retain reviewed fixed materialization limits");
    const retentionDeclaration = collectNodes(getProgramSourceFile(snapshotStorePath), (node) => (
        ts.isVariableDeclaration(node)
        && ts.isIdentifier(node.name)
        && node.name.text === "NEXT_COMPETITOR_HISTORY_RETENTION_LIMIT"
    ));
    assert.equal(retentionDeclaration.length, 1, "snapshot retention limit must have one declaration");
    assert.equal(getNumericLiteralValue(retentionDeclaration[0].initializer), 720);
    const priceTrendLimitDeclarations = collectNodes(
        getProgramSourceFile(priceTrendStorePath),
        (node) => (
            ts.isVariableDeclaration(node)
            && ts.isIdentifier(node.name)
            && (
                node.name.text === "NEXT_PRICE_TREND_RETENTION_LIMIT"
                || node.name.text === "NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT"
                || node.name.text === "NEXT_PRICE_TREND_SERIES_READ_LIMIT"
            )
        )
    );
    const priceTrendLimits = new Map(priceTrendLimitDeclarations.map((declaration) => [
        declaration.name.text,
        getNumericLiteralValue(declaration.initializer)
    ]));
    assert.deepEqual(priceTrendLimits, new Map([
        ["NEXT_PRICE_TREND_RETENTION_LIMIT", 11_520],
        ["NEXT_PRICE_TREND_CAPTURE_SCOPE_COUNT", 16],
        ["NEXT_PRICE_TREND_SERIES_READ_LIMIT", 512]
    ]), "price trend store limits must remain fixed and bounded");
    const bookingCurveLimitDeclarations = collectNodes(
        getProgramSourceFile(bookingCurveStorePath),
        (node) => (
            ts.isVariableDeclaration(node)
            && ts.isIdentifier(node.name)
            && (
                node.name.text === "NEXT_BOOKING_CURVE_SOURCE_RETENTION_LIMIT"
                || node.name.text === "NEXT_BOOKING_CURVE_SOURCE_BATCH_LIMIT"
            )
        )
    );
    const bookingCurveLimits = new Map(bookingCurveLimitDeclarations.map((declaration) => [
        declaration.name.text,
        getNumericLiteralValue(declaration.initializer)
    ]));
    assert.deepEqual(bookingCurveLimits, new Map([
        ["NEXT_BOOKING_CURVE_SOURCE_RETENTION_LIMIT", 4_096],
        ["NEXT_BOOKING_CURVE_SOURCE_BATCH_LIMIT", 32]
    ]), "booking curve store limits must remain fixed and bounded");
    const rankLearningLimitDeclarations = collectNodes(
        getProgramSourceFile(rankLearningTypesPath),
        (node) => (
            ts.isVariableDeclaration(node)
            && ts.isIdentifier(node.name)
            && (
                node.name.text === "RANK_LEARNING_EVENT_BATCH_LIMIT"
                || node.name.text === "RANK_LEARNING_EVENT_FACILITY_LIMIT"
                || node.name.text === "RANK_LEARNING_COVERAGE_FACILITY_LIMIT"
            )
        )
    );
    const rankLearningLimits = new Map(rankLearningLimitDeclarations.map((declaration) => [
        declaration.name.text,
        getNumericLiteralValue(declaration.initializer)
    ]));
    assert.deepEqual(rankLearningLimits, new Map([
        ["RANK_LEARNING_EVENT_BATCH_LIMIT", 512],
        ["RANK_LEARNING_EVENT_FACILITY_LIMIT", 4_096],
        ["RANK_LEARNING_COVERAGE_FACILITY_LIMIT", 120]
    ]), "rank learning write and retention limits must remain fixed and bounded");
}

function checkRuntimeImportBoundary(reviewedPaths) {
    const graph = new Map();

    for (const filePath of reviewedPaths) {
        const source = getProgramSourceFile(filePath);
        const imports = collectRuntimeModuleSpecifiers(source);
        const edges = [];
        for (const moduleSpecifier of imports) {
            assert.equal(
                moduleSpecifier.text.startsWith("."),
                true,
                `Next runtime may not import external package '${moduleSpecifier.text}' from ${toProjectPath(filePath)}`
            );
            const resolved = resolveRuntimeImport(filePath, moduleSpecifier.text);
            const projectPath = toProjectPath(resolved);
            assert.equal(
                forbiddenRuntimeSources.has(projectPath),
                false,
                `Next runtime may not import Classic/write implementation ${projectPath} from ${toProjectPath(filePath)}`
            );
            assert.equal(
                projectPath.startsWith("src/next/") || allowedSharedRuntimeSources.has(projectPath),
                true,
                `Next runtime import ${projectPath} is outside the reviewed source allowlist`
            );
            edges.push(resolved);
        }
        assert.equal(
            collectDynamicImports(source).length,
            0,
            `dynamic import is not allowed in Next runtime candidate source: ${toProjectPath(filePath)}`
        );
        graph.set(normalizePath(filePath), edges);
    }

    const reachable = new Set();
    const pending = [entryPath];
    while (pending.length > 0) {
        const filePath = pending.pop();
        const normalized = normalizePath(filePath);
        if (reachable.has(normalized)) {
            continue;
        }
        reachable.add(normalized);
        for (const dependency of graph.get(normalized) ?? collectRuntimeDependencies(filePath)) {
            const dependencyProjectPath = toProjectPath(dependency);
            assert.equal(
                forbiddenRuntimeSources.has(dependencyProjectPath),
                false,
                `Next entry runtime graph reached forbidden source ${dependencyProjectPath}`
            );
            if (graph.has(normalizePath(dependency))) {
                pending.push(dependency);
            }
        }
    }
    return reachable;
}

function collectRuntimeDependencies(filePath) {
    const source = getProgramSourceFile(filePath);
    return collectRuntimeModuleSpecifiers(source).map((specifier) => {
        assert.equal(
            specifier.text.startsWith("."),
            true,
            `runtime dependency must be local: ${specifier.text}`
        );
        return resolveRuntimeImport(filePath, specifier.text);
    });
}

function collectRuntimeModuleSpecifiers(source) {
    const specifiers = [];
    for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
            if (importDeclarationHasRuntimeBindings(statement)) {
                specifiers.push(statement.moduleSpecifier);
            }
            continue;
        }
        if (
            ts.isExportDeclaration(statement)
            && statement.moduleSpecifier !== undefined
            && ts.isStringLiteral(statement.moduleSpecifier)
            && exportDeclarationHasRuntimeBindings(statement)
        ) {
            specifiers.push(statement.moduleSpecifier);
        }
    }
    return specifiers;
}

function exportDeclarationHasRuntimeBindings(declaration) {
    if (declaration.isTypeOnly) {
        return false;
    }
    const clause = declaration.exportClause;
    if (clause === undefined || ts.isNamespaceExport(clause)) {
        return true;
    }
    return clause.elements.some((element) => !element.isTypeOnly);
}

function importDeclarationHasRuntimeBindings(declaration) {
    const clause = declaration.importClause;
    if (clause === undefined) {
        return true;
    }
    if (clause.isTypeOnly) {
        return false;
    }
    if (clause.name !== undefined) {
        return true;
    }
    const bindings = clause.namedBindings;
    if (bindings === undefined || ts.isNamespaceImport(bindings)) {
        return true;
    }
    return bindings.elements.some((element) => !element.isTypeOnly);
}

function collectDynamicImports(source) {
    return collectNodes(source, (node) => (
        ts.isCallExpression(node)
        && node.expression.kind === ts.SyntaxKind.ImportKeyword
    ));
}

function resolveRuntimeImport(importerPath, specifier) {
    const base = path.resolve(path.dirname(importerPath), specifier);
    const extension = path.extname(base);
    const candidates = extension === ""
        ? [
            `${base}.ts`,
            `${base}.tsx`,
            `${base}.mts`,
            path.join(base, "index.ts"),
            path.join(base, "index.tsx")
        ]
        : [
            base,
            ...(extension === ".js" ? [`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`] : [])
        ];
    const resolved = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    assert.notEqual(
        resolved,
        undefined,
        `failed to resolve runtime import '${specifier}' from ${toProjectPath(importerPath)}`
    );
    assert.equal(
        isWithinDirectory(resolved, projectRoot),
        true,
        `runtime import escaped project root: ${specifier}`
    );
    return path.resolve(resolved);
}

function collectNextReadRequestKinds(source) {
    const alias = source.statements.find((statement) => (
        ts.isTypeAliasDeclaration(statement)
        && statement.name.text === "NextReadRequest"
    ));
    assert.notEqual(alias, undefined, "NextReadRequest type alias is required");
    const members = ts.isUnionTypeNode(alias.type) ? alias.type.types : [alias.type];
    return members.map((member) => {
        assert.equal(ts.isTypeLiteralNode(member), true, "NextReadRequest members must be closed object types");
        const kind = member.members.find((property) => (
            ts.isPropertySignature(property)
            && getPropertyNameText(property.name) === "kind"
        ));
        assert.notEqual(kind, undefined, "each NextReadRequest member must have a kind discriminant");
        assert.equal(
            kind.type !== undefined
            && ts.isLiteralTypeNode(kind.type)
            && ts.isStringLiteral(kind.type.literal),
            true,
            "NextReadRequest kind must be a string literal"
        );
        return kind.type.literal.text;
    });
}

function isSearchParameterSetCall(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
        return false;
    }
    const method = node.expression;
    return method.name.text === "set"
        && ts.isPropertyAccessExpression(method.expression)
        && method.expression.name.text === "searchParams";
}

function isSearchParameterAppendCall(node) {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
        return false;
    }
    const method = node.expression;
    return method.name.text === "append"
        && ts.isPropertyAccessExpression(method.expression)
        && method.expression.name.text === "searchParams";
}

function isFetchReference(node) {
    if (ts.isPropertyAccessExpression(node)) {
        return node.name.text === "fetch";
    }
    if (ts.isElementAccessExpression(node)) {
        return getStringLiteralText(node.argumentExpression) === "fetch";
    }
    return ts.isIdentifier(node)
        && node.text === "fetch"
        && !isPropertyAccessName(node)
        && !isDeclarationName(node)
        && !isWithinTypePosition(node);
}

function getReferenceCall(node) {
    return ts.isCallExpression(node.parent) && node.parent.expression === node
        ? node.parent
        : null;
}

function isIndexedDbReference(node) {
    if (ts.isPropertyAccessExpression(node)) {
        return node.name.text === "indexedDB";
    }
    if (ts.isElementAccessExpression(node)) {
        return getStringLiteralText(node.argumentExpression) === "indexedDB";
    }
    return ts.isIdentifier(node)
        && node.text === "indexedDB"
        && !isPropertyAccessName(node)
        && !isDeclarationName(node)
        && !isWithinTypePosition(node);
}

function getCalledMember(expression) {
    if (ts.isPropertyAccessExpression(expression)) {
        return { receiver: expression.expression, name: expression.name.text };
    }
    if (ts.isElementAccessExpression(expression)) {
        const name = getStringLiteralText(expression.argumentExpression);
        return name === null ? null : { receiver: expression.expression, name };
    }
    return null;
}

function isIndexedDbType(type, seen = new Set()) {
    if (seen.has(type)) {
        return false;
    }
    seen.add(type);
    if (type.isUnionOrIntersection()) {
        return type.types.some((part) => isIndexedDbType(part, seen));
    }
    const symbolName = (type.aliasSymbol ?? type.getSymbol())?.getName() ?? "";
    if (/^IDB(?:Cursor|CursorWithValue|Database|Factory|Index|ObjectStore|OpenDBRequest|Request|Transaction)$/u.test(symbolName)) {
        return true;
    }
    return /\bIDB(?:Cursor|CursorWithValue|Database|Factory|Index|ObjectStore|OpenDBRequest|Request|Transaction)\b/u
        .test(checker.typeToString(type));
}

function isAnyOrUnknownType(type) {
    return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
}

function isRuntimeIdentifierReference(node) {
    return !isDeclarationName(node)
        && !isWithinTypePosition(node)
        && !isImportOrExportBinding(node);
}

function isDeclarationName(node) {
    const parent = node.parent;
    return (
        (ts.isVariableDeclaration(parent)
            || ts.isFunctionDeclaration(parent)
            || ts.isClassDeclaration(parent)
            || ts.isInterfaceDeclaration(parent)
            || ts.isTypeAliasDeclaration(parent)
            || ts.isParameter(parent)
            || ts.isPropertyDeclaration(parent)
            || ts.isPropertySignature(parent)
            || ts.isMethodDeclaration(parent)
            || ts.isMethodSignature(parent))
        && parent.name === node
    );
}

function isPropertyAccessName(node) {
    return ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
}

function isImportOrExportBinding(node) {
    let current = node.parent;
    while (current !== undefined && !ts.isSourceFile(current)) {
        if (
            ts.isImportDeclaration(current)
            || ts.isImportClause(current)
            || ts.isImportSpecifier(current)
            || ts.isExportDeclaration(current)
            || ts.isExportSpecifier(current)
        ) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

function isWithinTypePosition(node) {
    let current = node.parent;
    while (current !== undefined && !ts.isSourceFile(current)) {
        if (ts.isTypeNode(current)) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

function isWithinNamedFunction(node, functionName) {
    let current = node.parent;
    while (current !== undefined && !ts.isSourceFile(current)) {
        if (
            ts.isFunctionDeclaration(current)
            && current.name?.text === functionName
        ) {
            return true;
        }
        current = current.parent;
    }
    return false;
}

function getObjectLiteralEntries(objectLiteral) {
    const entries = new Map();
    for (const property of objectLiteral.properties) {
        assert.equal(
            ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property),
            true,
            "boundary object literals may not use spreads, methods, or computed accessors"
        );
        const name = getPropertyNameText(property.name);
        assert.notEqual(name, null, "boundary object property names must be static strings");
        assert.equal(entries.has(name), false, `duplicate boundary object property: ${name}`);
        entries.set(name, property);
    }
    return entries;
}

function getPropertyValue(property) {
    return ts.isPropertyAssignment(property) ? property.initializer : property.name;
}

function getPropertyValueText(property, source) {
    return getPropertyValue(property).getText(source);
}

function getStringProperty(entries, name) {
    const property = entries.get(name);
    assert.notEqual(property, undefined, `missing string property ${name}`);
    return getStringPropertyValue(property);
}

function getStringPropertyValue(property) {
    const value = getPropertyValue(property);
    assert.equal(ts.isStringLiteralLike(value), true, "boundary string properties must be string literals");
    return value.text;
}

function getPropertyNameText(name) {
    if (name === undefined) {
        return null;
    }
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
        return name.text;
    }
    return null;
}

function getStringLiteralText(node) {
    return node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
}

function getNumericLiteralValue(node) {
    return node !== undefined && ts.isNumericLiteral(node) ? Number(node.text) : null;
}

function collectStringLiterals(source) {
    const values = [];
    walk(source, (node) => {
        if (ts.isStringLiteralLike(node)) {
            values.push(node.text);
        }
    });
    return values;
}

function collectNodes(source, predicate) {
    const nodes = [];
    walk(source, (node) => {
        if (predicate(node)) {
            nodes.push(node);
        }
    });
    return nodes;
}

function walk(node, visit) {
    visit(node);
    node.forEachChild((child) => walk(child, visit));
}

function collectTypeScriptFiles(directory) {
    const files = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectTypeScriptFiles(entryPath));
        } else if (entry.isFile() && /\.tsx?$/u.test(entry.name)) {
            files.push(entryPath);
        }
    }
    return files.sort((left, right) => left.localeCompare(right));
}

function getProgramSourceFile(filePath) {
    const source = program.getSourceFile(path.resolve(filePath));
    assert.notEqual(source, undefined, `TypeScript program did not include ${toProjectPath(filePath)}`);
    return source;
}

function isWithinDirectory(filePath, directory) {
    const relative = path.relative(path.resolve(directory), path.resolve(filePath));
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function toProjectPath(filePath) {
    return path.relative(projectRoot, path.resolve(filePath)).replaceAll("\\", "/");
}

function normalizePath(value) {
    return path.resolve(value).replaceAll("\\", "/").toLowerCase();
}

function formatNode(entry) {
    const position = entry.source.getLineAndCharacterOfPosition(entry.node.getStart(entry.source));
    return `${toProjectPath(entry.source.fileName)}:${position.line + 1}:${position.character + 1}`;
}

function formatNodeList(label, entries) {
    return entries.length === 0
        ? ""
        : `${label} found at ${entries.map(formatNode).join(", ")}`;
}

function formatReasonNodeList(label, entries) {
    return entries.length === 0
        ? ""
        : `${label} found at ${entries.map((entry) => `${formatNode(entry)} (${entry.reason})`).join(", ")}`;
}

function formatDiagnostic(diagnostic) {
    if (diagnostic === undefined) {
        return "";
    }
    return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
}
