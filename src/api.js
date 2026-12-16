export class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// Validation errors look like { field: [messages] }, flatten them into one line.
const errorMessage = (status, body) => {
    if (status === 401) return 'Missing or invalid API token. Set SITEDETOUR_API_TOKEN, you can find yours at https://sitedetour.com/admin/api.';
    if (status === 404) return 'Not found. Run list_redirects to look up the id.';
    if (status === 429) return 'Rate limited, try again in a minute.';

    if (status >= 500) return `SiteDetour had a problem (${status}), try again later.`;

    const details = Object.values(body?.errors ?? {}).flat();

    return [...new Set([body?.message, ...details])].filter(Boolean).join(' ') || `SiteDetour API returned ${status}.`;
};

// QR images come back as plain text, everything else is JSON.
const parse = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
};

export const createApi = ({ token, baseUrl = 'https://sitedetour.com', fetch = globalThis.fetch }) => {
    const call = async (method, path, { query = {}, body, auth = true } = {}) => {
        if (auth && !token) throw new ApiError(401, errorMessage(401));

        const url = new URL(`/api${path}`, baseUrl);
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined && value !== null) url.searchParams.set(key, value);
        }

        const response = await fetch(url, {
            method,
            redirect: 'manual', // the API never redirects, don't carry the token anywhere else
            headers: {
                Accept: 'application/json',
                'User-Agent': 'sitedetour-mcp',
                ...(auth ? { Authorization: `Bearer ${token}` } : {}),
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(60_000),
        }).catch(() => {
            throw new ApiError(0, 'Could not reach sitedetour.com.');
        });
        const data = parse(await response.text());

        if (!response.ok) throw new ApiError(response.status, errorMessage(response.status, data));

        return data;
    };

    return {
        get: (path, options) => call('GET', path, options),
        post: (path, body) => call('POST', path, { body }),
        put: (path, body) => call('PUT', path, { body }),
    };
};
