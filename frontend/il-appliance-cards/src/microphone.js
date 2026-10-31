/* ------------------------------------------------------------------ */
/* Studio condenser microphone (RODE NT1-style) on a shock mount       */
/* ------------------------------------------------------------------ */
class IlMicrophoneCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["switch"]; }
  static getStubConfig() { return { switch: "" }; }

  entities() {
    const c = this._config;
    return [c.switch, c.power, c.live_entity];
  }

  get css() { return `
    .wrap { --c: var(--appliance-mic-color, #e53935); }
    .gold { fill: #b8963e; transition: fill .4s; }
    .on .gold { fill: #ffd54f; filter: drop-shadow(0 0 3px #ffd54f); }
    .arcs path { opacity: 0; }
    .on .arcs path { animation: il-arc 1.8s ease-out infinite; }
    .on .arcs path:nth-child(2) { animation-delay: .6s; }
    .on .arcs path:nth-child(3) { animation-delay: 1.2s; }
    .live .arcs path { stroke: #ff5252; }
    .mesh { transition: opacity .4s; opacity: .55; }
    .on .mesh { opacity: .9; }
    @keyframes il-arc { 0% { opacity: .85; transform: translateX(0); } 100% { opacity: 0; transform: translateX(7px); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="mc-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8f8a80"/><stop offset=".35" stop-color="#e2ddd2"/><stop offset=".6" stop-color="#bdb7ab"/><stop offset="1" stop-color="#7d786f"/></linearGradient>
      <pattern id="mc-mesh" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 1.5 H3 M1.5 0 V3" stroke="#f2f0ea" stroke-width=".55"/></pattern>
      <radialGradient id="mc-pop" cx=".5" cy=".45" r=".6"><stop offset="0" stop-color="#2b2d30"/><stop offset="1" stop-color="#111214"/></radialGradient>
    </defs>
    <ellipse cx="62" cy="130" rx="34" ry="4" fill="rgba(0,0,0,.25)"/>
    <!-- pop filter + arm -->
    <path d="M30 70 Q30 92 34 102 L34 124" stroke="#1a1b1d" stroke-width="5" fill="none" stroke-linecap="round"/>
    <rect x="28" y="96" width="12" height="9" rx="2" fill="#26282b"/>
    <circle cx="32" cy="44" r="27" fill="url(#mc-pop)" stroke="#0c0d0e" stroke-width="3.5"/>
    <text x="32" y="47" text-anchor="middle" font-size="9" font-weight="800" font-family="sans-serif" fill="#3b3e42">RØDE</text>
    <!-- shock mount (back legs) -->
    <path d="M52 76 L46 126 M90 76 L96 126" stroke="#141516" stroke-width="2.6" stroke-linecap="round"/>
    <!-- mic body -->
    <rect x="58" y="56" width="26" height="62" rx="4" fill="url(#mc-body)"/>
    <rect x="61" y="118" width="20" height="6" rx="1.5" fill="#1b1c1e"/>
    <!-- capsule grille -->
    <path d="M56 58 V30 Q56 16 71 16 Q86 16 86 30 V58 Z" fill="#b9b4a8"/>
    <path class="mesh" d="M56 58 V30 Q56 16 71 16 Q86 16 86 30 V58 Z" fill="url(#mc-mesh)"/>
    <path d="M56 58 V30 Q56 16 71 16 Q86 16 86 30 V58 Z" fill="none" stroke="#8b867b" stroke-width="1"/>
    <circle class="gold" cx="64" cy="64" r="2.4"/>
    <!-- shock mount (front) -->
    <ellipse cx="71" cy="100" rx="22" ry="5" fill="none" stroke="#141516" stroke-width="2.6"/>
    <path d="M50 78 L92 100 M92 78 L50 100" stroke="#232427" stroke-width="1.1"/>
    <path d="M50 76 L50 104 M92 76 L92 104" stroke="#141516" stroke-width="2.8" stroke-linecap="round"/>
    <!-- sound arcs -->
    <g class="arcs" stroke="#ffd54f" stroke-width="1.8" fill="none" stroke-linecap="round">
      <path d="M92 30 Q97 37 92 44"/><path d="M98 26 Q105 37 98 48"/><path d="M104 22 Q113 37 104 52"/>
    </g>
  </svg>`; }

  model() {
    const c = this._config;
    const sw = this._st("switch");
    const unavailable = !sw || BAD.includes(sw.state);
    const on = isOn(sw);
    const live = isOn(this._st("live_entity"));
    const watts = num(this._st("power"));
    return {
      name: "Microphone",
      active: on, unavailable,
      cls: [on ? "on" : "", live ? "live" : ""],
      status: unavailable ? "Unavailable" : on ? (live ? "Live" : "Phantom power on") : "Off",
      badge: live ? { icon: "mdi:broadcast", text: "ON AIR" } : null,
      tiles: [
        { icon: "mdi:microphone", val: on ? "On" : "Off", lbl: "Mic power", entity: c.switch },
        { icon: "mdi:history", val: since(sw), lbl: on ? "On for" : "Off for", entity: c.switch },
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power },
      ],
    };
  }
}
ilRegister("il-microphone-card", IlMicrophoneCard, "IL – Studio microphone",
  "RODE NT1-style condenser mic with pop filter and shock mount; gold dot glows and sound arcs pulse while powered, ON AIR badge from an optional live entity.");
