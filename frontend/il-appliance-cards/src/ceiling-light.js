/* ------------------------------------------------------------------ */
/* Round flush-mount ceiling light with black trim                     */
/* ------------------------------------------------------------------ */
class IlCeilingLightCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() { return [this._config.entity, this._config.power]; }

  get css() { return `
    .wrap { --c: var(--appliance-ceiling-light-color, #ffb300); }
    .lens { fill: #3a3d42; transition: fill .5s; }
    .lit .lens { fill: url(#cl-lens); }
    .beam { opacity: 0; transition: opacity .6s; }
    .lit .beam { opacity: calc(.25 + var(--bri, 1) * .55); }
    .halo { opacity: 0; transition: opacity .6s; }
    .lit .halo { opacity: calc(.35 + var(--bri, 1) * .6); animation: il-cl-breathe 5s ease-in-out infinite; }
    @keyframes il-cl-breathe { 50% { opacity: calc(.25 + var(--bri, 1) * .45); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <radialGradient id="cl-lens" cx=".45" cy=".4" r=".7"><stop offset="0" stop-color="#ffffff"/><stop offset=".7" style="stop-color: var(--lamp, #fff6e0)"/><stop offset="1" style="stop-color: var(--lamp, #ffe9b8)"/></radialGradient>
      <radialGradient id="cl-halo" cx=".5" cy=".5" r=".5"><stop offset="0" style="stop-color: var(--lamp, #fff3d6); stop-opacity: .9"/><stop offset="1" style="stop-color: var(--lamp, #fff3d6); stop-opacity: 0"/></radialGradient>
      <linearGradient id="cl-beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--lamp, #fff3d6); stop-opacity: .75"/><stop offset="1" style="stop-color: var(--lamp, #fff3d6); stop-opacity: 0"/></linearGradient>
      <linearGradient id="cl-trim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2d30"/><stop offset="1" stop-color="#0e0f10"/></linearGradient>
    </defs>
    <!-- ceiling -->
    <path d="M4 26 H116" stroke="rgba(127,127,127,.35)" stroke-width="1.2"/>
    <ellipse class="halo" cx="60" cy="40" rx="58" ry="26" fill="url(#cl-halo)"/>
    <!-- light cone into the room -->
    <path class="beam" d="M22 52 L2 136 H118 L98 52 Z" fill="url(#cl-beam)"/>
    <!-- fixture: black drum seen from below -->
    <path d="M14 36 Q14 26 60 26 Q106 26 106 36 V44 Q106 56 60 56 Q14 56 14 44 Z" fill="url(#cl-trim)"/>
    <ellipse cx="60" cy="44" rx="46" ry="12" fill="#1a1b1d"/>
    <ellipse class="lens" cx="60" cy="44.5" rx="42" ry="10.4"/>
    <ellipse cx="52" cy="41.5" rx="22" ry="4" fill="#ffffff" opacity=".18"/>
  </svg>`; }

  _toggleEntity() { return this._config.entity; }

  model() {
    const c = this._config;
    const l = this._st("entity");
    const unavailable = !l || BAD.includes(l.state);
    const on = isOn(l);
    const a = l?.attributes || {};
    const bri = Number(a.brightness);
    const pct = Number.isFinite(bri) ? Math.round(bri / 2.55) : null;
    const rgb = Array.isArray(a.rgb_color) ? a.rgb_color : a.color_temp_kelvin ? kelvinToRgb(a.color_temp_kelvin) : [255, 243, 214];
    const watts = num(this._st("power"));
    return {
      name: "Ceiling Light",
      active: on, unavailable,
      cls: [on ? "lit" : ""],
      vars: { "--lamp": `rgb(${rgb.join(",")})`, "--bri": pct == null ? "1" : (pct / 100).toFixed(2) },
      status: unavailable ? "Unavailable" : on ? `On${pct != null ? ` · ${pct}%` : ""}` : "Off",
      tiles: [
        { icon: "mdi:history", val: since(l), lbl: on ? "On for" : "Off for", entity: c.entity },
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power },
      ],
    };
  }
}
ilRegister("il-ceiling-light-card", IlCeilingLightCard, "IL – Round ceiling light",
  "Flush-mount round ceiling light with black trim: the diffuser glows and casts a cone of light in the lamp's colour.");
