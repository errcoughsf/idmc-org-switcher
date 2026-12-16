# IDMC Org Switcher for Claude Desktop

Switches Claude Desktop between multiple IDMC orgs by updating the MCP config and restarting Claude. After the first login per org, switching is fully automatic — no browser tabs.

## Prerequisites

- [Node.js](https://nodejs.org) v18 or later
- Claude Desktop installed
- Claude Desktop already configured with IDMC MCP servers (the `mcpServers` block in your `claude_desktop_config.json`)
- Administrator access to each IDMC org you want to switch between

---

## Step 1 — Create an OAuth client in each IDMC org

Each org needs a dedicated OAuth2 client that mcp-remote will use to authenticate.

1. Log in to your IDMC org
2. Go to **Administrator** → **OAuth2 Clients** (or search "OAuth" in the top nav)
3. Click **New OAuth2 Client** (or **Add**)
4. Fill in the fields:
   - **Name:** anything descriptive, e.g. `Claude Desktop MCP`
   - **Grant type:** Authorization Code
   - **PKCE:** Enabled (required)
   - **Redirect URIs:** add all 20 of these, one per line:
     ```
     http://127.0.0.1:8898/oauth/callback
     http://127.0.0.1:8899/oauth/callback
     http://127.0.0.1:8900/oauth/callback
     http://127.0.0.1:8901/oauth/callback
     http://127.0.0.1:8902/oauth/callback
     http://127.0.0.1:8903/oauth/callback
     http://127.0.0.1:8904/oauth/callback
     http://127.0.0.1:8905/oauth/callback
     http://127.0.0.1:8906/oauth/callback
     http://127.0.0.1:8907/oauth/callback
     http://127.0.0.1:8908/oauth/callback
     http://127.0.0.1:8909/oauth/callback
     http://127.0.0.1:8910/oauth/callback
     http://127.0.0.1:8911/oauth/callback
     http://127.0.0.1:8912/oauth/callback
     http://127.0.0.1:8913/oauth/callback
     http://127.0.0.1:8914/oauth/callback
     http://127.0.0.1:8915/oauth/callback
     http://127.0.0.1:8916/oauth/callback
     http://127.0.0.1:8917/oauth/callback
     ```
5. Save and copy the **Client ID** — you'll need it in Step 3

> If you get an `AUTHZ_014 invalid_request` error when logging in later, it means one of the redirect URIs is missing. Go back and verify all 20 are registered.

---

## Step 2 — Set up Claude Desktop with IDMC MCP servers

Your `claude_desktop_config.json` (at `%LOCALAPPDATA%\Claude\claude_desktop_config.json`) needs an `mcpServers` block with one entry per IDMC MCP server. Each entry looks like this:

```json
"idmc-cdgc-metadata-search": {
  "command": "cmd",
  "args": [
    "/c", "npx", "-y", "mcp-remote",
    "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgcsearchmetadata",
    "8903",
    "--static-oauth-client-info",
    "{\"client_id\":\"YOUR_CLIENT_ID\"}"
  ]
}
```

The port numbers must be unique across all servers (this tool uses 8898–8917). The MCP server URLs follow the pattern:
```
https://mcp.<your-org-host>/mcp-servers/public/<server-name>
```

Your org host is typically `dmp-us.informaticacloud.com` for US orgs or `dmp-eu.informaticacloud.com` for EU.

---

## Step 3 — Configure your org profiles

1. Clone this repo:
   ```
   git clone https://github.com/errcoughsf/idmc-org-switcher.git
   cd idmc-org-switcher
   ```

2. Copy the example file:
   ```
   copy org-profiles.example.json org-profiles.json
   ```

3. Open `org-profiles.json` and fill in each org:

   ```json
   {
     "profiles": {
       "my-org-name": {
         "description": "My Org - US",
         "mcp_client_id": "PASTE_CLIENT_ID_FROM_STEP_1",
         "mcp_base_url": "https://mcp.dmp-us.informaticacloud.com",
         "claire_agent": {
           "username": "your-idmc-username@example.com",
           "password": "your-idmc-password",
           "identity_url": "https://dmp-us.informaticacloud.com/identity-service",
           "client_id": "cdlg_app",
           "claire_api_url": "https://claire-gpt-api.dmp-us.informaticacloud.com"
         }
       }
     }
   }
   ```

   - `mcp_client_id` — the Client ID from Step 1
   - `mcp_base_url` — your org's MCP host (match the URLs in your `claude_desktop_config.json`)
   - `claire_agent.username` / `password` — your IDMC login credentials
   - `claire_agent.identity_url` — replace `dmp-us` with your region if needed
   - `claire_agent.client_id` — leave as `cdlg_app`

   Add one entry per org you want to switch between.

---

## Step 4 — First switch (one-time browser login per org)

Double-click `switch-org.bat` and select an org, or run directly:

```
node switch-org.js my-org-name
```

Claude Desktop will restart. The first time you switch to an org, a browser window will open asking you to log in to IDMC — complete the login once. The tokens are saved locally and all future switches to that org will be automatic with no browser prompt.

---

## Switching orgs

```
node switch-org.js my-org-name
node switch-org.js another-org
```

Or double-click `switch-org.bat` for an interactive menu.

---

## How it works

1. Detects which org is currently active from `claude_desktop_config.json`
2. Saves that org's OAuth tokens to `org-snapshots/<org-name>/`
3. Updates the config with the new org's client ID and MCP URLs
4. Restores the target org's saved tokens (or clears the cache if first visit)
5. Kills and relaunches Claude Desktop

Saved token snapshots live in `org-snapshots/` (git-ignored — your credentials never leave your machine).
