/* ------------------------------------------------------------------ */
/* Israeli solar water heater (dud shemesh) with electric boost        */
/* ------------------------------------------------------------------ */
class IlSolarBoilerCard extends IlApplianceCardBase {
  static get accent() { return "heat"; }
  static get required() { return ["switch"]; }
  static getStubConfig() { return { switch: "", sun_entity: "sun.sun" }; }

  entities() {
    const c = this._config;
    return [c.switch, c.schedule_entity, c.sun_entity || "sun.sun", c.power, c.temperature];
  }

  get css() { return `
    .sun { transition: opacity .8s; opacity: calc(.15 + var(--sun, 0) * .85); }
    .sun-rays { transform-origin: 98px 18px; animation: il-spin 18s linear infinite; }
    .collector .glint { opacity: calc(var(--sun, 0) * .9); animation: il-glint 4s ease-in-out infinite; }
    .element { stroke: #6b7079; transition: stroke .6s; }
    .boost .element { stroke: #ff6a2a; filter: drop-shadow(0 0 3px #ff6a2a); animation: il-element 1.6s ease-in-out infinite; }
    .bubbles circle { opacity: 0; }
    .boost .bubbles circle { animation: il-bubble 2.4s ease-in infinite; }
    .boost .bubbles circle:nth-child(2) { animation-delay: .6s; }
    .boost .bubbles circle:nth-child(3) { animation-delay: 1.2s; }
    .boost .bubbles circle:nth-child(4) { animation-delay: 1.8s; }
    .water { fill: color-mix(in srgb, #2b9af9 calc(100% - var(--warm, 0) * 100%), #ff6a2a); transition: fill 1s; }
    @keyframes il-spin { to { transform: rotate(360deg); } }
    @keyframes il-glint { 0%, 100% { transform: translateX(-6px); } 50% { transform: translateX(10px); } }
    @keyframes il-element { 50% { opacity: .6; } }
    @keyframes il-bubble { 0% { opacity: 0; transform: translateY(0); } 25% { opacity: .9; } 100% { opacity: 0; transform: translateY(-14px); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="sb-tank" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".55" stop-color="#e3e7ec"/><stop offset="1" stop-color="#aeb6bf"/></linearGradient>
      <linearGradient id="sb-panel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1d3d6b"/><stop offset="1" stop-color="#0d2140"/></linearGradient>
      <linearGradient id="sb-glint" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <clipPath id="sb-clip"><path d="M14 112 L40 70 H96 L70 112 Z"/></clipPath>
    </defs>
    <!-- sun -->
    <g class="sun">
      <g class="sun-rays" stroke="#ffc107" stroke-width="2" stroke-linecap="round">
        <path d="M98 4v4M98 28v4M84 18h4M108 18h4M88 8l3 3M105 25l3 3M88 28l3-3M105 11l3-3"/>
      </g>
      <circle cx="98" cy="18" r="7" fill="#ffc107"/>
    </g>
    <!-- roof -->
    <path d="M2 128 L60 108 L118 128" fill="none" stroke="#b5574a" stroke-width="5" stroke-linejoin="round"/>
    <!-- tank (horizontal cylinder) -->
    <g>
      <rect x="20" y="40" width="80" height="26" rx="13" fill="url(#sb-tank)" stroke="#9aa3ad" stroke-width="1"/>
      <rect class="water" x="26" y="55" width="68" height="7" rx="3.5" opacity=".55"/>
      <ellipse cx="22" cy="53" rx="4" ry="13" fill="#cfd5dc" stroke="#9aa3ad" stroke-width=".8"/>
      <path d="M98 40.5a4 12.5 0 0 1 0 25" fill="none" stroke="#9aa3ad" stroke-width="1"/>
      <path d="M40 40v26M80 40v26" stroke="#8a929c" stroke-width="2.2" opacity=".7"/>
      <path d="M58 40v-6h4v6" fill="#9aa3ad"/>
      <path class="element" d="M30 58h50" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="5 2.5"/>
      <g class="bubbles" fill="#ffffff"><circle cx="38" cy="58" r="1.4"/><circle cx="52" cy="58" r="1.2"/><circle cx="64" cy="58" r="1.5"/><circle cx="76" cy="58" r="1.1"/></g>
      <rect x="84" y="62" width="8" height="5" rx="1.5" fill="#596069"/>
      <path d="M30 66 L24 78 M90 66 L96 78" stroke="#7a828c" stroke-width="2.4"/>
    </g>
    <!-- collector panel -->
    <g class="collector">
      <path d="M14 112 L40 70 H96 L70 112 Z" fill="url(#sb-panel)" stroke="#9aa3ad" stroke-width="1.5" stroke-linejoin="round"/>
      <g stroke="#3d6aa8" stroke-width="1" clip-path="url(#sb-clip)">
        <path d="M27 112 L53 70 M41 112 L67 70 M55 112 L81 70 M23 98 H87 M31 84 H93"/>
      </g>
      <rect class="glint" x="20" y="68" width="22" height="46" fill="url(#sb-glint)" clip-path="url(#sb-clip)"/>
      <path d="M40 70 L44 66 M96 70 L92 66" stroke="#7a828c" stroke-width="2"/>
    </g>
  </svg>`; }

  model() {
    const c = this._config;
    const sw = this._st("switch");
    const sun = this._hass.states[c.sun_entity || "sun.sun"];
    const elev = sun ? Number(sun.attributes.elevation) : NaN;
    const sunLvl = Number.isFinite(elev) ? Math.max(0, Math.min(1, elev / 60)) : 0;
    const unavailable = !sw || BAD.includes(sw.state);
    const boost = isOn(sw);
    const sched = this._st("schedule_entity");
    const temp = num(this._st("temperature"));
    const watts = num(this._st("power"));
    const warm = temp != null ? Math.max(0, Math.min(1, (temp - 25) / 35)) : boost ? .8 : sunLvl * .7;
    let status;
    if (unavailable) status = "Unavailable";
    else if (boost) status = `Electric boost · ${since(sw)}`;
    else if (sunLvl > 0.05) status = "Solar heating";
    else status = "Off";
    return {
      name: "Solar Boiler",
      active: boost, unavailable,
      cls: [boost ? "boost" : ""],
      vars: { "--sun": sunLvl.toFixed(2), "--warm": warm.toFixed(2) },
      status,
      badge: isOn(sched) ? { icon: "mdi:alarm", text: "Morning boost armed" } : null,
      tiles: [
        { icon: "mdi:lightning-bolt", val: boost ? "On" : "Off", lbl: "Electric boost", entity: c.switch },
        { icon: "mdi:history", val: since(sw), lbl: boost ? "Heating for" : "Off for", entity: c.switch },
        c.schedule_entity && { icon: "mdi:alarm", val: isOn(sched) ? "On" : "Off", lbl: "Morning boost", entity: c.schedule_entity },
        { icon: "mdi:weather-sunny", val: Number.isFinite(elev) ? `${fmt(elev)}°` : "—", lbl: "Sun elevation", entity: c.sun_entity || "sun.sun" },
        c.temperature && { icon: "mdi:thermometer", val: temp == null ? "—" : `${fmt(temp)} °C`, lbl: "Water temp", entity: c.temperature },
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts)} W`, lbl: "Power", entity: c.power },
      ],
    };
  }
}
ilRegister("il-solar-boiler-card", IlSolarBoilerCard, "IL – Solar water heater (dud shemesh)",
  "Rooftop solar collector and tank with electric-boost element, sun intensity and morning-boost schedule.");
