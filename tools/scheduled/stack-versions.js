#!/usr/bin/env node
'use strict';

/**
 * stack-versions.js — Deterministic version collector for the weekly upgrade check.
 *
 * Reports current vs. latest versions for the parts of Sharon's stack that NO
 * MCP server exposes: Proxmox VE, Immich and Pi-hole. Everything on the Home
 * Assistant side (Core/OS/Supervisor, add-ons, Frigate server) already comes
 * from a single `ha_get_updates` MCP call, so it is deliberately NOT duplicated
 * here — the agent merges the two sources.
 *
 * This script holds no judgment: it gathers facts and prints JSON. Severity,
 * upgrade planning and board dedup are the agent's job. Keeping collection
 * deterministic means the weekly run cannot "creatively" mis-read a version.
 *
 * READ-ONLY. It issues GETs (plus the Pi-hole auth POST/DELETE required to open
 * and release a session). It must never change any remote state.
 *
 * Exit code is 0 even when individual components fail — a dead host yields
 * `{ "error": ... }` for that component so one outage cannot abort the sweep.
 * Exit 1 is reserved for "nothing could be collected at all".
 *
 * Usage:
 *   node tools/scheduled/stack-versions.js            # compact JSON
 *   node tools/scheduled/stack-versions.js --pretty   # indented, for humans
 *
 * Config: tools/scheduled/.env (gitignored). The template and instructions for
 * obtaining each credential live in the "Stack upgrade check" section of
 * tools/scheduled/README.md.
 */

const fs    = require('fs');
const path  = require('path');
const http  = require('node:http');
const https = require('node:https');

const PRETTY  = process.argv.includes('--pretty');
const ENV_FILE = path.join(__dirname, '.env');
const TIMEOUT_MS = 15000;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

// Minimal KEY=VALUE parser — avoids taking a dotenv dependency for ~10 lines.
// Real process env wins, so a value can be overridden without editing the file.
function loadEnv(file) {
  const cfg = {};
  if (fs.existsSync(file)) {
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      cfg[key] = val;
    }
  }
  return { ...cfg, ...process.env };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/**
 * Fetch JSON over http/https without external deps.
 * `insecure` disables TLS verification for a single request — Proxmox ships a
 * self-signed certificate. Scoping it per-request avoids the blunt instrument
 * of NODE_TLS_REJECT_UNAUTHORIZED, which would weaken every other call too.
 * `raw` resolves the response body as text instead of parsing it — needed for
 * the ha-mcp add-on manifest, which is YAML.
 */
function httpJson(url, { method = 'GET', headers = {}, body = null, insecure = false, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const payload = body == null ? null : JSON.stringify(body);

    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port:     u.port || (u.protocol === 'https:' ? 443 : 80),
        path:     u.pathname + u.search,
        method,
        headers: {
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
        ...(insecure ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`HTTP ${res.statusCode} from ${u.host}${u.pathname}: ${data.slice(0, 200)}`));
          }
          if (raw) return resolve(data);
          try {
            resolve(data ? JSON.parse(data) : null);
          } catch {
            reject(new Error(`Non-JSON response from ${u.host}${u.pathname}: ${data.slice(0, 200)}`));
          }
        });
      }
    );

    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error(`Timed out after ${TIMEOUT_MS}ms: ${u.host}${u.pathname}`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Version comparison
// ---------------------------------------------------------------------------

/**
 * Compare dotted numeric versions. Returns 1 if a > b, -1 if a < b, 0 if equal.
 * Leading 'v' and any pre-release/build suffix are ignored, so '1.140.0-rc1'
 * compares as '1.140.0'. Good enough to answer "is there something newer";
 * the agent reads the actual release notes for anything subtler.
 */
function compareVersions(a, b) {
  const norm = (v) => String(v).replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = norm(a);
  const y = norm(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const upgradeAvailable = (current, latest) =>
  Boolean(current && latest) && compareVersions(latest, current) > 0;

// ---------------------------------------------------------------------------
// Collectors — one per component, each fully self-contained
// ---------------------------------------------------------------------------

/**
 * Proxmox VE. Current version from /nodes/{node}/status; pending package
 * upgrades from /nodes/{node}/apt/update, which is the node's cached apt list.
 *
 * NOTE: this reads the cached list only. It deliberately does NOT POST to
 * /apt/update to refresh it, because that would be a write to the hypervisor.
 * Proxmox refreshes the cache daily via its own timer, so a stale-by-a-day view
 * is the correct trade for staying strictly read-only.
 */
async function collectProxmox(cfg) {
  const host  = cfg.PROXMOX_HOST;
  const node  = cfg.PROXMOX_NODE || 'HOME-LAB';
  const token = cfg.PROXMOX_TOKEN_ID && cfg.PROXMOX_TOKEN_SECRET
    ? `PVEAPIToken=${cfg.PROXMOX_TOKEN_ID}=${cfg.PROXMOX_TOKEN_SECRET}`
    : null;

  if (!host)  throw new Error('PROXMOX_HOST not set');
  if (!token) throw new Error('PROXMOX_TOKEN_ID / PROXMOX_TOKEN_SECRET not set');

  const base = host.startsWith('http') ? host : `https://${host}:8006`;
  const opts = { headers: { Authorization: token }, insecure: cfg.PROXMOX_INSECURE !== '0' };

  const status  = await httpJson(`${base}/api2/json/nodes/${node}/status`, opts);
  const pending = await httpJson(`${base}/api2/json/nodes/${node}/apt/update`, opts);

  const packages = (pending?.data || []).map((p) => ({
    package:         p.Package,
    current_version: p.OldVersion,
    latest_version:  p.Version,
    title:           p.Title,
  }));

  // pve-manager is the package that carries the "Proxmox VE x.y.z" version.
  const pveManager = packages.find((p) => p.package === 'pve-manager');

  return {
    node,
    current_version:    status?.data?.pveversion || null,
    kernel:             status?.data?.kernel_version || null,
    upgrade_available:  Boolean(pveManager),
    pve_manager_latest: pveManager?.latest_version || null,
    pending_count:      packages.length,
    // Security-relevant packages surface first; the agent reads the full list.
    pending_packages:   packages,
  };
}

/**
 * Immich. Current version from /api/server/about; latest from Immich's OWN
 * /api/server/version-check, which is authoritative and — unlike the GitHub
 * releases API — has no rate limit. GitHub is kept only as a fallback.
 *
 * NOTE on how Immich is deployed here: services/immich/docker-compose.yml uses
 * `image: ...immich-server:${IMMICH_VERSION:-release}`, and IMMICH_VERSION is
 * PINNED to an explicit tag in that stack's .env. So `docker compose pull`
 * alone will never move Immich forward — the upgrade plan must bump the pin.
 */
async function collectImmich(cfg) {
  const base   = cfg.IMMICH_BASE_URL;
  const apiKey = cfg.IMMICH_API_KEY;
  if (!base)   throw new Error('IMMICH_BASE_URL not set');
  if (!apiKey) throw new Error('IMMICH_API_KEY not set');

  const root    = base.replace(/\/$/, '');
  const headers = { 'x-api-key': apiKey };

  const about   = await httpJson(`${root}/api/server/about`, { headers });
  const current = (about?.version || '').replace(/^v/i, '');

  let latest = null;
  let source = null;
  try {
    const vc = await httpJson(`${root}/api/server/version-check`, { headers });
    latest = (vc?.releaseVersion || '').replace(/^v/i, '') || null;
    source = 'immich version-check';
  } catch {
    // Fall back to GitHub. Unauthenticated it is 60 req/hr per IP, which is
    // plenty for a weekly run.
    try {
      const rel = await httpJson('https://api.github.com/repos/immich-app/immich/releases/latest', {
        headers: {
          'User-Agent': 'HA_Agent-upgrade-check',
          ...(cfg.GITHUB_TOKEN ? { Authorization: `Bearer ${cfg.GITHUB_TOKEN}` } : {}),
        },
      });
      latest = (rel?.tag_name || '').replace(/^v/i, '') || null;
      source = 'github releases';
    } catch (e) {
      source = `lookup failed: ${e.message}`;
    }
  }

  return {
    current_version:   current || null,
    latest_version:    latest,
    upgrade_available: upgradeAvailable(current, latest),
    latest_source:     source,
    release_notes:     latest ? `https://github.com/immich-app/immich/releases/tag/v${latest}` : null,
    pinned_tag:        about?.buildImage || null,   // reminder that the .env pin gates the upgrade
    build_metadata:    { licensed: about?.licensed ?? null, build: about?.build ?? null },
  };
}

/**
 * ha-mcp — the Home Assistant MCP Server add-on. This is the server every agent
 * in this project talks to, so it being stale is not cosmetic.
 *
 * It needs THREE versions, not two, because there are two independent ways to
 * fall behind and they look identical from the HA UI:
 *
 *   installed_version — what is running on the HA instance right now
 *   store_version     — what HA's add-on store is currently offering
 *   latest_version    — what upstream master actually publishes
 *
 * When store_version < latest_version, Supervisor's cached copy of the add-on
 * repository is stale and HA reports "no update available" while being many
 * releases behind. That is exactly how this instance sat on 7.3.0 while
 * upstream shipped 7.14.2 — a two-version check would have reported "up to
 * date" and missed it entirely. The fix is a store refresh (Settings →
 * Add-ons → ⋮ → Check for updates), NOT an add-on update, so the two cases
 * need different plans and must be reported separately.
 *
 * latest_version needs no credentials (public raw.githubusercontent), so the
 * upstream-drift signal still works on a host with no .env. The installed and
 * store versions need a Home Assistant token; without one they come back null
 * and the component reports what it could get rather than failing outright.
 */
const HA_MCP_UPDATE_ENTITY = 'update.home_assistant_mcp_server_update';
const HA_MCP_ADDON_MANIFEST =
  'https://raw.githubusercontent.com/homeassistant-ai/ha-mcp/master/homeassistant-addon/config.yaml';

async function collectHaMcp(cfg) {
  // Upstream truth: the add-on manifest on master is what the store will serve
  // once Supervisor re-pulls the repository.
  const manifest = await httpJson(HA_MCP_ADDON_MANIFEST, {
    headers: { Accept: 'text/plain', 'User-Agent': 'HA_Agent-upgrade-check' },
    raw: true,
  });
  const latest = (manifest.match(/^version:\s*["']?([^"'\s]+)["']?/m) || [])[1] || null;

  const base  = (cfg.HA_BASE_URL || 'http://homeassistant.local:8123').replace(/\/$/, '');
  const token = cfg.HASS_TOKEN || cfg.HA_TOKEN || null;

  let installed = null;
  let store = null;
  let haNote = null;
  if (!token) {
    haNote = 'HASS_TOKEN not set in tools/scheduled/.env — installed/store versions unavailable';
  } else {
    try {
      // The update entity carries both sides of the store's view. HA blocks the
      // /api/hassio/* Supervisor proxy for long-lived tokens, so this entity is
      // the only credential-friendly route to the installed add-on version.
      const state = await httpJson(`${base}/api/states/${HA_MCP_UPDATE_ENTITY}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      installed = state?.attributes?.installed_version || null;
      store     = state?.attributes?.latest_version || null;
    } catch (e) {
      haNote = `Home Assistant lookup failed: ${e.message}`;
    }
  }

  const storeStale = upgradeAvailable(store, latest);

  return {
    current_version:   installed,
    latest_version:    latest,
    upgrade_available: upgradeAvailable(installed, latest),
    store_version:     store,
    // Distinct problem, distinct fix — surfaced so the agent plans the right one.
    store_cache_stale: storeStale,
    action_required: storeStale
      ? 'Supervisor store cache is behind upstream — refresh it first (Settings → Add-ons → ⋮ → Check for updates), then update the add-on.'
      : upgradeAvailable(installed, store)
        ? 'Update the add-on from the HA add-on store.'
        : null,
    latest_source:  'upstream homeassistant-addon/config.yaml (master)',
    release_notes:  latest ? `https://github.com/homeassistant-ai/ha-mcp/releases/tag/v${latest}` : null,
    ...(haNote ? { note: haNote } : {}),
  };
}

/**
 * Pi-hole v6. Opens a session, reads /api/info/version, then explicitly closes
 * the session — Pi-hole allows only a handful of concurrent sessions, so
 * leaking one every week would eventually lock Sharon out of the admin UI.
 *
 * /api/info/version conveniently reports local AND remote versions for each of
 * core / web / ftl, so Pi-hole does the comparison for us.
 */
async function collectPihole(cfg) {
  const base = cfg.PIHOLE_BASE_URL;
  const pw   = cfg.PIHOLE_PASSWORD;
  if (!base) throw new Error('PIHOLE_BASE_URL not set');
  if (!pw)   throw new Error('PIHOLE_PASSWORD not set (Pi-hole v6 app password)');

  const root = base.replace(/\/$/, '');
  let sid = null;

  try {
    const auth = await httpJson(`${root}/api/auth`, { method: 'POST', body: { password: pw } });
    sid = auth?.session?.sid;
    if (!sid) throw new Error('Pi-hole auth returned no session id (wrong app password?)');

    const info = await httpJson(`${root}/api/info/version`, { headers: { 'X-FTL-SID': sid } });
    const v = info?.version || {};

    const part = (name) => {
      const local  = v?.[name]?.local?.version  || null;
      const remote = v?.[name]?.remote?.version || null;
      return {
        current_version:   local,
        latest_version:    remote,
        upgrade_available: upgradeAvailable(local, remote),
      };
    };

    const components = { core: part('core'), web: part('web'), ftl: part('ftl') };
    return {
      ...components,
      upgrade_available: Object.values(components).some((c) => c.upgrade_available),
    };
  } finally {
    // Always release the session, even if the version read threw.
    if (sid) {
      try {
        await httpJson(`${root}/api/auth`, { method: 'DELETE', headers: { 'X-FTL-SID': sid } });
      } catch { /* best effort — an orphaned session expires on its own */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const cfg = loadEnv(ENV_FILE);

  const collectors = {
    proxmox: collectProxmox,
    immich:  collectImmich,
    pihole:  collectPihole,
    ha_mcp:  collectHaMcp,
  };

  const components = {};
  // Run in parallel: three independent hosts, and one slow/unreachable box
  // should not serialize the others into the launcher's execution time limit.
  await Promise.all(
    Object.entries(collectors).map(async ([name, fn]) => {
      try {
        components[name] = await fn(cfg);
      } catch (err) {
        components[name] = { error: err.message };
      }
    })
  );

  const ok = Object.values(components).filter((c) => !c.error).length;

  const report = {
    collected_at: new Date().toISOString(),
    note: 'Home Assistant components (Core/OS/Supervisor, add-ons, Frigate server) are NOT in this file — read them via the ha_get_updates MCP tool.',
    components_ok: ok,
    components_failed: Object.keys(components).length - ok,
    components,
  };

  process.stdout.write(JSON.stringify(report, null, PRETTY ? 2 : 0) + '\n');

  // Only a total blackout is a failure; partial results are still useful.
  if (ok === 0) {
    process.stderr.write('All collectors failed — check tools/scheduled/.env and host reachability.\n');
    process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err.stack || err.message}\n`);
  process.exit(1);
});
