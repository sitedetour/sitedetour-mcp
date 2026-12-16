import { z } from 'zod';
import { UPDATE, itemType } from './shared.js';

const PATHS = { redirect: 'redirects', qr_code: 'smart-qrs' };

const tag = z.string().regex(/^[\p{L}\p{N}_-]+$/u, 'Tags can only have letters, numbers, dashes and underscores');

export const registerTags = (tool, api) => {
    tool(
        'set_tags',
        {
            title: 'Set tags',
            description: 'Set the tags of a redirect or QR code. This replaces its current tags, so include the ones to keep.',
            input: { id: z.uuid(), id_type: itemType, tags: z.array(tag).max(25) },
            annotations: UPDATE,
        },
        async ({ id, id_type, tags }) => {
            await api.post(`/tags/apply/${PATHS[id_type]}/${id}`, { tags: [...new Set(tags)] });

            return { id, tags };
        }
    );
};
