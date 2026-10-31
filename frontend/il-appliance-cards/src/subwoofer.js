/* ------------------------------------------------------------------ */
/* Subwoofer (Jamo-style black ash cabinet, front-firing woofer)       */
/* ------------------------------------------------------------------ */
class IlSubwooferCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["switch"]; }
  static getStubConfig() { return { switch: "" }; }

  entities() {
    const c = this._config;
    return [c.switch, c.power, c.energy, c.media_player, c.level];
  }

  get css() { return `
    .cone { transform-box: fill-box; transform-origin: 50% 50%; }
    .playing .cone { animation: il-thump calc(.46s / var(--beat, 1)) cubic-bezier(.3,0,.2,1) infinite; }
    .waves path { opacity: 0; }
    .playing .waves path { animation: il-wave 1.4s ease-out infinite; }
    .playing .waves path:nth-child(2) { animation-delay: .45s; }
    .playing .waves path:nth-child(3) { animation-delay: .9s; }
    .led { fill: #2a2d31; }
    .on .led { fill: #4fc3f7; filter: drop-shadow(0 0 2px #4fc3f7); }
    @keyframes il-thump { 0%, 100% { transform: scale(1); } 18% { transform: scale(1.07); } 40% { transform: scale(.985); } }
    @keyframes il-wave { 0% { opacity: .7; transform: translateX(0); } 100% { opacity: 0; transform: translateX(-6px); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="sw-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2d2f33"/><stop offset="1" stop-color="#17181b"/></linearGradient>
      <linearGradient id="sw-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#1f2124"/><stop offset="1" stop-color="#2b2d31"/></linearGradient>
      <pattern id="sw-grain" width="6" height="40" patternUnits="userSpaceOnUse"><path d="M1 0 Q2 20 1 40 M4 0 Q3 20 4 40" stroke="#ffffff" stroke-opacity=".035" fill="none"/></pattern>
      <radialGradient id="sw-cone" cx=".45" cy=".4" r=".6"><stop offset="0" stop-color="#e6e8ea"/><stop offset=".55" stop-color="#b9bdc2"/><stop offset="1" stop-color="#8c9197"/></radialGradient>
      <radialGradient id="sw-cap" cx=".4" cy=".35" r=".6"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#c3c7cc"/></radialGradient>
    </defs>
    <ellipse cx="60" cy="126" rx="44" ry="5" fill="rgba(0,0,0,.28)"/>
    <!-- cabinet -->
    <path d="M78 26 L102 18 L102 112 L78 122 Z" fill="url(#sw-side)"/>
    <path d="M78 26 L102 18 L102 112 L78 122 Z" fill="url(#sw-grain)"/>
    <path d="M14 22 L40 14 L102 18 L78 26 Z" fill="#34363a"/>
    <rect x="14" y="22" width="64" height="100" rx="2" fill="url(#sw-front)"/>
    <rect x="14" y="22" width="64" height="100" rx="2" fill="url(#sw-grain)"/>
    <!-- woofer -->
    <circle cx="46" cy="58" r="27" fill="#0d0e10"/>
    <circle cx="46" cy="58" r="24" fill="#1b1c1f" stroke="#2c2e32" stroke-width="2"/>
    <g class="cone">
      <circle cx="46" cy="58" r="19" fill="url(#sw-cone)"/>
      <circle cx="46" cy="58" r="9" fill="url(#sw-cap)"/>
    </g>
    <g fill="#3a3c40"><circle cx="21" cy="30" r="1.4"/><circle cx="70" cy="30" r="1.4"/><circle cx="21" cy="114" r="1.4"/><circle cx="70" cy="114" r="1.4"/></g>
    <circle class="led" cx="27" cy="36" r="1.5"/>
    <!-- bass port -->
    <circle cx="60" cy="100" r="10" fill="#0a0b0c" stroke="#26282b" stroke-width="2.4"/>
    <text x="64" y="118" font-size="5" font-family="sans-serif" fill="#a9adb2" letter-spacing=".2">Jamo</text>
    <rect x="20" y="122" width="6" height="3" rx="1" fill="#0d0e10"/><rect x="66" y="122" width="6" height="3" rx="1" fill="#0d0e10"/>
    <!-- sound waves -->
    <g class="waves" stroke="var(--c)" stroke-width="2" fill="none" stroke-linecap="round">
      <path d="M10 48 Q6 58 10 68"/><path d="M6 42 Q0 58 6 74"/><path d="M2 36 Q-5 58 2 80"/>
    </g>
  </svg>`; }

  model() {
    const c = this._config;
    const sw = this._st("switch");
    const mp = this._st("media_player");
    const watts = num(this._st("power"));
    const unavailable = !sw || BAD.includes(sw.state);
    const on = isOn(sw);
    const playing = on && (mp ? mp.state === "playing" : watts != null && watts > (c.threshold ?? 15));
    const lvl = this._st("level");
    const vol = Number(mp?.attributes?.volume_level);
    return {
      name: "Subwoofer",
      active: on, unavailable,
      cls: [on ? "on" : "", playing ? "playing" : ""],
      vars: { "--beat": Number.isFinite(vol) ? String(0.8 + vol * 0.6) : "1" },
      status: unavailable ? "Unavailable" : playing ? "Playing" + (mp?.attributes?.media_title ? ` · ${mp.attributes.media_title}` : "") : on ? "On · standby" : "Off",
      tiles: [
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power },
        c.energy && { icon: "mdi:lightning-bolt-circle", val: `${fmt(num(this._st("energy")), 1)} kWh`, lbl: "Energy", entity: c.energy },
        c.level && { icon: "mdi:tune-vertical", val: lvl && !BAD.includes(lvl.state) ? `${lvl.state} ${lvl.attributes.unit_of_measurement || ""}`.trim() : "—", lbl: "Sub level", entity: c.level },
        { icon: "mdi:history", val: since(sw), lbl: on ? "On for" : "Off for", entity: c.switch },
      ],
    };
  }
}
ilRegister("il-subwoofer-card", IlSubwooferCard, "IL – Subwoofer",
  "Jamo-style subwoofer cabinet: woofer cone pumps and bass waves radiate while the linked player is playing.");
