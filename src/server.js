import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ApiError } from './api.js';

const READ = { readOnlyHint: true, openWorldHint: true };
const MAX_HOPS = 10;

const id = z.uuid().describe('Redirect id, see list_redirects');
const domain = z
    .string()
    .regex(/^(?:[-a-z0-9]+\.)+[a-z]{2,18}$/i, 'Must be a bare domain like old-domain.com, without https:// or a path')
    .describe('Domain to redirect, without protocol or path, e.g. old-domain.com');
const target = z.url({ protocol: /^https?$/ }).describe('Full destination URL, e.g. https://new-domain.com');
const type = z
    .union([z.literal(301), z.literal(302), z.literal(307)])
    .describe('301 = permanent (use this for moves), 302/307 = temporary');

const rule = z.object({
    path: z.string().startsWith('/').describe('Path on the old domain, e.g. /pricing'),
    target,
    type: type.default(301),
    match: z.enum(['exact', 'prefix']).default('exact').describe('"prefix" also matches everything under the path'),
});

const toApiRule = ({ path, target, type, match }) => ({
    path,
    target,
    type,
    match,
    url_forwarding: match === 'prefix',
    param_forwarding: true,
});

const isBase = (path) => !path.path && !path.audience;

const summary = (redirect) => ({
    id: redirect.id,
    domain: redirect.source,
    includes_www: Boolean(redirect.include_www),
    rules: redirect.paths.map((path) => ({
        path: path.path ? `/${path.path}` : '(whole domain)',
        target: path.target,
        type: path.type,
        match: path.match,
        keeps_path: path.url_forwarding,
        keeps_query: path.param_forwarding,
        ...(path.audience ? { audience: path.audience } : {}),
    })),
    tags: redirect.tags,
});

const dnsSummary = (dns) => ({
    domain: dns.source,
    ready: Boolean(dns.status && dns.is_dns_verified),
    dns_provider: (dns.provider?.name ?? dns.name_servers?.join(', ')) || null,
    records: dns.instructions.flatMap((item) => [
        {
            purpose: `Points ${item.source} at SiteDetour`,
            name: item.source,
            type: item.correct_record_type,
            // comes back as "1.2.3.4, 5.6.7.8" when there's more than one A record
            values: String(item.correct_record_target ?? '').split(/\s*,\s*/).filter(Boolean),
            done: Boolean(item.status),
            found_now: item.current_record_target || null,
        },
        {
            purpose: 'Domain ownership check',
            name: item.verification_record.key,
            type: 'TXT',
            values: [item.verification_record.value],
            done: Boolean(item.is_dns_verified),
        },
    ]).filter((record, index, all) => all.findIndex((other) => other.name === record.name && other.type === record.type) === index),
});

// Return errors as tool output instead of throwing, otherwise the client only sees a generic failure.
const handler = (run) => async (input) => {
    try {
        return { content: [{ type: 'text', text: JSON.stringify(await run(input), null, 2) }] };
    } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof ApiError ? error.message : 'Unexpected response from SiteDetour.' }] };
    }
};

export const createServer = ({ api, readOnly = false }) => {
    const server = new McpServer({ name: 'sitedetour', version: '0.1.2' });
    const tool = (name, title, description, inputSchema, annotations, run) =>
        server.registerTool(name, { title, description, inputSchema, annotations }, handler(run));

    tool(
        'trace_url',
        'Trace a URL',
        'Follow the redirects of any public URL and list every hop with its status code. Works without an API token.',
        { url: z.url({ protocol: /^https?$/ }).describe('URL to check, e.g. http://old-domain.com') },
        READ,
        async ({ url }) => {
            const steps = [];
            const seen = new Set();
            let next = url;

            while (next && steps.length < MAX_HOPS) {
                if (seen.has(next)) return { steps, result: 'Redirect loop' };
                seen.add(next);

                const data = await api.get('/tools/redirect-path/get-response', { query: { url: next }, auth: false });
                if (!data.success) return { steps: [...steps, { url: next, error: data.message }], result: 'Last URL did not respond' };

                const { statusCode, location } = data.response;
                steps.push({ url: next, status: statusCode });
                next = statusCode >= 300 && statusCode < 400 && location ? new URL(location, next).href : null;
            }

            return next
                ? { steps, result: `Gave up after ${MAX_HOPS} hops` }
                : { steps, result: `Ends at ${steps.at(-1).url} (${steps.at(-1).status})` };
        }
    );

    tool(
        'list_redirects',
        'List redirects',
        'List the redirects in the account, including ids and path rules.',
        {
            search: z.string().optional().describe('Filter by domain'),
            page: z.int().min(1).default(1),
            page_size: z.int().min(5).max(100).default(25),
        },
        READ,
        async ({ search, page, page_size }) => {
            const data = await api.get('/all-redirects', { query: { searchQuery: search, page, pageSize: page_size } });

            return { total: data.meta?.total, page: data.meta?.current_page, pages: data.meta?.last_page, redirects: data.data.map(summary) };
        }
    );

    tool('get_redirect', 'Get a redirect', 'Get a single redirect and its path rules.', { id }, READ, async ({ id }) => {
        const data = await api.get(`/redirects/${id}`);

        return summary(data.data ?? data);
    });

    tool(
        'check_dns',
        'Check DNS',
        'Check the DNS setup of a redirect and return the records that have to be added at the DNS provider. The redirect only works once these are in place.',
        { id },
        READ,
        async ({ id }) => dnsSummary(await api.get(`/dns/${id}`))
    );

    tool(
        'count_visits',
        'Count visits',
        'Number of hits between two dates, for one redirect or (without an id) the whole account.',
        {
            start_date: z.iso.date().describe('YYYY-MM-DD'),
            end_date: z.iso.date().describe('YYYY-MM-DD, must be after start_date'),
            id: id.optional(),
        },
        READ,
        async ({ start_date, end_date, id }) => {
            const data = await api.get(`/analytics/hit-counter/${id ?? ''}`, {
                query: { start_date, end_date, type: id ? 'RedirectRequest' : undefined },
            });

            return { start_date, end_date, visits: data.count };
        }
    );

    if (readOnly) return server;

    tool(
        'create_redirect',
        'Create a redirect',
        'Create a redirect for a domain. The response includes the DNS records the user has to add before it goes live.',
        {
            domain,
            target,
            type: type.default(301),
            include_www: z.boolean().default(true).describe('Also redirect www. Turn this off when redirecting the root domain to www.'),
            keep_path: z.boolean().default(true).describe('Send old-domain.com/about to /about on the target'),
            rules: z.array(rule).default([]).describe('Redirects for individual paths, these win over the domain-wide one. Needs a paid plan.'),
        },
        { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ domain, target, type, include_www, keep_path, rules }) => {
            const data = await api.post('/redirects', {
                source: domain.toLowerCase(),
                include_www,
                paths: [{ path: '', target, type, match: 'prefix', url_forwarding: keep_path, param_forwarding: true }, ...rules.map(toApiRule)],
            });
            const redirect = data.data ?? data;

            return { redirect: summary(redirect), dns: dnsSummary(await api.get(`/dns/${redirect.id}`)) };
        }
    );

    tool(
        'update_redirect',
        'Update a redirect',
        'Change the target of a redirect, or add/replace path rules. Existing rules are kept unless a new one has the same path. Changes go live immediately, so confirm with the user first.',
        {
            id,
            target: target.optional().describe('New domain-wide target'),
            type: type.optional(),
            include_www: z.boolean().optional(),
            rules: z.array(rule).default([]).describe('Path rules to add or replace'),
        },
        { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        async ({ id, target, type, include_www, rules }) => {
            const current = await api.get(`/redirects/${id}`);
            const trim = (path) => (path ?? '').replace(/^\/+|\/+$/g, '');
            const replaced = new Set(rules.map(({ path }) => trim(path)));
            const kept = (current.data ?? current).paths
                // audience rules can share a path with a normal rule, leave those alone
                .filter((path) => isBase(path) || path.audience || !replaced.has(trim(path.path)))
                .map((path) => (isBase(path) ? { ...path, target: target ?? path.target, type: type ?? path.type } : path));

            const data = await api.put(`/redirects/${id}`, {
                ...(include_www === undefined ? {} : { include_www }),
                paths: [...kept, ...rules.map(toApiRule)],
            });

            return summary(data.data ?? data);
        }
    );

    return server;
};
