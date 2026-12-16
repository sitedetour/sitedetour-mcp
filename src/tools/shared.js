import { z } from 'zod';

export const READ = { readOnlyHint: true, openWorldHint: true };
export const CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
export const UPDATE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };

export const url = z.url({ protocol: /^https?$/ });

export const itemType = z.enum(['redirect', 'qr_code']);

export const listInput = {
    search: z.string().optional(),
    page: z.int().min(1).default(1),
    page_size: z.int().min(5).max(100).default(25),
};

export const listQuery = ({ search, page, page_size }) => ({ searchQuery: search, page, pageSize: page_size });

export const pageInfo = ({ meta }) => ({ total: meta?.total, page: meta?.current_page, pages: meta?.last_page });

export const unwrap = (response) => response.data ?? response;
