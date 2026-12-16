# IDMC Org Switcher for Claude Desktop

Switches Claude Desktop between multiple IDMC orgs by updating the MCP config and restarting Claude. After the first login per org, switching is fully automatic — no browser tabs.

## Prerequisites

- [Node.js](https://nodejs.org) (v18 or later)
- Claude Desktop with IDMC MCP servers configured
- A registered OAuth client ID for each org (get this from your IDMC admin)

## Setup

1. Clone this repo
   ```
   git clone https://github.com/errcoughsf/idmc-org-switcher.git
   cd idmc-org-switcher
   ```

2. Copy the example profiles file and fill in your orgs
   ```
   copy org-profiles.example.json org-profiles.json
   ```
   Edit `org-profiles.json` with your org details:
   - `mcp_client_id` — the OAuth client ID registered in your IDMC org
   - `mcp_base_url` — your org's MCP base URL (e.g. `https://mcp.dmp-us.informaticacloud.com`)
   - `claire_agent` — your IDMC login credentials

## Usage

Double-click `switch-org.bat` and select an org, or run directly:

```
node switch-org.js insurance-demo
node switch-org.js retail-demo
```

Claude Desktop will restart automatically.

**First switch to a new org:** a browser window will open for OAuth login — complete it once and the tokens are saved. All future switches to that org are automatic.

## How it works

- Updates `claude_desktop_config.json` with the new org's client ID and MCP URLs
- Saves the current org's OAuth tokens to `org-snapshots/<org-name>/`
- Restores the target org's saved tokens (if any) so Claude Desktop starts authenticated
- Kills and relaunches Claude Desktop

Token snapshots are stored locally in `org-snapshots/` (git-ignored — never committed).
