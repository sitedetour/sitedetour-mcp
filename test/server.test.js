import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApi } from '../src/api.js';
import { createServer } from '../src/server.js';

const ID = '11111111-1111-4111-8111-111111111111';
const base = { path: '', target: 'https://new.com', type: 301, match: 'prefix', url_forwarding: true, param_forwarding: true, audience: null };
const redirect = (paths) => ({ data: { id: ID, source: 'old.com', include_www: true, paths, tags: [] } });
const dns = {
    source: 'old.com', status: false, is_dns_verified: false, provider: null, name_servers: ['ns1.example.net'],
    instructions: ['old.com', 'www.old.com'].map((source) => ({
        source, status: false, is_dns_verified: false, correct_record_type: 'A', correct_record_target: '192.0.2.1',
        verification_record: { key: '_sd.old.com', value: 'abc' },
    })),
};

const connect = async (routes, options = {}) => {
    const calls = [];
    const fetch = async (url, { method, body, headers }) => {
        calls.push({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: body && JSON.parse(body), headers });
        const [status, data] = routes(method, url);
        return new Response(JSON.stringify(data), { status });
    };
    const server = createServer({ api: createApi({ token: 'token' in options ? options.token : 'secret', fetch }), ...options });
    const client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const run = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        return { error: result.isError, text: result.content[0].text, data: result.isError ? null : JSON.parse(result.content[0].text) };
    };
    return { client, calls, run };
};

test('read-only mode hides write tools', async () => {
    const { client } = await connect(() => [200, {}], { readOnly: true });
    const { tools } = await client.listTools();
    assert.ok(tools.every((tool) => tool.annotations.readOnlyHint));
    assert.equal(tools.length, 5);
});

test('create_redirect payload and dns records', async () => {
    const { run, calls } = await connect((method) => (method === 'POST' ? [201, redirect([base])] : [200, dns]));
    const { data } = await run('create_redirect', { domain: 'Old.com', target: 'https://new.com', rules: [{ path: '/a', target: 'https://new.com/b' }] });

    assert.equal(calls[0].body.source, 'old.com');
    assert.deepEqual(calls[0].body.paths.map(({ path, match }) => [path, match]), [['', 'prefix'], ['/a', 'exact']]);
    assert.equal(data.dns.ready, false);
    assert.equal(data.dns.records.filter(({ type }) => type === 'TXT').length, 1);
    assert.equal(data.dns.records.length, 3);
});

test('update_redirect keeps existing path rules', async () => {
    const old = [base, { ...base, path: 'a', target: 'https://new.com/1' }, { ...base, path: 'b', target: 'https://new.com/2' }, { ...base, path: 'a', audience: 'x' }];
    const { run, calls } = await connect(() => [200, redirect(old)]);
    await run('update_redirect', { id: ID, target: 'https://newer.com', rules: [{ path: '/a/', target: 'https://newer.com/1' }] });

    const { paths } = calls.find(({ method }) => method === 'PUT').body;
    assert.equal(paths[0].target, 'https://newer.com');
    assert.deepEqual(paths.map(({ path, audience }) => [path, audience ?? null]), [['', null], ['b', null], ['a', 'x'], ['/a/', null]]);
});

test('trace_url detects loops and works without a token', async () => {
    const hops = { 'http://a.com/': '/x', 'http://a.com/x': 'http://a.com/' };
    const { run, calls } = await connect((_, url) => [200, { success: true, response: { statusCode: 301, location: hops[url.searchParams.get('url')] } }], { token: undefined });
    const { data } = await run('trace_url', { url: 'http://a.com/' });

    assert.equal(data.steps.length, 2);
    assert.match(data.result, /loop/);
    assert.equal(calls[0].headers.Authorization, undefined);
});

test('api errors', async () => {
    const missing = await connect(() => [200, {}], { token: undefined });
    assert.match((await missing.run('list_redirects')).text, /SITEDETOUR_API_TOKEN/);

    const refused = await connect(() => [422, { message: 'Invalid.', errors: { source: ['The domain is taken.'] } }]);
    const { error, text } = await refused.run('create_redirect', { domain: 'old.com', target: 'https://new.com' });
    assert.ok(error);
    assert.equal(text, 'Invalid. The domain is taken.');
});

test('rejects domains with a protocol', async () => {
    const { run, calls } = await connect(() => [200, {}]);
    const { error } = await run('create_redirect', { domain: 'https://old.com', target: 'https://new.com' });
    assert.ok(error);
    assert.equal(calls.length, 0);
});

test('does not pass on server errors or follow redirects', async () => {
    const broken = await connect(() => [500, { message: 'internal details' }]);
    assert.doesNotMatch((await broken.run('list_redirects')).text, /internal/);

    const odd = await connect(() => [200, { unexpected: true }]);
    assert.equal((await odd.run('list_redirects')).text, 'Unexpected response from SiteDetour.');

    const options = [];
    const api = createApi({ token: 'secret', fetch: async (_, init) => (options.push(init), new Response(null, { status: 302 })) });
    await assert.rejects(api.get('/all-redirects'), /302/);
    assert.equal(options[0].redirect, 'manual');
});

test('network errors stay short', async () => {
    const api = createApi({ token: 'secret', fetch: async () => { throw new TypeError('fetch failed secret'); } });
    await assert.rejects(api.get('/all-redirects'), { message: 'Could not reach sitedetour.com.' });
});
