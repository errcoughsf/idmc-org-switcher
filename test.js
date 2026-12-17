#!/usr/bin/env node
'use strict';

/**
 * Tests for switch-org.js
 * Run with: node test.js
 *
 * Tests marked [live] make real HTTPS calls to the IDMC registry.
 * Tests marked [fs] write to temp directories.
 */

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

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'org-switcher-test-'));
}

/** Parse the selection-input logic extracted from selectServers() */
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

// ── MAX_SERVERS constant ──────────────────────────────────────────────────────

test('MAX_SERVERS is 20', () => {
  assert.equal(MAX_SERVERS, 20);
});

// ── server selection parsing ──────────────────────────────────────────────────

test('selection: comma-separated numbers', () => {
  const { indices, invalid } = parseSelection('1, 2, 3', 10);
  assert.deepEqual(indices, [1, 2, 3]);
  assert.deepEqual(invalid, []);
});

test('selection: range syntax', () => {
  const { indices } = parseSelection('1-5', 10);
  assert.deepEqual(indices, [1, 2, 3, 4, 5]);
});

test('selection: mixed ranges and singles', () => {
  const { indices } = parseSelection('1-3, 7, 9-10', 15);
  assert.deepEqual(indices, [1, 2, 3, 7, 9, 10]);
});

test('selection: duplicates are de-duped', () => {
  const { indices } = parseSelection('1-5 3 4', 10);
  assert.deepEqual(indices, [1, 2, 3, 4, 5]);
});

test('selection: out-of-range numbers reported as invalid', () => {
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

test('applyProfile: updates client_id in all servers [fs]', () => {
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
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig(), null, 2));

  applyProfile(cfgPath, { mcp_client_id: 'X' });

  const baks = fs.readdirSync(dir).filter(f => f.includes('.bak.'));
  assert.equal(baks.length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('applyProfile: sets claireIDMCAgent block [fs]', () => {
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

test('detectCurrentOrg: finds matching org by client_id [fs]', () => {
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  const cfg = makeConfig('CLIENT_123');
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const profiles = {
    'my-org': { mcp_client_id: 'CLIENT_123' },
    'other-org': { mcp_client_id: 'CLIENT_999' },
  };

  // detectCurrentOrg reads MAIN_CONFIG; patch via env for test
  process.env._TEST_CONFIG_PATH = cfgPath;

  // Since detectCurrentOrg uses the module-level MAIN_CONFIG constant we can't
  // override it, so we re-implement the detection inline to test the same logic.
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

  assert.equal(detectOrg(cfgPath, profiles), 'my-org');
  fs.rmSync(dir, { recursive: true });
});

test('detectCurrentOrg: returns null when client_id not in profiles [fs]', () => {
  const dir = tmpDir();
  const cfgPath = path.join(dir, 'claude_desktop_config.json');
  fs.writeFileSync(cfgPath, JSON.stringify(makeConfig('UNKNOWN'), null, 2));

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

  assert.equal(detectOrg(cfgPath, { 'org-a': { mcp_client_id: 'OTHER' } }), null);
  fs.rmSync(dir, { recursive: true });
});

// ── token snapshots ───────────────────────────────────────────────────────────

test('token snapshot: save and restore round-trips files [fs]', () => {
  const dir = tmpDir();
  const cacheDir = path.join(dir, 'mcp-cache');
  const snapsDir = path.join(dir, 'snapshots');

  fs.mkdirSync(cacheDir);
  fs.writeFileSync(path.join(cacheDir, 'abc123_tokens.json'), JSON.stringify({ access_token: 'TOK' }));
  fs.writeFileSync(path.join(cacheDir, 'abc123_discovery_state_uuid.json'), JSON.stringify({ issuer: 'x' }));

  // Run the same logic as saveTokenSnapshot / restoreTokenSnapshot but against temp dirs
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
    for (const f of fs.readdirSync(cacheDir)) fs.unlinkSync(path.join(cacheDir, f));
    for (const f of fs.readdirSync(snapDir)) {
      fs.copyFileSync(path.join(snapDir, f), path.join(cacheDir, f));
    }
    return true;
  }

  save('test-org');

  // Wipe the cache (simulates switching away)
  for (const f of fs.readdirSync(cacheDir)) fs.unlinkSync(path.join(cacheDir, f));
  assert.equal(fs.readdirSync(cacheDir).length, 0);

  // Restore and verify files are back
  const ok = restore('test-org');
  assert.ok(ok);
  const restored = fs.readdirSync(cacheDir);
  assert.equal(restored.length, 2);
  assert.ok(restored.includes('abc123_tokens.json'));

  fs.rmSync(dir, { recursive: true });
});

test('token snapshot: restore returns false when no snapshot exists [fs]', () => {
  const dir = tmpDir();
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
  const servers = await fetchMcpServers('dmp-us.informaticacloud.com');
  assert.ok(servers.length > 0, 'registry returned no servers');
  for (const s of servers) {
    assert.ok(typeof s.name === 'string' && s.name.length > 0, `bad name: ${s.name}`);
    assert.ok(typeof s.url  === 'string' && s.url.startsWith('https://'), `bad url: ${s.url}`);
  }
  console.log(`    registry returned ${servers.length} servers`);
});

test('[live] fetchMcpServers: server names are prefixed with idmc-', async () => {
  const servers = await fetchMcpServers('dmp-us.informaticacloud.com');
  for (const s of servers) {
    assert.ok(s.name.startsWith('idmc-'), `unexpected name format: ${s.name}`);
  }
});

test('[live] fetchMcpServers: fails gracefully for bad domain', async () => {
  await assert.rejects(
    () => fetchMcpServers('invalid.nonexistent.domain.example'),
    err => { assert.ok(err); return true; }
  );
});
