import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ApiError } from './api.js';
import { registerAnalytics } from './tools/analytics.js';
import { registerAudiences } from './tools/audiences.js';
import { registerQrCodes } from './tools/qr-codes.js';
import { registerRedirects } from './tools/redirects.js';
import { registerTags } from './tools/tags.js';

const content = ({ image, ...data }) => [
    { type: 'text', text: JSON.stringify(data, null, 2) },
    ...(image ? [{ type: 'image', data: image, mimeType: 'image/png' }] : []),
];

// Return errors as tool output instead of throwing, otherwise the client only sees a generic failure.
const handler = (run) => async (input) => {
    try {
        return { content: content(await run(input)) };
    } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof ApiError ? error.message : 'Unexpected response from SiteDetour.' }] };
    }
};

export const createServer = ({ api, readOnly = false }) => {
    const server = new McpServer({ name: 'sitedetour', version: '0.2.0' });

    const tool = (name, { title, description, input, annotations }, run) => {
        if (readOnly && !annotations.readOnlyHint) return;

        server.registerTool(name, { title, description, inputSchema: input, annotations }, handler(run));
    };

    registerRedirects(tool, api);
    registerQrCodes(tool, api);
    registerAudiences(tool, api);
    registerAnalytics(tool, api);
    registerTags(tool, api);

    return server;
};
