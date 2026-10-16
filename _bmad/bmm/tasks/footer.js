/* footer.js — shared site footer for the :3001 board (/) and console (/agents).
 *
 * Injected via <script src="/footer.js"></script>. Appends a footer showing the
 * release date, the version (linking to the hidden /changelog page), the GitHub
 * repo, and a "Report a bug" action that opens a pre-filled, auto-labelled GitHub
 * issue (the `auto-fix-plan` label triggers the fix-plan GitHub Action).
 *
 * Resilient by design: the repo link and Report-a-bug work even if /api/version
 * fails (e.g. before the 12_releases_changelog.sql migration is applied) — only
 * the version/date fall back to a dash. Styling reuses the dark-theme CSS vars
 * defined by both host pages (--surface, --border, --text-muted, --accent, …).
 */
(function () {
  'use strict';
  if (window.__haFooterMounted) return;       // guard against double-injection
  window.__haFooterMounted = true;

  var REPO = 'crs2007/HA-Agent';
  var REPO_URL = 'https://github.com/' + REPO;

  var style = document.createElement('style');
  style.textContent = [
    '.site-footer{',
    '  margin-top:32px;padding:16px 24px;',
    '  border-top:1px solid var(--border,#2e3350);',
    '  background:var(--surface,#1a1d27);color:var(--text-muted,#8892a4);',
    '  font-size:12px;display:flex;flex-wrap:wrap;align-items:center;',
    '  gap:8px;justify-content:center;}',
    '.site-footer a{color:var(--text-muted,#8892a4);text-decoration:none;',
    '  border-bottom:1px dotted transparent;transition:color .15s,border-color .15s;}',
    '.site-footer a:hover{color:var(--accent-hover,var(--accent,#818cf8));',
    '  border-bottom-color:currentColor;}',
    '.site-footer .sf-sep{opacity:.4;}',
    '.site-footer .sf-bug{cursor:pointer;}'
  ].join('');
  document.head.appendChild(style);

  function buildIssueUrl() {
    var body = [
      '## What happened',
      '',
      '## Steps to reproduce',
      '',
      '---',
      'Page: ' + location.href,
      'Reported: ' + new Date().toISOString()
    ].join('\n');
    var p = new URLSearchParams({ title: 'Bug: ', labels: 'auto-fix-plan', body: body });
    return REPO_URL + '/issues/new?' + p.toString();
  }

  var footer = document.createElement('footer');
  footer.className = 'site-footer';
  footer.innerHTML =
    '<span>Released <span id="sf-date">—</span></span>' +
    '<span class="sf-sep">·</span>' +
    '<a id="sf-version" href="/changelog" title="View the changelog">v—</a>' +
    '<span class="sf-sep">·</span>' +
    '<a id="sf-repo" href="' + REPO_URL + '" target="_blank" rel="noopener">' + REPO + '</a>' +
    '<span class="sf-sep">·</span>' +
    '<a class="sf-bug" id="sf-bug" target="_blank" rel="noopener">🐞 Report a bug</a>';
  document.body.appendChild(footer);

  footer.querySelector('#sf-bug').href = buildIssueUrl();

  // Fill in version + release date from the DB-backed endpoint (best-effort).
  fetch('/api/version')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (v) {
      if (!v) return;
      if (v.version)     footer.querySelector('#sf-version').textContent = 'v' + v.version;
      if (v.releaseDate) footer.querySelector('#sf-date').textContent    = v.releaseDate;
    })
    .catch(function () { /* leave the dash placeholders */ });
})();
