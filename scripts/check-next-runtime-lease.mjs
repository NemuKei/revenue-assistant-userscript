import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as ts from "typescript";

const source = await readFile(new URL("../src/next/runtimeLease.ts", import.meta.url), "utf8");
const transpiled = ts.transpileModule(source, {
    compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022
    }
}).outputText;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(transpiled).toString("base64")}`;
const {
    LEGACY_CLASSIC_SENTINEL_SELECTORS,
    REVENUE_ASSISTANT_RUNTIME_LEASE_SYMBOL,
    detectLegacyClassicRuntime,
    getRevenueAssistantRuntimeOwner,
    startRevenueAssistantRuntime
} = await import(moduleUrl);
const markerSource = await readFile(new URL("../src/next/runtimeMarker.ts", import.meta.url), "utf8");
const markerTranspiled = ts.transpileModule(markerSource, {
    compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022
    }
}).outputText;
const markerModuleUrl = `data:text/javascript;base64,${Buffer.from(markerTranspiled).toString("base64")}`;
const {
    NEXT_RUNTIME_READY_STATE,
    resolveNextRuntimeMarker
} = await import(markerModuleUrl);
const mutationSource = await readFile(new URL("../src/next/runtimeDomMutation.ts", import.meta.url), "utf8");
const mutationTranspiled = ts.transpileModule(mutationSource, {
    compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022
    }
}).outputText;
const mutationModuleUrl = `data:text/javascript;base64,${Buffer.from(mutationTranspiled).toString("base64")}`;
const { shouldReconcileForDomMutations } = await import(mutationModuleUrl);

verifySingleOwner("classic", "next");
verifySingleOwner("next", "classic");
verifySameEntryStartsOnce();
verifyDuplicateNextKeepsReadyMarker();
verifyInvalidLeaseFailsClosed();
verifyLegacySentinelsFailClosed();
verifyNonExtensibleHostFailsClosed();
verifyStartFailureKeepsLease();
verifyLeaseDescriptor();
verifyRuntimeOwnedMutationsAreIgnored();

console.log("Next runtime lease checks passed");

function verifySingleOwner(firstMode, secondMode) {
    const host = {};
    const starts = [];
    const first = startRevenueAssistantRuntime({
        requestedMode: firstMode,
        host,
        legacyDomDetected: false,
        start: () => starts.push(firstMode)
    });
    const second = startRevenueAssistantRuntime({
        requestedMode: secondMode,
        host,
        legacyDomDetected: false,
        start: () => starts.push(secondMode)
    });
    assert.equal(first.started, true);
    assert.deepEqual(second, { started: false, reason: "lease-held", owner: firstMode });
    assert.deepEqual(starts, [firstMode]);
}

function verifySameEntryStartsOnce() {
    const host = {};
    let startCount = 0;
    const start = () => {
        startCount += 1;
    };
    startRevenueAssistantRuntime({ requestedMode: "next", host, legacyDomDetected: false, start });
    const second = startRevenueAssistantRuntime({ requestedMode: "next", host, legacyDomDetected: false, start });
    assert.equal(second.started, false);
    assert.equal(second.reason, "lease-held");
    assert.equal(startCount, 1);
}

function verifyDuplicateNextKeepsReadyMarker() {
    assert.equal(
        resolveNextRuntimeMarker(
            { started: true, reason: "started", owner: "next" },
            null
        ),
        NEXT_RUNTIME_READY_STATE
    );
    assert.equal(
        resolveNextRuntimeMarker(
            { started: false, reason: "lease-held", owner: "next" },
            NEXT_RUNTIME_READY_STATE
        ),
        NEXT_RUNTIME_READY_STATE
    );
    assert.equal(
        resolveNextRuntimeMarker(
            { started: false, reason: "lease-held", owner: "next" },
            null
        ),
        "blocked-lease-held"
    );
    assert.equal(
        resolveNextRuntimeMarker(
            { started: false, reason: "lease-held", owner: "classic" },
            NEXT_RUNTIME_READY_STATE
        ),
        "blocked-lease-held"
    );
}

function verifyInvalidLeaseFailsClosed() {
    const host = {};
    Object.defineProperty(host, REVENUE_ASSISTANT_RUNTIME_LEASE_SYMBOL, {
        value: { schemaVersion: 99, owner: "next" }
    });
    let started = false;
    const result = startRevenueAssistantRuntime({
        requestedMode: "next",
        host,
        legacyDomDetected: false,
        start: () => {
            started = true;
        }
    });
    assert.deepEqual(result, { started: false, reason: "invalid-lease", owner: null });
    assert.equal(started, false);
    assert.equal(getRevenueAssistantRuntimeOwner(host), "invalid");
}

function verifyLegacySentinelsFailClosed() {
    for (const activeSelector of LEGACY_CLASSIC_SENTINEL_SELECTORS) {
        const documentHost = {
            querySelector: (selector) => selector === activeSelector ? {} : null
        };
        assert.equal(detectLegacyClassicRuntime(documentHost), true, activeSelector);
    }
    assert.equal(detectLegacyClassicRuntime({ querySelector: () => null }), false);

    let started = false;
    const result = startRevenueAssistantRuntime({
        requestedMode: "next",
        host: {},
        legacyDomDetected: true,
        start: () => {
            started = true;
        }
    });
    assert.deepEqual(result, { started: false, reason: "legacy-runtime-detected", owner: null });
    assert.equal(started, false);
}

function verifyNonExtensibleHostFailsClosed() {
    const host = Object.preventExtensions({});
    let started = false;
    const result = startRevenueAssistantRuntime({
        requestedMode: "next",
        host,
        legacyDomDetected: false,
        start: () => {
            started = true;
        }
    });
    assert.deepEqual(result, { started: false, reason: "lock-unavailable", owner: null });
    assert.equal(started, false);
}

function verifyStartFailureKeepsLease() {
    const host = {};
    assert.throws(() => startRevenueAssistantRuntime({
        requestedMode: "next",
        host,
        legacyDomDetected: false,
        start: () => {
            throw new Error("synthetic start failure");
        }
    }), /synthetic start failure/u);
    assert.equal(getRevenueAssistantRuntimeOwner(host), "next");
    const fallback = startRevenueAssistantRuntime({
        requestedMode: "classic",
        host,
        legacyDomDetected: false,
        start: () => assert.fail("fallback must remain blocked")
    });
    assert.deepEqual(fallback, { started: false, reason: "lease-held", owner: "next" });
}

function verifyLeaseDescriptor() {
    const host = {};
    startRevenueAssistantRuntime({
        requestedMode: "next",
        host,
        legacyDomDetected: false,
        start: () => undefined
    });
    const descriptor = Object.getOwnPropertyDescriptor(host, REVENUE_ASSISTANT_RUNTIME_LEASE_SYMBOL);
    assert.equal(descriptor?.enumerable, false);
    assert.equal(descriptor?.writable, false);
    assert.equal(descriptor?.configurable, false);
    assert.equal(Object.isFrozen(descriptor?.value), true);
}

function verifyRuntimeOwnedMutationsAreIgnored() {
    let observedSelector = "";
    const ownedElement = {
        parentElement: null,
        closest: (selector) => {
            observedSelector = selector;
            return {};
        }
    };
    const externalElement = {
        parentElement: null,
        closest: () => null
    };
    const ownedText = { parentElement: ownedElement };

    assert.equal(shouldReconcileForDomMutations([{ target: ownedElement }]), false);
    assert.equal(shouldReconcileForDomMutations([{ target: ownedText }]), false);
    assert.equal(shouldReconcileForDomMutations([{ target: externalElement }]), true);
    assert.equal(shouldReconcileForDomMutations([
        { target: ownedElement },
        { target: externalElement }
    ]), true);
    for (const attribute of [
        "data-ra-next-sales-setting-classic-root",
        "data-ra-next-sales-setting-classic-supplement",
        "data-ra-next-booking-curve-reference-root",
        "data-ra-next-competitor-history-root",
        "data-ra-next-price-trend-comparison-root",
        "data-ra-next-booking-curve-acquisition-root",
        "data-ra-next-monthly-progress-root",
        "data-ra-next-bulk-rank-calendar-badge",
        "data-ra-next-bulk-rank-calendar-legend",
        "data-ra-next-bulk-rank-calendar-tooltip",
        "data-ra-next-calendar-group-badge",
        "data-ra-next-calendar-last-change",
        "data-ra-next-rank-range-probe-root"
    ]) {
        assert.match(observedSelector, new RegExp(`\\[${attribute}\\]`, "u"));
    }
    for (const standardOwnedAttribute of [
        "data-ra-next-bulk-rank-calendar",
        "data-ra-next-bulk-rank-calendar-pane"
    ]) {
        assert.doesNotMatch(
            observedSelector,
            new RegExp(`\\[${standardOwnedAttribute}\\]`, "u"),
            "markers placed on standard UI elements must not hide standard mutations"
        );
    }
}
