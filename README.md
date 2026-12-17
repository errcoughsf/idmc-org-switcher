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
   - **Client type:** **Public** (not Confidential — public clients use PKCE without a client secret, which is what mcp-remote requires)
   - **Grant type:** Authorization Code
   - **PKCE:** Enabled (required)
   - **Redirect URIs:** add all 20 of these:
     ```
     http://127.0.0.1:8898/oauth/callback, http://127.0.0.1:8899/oauth/callback, http://127.0.0.1:8900/oauth/callback, http://127.0.0.1:8901/oauth/callback, http://127.0.0.1:8902/oauth/callback, http://127.0.0.1:8903/oauth/callback, http://127.0.0.1:8904/oauth/callback, http://127.0.0.1:8905/oauth/callback, http://127.0.0.1:8906/oauth/callback, http://127.0.0.1:8907/oauth/callback, http://127.0.0.1:8908/oauth/callback, http://127.0.0.1:8909/oauth/callback, http://127.0.0.1:8910/oauth/callback, http://127.0.0.1:8911/oauth/callback, http://127.0.0.1:8912/oauth/callback, http://127.0.0.1:8913/oauth/callback, http://127.0.0.1:8914/oauth/callback, http://127.0.0.1:8915/oauth/callback, http://127.0.0.1:8916/oauth/callback, http://127.0.0.1:8917/oauth/callback
     ```
5. Save and copy the **Client ID** — you'll need it in Step 3

> If you get an `AUTHZ_014 invalid_request` error when logging in later, it means one of the redirect URIs is missing. Go back and verify all 20 are registered.

---

## Step 2 — Set up Claude Desktop with IDMC MCP servers

**Recommended: use Claude Code to set this up for you.** Open Claude Code and paste this prompt, filling in your values:

```
Set up my Claude Desktop MCP config for IDMC. Edit the file at
%LOCALAPPDATA%\Claude\claude_desktop_config.json using the full
mcpServers block from the idmc-org-switcher README at
https://github.com/errcoughsf/idmc-org-switcher — replace
YOUR_CLIENT_ID with <your client ID>, dmp-us.informaticacloud.com
with <your org host>, and fill in the claireIDMCAgent block with
username <your username>, password <your password>.
```

Claude Code will read the README, write the file, and handle the JSON formatting for you.

---

Alternatively, open `%LOCALAPPDATA%\Claude\claude_desktop_config.json` (create it if it doesn't exist) and replace its contents with the following, substituting your Client ID from Step 1 and your org's host URL in every entry.

The host is typically:
- US orgs: `dmp-us.informaticacloud.com`
- EU orgs: `dmp-eu.informaticacloud.com`

```json
{
  "mcpServers": {
    "idmc-cdgc-catalog-asset-history": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgccatalogassethistory",
        "8898","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-address-verification": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/dqverifyaddress",
        "8899","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-cdgc-catalog-discovery": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgccatalogdiscovery",
        "8900","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-cdgc-catalog-enrichment": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgccatalogenrichment",
        "8901","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-cdgc-data-quality-score": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgcdataqualityscore",
        "8902","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-cdgc-metadata-search": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgcsearchmetadata",
        "8903","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-claire-data-exploration-agent": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/dataexplorationagent",
        "8904","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-claire-data-quality-agent": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/dataqualityagent",
        "8905","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-claire-orchestrator": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/datamanagementorchestrator",
        "8906","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-customer-identification": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/searchcustomer",
        "8907","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-order-management": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/ordermanagement",
        "8908","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-cdgc-data-profiling": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/cdgcdataprofiling",
        "8909","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-data-provisioning": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/dataprovisioning",
        "8910","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-data-quality-assets": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/dataqualityassets",
        "8911","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-asset-documentation": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/idmcassetdocumentation",
        "8912","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-asset-promotion": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/diassetpromotion",
        "8913","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-troubleshooting": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/troubleshooting",
        "8914","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-ipu-management": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/ipumanagement",
        "8915","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-mdm-configuration-authoring": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/mdm-configuration-authoring",
        "8916","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    },
    "idmc-mdm-data-stewarding": {
      "command": "cmd",
      "args": ["/c","npx","-y","mcp-remote",
        "https://mcp.dmp-us.informaticacloud.com/mcp-servers/public/mdm-data-stewarding",
        "8917","--static-oauth-client-info","{\"client_id\":\"YOUR_CLIENT_ID\"}"]
    }
  },
  "claireIDMCAgent": {
    "username": "your-idmc-username@example.com",
    "password": "your-idmc-password",
    "identity_url": "https://dmp-us.informaticacloud.com/identity-service",
    "client_id": "cdlg_app",
    "claire_api_url": "https://claire-gpt-api.dmp-us.informaticacloud.com"
  }
}
```

> **Note:** The `claireIDMCAgent` block is updated automatically by the org switcher on each switch — you only need to set it up once with any valid org's credentials. The switcher will overwrite it when you run `switch-org.js`.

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

## Adding a new org

Run the wizard and answer the prompts:

```
node switch-org.js --add
```

Or choose `[a]` from the interactive menu. The wizard will ask for your IDMC host, OAuth Client ID, and login credentials, then add the new profile to `org-profiles.json` automatically.

---

## How it works

1. Detects which org is currently active from `claude_desktop_config.json`
2. Saves that org's OAuth tokens to `org-snapshots/<org-name>/`
3. Updates the config with the new org's client ID and MCP URLs
4. Restores the target org's saved tokens (or clears the cache if first visit)
5. Kills and relaunches Claude Desktop

Saved token snapshots live in `org-snapshots/` (git-ignored — your credentials never leave your machine).
