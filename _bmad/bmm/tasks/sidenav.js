/* sidenav.js — shared side menu for every :3001 page (board, agents, settings, changelog).
 *
 * Injected via <script src="sidenav.js"></script>. Adds a fixed left rail that
 * collapses to icons (state kept in localStorage); on narrow screens it becomes
 * a drawer opened by the ☰ button. Links are relative so the pages also work
 * behind the HA ingress panel (/tasks). Reuses the host page's dark-theme vars.
 */
(function () {
  'use strict';
  if (window.__haSideNavMounted) return;
  window.__haSideNavMounted = true;

  var ITEMS = [
    { href: './',        page: '',          icon: '📋', label: 'Board' },
    { href: 'agents',    page: 'agents',    icon: '🤖', label: 'Agents' },
    { href: 'settings',  page: 'settings',  icon: '⚙️', label: 'Settings' },
    { href: 'changelog', page: 'changelog', icon: '📜', label: 'Changelog' }
  ];
  var KEY = 'haSideNavCollapsed';
  var here = location.pathname.replace(/\/+$/, '').split('/').pop();
  if (!ITEMS.some(function (i) { return i.page === here; })) here = '';

  var style = document.createElement('style');
  style.textContent = [
    ':root{--sn-w:188px;--sn-wc:56px;}',
    'html.sn-on body{padding-left:var(--sn-w);transition:padding-left .15s;}',
    'html.sn-on.sn-collapsed body{padding-left:var(--sn-wc);}',
    '.sn{position:fixed;top:0;left:0;bottom:0;width:var(--sn-w);z-index:150;',
    '  background:var(--surface,#1a1d27);border-right:1px solid var(--border,#2e3350);',
    '  display:flex;flex-direction:column;padding:10px 8px;gap:4px;transition:width .15s,transform .15s;}',
    'html.sn-collapsed .sn{width:var(--sn-wc);}',
    '.sn a,.sn button{display:flex;align-items:center;gap:12px;height:40px;padding:0 12px;border-radius:8px;',
    '  color:var(--text-muted,#8892a4);text-decoration:none;font:inherit;font-size:14px;white-space:nowrap;overflow:hidden;',
    '  background:none;border:0;cursor:pointer;text-align:left;}',
    '.sn a:hover,.sn button:hover{background:var(--surface2,#22263a);color:var(--text,#e2e8f0);}',
    '.sn a:focus-visible,.sn button:focus-visible,.sn-open:focus-visible{outline:2px solid var(--accent,#6366f1);outline-offset:2px;}',
    '.sn a.active{background:rgba(99,102,241,.16);color:var(--text,#e2e8f0);font-weight:600;}',
    '.sn .sn-ic{width:20px;flex:0 0 20px;text-align:center;font-size:16px;}',
    'html.sn-collapsed .sn .sn-tx{display:none;}',
    '.sn .sn-sp{flex:1;}',
    '.sn-open{display:none;position:fixed;top:10px;left:10px;z-index:160;width:40px;height:40px;border-radius:8px;',
    '  background:var(--surface,#1a1d27);border:1px solid var(--border,#2e3350);color:var(--text,#e2e8f0);font-size:18px;cursor:pointer;}',
    '.sn-scrim{display:none;position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:140;}',
    '@media (max-width:760px){',
    '  html.sn-on body,html.sn-on.sn-collapsed body{padding-left:0;}',
    '  .sn,html.sn-collapsed .sn{width:var(--sn-w);transform:translateX(-100%);}',
    '  html.sn-collapsed .sn .sn-tx{display:inline;}',
    '  html.sn-drawer .sn{transform:none;}',
    '  html.sn-drawer .sn-scrim{display:block;}',
    '  .sn-open{display:block;}',
    '  .sn .sn-collapse{display:none;}',
    '  body > .header{padding-left:60px !important;}',
    '}'
  ].join('\n');
  document.head.appendChild(style);

  var root = document.documentElement;
  root.classList.add('sn-on');
  if (localStorage.getItem(KEY) === '1') root.classList.add('sn-collapsed');

  var nav = document.createElement('nav');
  nav.className = 'sn';
  nav.setAttribute('aria-label', 'Main');
  nav.innerHTML = ITEMS.map(function (i) {
    var active = i.page === here;
    return '<a href="' + i.href + '" title="' + i.label + '"' + (active ? ' class="active" aria-current="page"' : '') + '>' +
      '<span class="sn-ic" aria-hidden="true">' + i.icon + '</span><span class="sn-tx">' + i.label + '</span></a>';
  }).join('') +
    '<div class="sn-sp"></div>' +
    '<button type="button" class="sn-collapse" aria-label="Collapse menu"><span class="sn-ic" aria-hidden="true">«</span><span class="sn-tx">Collapse</span></button>';

  var scrim = document.createElement('div');
  scrim.className = 'sn-scrim';
  var open = document.createElement('button');
  open.type = 'button';
  open.className = 'sn-open';
  open.setAttribute('aria-label', 'Open menu');
  open.textContent = '☰';

  document.body.insertBefore(scrim, document.body.firstChild);
  document.body.insertBefore(nav, document.body.firstChild);
  document.body.insertBefore(open, document.body.firstChild);

  var collapse = nav.querySelector('.sn-collapse');
  function syncCollapse() {
    var c = root.classList.contains('sn-collapsed');
    collapse.querySelector('.sn-ic').textContent = c ? '»' : '«';
    collapse.querySelector('.sn-tx').textContent = c ? 'Expand' : 'Collapse';
    collapse.setAttribute('aria-label', c ? 'Expand menu' : 'Collapse menu');
  }
  syncCollapse();
  collapse.addEventListener('click', function () {
    root.classList.toggle('sn-collapsed');
    localStorage.setItem(KEY, root.classList.contains('sn-collapsed') ? '1' : '0');
    syncCollapse();
  });
  open.addEventListener('click', function () { root.classList.add('sn-drawer'); });
  scrim.addEventListener('click', function () { root.classList.remove('sn-drawer'); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') root.classList.remove('sn-drawer'); });
})();
