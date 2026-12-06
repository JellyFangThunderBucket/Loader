const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
function event() {
    const listeners = new Set();
    return { addListener: f => listeners.add(f), removeListener: f => listeners.delete(f),
        emit: (...args) => [...listeners].map(f => f(...args)), listeners };
}
function environment({ safari = true } = {}) {
    const data = {};
    const rules = new Map();
    const tabs = new Map([[1, { id: 1, url: 'https://www.locoloader.com/' }]]);
    const messages = [];
    let nextTab = 2;
    const area = {
        async get(keys, callback) {
            const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(data);
            const result = Object.fromEntries(list.filter(k => Object.hasOwn(data, k)).map(k => [k, structuredClone(data[k])]));
            callback?.(result);
            return result;
        },
        async set(value) { Object.assign(data, structuredClone(value)); },
        async remove(keys) { for (const key of [].concat(keys)) delete data[key]; },
    };
    const api = {
        runtime: {
            id: 'test-extension', getManifest: () => ({ version: '1.9.0', ...(safari ? { browser_specific_settings: { safari: {} } } : {}) }),
            getURL: p => 'safari-web-extension://test-extension/' + p,
            onMessage: event(), onConnect: event(), onInstalled: event(),
        },
        storage: { session: area, local: area, onChanged: event() },
        tabs: {
            onRemoved: event(), onUpdated: event(),
            async query(_query, callback) { const list = [...tabs.values()]; callback?.(list); return list; },
            async get(id) { if (!tabs.has(id)) throw new Error('No tab'); return tabs.get(id); },
            async create(props) { const tab = { id: nextTab++, ...props }; tabs.set(tab.id, tab); return tab; },
            async update(id, props) { const tab = await api.tabs.get(id); Object.assign(tab, props); return tab; },
            async remove(id) { tabs.delete(id); api.tabs.onRemoved.emit(id); },
            async sendMessage(id, message) { messages.push({ id, ...message }); },
        },
        scripting: { async registerContentScripts() {}, async unregisterContentScripts() {}, async executeScript() { return []; } },
        declarativeNetRequest: {
            async getSessionRules() { return structuredClone([...rules.values()]); },
            async updateSessionRules({ addRules = [], removeRuleIds = [] }) {
                for (const id of removeRuleIds) rules.delete(id);
                for (const rule of addRules) {
                    if (safari && rule.condition.tabIds) throw new Error('Safari does not support tabIds');
                    if (rules.has(rule.id)) throw new Error('Duplicate rule ID');
                    rules.set(rule.id, structuredClone(rule));
                }
            },
        },
    };
    if (!safari) api.downloads = { download() {}, onChanged: event(), onDeterminingFilename: event() };
    const context = vm.createContext({
        browser: api, console, URL, URLSearchParams, structuredClone, crypto: webcrypto,
        atob, btoa, TextDecoder, Blob, Response, DecompressionStream, AbortSignal, fetch,
        setTimeout, clearTimeout,
    });
    const load = file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
    load('compatibility.js');
    return { api, data, rules, tabs, messages, context, load };
}
module.exports = { event, environment };
