#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createApi } from './api.js';
import { createServer } from './server.js';

const { SITEDETOUR_API_TOKEN, SITEDETOUR_READ_ONLY = '' } = process.env;

const server = createServer({
    api: createApi({ token: SITEDETOUR_API_TOKEN }),
    readOnly: /^(1|true|yes|on)$/i.test(SITEDETOUR_READ_ONLY.trim()),
});

await server.connect(new StdioServerTransport());
