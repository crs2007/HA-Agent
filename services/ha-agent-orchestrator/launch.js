#!/usr/bin/env node
'use strict';

/**
 * launch.js — canonical entry point (used by `npm start` and the scheduled task).
 *
 * Loads .env, then fills any missing DB creds from the project's .mcp.json so
 * conversation memory works out of the box without duplicating the SQL password
 * into a second .env. An explicit .env still wins (dotenv loads first).
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

if (!process.env.MSSQL_SERVER || !process.env.MSSQL_USER) {
  try {
    const j = require(path.join(__dirname, '..', '..', '.mcp.json'));
    const env = ((j.mcpServers || j.servers || {}).mssql || {}).env || {};
    for (const k of ['MSSQL_SERVER', 'MSSQL_DATABASE', 'MSSQL_USER', 'MSSQL_PASSWORD']) {
      if (!process.env[k] && env[k] != null) process.env[k] = env[k];
    }
  } catch { /* no .mcp.json — rely on .env / Windows auth */ }
}

// UI overrides from the board's Settings screen (data/features.json) win over .env.
require('./features').apply();

require('./server.js');
