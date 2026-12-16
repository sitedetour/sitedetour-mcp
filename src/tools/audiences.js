import { z } from 'zod';
import { CREATE, READ, UPDATE, listInput, listQuery, pageInfo, unwrap } from './shared.js';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const SYSTEMS = { ios: 'iOS', android: 'AndroidOS', windows: 'Windows', macos: 'OS X', linux: 'Linux', chromeos: 'ChromeOS' };

const upper = (value) => value.toUpperCase();

// "fr-ca" => "fr_CA", "zh-hans-cn" => "zh_Hans_CN"
const toLocale = (value) =>
    value
        .split(/[-_]/)
        .map((part, index) => {
            if (index === 0) return part.toLowerCase();
            return part.length === 4 ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part.toUpperCase();
        })
        .join('_');

const FIELDS = {
    country: { metric: 'Country', value: z.string().length(2), describe: 'two-letter codes, e.g. US, DE', format: upper },
    continent: { metric: 'Continent', value: z.enum(['AF', 'AN', 'AS', 'EU', 'NA', 'OC', 'SA']) },
    city: { metric: 'City', value: z.string().min(1), describe: 'English names, e.g. Berlin' },
    device: { metric: 'DeviceType', value: z.enum(['mobile', 'tablet', 'desktop']) },
    os: { metric: 'OperatingSystem', value: z.enum(Object.keys(SYSTEMS)), format: (value) => SYSTEMS[value] },
    browser: { metric: 'Browser', value: z.string().min(1), describe: 'e.g. Chrome, Safari, Firefox, Edge' },
    language: { metric: 'PreferredLanguage', value: z.string().min(2), describe: 'e.g. en, fr or fr-CA', format: toLocale },
    referrer: { metric: 'ReferrerType', value: z.enum(['direct', 'organic', 'social', 'paid', 'referral']) },
    weekday: { metric: 'UserDayOfWeek', value: z.enum(WEEKDAYS), describe: "in the visitor's time zone", format: (value) => WEEKDAYS.indexOf(value) },
    hour: { metric: 'UserHourOfDay', value: z.int().min(0).max(23), describe: "0-23, in the visitor's time zone" },
};

const not = z.boolean().default(false).describe('Match everyone else instead');

const condition = z.union([
    ...Object.entries(FIELDS).map(([field, { value, describe }]) => {
        const values = z.array(value).min(1);

        return z.object({ field: z.literal(field), values: describe ? values.describe(describe) : values, not });
    }),
    z.object({
        field: z.literal('query_param'),
        name: z.string().min(1).describe('Name in the URL, e.g. utm_source'),
        values: z.array(z.string()).default([]).describe('Leave empty to match any value'),
        not,
    }),
    z.object({
        field: z.literal('near'),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        miles: z.number().positive(),
        not,
    }),
    z.object({
        field: z.literal('period'),
        from: z.iso.datetime({ offset: true }).optional().describe('e.g. 2027-11-26T00:00:00-05:00'),
        to: z.iso.datetime({ offset: true }).optional(),
    }).refine(({ from, to }) => from || to, 'Set from, to or both'),
]);

const timestamp = (date) => Math.floor(Date.parse(date) / 1000);

const toApiRule = (condition) => {
    const operator = condition.not ? 'NOT_IN' : 'IN';

    if (condition.field === 'query_param') {
        return { metric: 'RequestQueryParam', operator, values: { key: condition.name, values: condition.values } };
    }

    if (condition.field === 'near') {
        const { latitude: lat, longitude: lng, miles: radius } = condition;

        return { metric: 'VicinityWithinRadius', operator, values: { radius, coordinates: { lat, lng } } };
    }

    if (condition.field === 'period') {
        const { from, to } = condition;
        if (from && to) return { metric: 'UtcTime', operator: 'BETWEEN', values: [timestamp(from), timestamp(to)] };

        return from
            ? { metric: 'UtcTime', operator: 'GREATER_THAN_EQUAL_TO', values: timestamp(from) }
            : { metric: 'UtcTime', operator: 'LESS_THAN', values: timestamp(to) };
    }

    const { metric, format = (value) => value } = FIELDS[condition.field];

    return { metric, operator, values: condition.values.map(format) };
};

const match = z.enum(['all', 'any']).describe('Whether a visitor has to meet all conditions or any of them');
const conditions = z.array(condition).min(1).max(25);

const summary = (audience) => ({
    id: audience.id,
    name: audience.name,
    description: audience.description,
    match: audience.match_type === 'AND' ? 'all' : 'any',
    conditions: audience.rules,
});

export const registerAudiences = (tool, api) => {
    tool(
        'list_audiences',
        {
            title: 'List audiences',
            description: 'List the audiences in the account. An audience is a group of visitors, e.g. "iPhone users in Germany", that a redirect or QR code can send to its own URL.',
            input: listInput,
            annotations: READ,
        },
        async (input) => {
            const response = await api.get('/audiences', { query: listQuery(input) });

            return { ...pageInfo(response), audiences: response.data.map(summary) };
        }
    );

    tool(
        'create_audience',
        {
            title: 'Create an audience',
            description: 'Create an audience by location, device, language, time, traffic source or URL parameter. It does nothing until its id is used in update_redirect, create_redirect, create_qr_code or update_qr_code.',
            input: { name: z.string().min(1), description: z.string().optional(), match: match.default('all'), conditions },
            annotations: CREATE,
        },
        async ({ name, description, match, conditions }) => {
            const audience = await api.post('/audiences', {
                name,
                description,
                match_type: match === 'all' ? 'AND' : 'OR',
                rules: conditions.map(toApiRule),
            });

            return summary(unwrap(audience));
        }
    );

    tool(
        'update_audience',
        {
            title: 'Update an audience',
            description: 'Change an audience. This affects every redirect and QR code that uses it, so confirm with the user first.',
            input: {
                id: z.uuid().describe('Audience id, see list_audiences'),
                name: z.string().min(1).optional(),
                description: z.string().optional(),
                match: match.optional(),
                conditions: conditions.optional().describe('Replaces all current conditions. Leave out to keep them.'),
            },
            annotations: UPDATE,
        },
        async ({ id, name, description, match, conditions }) => {
            const current = unwrap(await api.get(`/audiences/${id}`));

            const audience = await api.put(`/audiences/${id}`, {
                name: name ?? current.name,
                description: description ?? current.description,
                match_type: match ? (match === 'all' ? 'AND' : 'OR') : current.match_type,
                rules: conditions ? conditions.map(toApiRule) : current.rules,
            });

            return summary(unwrap(audience));
        }
    );
};
