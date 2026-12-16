# sitedetour-mcp

MCP server for [SiteDetour](https://www.sitedetour.com/features/mcp-server). Manage domain redirects, QR codes, short links and audiences from Claude, Cursor, VS Code or any other [MCP](https://modelcontextprotocol.io) client.

Some things you can ask:

- "Redirect old-domain.com to https://new-domain.com and give me the DNS records"
- "Make a dark blue QR code for our menu and save it to my desktop as SVG"
- "Send iPhones to the App Store and everyone else to our website"
- "Which countries did the scans of the summer flyer come from last month?"
- "Where does http://example.com end up?"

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

| Redirects | |
| --- | --- |
| `trace_url` | Follow the redirects of any public URL |
| `list_redirects`, `get_redirect` | Look up redirects and their rules |
| `check_dns` | Check DNS and get the records to add |
| `check_https` | Certificate status and expiry date |
| `create_redirect` | Create a redirect |
| `create_redirects` | Create up to 50 at once |
| `update_redirect` | Change the target, add rules for paths or audiences |

| QR codes and short links | |
| --- | --- |
| `list_qr_codes`, `get_qr_code` | Look up codes, with a preview image |
| `create_qr_code` | Create a code with colors, dot style and its own short link |
| `update_qr_code` | Change the target or design, printed codes keep working |
| `save_qr_code` | Save a 2000px PNG or an SVG on your computer |

| Audiences | |
| --- | --- |
| `list_audiences` | Look up audiences |
| `create_audience`, `update_audience` | Group visitors by country, city, distance, device, OS, browser, language, traffic source, URL parameter, weekday, hour or date |

| Reports | |
| --- | --- |
| `count_visits` | Visits or scans between two dates |
| `visit_report` | The same, split by country, device, source, site, day, week or month |
| `set_tags` | Tag a redirect or QR code |

QR codes, audiences, path rules and reports need a paid plan or trial. Deleting isn't supported on purpose, use the dashboard for that.

The token has the same permissions as your user. Keep it out of version control, it's only ever sent to sitedetour.com. Set `SITEDETOUR_READ_ONLY=true` to only load the tools that can't change anything.

## Development

```bash
npm install
npm test
```

API docs are at [docs.sitedetour.com](https://docs.sitedetour.com).

## License

MIT
