import { writeFile } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';
import { z } from 'zod';
import { ApiError } from '../api.js';
import { CREATE, READ, UPDATE, listInput, listQuery, pageInfo, unwrap, url } from './shared.js';

const PREVIEW_SIZE = 500;
const STORED_SIZE = 800; // large images with round dots are too big to store
const PRINT_SIZE = 2000;

const id = z.uuid().describe('QR code id, see list_qr_codes');
const color = z.string().regex(/^#[0-9a-f]{6}$/i, 'Must be a hex color like #0a5ad4');

const design = {
    color: color.optional().describe('Color of the code, e.g. #0a5ad4. Keep it dark so phones can read it.'),
    background: color.optional().describe('Background color, default is white'),
    dot_style: z.enum(['square', 'dot', 'round']).optional(),
    eye_style: z.enum(['square', 'circle']).optional().describe('Shape of the three corner markers'),
};

const audienceTargets = z
    .array(z.object({ audience_id: z.uuid().describe('See list_audiences'), target: url }))
    .describe('Send visitors in an audience to a different URL, e.g. iPhones to the App Store. Everyone else goes to target.');

const toRgb = (hex) => ({
    red: parseInt(hex.slice(1, 3), 16),
    green: parseInt(hex.slice(3, 5), 16),
    blue: parseInt(hex.slice(5, 7), 16),
});

const toImageOptions = ({ color, background, dot_style, eye_style }) => ({
    ...(color || background || dot_style || eye_style ? { size: STORED_SIZE } : {}),
    ...(color ? { qr_color: toRgb(color), eye_color_inner: toRgb(color), eye_color_outer: toRgb(color) } : {}),
    ...(background ? { background_color: toRgb(background) } : {}),
    ...(dot_style ? { dot_style } : {}),
    ...(eye_style ? { eye_style } : {}),
});

const toSmartTargets = (targets) => targets.map(({ audience_id, target }) => ({ audience: audience_id, target }));

const summary = (qr) => ({
    id: qr.id,
    name: qr.name,
    description: qr.description,
    short_link: qr.qr_url,
    target: qr.target,
    audience_targets: (qr.smart_targets ?? []).map(({ audience, target }) => ({ audience_id: audience, target })),
    tags: qr.tags,
});

export const registerQrCodes = (tool, api) => {
    const render = (qr, options) => api.post(`/smart-qr-image/${qr.id}`, { ...qr.qr_image_options, ...options });

    const withPreview = async (qr) => ({ ...summary(qr), image: await render(qr, { size: PREVIEW_SIZE, image_format: 'png' }) });

    const findDomain = async (name) => {
        const { data } = await api.get('/qr-domains', { query: { pageSize: 100, includeDns: 0 } });
        const match = data.find(({ domain }) => domain === name.toLowerCase());
        if (match) return match.id;

        throw new ApiError(422, `${name} is not set up for QR codes. Available: ${data.map(({ domain }) => domain).join(', ') || 'none'}.`);
    };

    tool(
        'list_qr_codes',
        {
            title: 'List QR codes',
            description: 'List the QR codes and short links in the account. Search filters by name or description.',
            input: listInput,
            annotations: READ,
        },
        async (input) => {
            const response = await api.get('/smart-qrs', { query: listQuery(input) });

            return { ...pageInfo(response), qr_codes: response.data.map(summary) };
        }
    );

    tool(
        'get_qr_code',
        { title: 'Get a QR code', description: 'Get a QR code with a preview image.', input: { id }, annotations: READ },
        async ({ id }) => withPreview(unwrap(await api.get(`/smart-qrs/${id}`)))
    );

    tool(
        'create_qr_code',
        {
            title: 'Create a QR code or short link',
            description: 'Create a QR code and its short link. The target can be changed later without printing the code again. Returns a preview image. Needs a paid plan or trial.',
            input: {
                name: z.string().min(1).describe('Internal name, not shown to visitors'),
                description: z.string().optional(),
                target: url.describe('URL that opens after a scan'),
                ...design,
                audience_targets: audienceTargets.default([]),
                domain: z.string().optional().describe('Own domain for the short link, e.g. go.example.com. It has to be set up in SiteDetour first.'),
                short_path: z.string().max(255).optional().describe('Custom ending of the short link, e.g. summer-sale. Only with an own domain.'),
            },
            annotations: CREATE,
        },
        async ({ name, description, target, audience_targets, domain, short_path, ...design }) => {
            if (short_path && !domain) throw new ApiError(422, 'short_path only works together with domain.');

            const qr = await api.post('/smart-qrs', {
                name,
                description,
                target,
                smart_targets: toSmartTargets(audience_targets),
                qr_image_options: toImageOptions(design),
                ...(domain ? { qr_domain_id: await findDomain(domain) } : {}),
                ...(short_path ? { path: short_path.replace(/^\/+/, '') } : {}),
            });

            return withPreview(unwrap(qr));
        }
    );

    tool(
        'update_qr_code',
        {
            title: 'Update a QR code',
            description: 'Change where a QR code goes, its name or its design. A new target applies to codes that are already printed, so confirm with the user first.',
            input: {
                id,
                name: z.string().min(1).optional(),
                description: z.string().optional(),
                target: url.optional(),
                ...design,
                audience_targets: audienceTargets.optional().describe('Replaces all current audience targets. Leave out to keep them.'),
            },
            annotations: UPDATE,
        },
        async ({ id, name, description, target, audience_targets, ...design }) => {
            const current = unwrap(await api.get(`/smart-qrs/${id}`));

            const qr = await api.put(`/smart-qrs/${id}`, {
                name: name ?? current.name,
                description: description ?? current.description,
                target: target ?? current.target,
                smart_targets: audience_targets ? toSmartTargets(audience_targets) : current.smart_targets,
                qr_image_options: { ...current.qr_image_options, ...toImageOptions(design) },
            });

            return withPreview(unwrap(qr));
        }
    );

    tool(
        'save_qr_code',
        {
            title: 'Save a QR code as a file',
            description: 'Save a print-size QR code on this computer. Never overwrites an existing file.',
            input: {
                id,
                file: z.string().describe('Absolute path that ends in .png or .svg, e.g. /Users/me/Desktop/menu.svg'),
            },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        },
        async ({ id, file }) => {
            const format = extname(file).slice(1).toLowerCase();
            if (!isAbsolute(file) || !['png', 'svg'].includes(format)) throw new ApiError(422, 'file must be an absolute path that ends in .png or .svg.');

            const image = Buffer.from(await render(unwrap(await api.get(`/smart-qrs/${id}`)), { size: PRINT_SIZE, image_format: format }), 'base64');

            try {
                await writeFile(file, image, { flag: 'wx' });
            } catch (error) {
                throw new ApiError(0, error.code === 'EEXIST' ? `${file} already exists, pick another name.` : `Could not write ${file}.`);
            }

            return { saved: file, bytes: image.length };
        }
    );
};
