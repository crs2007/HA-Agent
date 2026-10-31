/* ------------------------------------------------------------------ */
/* Shared base: shell, styles, tiles, actions                          */
/* Visual tokens mirror skyrotter/ha-appliance-electromenager-cards    */
/* (src/core/style/card.css) so these cards sit next to theirs.        */
/* ------------------------------------------------------------------ */
const IL_VERSION = "2026.10.31.3";
const BAD = ["unavailable", "unknown"];

const BASE_CSS = `
:host {
  --ac-active: var(--appliance-active-color, var(--state-active-color, var(--primary-color)));
  --ac-heat: var(--appliance-heat-color, var(--state-climate-heat-color, #ff8a3d));
  --ac-cold: var(--appliance-cold-color, var(--state-climate-cool-color, #2b9af9));
  --ac-alert: var(--appliance-alert-color, var(--error-color, #db4437));
  --ac-ok: var(--appliance-ok-color, var(--success-color, #43a047));
  display: block; height: 100%;
}
ha-card { display: flex; flex-direction: column; justify-content: safe center; height: 100%; cursor: pointer; overflow: hidden; container-type: inline-size; }
ha-card.transparent { background: none; box-shadow: none; border: none; }
.wrap { padding: 14px; display: flex; flex-direction: column; gap: 12px; --c: var(--ac-active); }
.wrap.accent-heat { --c: var(--ac-heat); }
.wrap.accent-cold { --c: var(--ac-cold); }
.top { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-areas: "illus head" "illus stats"; column-gap: 14px; row-gap: 10px; align-items: start; min-width: 0; }
.illus { grid-area: illus; width: 116px; aspect-ratio: 120 / 140; border-radius: 16px; padding: 4px; box-sizing: content-box;
  background: radial-gradient(circle at 50% 40%, rgba(127,127,127,.10), rgba(127,127,127,.03) 70%); }
.head { grid-area: head; display: flex; gap: 8px; align-items: flex-start; min-width: 0; }
.stats { grid-area: stats; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
svg { width: 100%; height: 100%; display: block; overflow: visible; }
.info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.name { font-size: 16px; font-weight: 600; color: var(--primary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.status { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--secondary-text-color); min-width: 0; }
.status span:last-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--disabled-text-color, #9e9e9e); }
.active .dot { background: var(--c); box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 25%, transparent); }
.active .status { color: var(--primary-text-color); }
.alert .dot { background: var(--ac-alert); }
.badge { display: inline-flex; align-items: center; gap: 3px; align-self: flex-start; padding: 1.5px 7px; border-radius: 7px; font-weight: 700; font-size: 11px;
  background: color-mix(in srgb, var(--c) 14%, transparent); color: var(--c); border: 1px solid color-mix(in srgb, var(--c) 40%, transparent); }
.badge:empty { display: none; }
.badge.warn { --c: var(--ac-alert); }
.badge ha-icon { --mdc-icon-size: 12px; }
.toggle { width: 38px; height: 38px; border-radius: 50%; border: none; cursor: pointer; display: grid; place-items: center; flex: none;
  color: var(--secondary-text-color); background: rgba(127,127,127,.14); transition: background .2s, color .2s; }
.toggle.on { color: var(--text-primary-color, #fff); background: var(--c); }
.toggle.confirm { color: #fff; background: var(--ac-alert); animation: il-pulse 1s ease-in-out infinite; }
.toggle ha-icon { --mdc-icon-size: 20px; }
.toggle[hidden] { display: none; }
.tile { display: flex; flex-direction: column; padding: 6px 9px; border-radius: 10px; min-width: 0; background: rgba(127,127,127,.09); }
.tile:hover { background: rgba(127,127,127,.16); }
.val { font-size: 14px; font-weight: 600; color: var(--primary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lbl { display: flex; align-items: center; gap: 3px; font-size: 11px; color: var(--secondary-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lbl ha-icon { --mdc-icon-size: 13px; flex: none; }
.tile.warn .val, .tile.warn .lbl { color: var(--ac-alert); }
.controls { display: flex; gap: 6px; flex-wrap: wrap; }
.controls:empty { display: none; }
.ctl { flex: 1 1 0; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 34px; padding: 0 8px; border: none; border-radius: 10px; cursor: pointer;
  font: inherit; font-size: 12px; font-weight: 600; color: var(--primary-text-color); background: rgba(127,127,127,.12); transition: background .2s, color .2s; white-space: nowrap; overflow: hidden; }
.ctl:hover { background: rgba(127,127,127,.2); }
.ctl.on { color: var(--text-primary-color, #fff); background: var(--c); }
.ctl.icon-only { flex: 0 0 40px; padding: 0; }
.ctl ha-icon { --mdc-icon-size: 18px; flex: none; }
.ctl[disabled] { opacity: .4; cursor: default; }
.st-unavailable .illus { opacity: .5; filter: grayscale(1); }
.idle .illus svg { opacity: .78; filter: saturate(.55); transition: opacity .4s, filter .4s; }
.active .illus { box-shadow: 0 0 22px -6px color-mix(in srgb, var(--c) 55%, transparent); }
@keyframes il-pulse { 50% { opacity: .55; } }
@container (max-width: 400px) {
  .top { grid-template-areas: "illus head" "stats stats"; }
  .illus { width: 84px; }
}
@container (max-width: 280px) {
  .top { grid-template-columns: minmax(0, 1fr); grid-template-areas: "illus" "head" "stats"; justify-items: center; }
  .head { flex-direction: column; align-items: center; text-align: center; width: 100%; }
  .info { align-items: center; width: 100%; }
  .name { white-space: normal; overflow-wrap: anywhere; }
  .stats { justify-self: stretch; width: 100%; }
}
@media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
`;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const num = (st) => { if (!st || BAD.includes(st.state)) return null; const n = parseFloat(st.state); return Number.isFinite(n) ? n : null; };
const isOn = (st) => !!st && String(st.state).toLowerCase() === "on";
const domainOf = (id) => String(id || "").split(".")[0];
const fmt = (n, d = 0) => n == null ? "—" : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 });
const since = (st) => {
  if (!st) return "—";
  const min = Math.max(0, Math.round((Date.now() - new Date(st.last_changed).getTime()) / 60000));
  if (min < 1) return "now";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h ${min % 60} min` : `${Math.floor(h / 24)} d`;
};

class IlApplianceCardBase extends HTMLElement {
  /* subclasses override */
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  get svg() { return ""; }
  get css() { return ""; }
  entities() { return []; }
  model() { return { active: false, status: "", tiles: [] }; }
  afterRender() {}
  control() {}
  _call(domain, service, data) { return this._hass.callService(domain, service, data); }

  setConfig(config) {
    if (!config) throw new Error("Invalid configuration");
    const missing = this.constructor.required.filter((k) => !config[k]);
    if (missing.length) throw new Error(`Missing required option: ${missing.join(", ")}`);
    this._config = { ...config };
    this._sig = null;
    this._arming = false;
    this._build();
  }

  set hass(hass) {
    this._hass = hass;
    const sig = this.entities().filter(Boolean).map((id) => { const s = hass.states[id]; return s ? s.state + "|" + s.last_changed + "|" + JSON.stringify(s.attributes) : "-"; }).join("~");
    if (sig === this._sig) return;
    this._sig = sig;
    this._render();
  }
  get hass() { return this._hass; }

  getCardSize() { return 3; }
  getGridOptions() { return { columns: 12, rows: 3, min_columns: 6, min_rows: 2 }; }

  _st(key) { const id = this._config[key]; return id ? this._hass?.states[id] : undefined; }

  _build() {
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${BASE_CSS}${this.css}</style>
      <ha-card class="${this._config.transparent ? "transparent" : ""}">
        <div class="wrap accent-${this.constructor.accent}" id="wrap">
          <div class="top">
            <div class="illus">${this.svg}</div>
            <div class="head">
              <div class="info">
                <div class="name" id="name"></div>
                <div class="status"><span class="dot"></span><span id="status"></span></div>
                <span class="badge" id="badge"></span>
              </div>
              <button class="toggle" id="toggle" hidden><ha-icon icon="mdi:power"></ha-icon></button>
            </div>
            <div class="stats" id="stats"></div>
          </div>
          <div class="controls" id="controls"></div>
        </div>
      </ha-card>`;
    const card = root.querySelector("ha-card");
    let holdTimer = null, held = false;
    card.addEventListener("pointerdown", () => { held = false; holdTimer = setTimeout(() => { held = true; this._action("hold_action"); }, 500); });
    card.addEventListener("pointerup", () => clearTimeout(holdTimer));
    card.addEventListener("pointerleave", () => clearTimeout(holdTimer));
    card.addEventListener("click", (ev) => {
      if (held) return;
      const ctl = ev.composedPath().find((el) => el.classList?.contains("ctl"));
      if (ctl) { if (!ctl.disabled) this.control(ctl.dataset.ctl); return; }
      const tile = ev.composedPath().find((el) => el.classList?.contains("tile"));
      if (tile?.dataset.entity) return this._moreInfo(tile.dataset.entity);
      this._action("tap_action");
    });
    root.getElementById("toggle").addEventListener("click", (ev) => { ev.stopPropagation(); this._onToggle(); });
  }

  _render() {
    if (!this._hass || !this.shadowRoot) return;
    const m = this.model();
    const root = this.shadowRoot;
    const wrap = root.getElementById("wrap");
    const keep = `wrap accent-${this.constructor.accent}`;
    wrap.className = [keep, m.active ? "active" : "idle", m.alert ? "alert" : "", m.unavailable ? "st-unavailable" : "", ...(m.cls || [])].filter(Boolean).join(" ");
    for (const [k, v] of Object.entries(m.vars || {})) wrap.style.setProperty(k, v);
    root.getElementById("name").textContent = this._config.name || m.name || "";
    root.getElementById("status").textContent = m.status;
    root.getElementById("badge").classList.toggle("warn", !!m.badge?.warn);
    root.getElementById("badge").innerHTML = m.badge ? `<ha-icon icon="${esc(m.badge.icon)}"></ha-icon>${esc(m.badge.text)}` : "";
    root.getElementById("stats").innerHTML = (m.tiles || []).filter(Boolean).map((t) =>
      `<div class="tile ${t.warn ? "warn" : ""}" ${t.entity ? `data-entity="${esc(t.entity)}"` : ""}><span class="val">${esc(t.val)}</span><span class="lbl"><ha-icon icon="${esc(t.icon)}"></ha-icon>${esc(t.lbl)}</span></div>`).join("");
    root.getElementById("controls").innerHTML = (m.controls || []).filter(Boolean).map((b) =>
      `<button class="ctl ${b.on ? "on" : ""} ${b.label ? "" : "icon-only"}" data-ctl="${esc(b.key)}" title="${esc(b.title || b.label || b.key)}" aria-label="${esc(b.title || b.label || b.key)}" ${b.disabled ? "disabled" : ""}><ha-icon icon="${esc(b.icon)}"></ha-icon>${b.label ? `<span>${esc(b.label)}</span>` : ""}</button>`).join("");
    this.afterRender(root, m);
    const tg = root.getElementById("toggle");
    const swId = this._toggleEntity();
    tg.hidden = !swId || this._config.show_toggle === false;
    if (swId) {
      const on = isOn(this._hass.states[swId]);
      tg.classList.toggle("on", on);
      tg.classList.toggle("confirm", this._arming);
      tg.querySelector("ha-icon").setAttribute("icon", this._arming ? "mdi:alert" : "mdi:power");
      tg.title = this._arming ? "Tap again to turn off" : on ? "Turn off" : "Turn on";
    }
  }

  _toggleEntity() { return this._config.switch || null; }

  _onToggle() {
    const id = this._toggleEntity();
    if (!id) return;
    const on = isOn(this._hass.states[id]);
    if (on && this._config.confirm_off && !this._arming) {
      this._arming = true; this._render();
      clearTimeout(this._armTimer);
      this._armTimer = setTimeout(() => { this._arming = false; this._render(); }, 3000);
      return;
    }
    this._arming = false;
    this._hass.callService("homeassistant", on ? "turn_off" : "turn_on", { entity_id: id });
  }

  _moreInfo(entityId) {
    this.dispatchEvent(new CustomEvent("hass-more-info", { bubbles: true, composed: true, detail: { entityId } }));
  }

  _action(which) {
    const def = which === "tap_action" ? { action: "more-info" } : { action: "none" };
    const a = this._config[which] || def;
    const main = a.entity || this._config.entity || this._config.switch;
    switch (a.action) {
      case "more-info": return main && this._moreInfo(main);
      case "toggle": return this._onToggle();
      case "navigate":
        history.pushState(null, "", a.navigation_path);
        return window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
      case "url": return window.open(a.url_path, "_blank");
      case "perform-action":
      case "call-service": {
        const [d, s] = String(a.perform_action || a.service || "").split(".");
        return d && s && this._hass.callService(d, s, a.data || a.service_data || {}, a.target);
      }
      default: return undefined;
    }
  }
}

const IL_CARDS = [];
const ilRegister = (tag, cls, name, description) => {
  if (!customElements.get(tag)) customElements.define(tag, cls);
  IL_CARDS.push({ type: tag, name, description, preview: false });
};
