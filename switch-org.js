#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');
const readline = require('readline');

const LOCAL_APPDATA   = process.env.LOCALAPPDATA;
const USER_PROFILE    = process.env.USERPROFILE;
const MAIN_CONFIG     = path.join(LOCAL_APPDATA, 'Claude', 'claude_desktop_config.json');
const TOKEN_CACHE_DIR = path.join(USER_PROFILE, '.mcp-auth', 'mcp-remote-v1');
const SNAPSHOTS_DIR   = path.join(__dirname, 'org-snapshots');
const PROFILES_PATH   = path.join(__dirname, 'org-profiles.json');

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
  // Save tokens and discovery state; skip in-progress PKCE code verifier files
  const files = fs.readdirSync(TOKEN_CACHE_DIR).filter(f => f.endsWith('.json'));
  for (const f of files) {
    fs.copyFileSync(path.join(TOKEN_CACHE_DIR, f), path.join(snapDir, f));
  }
  console.log(`  Saved ${files.length} token files for ${orgName}`);
}

function restoreTokenSnapshot(orgName) {
  const snapDir = path.join(SNAPSHOTS_DIR, orgName);
  if (!fs.existsSync(snapDir) || !fs.readdirSync(snapDir).length) return false;

  // Clear current cache (all files including stale code verifiers)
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

  // Save tokens for the org we're leaving so we can restore them next time
  const currentOrg = detectCurrentOrg(profiles);
  if (currentOrg && currentOrg !== orgName) {
    saveTokenSnapshot(currentOrg);
  }

  const configs = [MAIN_CONFIG, findDataConfig()].filter(Boolean);
  for (const cfgPath of configs) applyProfile(cfgPath, profile);

  // Restore saved tokens for the target org, or clear cache if first visit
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

// --- entry point ---

const profiles = JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8')).profiles;
const argOrg = process.argv[2];

if (argOrg) {
  switchOrg(argOrg, profiles);
} else {
  const names = Object.keys(profiles);
  console.log('\nAvailable IDMC orgs:\n');
  names.forEach((n, i) => console.log(`  [${i + 1}] ${n.padEnd(20)} ${profiles[n].description}`));

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('\nSelect org (number or name): ', answer => {
    rl.close();
    const num = parseInt(answer, 10);
    const chosen = (!isNaN(num) && num >= 1 && num <= names.length)
      ? names[num - 1]
      : answer.trim();
    switchOrg(chosen, profiles);
  });
}
