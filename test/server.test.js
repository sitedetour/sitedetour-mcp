import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    assert.equal(tools.length, 10);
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

test('audience rules on a redirect', async () => {
    const AUDIENCE = '22222222-2222-4222-8222-222222222222';
    const old = [base, { ...base, target: 'https://new.com/old', audience: AUDIENCE }, { ...base, path: 'a' }];
    const { run, calls } = await connect(() => [200, redirect(old)]);
    await run('update_redirect', { id: ID, rules: [{ path: '/', target: 'https://new.com/app', type: 302, audience_id: AUDIENCE }] });

    const { paths } = calls.find(({ method }) => method === 'PUT').body;
    assert.deepEqual(paths.map(({ path, target, audience }) => [path, target, audience ?? null]), [
        ['', 'https://new.com', null],
        ['a', 'https://new.com', null],
        ['', 'https://new.com/app', AUDIENCE],
    ]);

    const { error, text } = await run('update_redirect', { id: ID, rules: [{ path: '/', target: 'https://new.com' }] });
    assert.ok(error);
    assert.match(text, /audience_id/);
});

test('create_redirects reports failures and carries on', async () => {
    let count = 0;
    const { run } = await connect(() => (++count === 2 ? [422, { message: 'Taken.' }] : [201, redirect([base])]));
    const { data } = await run('create_redirects', { redirects: ['a.com', 'b.com', 'c.com'].map((domain) => ({ domain, target: 'https://new.com' })) });

    assert.deepEqual([data.created, data.failed, data.not_tried], [2, 1, 0]);
    assert.deepEqual(data.results[1], { domain: 'b.com', error: 'Taken.' });
});

const qr = { id: ID, name: 'Menu', description: null, target: 'https://a.com', qr_url: 'https://qr.example/x', tags: [], smart_targets: [{ audience: ID, target: 'https://b.com' }], qr_image_options: { size: 2000, dot_style: 'dot', logo: 'abc' } };

test('update_qr_code keeps what is not changed', async () => {
    const { client, calls } = await connect((_, url) => (url.pathname.includes('image') ? [200, 'aW1n'] : [200, { data: qr }]));
    const result = await client.callTool({ name: 'update_qr_code', arguments: { id: ID, target: 'https://c.com', color: '#0a5ad4' } });

    const { body } = calls.find(({ method }) => method === 'PUT');
    assert.equal(body.name, 'Menu');
    assert.equal(body.target, 'https://c.com');
    assert.deepEqual(body.smart_targets, qr.smart_targets);
    assert.deepEqual(body.qr_image_options.qr_color, { red: 10, green: 90, blue: 212 });
    assert.equal(body.qr_image_options.logo, 'abc');
    assert.equal(result.content[1].type, 'image');
    assert.equal(result.content[1].data, 'aW1n');
});

test('save_qr_code does not overwrite files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sitedetour-'));
    const { run } = await connect((_, url) => (url.pathname.includes('image') ? [200, 'aW1n'] : [200, { data: qr }]));

    const file = join(dir, 'menu.svg');
    assert.equal((await run('save_qr_code', { id: ID, file })).data.bytes, 3);
    assert.equal(await readFile(file, 'utf8'), 'img');
    assert.match((await run('save_qr_code', { id: ID, file })).text, /already exists/);
    assert.match((await run('save_qr_code', { id: ID, file: join(dir, '.zshrc') })).text, /\.png or \.svg/);
    assert.match((await run('save_qr_code', { id: ID, file: 'menu.png' })).text, /absolute/);
    await rm(dir, { recursive: true });
});

test('create_audience conditions', async () => {
    const { run, calls } = await connect(() => [201, { data: { id: ID, name: 'x', match_type: 'AND', rules: [] } }]);
    await run('create_audience', {
        name: 'x',
        conditions: [
            { field: 'country', values: ['de'] },
            { field: 'os', values: ['ios', 'macos'], not: true },
            { field: 'language', values: ['fr-ca', 'zh-hans-cn'] },
            { field: 'weekday', values: ['sunday', 'saturday'] },
            { field: 'query_param', name: 'utm_source', values: ['mail'] },
            { field: 'near', latitude: 40.7, longitude: -74, miles: 5 },
            { field: 'period', from: '2027-01-01T00:00:00Z', to: '2027-01-02T00:00:00Z' },
            { field: 'period', to: '2027-01-02T00:00:00Z' },
        ],
    });

    assert.deepEqual(calls[0].body.rules, [
        { metric: 'Country', operator: 'IN', values: ['DE'] },
        { metric: 'OperatingSystem', operator: 'NOT_IN', values: ['iOS', 'OS X'] },
        { metric: 'PreferredLanguage', operator: 'IN', values: ['fr_CA', 'zh_Hans_CN'] },
        { metric: 'UserDayOfWeek', operator: 'IN', values: [0, 6] },
        { metric: 'RequestQueryParam', operator: 'IN', values: { key: 'utm_source', values: ['mail'] } },
        { metric: 'VicinityWithinRadius', operator: 'IN', values: { radius: 5, coordinates: { lat: 40.7, lng: -74 } } },
        { metric: 'UtcTime', operator: 'BETWEEN', values: [1798761600, 1798848000] },
        { metric: 'UtcTime', operator: 'LESS_THAN', values: 1798848000 },
    ]);
});

test('visit_report', async () => {
    const { run, calls } = await connect(() => [200, { data: { total: 3, values: [{ key: 'us', value: 2 }, { key: 'de', value: 1 }] } }]);
    const { data } = await run('visit_report', { start_date: '2027-01-01', end_date: '2027-01-31', by: 'country', id: ID, id_type: 'qr_code' });

    assert.equal(calls[0].path, `/api/analytics/countries/${ID}`);
    assert.equal(calls[0].query.type, 'QrScan');
    assert.deepEqual(data.rows[0], { country: 'us', visits: 2 });
});
