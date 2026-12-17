#!/usr/bin/env node
'use strict';

// Switches Claude Desktop between IDMC orgs by rewriting claude_desktop_config.json,
// swapping OAuth token snapshots, and restarting the app.
// Usage: node switch-org.js [org-name | --add]
// Supports: Windows and macOS

const fs    = require('fs');
const path  = require('path');
const net   = require('net');
const https = require('https');
const { execSync, spawn } = require('child_process');
const readline = require('readline');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const HOME   = process.env.HOME || process.env.USERPROFILE;

// Claude Desktop config location differs by OS.
const MAIN_CONFIG = IS_MAC
  ? path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  : path.join(process.env.LOCALAPPDATA, 'Claude', 'claude_desktop_config.json');

// mcp-remote stores OAuth tokens here on both platforms.
const TOKEN_CACHE_DIR = path.join(HOME, '.mcp-auth', 'mcp-remote-v1');

// One subdirectory per org profile; each holds a copy of that org's token files.
const SNAPSHOTS_DIR = path.join(__dirname, 'org-snapshots');

// Org profile definitions (credentials, client IDs, URLs). Gitignored.
const PROFILES_PATH = path.join(__dirname, 'org-profiles.json');

// --- registry ---

// Fetches all MCP servers from the IDMC registry for a given host domain.
// The registry is unauthenticated and paginated (cursor-based).
// Server names like "com.informatica.idmc/data-server" are normalized to "idmc-data-server"
// so they work as keys in claude_desktop_config.json without special quoting.
function fetchMcpServers(domain) {
  return new Promise((resolve, reject) => {
    const registryHost = `hdm.${domain}`;
    function fetchPage(cursor, accumulated) {
      const url = `https://${registryHost}/mcp-registry/v0.1/servers?limit=100${cursor ? '&cursor=' + cursor : ''}`;
      https.get(url, res => {
        let body = '';
        res.on('data', d => body += d);
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            const all = accumulated.concat(data.servers || []);
            if (data.nextCursor) fetchPage(data.nextCursor, all);
            else resolve(all.map(s => ({
              name: s.server.name.replace('com.informatica.idmc/', 'idmc-').replace(/\//g, '-'),
              url:  s.server.remotes?.[0]?.url,
            })).filter(s => s.url)); // drop any entries with no remote URL
          } catch (e) { reject(e); }
        });
      }).on('error', reject);
    }
    fetchPage(null, []);
  });
}

// --- helpers ---

// Some Claude Desktop installations on Windows keep a second config copy in
// Claude-Data/<version>/. Both copies need to be updated or one will be stale on relaunch.
// Mac only has one config location so this always returns null there.
function findDataConfig() {
  if (IS_MAC) return null;
  const dataRoot = path.join(process.env.LOCALAPPDATA, 'Claude-Data');
  if (!fs.existsSync(dataRoot)) return null;
  for (const sub of fs.readdirSync(dataRoot)) {
    const p = path.join(dataRoot, sub, 'claude_desktop_config.json');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// Identifies which org is currently active by reading the client_id from the
// first MCP server entry and matching it against known profiles.
// Returns null if the config is missing, malformed, or doesn't match any profile.
function detectCurrentOrg(profiles) {
  if (!fs.existsSync(MAIN_CONFIG)) return null;
  try {
    const cfg = JSON.parse(fs.readFileSync(MAIN_CONFIG, 'utf8'));
    const servers = Object.values(cfg.mcpServers || {});
    if (!servers.length) return null;
    const idx = servers[0].args.indexOf('--static-oauth-client-info');
    if (idx < 0) return null;
    const clientId = JSON.parse(servers[0].args[idx + 1]).client_id;
    return Object.keys(profiles).find(k => profiles[k].mcp_client_id === clientId) ?? null;
  } catch (_) {
    return null;
  }
}

// Windows only: looks up Claude Desktop's AppX Package Family Name so we can
// launch it via the shell: protocol instead of a hardcoded exe path.
// Returns null on Mac or if Claude isn't installed as an AppX package.
function getClaudeAUMID() {
  if (!IS_WIN) return null;
  try {
    const name = execSync(
      'powershell -NoProfile -Command "Get-AppxPackage -Name Claude | Select-Object -First 1 -ExpandProperty PackageFamilyName"',
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    ).trim();
    return name ? name + '!App' : null;
  } catch (_) {
    return null;
  }
}

// Creates a timestamped backup of a config file before overwriting it.
// Stamp format: YYYYMMDDHHmmss (sortable, no special chars, safe in filenames).
function backupConfig(cfgPath) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  fs.copyFileSync(cfgPath, cfgPath + '.bak.' + stamp);
}

// Rewrites a claude_desktop_config.json in-place with the target org's settings.
// Three things change per org:
//   1. client_id  — each org has its own IDMC OAuth client
//   2. MCP server base URL — in case orgs are on different data centers
//   3. --callback-path — usually omitted (default /oauth/callback) but overridable
//      per profile if someone registered a non-standard path in their OAuth client
// Also writes the claireIDMCAgent block (login credentials for the CLAIRE agent tool).
function applyProfile(cfgPath, profile) {
  const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

  for (const server of Object.values(config.mcpServers || {})) {
    const args = server.args;

    // Update the OAuth client_id embedded in the mcp-remote command args.
    const idx = args.indexOf('--static-oauth-client-info');
    if (idx >= 0 && idx + 1 < args.length) {
      args[idx + 1] = JSON.stringify({ client_id: profile.mcp_client_id });
    }

    // Swap the MCP server host if the target org uses a different data center.
    if (profile.mcp_base_url) {
      const targetHost = new URL(profile.mcp_base_url).host;
      for (let i = 0; i < args.length; i++) {
        if (typeof args[i] === 'string' && args[i].startsWith('https://mcp.')) {
          try {
            const u = new URL(args[i]);
            u.host = targetHost;
            args[i] = u.toString();
          } catch (_) {}
        }
      }
    }

    // Add, update, or remove the --callback-path override.
    // Most orgs use the default /oauth/callback so this arg is absent entirely.
    const cpIdx = args.indexOf('--callback-path');
    if (profile.mcp_callback_path) {
      if (cpIdx >= 0) {
        args[cpIdx + 1] = profile.mcp_callback_path;
      } else {
        args.push('--callback-path', profile.mcp_callback_path);
      }
    } else if (cpIdx >= 0) {
      args.splice(cpIdx, 2);
    }
  }

  // Write login credentials for the CLAIRE agent tool (separate from OAuth).
  if (profile.claire_agent) {
    config.claireIDMCAgent = { ...profile.claire_agent };
  }

  backupConfig(cfgPath);
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2) + '\n');
  console.log('  Updated:', cfgPath);
}

// --- token snapshots ---

// Copies the current mcp-remote token cache to org-snapshots/<orgName>/.
// Only saves .json files — the .txt verifier files are ephemeral and not needed.
// Called before switching away from an org so we can restore it later.
function saveTokenSnapshot(orgName) {
  if (!fs.existsSync(TOKEN_CACHE_DIR)) return;
  const snapDir = path.join(SNAPSHOTS_DIR, orgName);
  fs.mkdirSync(snapDir, { recursive: true });
  const files = fs.readdirSync(TOKEN_CACHE_DIR).filter(f => f.endsWith('.json'));
  for (const f of files) {
    fs.copyFileSync(path.join(TOKEN_CACHE_DIR, f), path.join(snapDir, f));
  }
  console.log(`  Saved ${files.length} token files for ${orgName}`);
}

// Replaces the entire token cache with a previously saved snapshot.
// mcp-remote will silently refresh any expired access_tokens using the
// refresh_token — so even a stale snapshot works without opening a browser.
// Returns false if no snapshot exists (first time switching to this org).
function restoreTokenSnapshot(orgName) {
  const snapDir = path.join(SNAPSHOTS_DIR, orgName);
  if (!fs.existsSync(snapDir) || !fs.readdirSync(snapDir).length) return false;

  // Clear existing cache first — both orgs share the same URL-based hash keys,
  // so leftover files from the previous org would collide with the restored ones.
  if (fs.existsSync(TOKEN_CACHE_DIR)) {
    for (const f of fs.readdirSync(TOKEN_CACHE_DIR)) {
      fs.unlinkSync(path.join(TOKEN_CACHE_DIR, f));
    }
  } else {
    fs.mkdirSync(TOKEN_CACHE_DIR, { recursive: true });
  }

  const files = fs.readdirSync(snapDir);
  for (const f of files) {
    fs.copyFileSync(path.join(snapDir, f), path.join(TOKEN_CACHE_DIR, f));
  }
  console.log(`  Restored ${files.length} token files for ${orgName}`);
  return true;
}

// Wipes the entire token cache. Used when switching to an org that has no snapshot
// yet — a clean cache forces mcp-remote to open a browser for a fresh login.
function clearTokenCache() {
  if (!fs.existsSync(TOKEN_CACHE_DIR)) return;
  const files = fs.readdirSync(TOKEN_CACHE_DIR);
  for (const f of files) fs.unlinkSync(path.join(TOKEN_CACHE_DIR, f));
  console.log(`  Cleared ${files.length} cached OAuth tokens`);
}

// --- process management ---

// Synchronous sleep using SharedArrayBuffer — works on all platforms without
// spawning a child process just to wait.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Kills Claude Desktop and its mcp-remote children.
//
// Windows: scopes the kill to processes whose exe path starts with the AppX install
// location, which avoids accidentally killing Claude Code CLI (also named claude.exe).
// mcp-remote children are killed by parent PID, not by name, for the same reason.
//
// Mac: kills processes named exactly "Claude" (capital C), which matches the Desktop
// app but not the CLI (lowercase "claude"). Then kills their direct children.
function killClaude() {
  if (IS_MAC) {
    try {
      const pidStr = execSync('pgrep -x "Claude" 2>/dev/null || true', { encoding: 'utf8' }).trim();
      const pids = pidStr.split('\n').filter(Boolean);
      if (pids.length) {
        // Kill Claude Desktop first, then its orphaned mcp-remote children.
        execSync(`kill ${pids.join(' ')} 2>/dev/null || true`);
        sleepSync(600);
        // pkill -P kills direct children of the given PID.
        for (const pid of pids) {
          try { execSync(`pkill -P ${pid} 2>/dev/null`); } catch (_) {}
        }
        sleepSync(300);
      }
      console.log('  Stopped Claude Desktop');
      return true;
    } catch (_) {
      return false;
    }
  }

  // Windows: scope kill to AppX install path so Claude Code CLI is not affected.
  try {
    execSync(
      'powershell -NoProfile -NonInteractive -Command "' +
        '$loc = (Get-AppxPackage -Name Claude -ErrorAction SilentlyContinue | Select-Object -First 1).InstallLocation;' +
        'if ($loc) {' +
          '$desktopPids = (Get-Process claude -ErrorAction SilentlyContinue | ' +
            'Where-Object { $_.Path -like ($loc + \'\\*\') }).Id;' +
          '$desktopPids | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue };' +
          'Start-Sleep -Milliseconds 600;' +
          'if ($desktopPids) {' +
            'Get-CimInstance Win32_Process | ' +
            'Where-Object { $_.CommandLine -like \'*mcp-remote*\' -and $desktopPids -contains $_.ParentProcessId } | ' +
            'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }' +
          '};' +
          'Start-Sleep -Milliseconds 300' +
        '}"',
      { stdio: 'pipe' }
    );
    console.log('  Stopped Claude Desktop');
    return true;
  } catch (_) {
    return false;
  }
}

// Launches Claude Desktop after an org switch.
// Mac: uses `open -a Claude` — simple and version-independent.
// Windows: uses PowerShell Start-Process with the shell: URI from the AppX AUMID.
//   We use PowerShell instead of explorer.exe because explorer.exe opens a
//   File Explorer window as a side effect when given a shell: URI from a script.
// The 1500ms delay gives the OS time to fully release file handles after kill.
function launchClaude(aumid) {
  if (IS_MAC) {
    setTimeout(() => {
      try {
        spawn('open', ['-a', 'Claude'], { detached: true, stdio: 'ignore' }).unref();
        console.log('  Launched Claude Desktop');
      } catch (_) {
        console.log('  Auto-launch failed — please launch Claude Desktop manually.');
      }
    }, 1500);
    return;
  }

  if (!aumid) {
    console.log('  Could not detect Claude package — please launch Claude Desktop manually.');
    return;
  }
  setTimeout(() => {
    try {
      spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process "shell:AppsFolder\\${aumid}"`], { detached: true, stdio: 'ignore' }).unref();
      console.log('  Launched Claude Desktop');
    } catch (_) {
      console.log('  Auto-launch failed — please launch Claude Desktop manually.');
    }
  }, 1500);
}

// --- core switch ---

// Performs a full org switch:
//   1. Save current org's tokens (so we can restore them next time)
//   2. Rewrite claude_desktop_config.json with the target org's settings
//   3. Restore target org's tokens (or clear cache if no snapshot yet)
//   4. Restart Claude Desktop
function switchOrg(orgName, profiles) {
  const profile = profiles[orgName];
  if (!profile) {
    console.error(`\nOrg "${orgName}" not found. Available: ${Object.keys(profiles).join(', ')}`);
    process.exit(1);
  }

  console.log(`\nSwitching to: ${orgName}  (${profile.description})\n`);

  // Save the current org's tokens before overwriting the config — after the
  // config changes, detectCurrentOrg would return the new org, so we capture
  // the old one first.
  const currentOrg = detectCurrentOrg(profiles);
  if (currentOrg && currentOrg !== orgName) {
    saveTokenSnapshot(currentOrg);
  }

  // Update both config files if Claude-Data/ copy exists (Windows only).
  const configs = [MAIN_CONFIG, findDataConfig()].filter(Boolean);
  for (const cfgPath of configs) applyProfile(cfgPath, profile);

  const hasSnapshot = restoreTokenSnapshot(orgName);
  if (!hasSnapshot) {
    clearTokenCache();
    console.log('  No saved tokens for this org — you will need to log in once.');
  }

  // Fetch the AUMID before killing Claude so the AppX package query works
  // even if Claude's process tree is in mid-shutdown.
  const aumid = getClaudeAUMID();
  killClaude();
  launchClaude(aumid);

  const msg = hasSnapshot
    ? 'Claude Desktop is restarting with saved tokens — no login required.'
    : 'Claude Desktop is restarting — log in to the MCPs once and future switches will be automatic.';
  console.log(`\nDone. ${msg}\n`);
}

// --- port scanner ---

// Tests whether a TCP port is available by trying to bind to it.
// Resolves to false on EADDRINUSE or any other error.
function isPortAvailable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => { server.close(); resolve(true); });
    server.listen(port, '127.0.0.1');
  });
}

// Finds `count` consecutive-ish open ports starting from startPort.
// Each port becomes an mcp-remote OAuth callback listener, so we need one per
// MCP server. We scan at setup time rather than hardcoding ports because a
// developer's machine may already have something on 8898–8917.
async function findOpenPorts(count, startPort = 8898) {
  const ports = [];
  let port = startPort;
  while (ports.length < count) {
    if (port > 65535) throw new Error('Could not find enough open ports');
    if (await isPortAvailable(port)) ports.push(port);
    port++;
  }
  return ports;
}

// --- setup wizard ---

// Wraps readline.question in a promise so we can use async/await throughout the wizard.
function askQuestion(rl, prompt) {
  return new Promise(resolve => rl.question(prompt, answer => resolve(answer.trim())));
}

// IDMC OAuth clients have a hard limit of 20 redirect URIs.
// Each MCP server needs its own URI (one port per server), so we can configure at most 20.
const MAX_SERVERS = 20;

// Shows all available servers and asks the user to pick exactly MAX_SERVERS of them.
// If the registry returns fewer than MAX_SERVERS, all are used automatically.
// Supports comma-separated numbers and ranges (e.g. "1-10, 12, 15-20").
async function selectServers(rl, servers) {
  console.log('\n  Available MCP servers:\n');
  servers.forEach((s, i) => {
    console.log(`    ${String(i + 1).padStart(2)}.  ${s.name}`);
  });
  console.log('');

  if (servers.length <= MAX_SERVERS) {
    console.log(`  All ${servers.length} servers will be configured (within the 20-server OAuth limit).\n`);
    return servers;
  }

  console.log(`  Your IDMC OAuth client supports a maximum of ${MAX_SERVERS} redirect URIs.`);
  console.log(`  Select exactly ${MAX_SERVERS} servers by entering their numbers (comma or space separated).\n`);

  while (true) {
    const input = await askQuestion(rl, `  Enter ${MAX_SERVERS} server numbers (e.g. 1, 3, 5-10, 12): `);
    if (!input) { console.error('\n  Cancelled.\n'); process.exit(1); }

    // Parse the input into a de-duplicated set of 1-based indices.
    const indices = new Set();
    for (const part of input.split(/[\s,]+/)) {
      const range = part.match(/^(\d+)-(\d+)$/);
      if (range) {
        for (let n = parseInt(range[1]); n <= parseInt(range[2]); n++) indices.add(n);
      } else if (/^\d+$/.test(part)) {
        indices.add(parseInt(part));
      }
    }

    const invalid = [...indices].filter(n => n < 1 || n > servers.length);
    if (invalid.length) {
      console.log(`  Invalid numbers: ${invalid.join(', ')} — must be between 1 and ${servers.length}. Try again.\n`);
      continue;
    }
    if (indices.size !== MAX_SERVERS) {
      console.log(`  Selected ${indices.size} server(s) — you must select exactly ${MAX_SERVERS}. Try again.\n`);
      continue;
    }

    const selected = [...indices].sort((a, b) => a - b).map(n => servers[n - 1]);
    console.log('\n  Selected servers:');
    selected.forEach(s => console.log(`    - ${s.name}`));
    console.log('');
    return selected;
  }
}

// First-time setup: builds claude_desktop_config.json from scratch.
// Called automatically by addNewOrg() when no config exists yet.
// Steps: fetch registry → user picks 20 servers → scan ports →
//        print redirect URIs to register → ask for client ID → write config.
async function setupConfig(rl) {
  console.log('\n  Setting up Claude Desktop MCP config...\n');

  const domain = await askQuestion(rl, '  IDMC host (e.g. dmp-us.informaticacloud.com):  ');
  if (!domain) { console.error('\n  Cancelled.\n'); process.exit(1); }

  process.stdout.write('\n  Fetching MCP servers from registry...');
  let allServers;
  try {
    allServers = await fetchMcpServers(domain);
    console.log(` found ${allServers.length} servers\n`);
  } catch (e) {
    console.log(' failed — registry unreachable. Check your IDMC host.\n');
    process.exit(1);
  }

  const servers = await selectServers(rl, allServers);

  process.stdout.write('  Scanning for available ports...');
  const ports = await findOpenPorts(servers.length);
  console.log(` found ${ports.length} open ports\n`);

  // The user must register these URIs in their IDMC OAuth client before the wizard
  // can continue — mcp-remote will redirect to these ports after login.
  console.log('  Register these redirect URIs in your IDMC OAuth client (Public type, Auth Code + PKCE):\n');
  console.log('  ' + ports.map(p => `http://127.0.0.1:${p}/oauth/callback`).join(', '));
  console.log('');

  const clientId = await askQuestion(rl, '  OAuth Client ID (create the client in IDMC first, then paste here): ');
  if (!clientId) { console.error('\n  Cancelled.\n'); process.exit(1); }

  // Build one mcp-remote entry per selected server, each on its own port.
  // On Windows, npx must be wrapped in `cmd /c` to resolve correctly from Claude Desktop.
  // On Mac, npx can be called directly.
  const mcpServers = {};
  servers.forEach(({ name, url }, i) => {
    mcpServers[name] = IS_WIN
      ? {
          command: 'cmd',
          args: ['/c', 'npx', '-y', 'mcp-remote', url, String(ports[i]),
            '--static-oauth-client-info', JSON.stringify({ client_id: clientId })],
        }
      : {
          command: 'npx',
          args: ['-y', 'mcp-remote', url, String(ports[i]),
            '--static-oauth-client-info', JSON.stringify({ client_id: clientId })],
        };
  });

  if (fs.existsSync(MAIN_CONFIG)) backupConfig(MAIN_CONFIG);
  fs.mkdirSync(path.dirname(MAIN_CONFIG), { recursive: true });
  fs.writeFileSync(MAIN_CONFIG, JSON.stringify({ mcpServers }, null, 2) + '\n');
  console.log('\n  Wrote:', MAIN_CONFIG);
}

// --- add org wizard ---

// Interactive wizard to add a new org profile to org-profiles.json.
// If claude_desktop_config.json doesn't exist yet, runs setupConfig() first
// so the user ends up with both a working MCP config and a new profile.
async function addNewOrg() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  if (!fs.existsSync(MAIN_CONFIG)) {
    await setupConfig(rl);
  }

  const existing = JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8'));

  console.log('\n  Add an org profile\n');

  const key         = await askQuestion(rl, '  Profile name (e.g. my-org):                    ');
  const description = await askQuestion(rl, '  Description (e.g. My Org - US):                ');
  const domain      = await askQuestion(rl, '  IDMC host (e.g. dmp-us.informaticacloud.com):  ');
  const clientId    = await askQuestion(rl, '  OAuth Client ID:                                ');
  const username    = await askQuestion(rl, '  IDMC username:                                  ');
  const password    = await askQuestion(rl, '  IDMC password:                                  ');

  rl.close();

  if (!key || !domain || !clientId || !username) {
    console.error('\n  Cancelled — profile name, host, client ID, and username are required.\n');
    process.exit(1);
  }

  existing.profiles[key] = {
    description: description || key,
    mcp_client_id: clientId,
    mcp_base_url: `https://mcp.${domain}`,
    claire_agent: {
      username,
      password,
      identity_url: `https://${domain}/identity-service`,
      client_id: 'cdlg_app',  // fixed client ID for the CLAIRE agent tool, not the MCP OAuth client
      claire_api_url: `https://claire-gpt-api.${domain}`,
    },
  };

  fs.writeFileSync(PROFILES_PATH, JSON.stringify(existing, null, 2) + '\n');
  console.log(`\n  Org "${key}" added.`);
  console.log(`  Run: node switch-org.js ${key}\n`);
}

// --- exports (for tests) ---

// When required as a module (e.g. by test.js), export the testable functions
// and skip the interactive entry point below.
if (require.main !== module) {
  module.exports = {
    fetchMcpServers,
    findOpenPorts,
    applyProfile,
    detectCurrentOrg,
    saveTokenSnapshot,
    restoreTokenSnapshot,
    clearTokenCache,
    MAX_SERVERS,
  };
  return;
}

// --- entry point ---

const profiles = JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8')).profiles;
const argOrg = process.argv[2];

if (argOrg === '--add') {
  addNewOrg();
} else if (argOrg) {
  switchOrg(argOrg, profiles);
} else {
  // No argument — show interactive org picker.
  const names = Object.keys(profiles);
  console.log('\nAvailable IDMC orgs:\n');
  names.forEach((n, i) => console.log(`  [${i + 1}] ${n.padEnd(20)} ${profiles[n].description}`));
  console.log('\n  [a] Add a new org\n');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('Select org (number, name, or a): ', answer => {
    rl.close();
    if (answer.trim().toLowerCase() === 'a') {
      addNewOrg();
      return;
    }
    const num = parseInt(answer, 10);
    const chosen = (!isNaN(num) && num >= 1 && num <= names.length)
      ? names[num - 1]
      : answer.trim();
    switchOrg(chosen, profiles);
  });
}
