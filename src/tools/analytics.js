import { z } from 'zod';
import { READ, itemType } from './shared.js';

const TYPES = { redirect: 'RedirectRequest', qr_code: 'QrScan' };

const REPORTS = {
    country: { path: 'countries' },
    device: { path: 'devices' },
    source: { path: 'referrer-types' },
    referring_site: { path: 'referring-domains' },
    day: { path: 'time-series', granularity: '1d' },
    week: { path: 'time-series', granularity: '1w' },
    month: { path: 'time-series', granularity: '1M' },
};

const range = {
    start_date: z.iso.date().describe('YYYY-MM-DD'),
    end_date: z.iso.date().describe('YYYY-MM-DD, must be after start_date'),
    id: z.uuid().optional().describe('Redirect or QR code id. Leave out for the whole account.'),
    id_type: itemType.default('redirect').describe('What the id belongs to'),
};

const rangeQuery = ({ start_date, end_date, id, id_type }) => ({ start_date, end_date, type: id ? TYPES[id_type] : undefined });

export const registerAnalytics = (tool, api) => {
    tool(
        'count_visits',
        {
            title: 'Count visits',
            description: 'Number of visits or scans between two dates, for one redirect or QR code or the whole account. Needs a paid plan or trial.',
            input: range,
            annotations: READ,
        },
        async (input) => {
            const { count } = await api.get(`/analytics/hit-counter/${input.id ?? ''}`, { query: rangeQuery(input) });

            return { start_date: input.start_date, end_date: input.end_date, visits: count };
        }
    );

    tool(
        'visit_report',
        {
            title: 'Visit report',
            description: 'Split visits or scans by country, device, traffic source, referring site, day, week or month. Needs a paid plan or trial.',
            input: { ...range, by: z.enum(Object.keys(REPORTS)) },
            annotations: READ,
        },
        async ({ by, ...input }) => {
            const { path, granularity } = REPORTS[by];
            const { data } = await api.get(`/analytics/${path}/${input.id ?? ''}`, { query: { ...rangeQuery(input), granularity } });

            return { by, total: data.total, rows: data.values.map(({ key, value }) => ({ [by]: key, visits: value })) };
        }
    );
};
