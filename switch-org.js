#!/usr/bin/env node
'use strict';

const fs   = require('fs');
const path = require('path');
const net  = require('net');
const { execSync, spawn } = require('child_process');
const readline = require('readline');

const LOCAL_APPDATA   = process.env.LOCALAPPDATA;
const USER_PROFILE    = process.env.USERPROFILE;
const MAIN_CONFIG     = path.join(LOCAL_APPDATA, 'Claude', 'claude_desktop_config.json');
const TOKEN_CACHE_DIR = path.join(USER_PROFILE, '.mcp-auth', 'mcp-remote-v1');
const SNAPSHOTS_DIR   = path.join(__dirname, 'org-snapshots');
const PROFILES_PATH   = path.join(__dirname, 'org-profiles.json');

// All 20 IDMC MCP servers in port order
const MCP_SERVERS = [
  { name: 'idmc-cdgc-catalog-asset-history',   path: 'cdgccatalogassethistory' },
  { name: 'idmc-address-verification',          path: 'dqverifyaddress' },
  { name: 'idmc-cdgc-catalog-discovery',        path: 'cdgccatalogdiscovery' },
  { name: 'idmc-cdgc-catalog-enrichment',       path: 'cdgccatalogenrichment' },
  { name: 'idmc-cdgc-data-quality-score',       path: 'cdgcdataqualityscore' },
  { name: 'idmc-cdgc-metadata-search',          path: 'cdgcsearchmetadata' },
  { name: 'idmc-claire-data-exploration-agent', path: 'dataexplorationagent' },
  { name: 'idmc-claire-data-quality-agent',     path: 'dataqualityagent' },
  { name: 'idmc-claire-orchestrator',           path: 'datamanagementorchestrator' },
  { name: 'idmc-customer-identification',       path: 'searchcustomer' },
  { name: 'idmc-order-management',              path: 'ordermanagement' },
  { name: 'idmc-cdgc-data-profiling',           path: 'cdgcdataprofiling' },
  { name: 'idmc-data-provisioning',             path: 'dataprovisioning' },
  { name: 'idmc-data-quality-assets',           path: 'dataqualityassets' },
  { name: 'idmc-asset-documentation',           path: 'idmcassetdocumentation' },
  { name: 'idmc-asset-promotion',               path: 'diassetpromotion' },
  { name: 'idmc-troubleshooting',               path: 'troubleshooting' },
  { name: 'idmc-ipu-management',                path: 'ipumanagement' },
  { name: 'idmc-mdm-configuration-authoring',   path: 'mdm-configuration-authoring' },
  { name: 'idmc-mdm-data-stewarding',           path: 'mdm-data-stewarding' },
];

// --- helpers ---

function findDataConfig() {
  const dataRoot = path.join(LOCAL_APPDATA, 'Claude-Data');
  if (!fs.existsSync(dataRoot)) return null;
  for (const sub of fs.readdirSync(dataRoot)) {
    const p = path.join(dataRoot, sub, 'claude_desktop_config.json');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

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

function getClaudeAUMID() {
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

function backupConfig(cfgPath) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  fs.copyFileSync(cfgPath, cfgPath + '.bak.' + stamp);
}

function applyProfile(cfgPath, profile) {
  const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

  for (const server of Object.values(config.mcpServers || {})) {
    const args = server.args;

    const idx = args.indexOf('--static-oauth-client-info');
    if (idx >= 0 && idx + 1 < args.length) {
      args[idx + 1] = JSON.stringify({ client_id: profile.mcp_client_id });
    }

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

  if (profile.claire_agent) {
    config.claireIDMCAgent = { ...profile.claire_agent };
  }

  backupConfig(cfgPath);
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2) + '\n');
  console.log('  Updated:', cfgPath);
}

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

function restoreTokenSnapshot(orgName) {
  const snapDir = path.join(SNAPSHOTS_DIR, orgName);
  if (!fs.existsSync(snapDir) || !fs.readdirSync(snapDir).length) return false;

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

function clearTokenCache() {
  if (!fs.existsSync(TOKEN_CACHE_DIR)) return;
  const files = fs.readdirSync(TOKEN_CACHE_DIR);
  for (const f of files) fs.unlinkSync(path.join(TOKEN_CACHE_DIR, f));
  console.log(`  Cleared ${files.length} cached OAuth tokens`);
}

function killClaude() {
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

function launchClaude(aumid) {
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

function switchOrg(orgName, profiles) {
  const profile = profiles[orgName];
  if (!profile) {
    console.error(`\nOrg "${orgName}" not found. Available: ${Object.keys(profiles).join(', ')}`);
    process.exit(1);
  }

  console.log(`\nSwitching to: ${orgName}  (${profile.description})\n`);

  const currentOrg = detectCurrentOrg(profiles);
  if (currentOrg && currentOrg !== orgName) {
    saveTokenSnapshot(currentOrg);
  }

  const configs = [MAIN_CONFIG, findDataConfig()].filter(Boolean);
  for (const cfgPath of configs) applyProfile(cfgPath, profile);

  const hasSnapshot = restoreTokenSnapshot(orgName);
  if (!hasSnapshot) {
    clearTokenCache();
    console.log('  No saved tokens for this org — you will need to log in once.');
  }

  const aumid = getClaudeAUMID();
  killClaude();
  launchClaude(aumid);

  const msg = hasSnapshot
    ? 'Claude Desktop is restarting with saved tokens — no login required.'
    : 'Claude Desktop is restarting — log in to the MCPs once and future switches will be automatic.';
  console.log(`\nDone. ${msg}\n`);
}

// --- port scanner ---

function isPortAvailable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => { server.close(); resolve(true); });
    server.listen(port, '127.0.0.1');
  });
}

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

function askQuestion(rl, prompt) {
  return new Promise(resolve => rl.question(prompt, answer => resolve(answer.trim())));
}

async function setupConfig(rl) {
  console.log('\n  Setting up Claude Desktop MCP config...\n');

  const domain = await askQuestion(rl, '  IDMC host (e.g. dmp-us.informaticacloud.com):  ');
  if (!domain) { console.error('\n  Cancelled.\n'); process.exit(1); }

  process.stdout.write('\n  Scanning for available ports...');
  const ports = await findOpenPorts(MCP_SERVERS.length);
  console.log(` found ${ports.length} open ports\n`);

  console.log('  Register these redirect URIs in your IDMC OAuth client (Public type, Auth Code + PKCE):\n');
  console.log('  ' + ports.map(p => `http://127.0.0.1:${p}/oauth/callback`).join(', '));
  console.log('');

  const clientId = await askQuestion(rl, '  OAuth Client ID (create the client in IDMC first, then paste here): ');
  if (!clientId) { console.error('\n  Cancelled.\n'); process.exit(1); }

  const mcpServers = {};
  MCP_SERVERS.forEach(({ name, path: mcpPath }, i) => {
    mcpServers[name] = {
      command: 'cmd',
      args: [
        '/c', 'npx', '-y', 'mcp-remote',
        `https://mcp.${domain}/mcp-servers/public/${mcpPath}`,
        String(ports[i]),
        '--static-oauth-client-info',
        JSON.stringify({ client_id: clientId }),
      ],
    };
  });

  if (fs.existsSync(MAIN_CONFIG)) backupConfig(MAIN_CONFIG);
  fs.mkdirSync(path.dirname(MAIN_CONFIG), { recursive: true });
  fs.writeFileSync(MAIN_CONFIG, JSON.stringify({ mcpServers }, null, 2) + '\n');
  console.log('\n  Wrote:', MAIN_CONFIG);
}

// --- add org wizard ---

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
      client_id: 'cdlg_app',
      claire_api_url: `https://claire-gpt-api.${domain}`,
    },
  };

  fs.writeFileSync(PROFILES_PATH, JSON.stringify(existing, null, 2) + '\n');
  console.log(`\n  Org "${key}" added.`);
  console.log(`  Run: node switch-org.js ${key}\n`);
}

// --- entry point ---

const profiles = JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8')).profiles;
const argOrg = process.argv[2];

if (argOrg === '--add') {
  addNewOrg();
} else if (argOrg) {
  switchOrg(argOrg, profiles);
} else {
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
