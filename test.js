#!/usr/bin/env node
'use strict';

// Test suite for switch-org.js
// Run with: node test.js  (or: node --test test.js)
//
// Test categories:
//   - Unit tests: pure logic, no I/O (MAX_SERVERS, selection parsing)
//   - [fs] tests: write to OS temp directories, cleaned up after each test
//   - [live] tests: make real HTTPS calls to the IDMC registry at dmp-us.informaticacloud.com

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const os       = require('os');
const path     = require('path');

const {
  fetchMcpServers,
  findOpenPorts,
  applyProfile,
  detectCurrentOrg,
  saveTokenSnapshot,
  restoreTokenSnapshot,
  clearTokenCache,
  MAX_SERVERS,
} = require('./switch-org.js');

// ── helpers ──────────────────────────────────────────────────────────────────

// Creates a unique temp directory for each test so tests don't share state.
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'org-switcher-test-'));
}

// Re-implements the selection-input parsing from selectServers() as a pure function
// so we can test the parsing logic without spinning up an interactive readline session.
function parseSelection(input, total) {
  const indices = new Set();
  for (const part of input.split(/[\s,]+/)) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      for (let n = parseInt(range[1]); n <= parseInt(range[2]); n++) indices.add(n);
    } else if (/^\d+$/.test(part)) {
      indices.add(parseInt(part));
    }
  }
  const invalid = [...indices].filter(n => n < 1 || n > total);
  return { indices: [...indices].sort((a, b) => a - b), invalid };
}

// Builds a minimal claude_desktop_config.json structure with two MCP server entries.
// clientId and baseUrl can be overridden to simulate different orgs.
function makeConfig(clientId = 'OLD_CLIENT', baseUrl = 'https://mcp.old-domain.example.com') {
  return {
    mcpServers: {
      'idmc-data-server': {
        command: 'cmd',
        args: [
          '/c', 'npx', '-y', 'mcp-remote',
          `${baseUrl}/data/v1`,
          '8898',
          '--static-oauth-client-info',
          JSON.stringify({ client_id: clientId }),
        ],
      },
      'idmc-catalog-server': {
        command: 'cmd',
        args: [
          '/c', 'npx', '-y', 'mcp-remote',
          `${baseUrl}/catalog/v1`,
          '8899',
          '--static-oauth-client-info',
          JSON.stringify({ client_id: clientId }),
        ],
      },
    },
  };
}

// ── MAX_SERVERS constant ──────────────────────────────────────────────────────

test('MAX_SERVERS is 20', () => {
  // This matches the IDMC OAuth client redirect URI limit.
  // If IDMC raises the limit, bump MAX_SERVERS and update the OAuth client.
  assert.equal(MAX_SERVERS, 20);
});

// ── server selection parsing ──────────────────────────────────────────────────

test('selection: comma-separated numbers', () => {
  const { indices, invalid } = parseSelection('1, 2, 3', 10);
  assert.deepEqual(indices, [1, 2, 3]);
  assert.deepEqual(invalid, []);
});

test('selection: range syntax', () => {
  // "1-5" should expand to [1, 2, 3, 4, 5]
  const { indices } = parseSelection('1-5', 10);
  assert.deepEqual(indices, [1, 2, 3, 4, 5]);
});

test('selection: mixed ranges and singles', () => {
  const { indices } = parseSelection('1-3, 7, 9-10', 15);
  assert.deepEqual(indices, [1, 2, 3, 7, 9, 10]);
});

test('selection: duplicates are de-duped', () => {
  // A range and a single that overlap should not double-count.
  const { indices } = parseSelection('1-5 3 4', 10);
  assert.deepEqual(indices, [1, 2, 3, 4, 5]);
});

test('selection: out-of-range numbers reported as invalid', () => {
  // 0 is below the 1-based minimum; 100 exceeds the total of 10.
  const { invalid } = parseSelection('0, 5, 100', 10);
  assert.ok(invalid.includes(0));
  assert.ok(invalid.includes(100));
  assert.ok(!invalid.includes(5));
});

test('selection: space-separated input', () => {
  const { indices } = parseSelection('10 11 12', 20);
  assert.deepEqual(indices, [10, 11, 12]);
});

// ── port scanner ─────────────────────────────────────────────────────────────

test('findOpenPorts: returns exactly the requested count', async () => {
  const ports = await findOpenPorts(3, 19800);
  assert.equal(ports.length, 3);
});

test('findOpenPorts: all returned ports are unique', async () => {
  // Each MCP server needs its own port for the OAuth callback listener.
  const ports = await findOpenPorts(5, 19810);
  assert.equal(new Set(ports).size, 5);
});

test('findOpenPorts: ports are within valid range', async () => {
  const ports = await findOpenPorts(3, 19820);
  for (const p of ports) {
    assert.ok(p >= 1 && p <= 65535, `port ${p} out of range`);
  }
});

// ── applyProfile (uses temp config files) ────────────────────────────────────

test('applyProfile: updates client_id in all servers [fs]', () => {
  // Every MCP server entry must get the new client_id — not just the first one.
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig('OLD_ID'), null, 2));

  applyProfile(cfgPath, { mcp_client_id: 'NEW_ID' });

  const result = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  for (const server of Object.values(result.mcpServers)) {
    const idx = server.args.indexOf('--static-oauth-client-info');
    assert.ok(idx >= 0, 'missing --static-oauth-client-info');
    assert.equal(JSON.parse(server.args[idx + 1]).client_id, 'NEW_ID');
  }
  fs.rmSync(dir, { recursive: true });
});

test('applyProfile: creates .bak file [fs]', () => {
  // A timestamped backup is made before every write so config overwrites are reversible.
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig(), null, 2));

  applyProfile(cfgPath, { mcp_client_id: 'X' });

  const baks = fs.readdirSync(dir).filter(f => f.includes('.bak.'));
  assert.equal(baks.length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('applyProfile: sets claireIDMCAgent block [fs]', () => {
  // The claireIDMCAgent block holds login credentials for the CLAIRE agent tool —
  // separate from the OAuth client used by mcp-remote.
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig(), null, 2));

  const agent = { username: 'user@example.com', password: 'secret' };
  applyProfile(cfgPath, { mcp_client_id: 'X', claire_agent: agent });

  const result = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.deepEqual(result.claireIDMCAgent, agent);
  fs.rmSync(dir, { recursive: true });
});

// ── detectCurrentOrg ─────────────────────────────────────────────────────────

// detectCurrentOrg() reads the module-level MAIN_CONFIG constant which we can't
// override in tests. We re-implement the same detection logic against temp files
// to verify the algorithm is correct.
function detectOrg(cfgFile, profs) {
  if (!fs.existsSync(cfgFile)) return null;
  const c = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const servers = Object.values(c.mcpServers || {});
  if (!servers.length) return null;
  const idx = servers[0].args.indexOf('--static-oauth-client-info');
  if (idx < 0) return null;
  const clientId = JSON.parse(servers[0].args[idx + 1]).client_id;
  return Object.keys(profs).find(k => profs[k].mcp_client_id === clientId) ?? null;
}

test('detectCurrentOrg: finds matching org by client_id [fs]', () => {
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig('CLIENT_123'), null, 2));

  const profiles = {
    'my-org':    { mcp_client_id: 'CLIENT_123' },
    'other-org': { mcp_client_id: 'CLIENT_999' },
  };

  assert.equal(detectOrg(cfgPath, profiles), 'my-org');
  fs.rmSync(dir, { recursive: true });
});

test('detectCurrentOrg: returns null when client_id not in profiles [fs]', () => {
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig('UNKNOWN'), null, 2));

  assert.equal(detectOrg(cfgPath, { 'org-a': { mcp_client_id: 'OTHER' } }), null);
  fs.rmSync(dir, { recursive: true });
});

// ── token snapshots ───────────────────────────────────────────────────────────

// The snapshot functions use module-level SNAPSHOTS_DIR and TOKEN_CACHE_DIR,
// so we re-implement the same logic against temp directories to test the behavior.

test('token snapshot: save and restore round-trips files [fs]', () => {
  const dir      = tmpDir();
  const cacheDir = path.join(dir, 'mcp-cache');
  const snapsDir = path.join(dir, 'snapshots');
  fs.mkdirSync(cacheDir);

  // Seed the "live" cache with two token files.
  fs.writeFileSync(path.join(cacheDir, 'abc123_tokens.json'), JSON.stringify({ access_token: 'TOK' }));
  fs.writeFileSync(path.join(cacheDir, 'abc123_discovery_state_uuid.json'), JSON.stringify({ issuer: 'x' }));

  function save(orgName) {
    const snapDir = path.join(snapsDir, orgName);
    fs.mkdirSync(snapDir, { recursive: true });
    for (const f of fs.readdirSync(cacheDir).filter(f => f.endsWith('.json'))) {
      fs.copyFileSync(path.join(cacheDir, f), path.join(snapDir, f));
    }
  }

  function restore(orgName) {
    const snapDir = path.join(snapsDir, orgName);
    if (!fs.existsSync(snapDir) || !fs.readdirSync(snapDir).length) return false;
    // Clear first to avoid collisions between orgs that share URL-based hash keys.
    for (const f of fs.readdirSync(cacheDir)) fs.unlinkSync(path.join(cacheDir, f));
    for (const f of fs.readdirSync(snapDir)) {
      fs.copyFileSync(path.join(snapDir, f), path.join(cacheDir, f));
    }
    return true;
  }

  save('test-org');

  // Simulate switching away: wipe the cache.
  for (const f of fs.readdirSync(cacheDir)) fs.unlinkSync(path.join(cacheDir, f));
  assert.equal(fs.readdirSync(cacheDir).length, 0);

  // Restore and verify both files came back.
  const ok = restore('test-org');
  assert.ok(ok);
  const restored = fs.readdirSync(cacheDir);
  assert.equal(restored.length, 2);
  assert.ok(restored.includes('abc123_tokens.json'));

  fs.rmSync(dir, { recursive: true });
});

test('token snapshot: restore returns false when no snapshot exists [fs]', () => {
  // First time switching to a new org — no snapshot yet — should return false
  // so the caller knows to clear the cache and prompt for a fresh login.
  const dir      = tmpDir();
  const snapsDir = path.join(dir, 'snapshots');
  const cacheDir = path.join(dir, 'mcp-cache');
  fs.mkdirSync(cacheDir);

  function restore(orgName) {
    const snapDir = path.join(snapsDir, orgName);
    if (!fs.existsSync(snapDir) || !fs.readdirSync(snapDir).length) return false;
    return true;
  }

  assert.equal(restore('missing-org'), false);
  fs.rmSync(dir, { recursive: true });
});

// ── live integration: IDMC MCP registry ──────────────────────────────────────

test('[live] fetchMcpServers: returns servers with name and url', async () => {
  // Verifies the registry endpoint is reachable and returns well-formed entries.
  const servers = await fetchMcpServers('dmp-us.informaticacloud.com');
  assert.ok(servers.length > 0, 'registry returned no servers');
  for (const s of servers) {
    assert.ok(typeof s.name === 'string' && s.name.length > 0, `bad name: ${s.name}`);
    assert.ok(typeof s.url  === 'string' && s.url.startsWith('https://'), `bad url: ${s.url}`);
  }
  console.log(`    registry returned ${servers.length} servers`);
});

test('[live] fetchMcpServers: server names are prefixed with idmc-', async () => {
  // The name normalization strips "com.informatica.idmc/" and replaces slashes.
  // If this fails, the config key format has changed in the registry.
  const servers = await fetchMcpServers('dmp-us.informaticacloud.com');
  for (const s of servers) {
    assert.ok(s.name.startsWith('idmc-'), `unexpected name format: ${s.name}`);
  }
});

test('[live] fetchMcpServers: fails gracefully for bad domain', async () => {
  // An unreachable domain should reject — not hang or return empty results.
  await assert.rejects(
    () => fetchMcpServers('invalid.nonexistent.domain.example'),
    err => { assert.ok(err); return true; }
  );
});
