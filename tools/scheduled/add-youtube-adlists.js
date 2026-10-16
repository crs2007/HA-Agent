#!/usr/bin/env node
'use strict';

/**
 * add-youtube-adlists.js — One-time setup: add the kboghdady YouTube-ads
 * blocklists to Pi-hole (https://github.com/kboghdady/youTube_ads_4_pi-hole).
 *
 * Creates a dedicated "YouTube Ads" group (toggleable independently of the
 * StevenBlack/HaGeZi/OISD lists), adds both upstream adlists to it, allows
 * s.youtube.com (the upstream README's documented gotcha: some default
 * blocklists over-block it and break playback), then rebuilds gravity.
 *
 * Not a scheduled task — Pi-hole's own gravity cron already keeps adlists
 * refreshed, so this only needs to run once.
 *
 * Config: tools/scheduled/.env (gitignored) — PIHOLE_BASE_URL, PIHOLE_PASSWORD
 * (same file/keys as stack-versions.js's Pi-hole collector).
 *
 * Usage: node tools/scheduled/add-youtube-adlists.js
 */

const fs   = require('fs');
const path = require('path');

const ENV_FILE = path.join(__dirname, '.env');
const TIMEOUT_MS = 15000;

const ADLISTS = [
  'https://raw.githubusercontent.com/kboghdady/youTube_ads_4_pi-hole/master/youtubelist.txt',
  'https://raw.githubusercontent.com/kboghdady/youTube_ads_4_pi-hole/master/crowed_list.txt',
];
const GROUP_NAME = 'YouTube Ads';
const ALLOW_DOMAIN = 's.youtube.com';

// Same minimal parser as stack-versions.js — real process env wins.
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

// Uses the global fetch (Node 18+) rather than a hand-rolled http.request: the
// gravity endpoint streams a chunked text/plain progress log, which tripped up
// a manual socket parser ("Parse Error: Expected HTTP/..."); fetch handles it
// fine. `raw: true` skips JSON parsing for that endpoint.
async function httpJson(url, { method = 'GET', headers = {}, body = null, raw = false } = {}) {
  const payload = body == null ? null : JSON.stringify(body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${TIMEOUT_MS}ms: ${url}`)), TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: payload,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 300)}`);
    }
    if (raw || !text) return raw ? text : null;
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Non-JSON response from ${url}: ${text.slice(0, 300)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const cfg = loadEnv(ENV_FILE);
  const base = cfg.PIHOLE_BASE_URL;
  const pw   = cfg.PIHOLE_PASSWORD;
  if (!base) throw new Error('PIHOLE_BASE_URL not set (tools/scheduled/.env)');
  if (!pw)   throw new Error('PIHOLE_PASSWORD not set (Pi-hole v6 app password, tools/scheduled/.env)');

  const root = base.replace(/\/$/, '');
  let sid = null;

  try {
    const auth = await httpJson(`${root}/api/auth`, { method: 'POST', body: { password: pw } });
    sid = auth?.session?.sid;
    if (!sid) throw new Error('Pi-hole auth returned no session id (wrong app password?)');
    const authHeaders = { 'X-FTL-SID': sid };

    console.log(`Creating group "${GROUP_NAME}"...`);
    const group = await httpJson(`${root}/api/groups`, {
      method: 'POST',
      headers: authHeaders,
      body: { name: GROUP_NAME, comment: 'kboghdady youtube ad lists', enabled: true },
    });
    const groupId = group?.groups?.[0]?.id;
    if (groupId == null) throw new Error(`Group creation returned no id: ${JSON.stringify(group)}`);
    console.log(`  group id ${groupId}`);

    for (const address of ADLISTS) {
      console.log(`Adding adlist ${address}...`);
      const list = await httpJson(`${root}/api/lists?type=block`, {
        method: 'POST',
        headers: authHeaders,
        body: { address, groups: [groupId], comment: 'YouTube ads (kboghdady)', enabled: true },
      });
      console.log(`  ${JSON.stringify(list?.lists?.[0] ?? list)}`);
    }

    console.log(`Allowing ${ALLOW_DOMAIN} (playback CDN over-blocked by some lists)...`);
    const allow = await httpJson(`${root}/api/domains/allow/exact`, {
      method: 'POST',
      headers: authHeaders,
      body: { domain: ALLOW_DOMAIN, comment: 'YouTube ads list over-blocks playback CDN — see kboghdady README', enabled: true },
    });
    console.log(`  ${JSON.stringify(allow?.domains?.[0] ?? allow)}`);

    console.log('Checking oref.org.il allowlist entries are still intact (life-safety)...');
    const exact = await httpJson(`${root}/api/domains/allow/exact`, { headers: authHeaders });
    const regex = await httpJson(`${root}/api/domains/allow/regex`, { headers: authHeaders });
    const orefExact = (exact?.domains ?? []).filter((d) => /oref\.org\.il$/i.test(d.domain));
    const orefRegex = (regex?.domains ?? []).filter((d) => /oref/i.test(d.domain));
    console.log(`  exact: ${orefExact.length} found, regex: ${orefRegex.length} found`);
    if (orefExact.length < 2 || orefRegex.length < 1) {
      console.warn('  WARNING: expected 2 exact + 1 regex oref.org.il allow entries — verify manually before relying on DNS.');
    }

    console.log('Rebuilding gravity...');
    const gravityLog = await httpJson(`${root}/api/action/gravity`, { method: 'POST', headers: authHeaders, raw: true });
    // eslint-disable-next-line no-control-regex
    console.log(`  ${gravityLog.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim().split('\n').slice(-3).join(' | ')}`);

    console.log('\nDone. Verify from a client: oref.org.il still resolves, s.youtube.com still resolves, a domain from the new lists is blocked.');
  } finally {
    if (sid) {
      try {
        await httpJson(`${root}/api/auth`, { method: 'DELETE', headers: { 'X-FTL-SID': sid } });
      } catch { /* best effort — an orphaned session expires on its own */ }
    }
  }
}

main().catch((e) => {
  console.error(`FAILED: ${e.message}`);
  process.exit(1);
});
