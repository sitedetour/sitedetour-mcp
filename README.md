# sitedetour-mcp

MCP server for [SiteDetour](https://www.sitedetour.com/features/url-redirects). Lets you create and check domain redirects from Claude, Cursor, VS Code or any other [MCP](https://modelcontextprotocol.io) client.

Some things you can ask:

- "Redirect old-domain.com to https://new-domain.com and give me the DNS records"
- "Where does http://example.com end up?"
- "Is the DNS for old-domain.com set up correctly?"

## Setup

Requires Node 20+. Grab your API token from the [API page](https://sitedetour.com/admin/api) in the dashboard and add this to your client's MCP config:

```json
{
  "mcpServers": {
    "sitedetour": {
      "command": "npx",
      "args": ["-y", "sitedetour-mcp"],
      "env": { "SITEDETOUR_API_TOKEN": "your-token" }
    }
  }
}
```

Claude Code:

```bash
claude mcp add sitedetour -e SITEDETOUR_API_TOKEN=your-token -- npx -y sitedetour-mcp
```

If you only want `trace_url` you can skip the token.

## Tools

| Tool | |
| --- | --- |
| `trace_url` | Follow the redirects of any public URL |
| `list_redirects` | List redirects and their path rules |
| `get_redirect` | Get a single redirect |
| `check_dns` | Check DNS and get the records to add |
| `count_visits` | Hits between two dates |
| `create_redirect` | Create a redirect |
| `update_redirect` | Change the target or add path rules |

Deleting isn't supported on purpose, use the dashboard for that.

The token has the same permissions as your user. Keep it out of version control, it's only ever sent to sitedetour.com. Set `SITEDETOUR_READ_ONLY=true` to drop `create_redirect` and `update_redirect`.

## Development

```bash
npm install
npm test
```

API docs are at [docs.sitedetour.com](https://docs.sitedetour.com).

## License

MIT
