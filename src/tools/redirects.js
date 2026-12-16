import { z } from 'zod';
import { ApiError } from '../api.js';
import { CREATE, READ, UPDATE, listInput, listQuery, pageInfo, unwrap, url } from './shared.js';

const MAX_HOPS = 10;

const id = z.uuid().describe('Redirect id, see list_redirects');
const domain = z
    .string()
    .regex(/^(?:[-a-z0-9]+\.)+[a-z]{2,18}$/i, 'Must be a bare domain like old-domain.com, without https:// or a path')
    .describe('Domain to redirect, without protocol or path, e.g. old-domain.com');
const target = url.describe('Full destination URL, e.g. https://new-domain.com');
const type = z
    .union([z.literal(301), z.literal(302), z.literal(307)])
    .describe('301 = permanent (use this for moves), 302/307 = temporary');

const rule = z.object({
    path: z.string().startsWith('/').describe('Path on the old domain, e.g. /pricing. "/" is the whole domain and needs an audience_id'),
    target,
    type: type.default(301).describe('Use 302 together with an audience_id'),
    match: z.enum(['exact', 'prefix']).default('exact').describe('"prefix" also matches everything under the path'),
    audience_id: z.uuid().optional().describe('Only for visitors in this audience, see list_audiences'),
});

const site = {
    domain,
    target,
    type: type.default(301),
    include_www: z.boolean().default(true).describe('Also redirect www. Turn this off when redirecting the root domain to www.'),
    keep_path: z.boolean().default(true).describe('Send old-domain.com/about to /about on the target'),
};

const trim = (path) => (path ?? '').replace(/^\/+|\/+$/g, '');
const ruleKey = ({ path, audience }) => `${trim(path)}|${audience ?? ''}`;
const isBase = (path) => !path.path && !path.audience;

const toApiRule = ({ path, target, type, match, audience_id }) => {
    const wholeDomain = trim(path) === '';
    if (wholeDomain && !audience_id) throw new ApiError(422, 'A rule for "/" needs an audience_id. Use target to change where the whole domain goes.');

    return {
        path: wholeDomain ? '' : path,
        target,
        type,
        match: wholeDomain ? 'prefix' : match,
        url_forwarding: wholeDomain || match === 'prefix',
        param_forwarding: true,
        ...(audience_id ? { audience: audience_id } : {}),
    };
};

const toPayload = ({ domain, target, type, include_www, keep_path, rules = [] }) => ({
    source: domain.toLowerCase(),
    include_www,
    paths: [{ path: '', target, type, match: 'prefix', url_forwarding: keep_path, param_forwarding: true }, ...rules.map(toApiRule)],
});

const summary = (redirect) => ({
    id: redirect.id,
    domain: redirect.source,
    includes_www: Boolean(redirect.include_www),
    rules: redirect.paths.map((path) => ({
        path: path.path ? `/${trim(path.path)}` : '(whole domain)',
        target: path.target,
        type: path.type,
        match: path.match,
        keeps_path: path.url_forwarding,
        keeps_query: path.param_forwarding,
        ...(path.audience ? { audience_id: path.audience } : {}),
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

export const registerRedirects = (tool, api) => {
    tool(
        'trace_url',
        {
            title: 'Trace a URL',
            description: 'Follow the redirects of any public URL and list every hop with its status code. Works without an API token.',
            input: { url: url.describe('URL to check, e.g. http://old-domain.com') },
            annotations: READ,
        },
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
        {
            title: 'List redirects',
            description: 'List the redirects in the account, including ids and path rules. Search filters by domain.',
            input: listInput,
            annotations: READ,
        },
        async (input) => {
            const response = await api.get('/all-redirects', { query: listQuery(input) });

            return { ...pageInfo(response), redirects: response.data.map(summary) };
        }
    );

    tool(
        'get_redirect',
        { title: 'Get a redirect', description: 'Get a single redirect and its path rules.', input: { id }, annotations: READ },
        async ({ id }) => summary(unwrap(await api.get(`/redirects/${id}`)))
    );

    tool(
        'check_dns',
        {
            title: 'Check DNS',
            description: 'Check the DNS setup of a redirect and return the records that have to be added at the DNS provider. The redirect only works once these are in place.',
            input: { id },
            annotations: READ,
        },
        async ({ id }) => dnsSummary(await api.get(`/dns/${id}`))
    );

    tool(
        'check_https',
        {
            title: 'Check HTTPS',
            description: 'Check the HTTPS certificate of a redirect and when it expires. Certificates are issued after the DNS is correct.',
            input: { id },
            annotations: READ,
        },
        async ({ id }) => {
            const { status, expiration_date } = await api.get(`/ssl/${id}`);

            return { certificate: status, expires_at: expiration_date };
        }
    );

    tool(
        'create_redirect',
        {
            title: 'Create a redirect',
            description: 'Create a redirect for a domain. The response includes the DNS records the user has to add before it goes live.',
            input: {
                ...site,
                rules: z.array(rule).default([]).describe('Redirects for individual paths, these win over the domain-wide one. Needs a paid plan.'),
            },
            annotations: CREATE,
        },
        async (input) => {
            const redirect = unwrap(await api.post('/redirects', toPayload(input)));

            return { redirect: summary(redirect), dns: dnsSummary(await api.get(`/dns/${redirect.id}`)) };
        }
    );

    tool(
        'create_redirects',
        {
            title: 'Create redirects in bulk',
            description: 'Create up to 50 domain redirects in one go. Show the list to the user first. Domains that fail are reported and the rest still go through. Run check_dns for the records of each domain.',
            input: { redirects: z.array(z.object(site)).min(1).max(50) },
            annotations: CREATE,
        },
        async ({ redirects }) => {
            const results = [];

            // one at a time, the plan limit is checked per request
            for (const redirect of redirects) {
                try {
                    const { id } = unwrap(await api.post('/redirects', toPayload(redirect)));
                    results.push({ domain: redirect.domain, id });
                } catch (error) {
                    if (!(error instanceof ApiError)) throw error;
                    results.push({ domain: redirect.domain, error: error.message });
                    if (error.status === 401 || error.status === 429) break;
                }
            }

            const created = results.filter(({ id }) => id).length;

            return { created, failed: results.length - created, not_tried: redirects.length - results.length, results };
        }
    );

    tool(
        'update_redirect',
        {
            title: 'Update a redirect',
            description: 'Change the target of a redirect, or add/replace rules for paths and audiences. Existing rules are kept unless a new one has the same path and audience. Changes go live immediately, so confirm with the user first.',
            input: {
                id,
                target: target.optional().describe('New domain-wide target'),
                type: type.optional(),
                include_www: z.boolean().optional(),
                rules: z.array(rule).default([]).describe('Rules to add or replace'),
            },
            annotations: UPDATE,
        },
        async ({ id, target, type, include_www, rules }) => {
            const current = unwrap(await api.get(`/redirects/${id}`));
            const added = rules.map(toApiRule);
            const replaced = new Set(added.map(ruleKey));
            const kept = current.paths
                .filter((path) => isBase(path) || !replaced.has(ruleKey(path)))
                .map((path) => (isBase(path) ? { ...path, target: target ?? path.target, type: type ?? path.type } : path));

            const redirect = await api.put(`/redirects/${id}`, {
                ...(include_www === undefined ? {} : { include_www }),
                paths: [...kept, ...added],
            });

            return summary(unwrap(redirect));
        }
    );
};
