'use strict';

// Serialize updates: decrementing a counter reused live rule IDs, while keeping
// ownership only in memory lost cleanup information whenever iOS suspended us.
var headerOperations = Promise.resolve();
function updateHeaders(job) {
    const result = headerOperations.then(job);
    headerOperations = result.catch(() => {});
    return result;
}

function sanitizeHeaders(headers) {
    const protectedHeaders = new Set([
        'x-frame-options', 'x-content-type-options', 'x-xss-protection',
        'cross-origin-embedder-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy',
        'access-control-allow-origin', 'access-control-allow-credentials',
        'access-control-allow-methods', 'access-control-allow-headers',
        'permissions-policy', 'feature-policy',
    ]);
    return Array.isArray(headers) ? headers.filter(item =>
        typeof item?.header === 'string' && !protectedHeaders.has(item.header.toLowerCase())) : undefined;
}

function setHeaders(action, condition, scopeURL) {
    return updateHeaders(async () => {
        if (!action || !condition) return;
        action = structuredClone(action);
        condition = structuredClone(condition);
        for (const key of ['requestHeaders', 'responseHeaders']) {
            if (action[key]) action[key] = sanitizeHeaders(action[key]);
        }
        if (!action.requestHeaders?.length && !action.responseHeaders?.length) return;
        const tabId = condition.tabIds?.[0];
        if (LL.safari) {
            // Safari rejects tabIds. Retain server-provided URL filters, or bind
            // the rule to the exact requested URL; never create a global rule.
            delete condition.tabIds;
            if (!condition.urlFilter && !condition.regexFilter && !condition.requestDomains) {
                condition.urlFilter = `|${LL.httpURL(scopeURL).href}|`;
            }
        }
        const rules = await webext.declarativeNetRequest.getSessionRules();
        const state = await webext.storage.session.get(['header-rule-owners', 'header-next-id']);
        const owners = state['header-rule-owners'] || {};
        // Never reuse an ID in this browser session: delayed/double cleanup from
        // an earlier job must not delete a newer rule that occupies the same ID.
        const id = Math.max(state['header-next-id'] || 1, ...rules.map(rule => rule.id + 1));
        if (id > 2147483647) throw new Error('Header rule limit reached. Restart the browser.');
        owners[id] = { tabId, expires: tabId === undefined ? Date.now() + 70000 : null };
        await webext.storage.session.set({ 'header-rule-owners': owners, 'header-next-id': id + 1 });
        try {
            await webext.declarativeNetRequest.updateSessionRules({
                addRules: [{ id, priority: 1, action, condition }], removeRuleIds: [],
            });
        } catch (error) {
            delete owners[id];
            await webext.storage.session.set({ 'header-rule-owners': owners });
            throw error;
        }
        return { id, UUID: id };
    });
}

function removeHeaders(id) {
    if (!Number.isInteger(id)) return Promise.resolve();
    return updateHeaders(async () => {
        await webext.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
        const state = await webext.storage.session.get('header-rule-owners');
        const owners = state['header-rule-owners'] || {};
        delete owners[id];
        await webext.storage.session.set({ 'header-rule-owners': owners });
    });
}

function cleanupOrphanedHeaders(closedTabId) {
    return updateHeaders(async () => {
        const state = await webext.storage.session.get('header-rule-owners');
        const owners = state['header-rule-owners'] || {};
        const tabs = new Set((await webext.tabs.query({})).map(tab => tab.id));
        const rules = await webext.declarativeNetRequest.getSessionRules();
        const removeRuleIds = rules.filter(rule => {
            const owner = owners[rule.id];
            return owner ? (owner.tabId !== undefined
                ? owner.tabId === closedTabId || !tabs.has(owner.tabId)
                : owner.expires < Date.now()) : rule.condition.tabIds?.every(id => !tabs.has(id));
        }).map(rule => rule.id);
        if (removeRuleIds.length) await webext.declarativeNetRequest.updateSessionRules({ removeRuleIds });
        const liveIds = new Set(rules.map(rule => rule.id).filter(id => !removeRuleIds.includes(id)));
        for (const id of Object.keys(owners)) if (!liveIds.has(Number(id))) delete owners[id];
        await webext.storage.session.set({ 'header-rule-owners': owners });
    });
}
webext.tabs.onRemoved.addListener(id => { cleanupOrphanedHeaders(id).catch(console.warn); });
cleanupOrphanedHeaders().catch(console.warn);
