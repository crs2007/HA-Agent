'use strict';

/**
 * mcp-client.js — minimal stdio JSON-RPC MCP client.
 *
 * The project's MCP servers (e.g. tools/mssql-mcp-server.js) speak plain
 * newline-delimited JSON-RPC 2.0 over stdio (protocol 2024-11-05), so we talk
 * to them directly rather than pulling in @modelcontextprotocol/sdk. One client
 * = one spawned server process; call start() once, then callTool() many times.
 */

const { spawn } = require('child_process');

class McpStdioClient {
  constructor(command, args = [], env = {}, opts = {}) {
    this.command = command;
    this.args = args;
    this.env = env;
    this.cwd = opts.cwd;
    this.label = opts.label || 'mcp';
    this.proc = null;
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
  }

  start() {
    return new Promise((resolve, reject) => {
      // .cmd/.bat (e.g. npx.cmd) are batch scripts and need a shell on Windows.
      // Under shell mode Node concatenates command+args unquoted, so a path with
      // spaces ("C:\Program Files\…") breaks — pre-quote and pass empty args.
      const shell = /\.(cmd|bat)$/i.test(this.command);
      let command = this.command, args = this.args;
      if (shell) {
        const q = s => /\s/.test(s) ? `"${s}"` : s;
        command = [q(this.command), ...this.args.map(q)].join(' ');
        args = [];
      }
      this.proc = spawn(command, args, {
        env: { ...process.env, ...this.env },
        cwd: this.cwd || undefined,
        shell,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc.on('error', reject);
      this.proc.on('exit', code => {
        const err = new Error(`MCP server exited (code ${code})`);
        for (const { reject: rj } of this.pending.values()) rj(err);
        this.pending.clear();
      });
      this.proc.stdout.setEncoding('utf8');
      this.proc.stdout.on('data', chunk => this._onData(chunk));
      this.proc.stderr.on('data', d => process.stderr.write(`[${this.label}] ` + d));
      this._init().then(resolve, reject);
    });
  }

  _onData(chunk) {
    this.buf += chunk;
    let nl;
    while ((nl = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
        else resolve(msg.result);
      }
    }
  }

  _send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  _notify(method, params) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async _init() {
    await this._send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'ha-agent-orchestrator', version: '1.0.0' },
    });
    this._notify('notifications/initialized', {});
    const res = await this._send('tools/list', {});
    this.tools = res.tools || [];
  }

  // Returns { text, isError } — flattens the MCP content array to a string the
  // LLM can consume as a tool result.
  async callTool(name, args) {
    const res = await this._send('tools/call', { name, arguments: args || {} });
    const text = (res.content || [])
      .filter(c => c.type === 'text')
      .map(c => c.text)
      .join('\n');
    return { text, isError: !!res.isError };
  }

  stop() {
    try { this.proc.stdin.end(); this.proc.kill(); } catch { /* ignore */ }
  }
}

module.exports = { McpStdioClient };
