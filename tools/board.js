#!/usr/bin/env node
'use strict';

/**
 * board.js: CLI for the Tix task board REST API (the ONLY supported board
 * interface; never touch the TaskManager DB with SQL). Prints JSON.
 *
 *   node tools/board.js stats
 *   node tools/board.js list [--status planned] [--agent x] [--severity high] [--category fix] [--q text]
 *   node tools/board.js get T123
 *   node tools/board.js create <body.json | ->            (POST /api/tasks)
 *   node tools/board.js update T123 <body.json | ->       (PUT /api/tasks/:id, partial)
 *   node tools/board.js note T123 "text"                  (atomic notes_append)
 *   node tools/board.js block T123 "reason" [days=7]      (temporary external blocker)
 *   node tools/board.js archive T123 [manual|cleanup|bulk-replace]
 *   node tools/board.js search "text"                     (active + archived)
 *   node tools/board.js review T123 <body.json | ->       (POST /api/tasks/:id/save-review;
 *                                                         body {provider, model, type: notes|alternative, content})
 *
 * Bodies come from a UTF-8 JSON file (or "-" for stdin) so Hebrew text is not
 * mangled by Windows command-line quoting. Base URL: TASK_BOARD_URL, default
 * http://localhost:3001 (inside a container: http://host.docker.internal:3001).
 * Exit code 0 on success, 1 on any HTTP or usage error (message on stderr).
 */

const fs = require('fs');

const BASE = (process.env.TASK_BOARD_URL || 'http://localhost:3001').replace(/\/$/, '');

function fail(msg) {
  process.stderr.write(`board.js: ${msg}\n`);
  process.exit(1);
}

function readBody(src) {
  if (!src) fail('missing JSON body (file path or "-")');
  const text = src === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(src, 'utf8');
  try { return JSON.parse(text.replace(/^﻿/, '')); } catch (e) { fail(`invalid JSON: ${e.message}`); }
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: body ? { 'content-type': 'application/json; charset=utf-8' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    fail(`board unreachable at ${BASE} (${e.cause?.code || e.message})`);
  }
  const text = await res.text();
  if (!res.ok) fail(`${method} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const id = v => (/^T\d{3,5}$/.test(v || '') ? v : fail(`invalid task id "${v}"`));

async function main() {
  const [cmd, a, b, c] = process.argv.slice(2);
  switch (cmd) {
    case 'stats':  return call('GET', '/api/tasks/stats');
    case 'list': {
      const args = process.argv.slice(3);
      const qs = new URLSearchParams();
      for (let i = 0; i < args.length; i += 2) {
        const k = args[i].replace(/^--/, '');
        if (!['status', 'agent', 'severity', 'category', 'q'].includes(k)) fail(`unknown filter ${args[i]}`);
        qs.set(k, args[i + 1] ?? '');
      }
      return call('GET', `/api/tasks${qs.size ? '?' + qs : ''}`);
    }
    case 'get':     return call('GET', `/api/tasks/${id(a)}`);
    case 'create':  return call('POST', '/api/tasks', readBody(a));
    case 'update':  return call('PUT', `/api/tasks/${id(a)}`, readBody(b));
    case 'note':    return call('PUT', `/api/tasks/${id(a)}`, { notes_append: b || fail('note text required') });
    case 'block':   return call('POST', `/api/tasks/${id(a)}/block`,
                      { reason: b || fail('reason required'), days: c ? Number(c) : 7 });
    case 'archive': return call('POST', `/api/tasks/${id(a)}/archive`, { archived_reason: b || 'manual' });
    case 'search':  return call('GET', `/api/x/search?q=${encodeURIComponent(a || fail('search text required'))}`);
    case 'review':  return call('POST', `/api/tasks/${id(a)}/save-review`, readBody(b));
    default:
      fail('usage: stats | list [--status|--agent|--severity|--category|--q v] | get ID | create FILE | '
         + 'update ID FILE | note ID TEXT | block ID REASON [DAYS] | archive ID [REASON] | search TEXT | review ID FILE');
  }
}

main().then(out => { if (out !== undefined) process.stdout.write(JSON.stringify(out, null, 2) + '\n'); });
