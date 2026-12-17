import assert from "node:assert/strict";

const apiBaseUrl = "https://api.github.com/repos/NemuKei/revenue-assistant-userscript/actions/runs/";
const retryDelaysMs = [2000, 5000];

// Anonymous reads share a small per-address quota with every other job on the same hosted runner,
// so the publication workflow passes its own read-only token. Without a token the read stays anonymous.
export async function fetchGitHubActionsRun(runId, label, options = {}) {
    assert.ok(Number.isInteger(runId) && runId > 0, "run ID must be a positive integer");
    const token = (options.token ?? process.env.GITHUB_TOKEN ?? "").trim();
    const fetchRun = options.fetch ?? fetch;
    const wait = options.wait ?? ((delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)));
    const headers = {
        accept: "application/vnd.github+json",
        "user-agent": "revenue-assistant-userscript-publication-check"
    };
    if (token !== "") {
        headers.authorization = `Bearer ${token}`;
    }

    for (let attempt = 0; ; attempt += 1) {
        const canRetry = attempt < retryDelaysMs.length;
        let failure;
        let response = null;
        try {
            response = await fetchRun(`${apiBaseUrl}${runId}`, { cache: "no-store", headers });
            if (response.ok) {
                return await response.json();
            }
            failure = `HTTP ${response.status}, rate limit remaining ${response.headers.get("x-ratelimit-remaining") ?? "unknown"}`;
        } catch (error) {
            failure = `network error ${error instanceof Error ? error.name : "unknown"}`;
        }
        // A refused or rate-limited read does not recover within seconds; only retry transient failures.
        const transient = response === null || response.ok || response.status >= 500;
        if (!transient || !canRetry) {
            assert.fail(`${label} must be readable (${failure}, ${token === "" ? "anonymous" : "authenticated"})`);
        }
        await wait(retryDelaysMs[attempt]);
    }
}
