/* ------------------------------------------------------------------ */
/* Ceiling fan with light: Nisko (straight blades, drum light) or      */
/* curved-blade model (cup light). Works with fan/light entities or    */
/* with RF speed / light-state sensors + scripts.                      */
/* ------------------------------------------------------------------ */
const IL_FAN_BLADES = {
  nisko: `<path d="M10 -6 L62 -7 Q66 -6 66 -2 L66 2 Q66 6 62 7 L10 6 Z"/>`,
  curve: `<path d="M8 -5 Q30 -16 64 -10 Q68 -9 66 -5 Q40 4 10 6 Z"/>`,
};
const IL_FAN_BODY = {
  nisko: `
    <rect x="49" y="36" width="22" height="12" rx="3" fill="url(#cf-white)"/>
    <rect x="49" y="42" width="22" height="1" fill="#c9a96e"/>
    <path class="lens" d="M49 48 H71 Q71 53 60 53 Q49 53 49 48 Z"/>`,
  curve: `
    <path d="M51 36 H69 L67 49 Q66 51 60 51 Q54 51 53 49 Z" fill="url(#cf-white)"/>
    <path class="lens" d="M53 49 Q53 56 60 56 Q67 56 67 49 Q66 51 60 51 Q54 51 53 49 Z"/>`,
};

class IlCeilingFanCard extends IlApplianceCardBase {
  static get accent() { return "cold"; }
  static get required() { return []; }
  static getStubConfig() { return { entity: "", light: "", model: "nisko" }; }

  setConfig(config) {
    if (!config?.entity && !config?.speed_sensor) throw new Error("Set either entity (fan.*) or speed_sensor");
    super.setConfig(config);
  }

  entities() {
    const c = this._config;
    return [c.entity, c.light, c.speed_sensor, c.light_sensor, c.power];
  }

  get css() { return `
    .rotor { transform-box: fill-box; transform-origin: 50% 50%; }
    .spinning .rotor { animation: il-cf-spin var(--spin, 1s) linear infinite; }
    .blades { fill: #e6e9ec; stroke: #8f969d; stroke-width: 1.4; }
    .spinning .blades { opacity: .55; }
    .disc { opacity: 0; }
    .spinning .disc { opacity: .35; }
    .lens { fill: #d6d9dc; transition: fill .5s; }
    .lit .lens { fill: #fff6dc; filter: drop-shadow(0 0 4px #ffe082); }
    .beam { opacity: 0; transition: opacity .6s; }
    .lit .beam { opacity: .55; }
    .air path { opacity: 0; }
    .spinning .air path { animation: il-cf-air 1.8s ease-out infinite; }
    .spinning .air path:nth-child(2) { animation-delay: .6s; }
    .spinning .air path:nth-child(3) { animation-delay: 1.2s; }
    @keyframes il-cf-spin { to { transform: rotate(360deg); } }
    @keyframes il-cf-air { 0% { opacity: 0; transform: translateY(0); } 30% { opacity: .55; } 100% { opacity: 0; transform: translateY(14px); } }
  `; }

  get svg() {
    const model = this._config?.model === "curve" ? "curve" : "nisko";
    const blade = IL_FAN_BLADES[model];
    return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="cf-white" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b9bec3"/><stop offset=".4" stop-color="#f7f8f9"/><stop offset="1" stop-color="#a9afb5"/></linearGradient>
      <linearGradient id="cf-beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe9a8" stop-opacity=".8"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/></linearGradient>
    </defs>
    <path d="M4 10 H116" stroke="rgba(127,127,127,.35)" stroke-width="1.2"/>
    <path class="beam" d="M50 54 L22 136 H98 L70 54 Z" fill="url(#cf-beam)"/>
    <!-- canopy + downrod -->
    <path d="M51 10 H69 Q69 17 60 17 Q51 17 51 10 Z" fill="url(#cf-white)"/>
    <rect x="58.2" y="16" width="3.6" height="22" fill="url(#cf-white)"/>
    <!-- rotor in perspective (blade plane tilted) -->
    <g transform="translate(60 40) scale(1 .28)">
      <ellipse class="disc" cx="0" cy="0" rx="66" ry="66" fill="#c9ced3"/>
      <g class="rotor"><circle cx="0" cy="0" r="68" fill="none"/><g class="blades">
        <g>${blade}</g><g transform="rotate(120)">${blade}</g><g transform="rotate(240)">${blade}</g>
      </g></g>
    </g>
    ${IL_FAN_BODY[model]}
    <!-- air flow -->
    <g class="air" stroke="var(--c)" stroke-width="1.3" fill="none" stroke-linecap="round">
      <path d="M24 70 q3 4 0 8"/><path d="M96 70 q-3 4 0 8"/><path d="M60 80 q3 4 0 8"/>
    </g>
  </svg>`;
  }

  _toggleEntity() { return null; }

  _levels() {
    const c = this._config;
    if (c.entity) {
      const f = this._st("entity");
      const on = isOn(f);
      const pct = Number(f?.attributes?.percentage);
      const frac = on ? (Number.isFinite(pct) && pct > 0 ? pct / 100 : .5) : 0;
      const step = Number(f?.attributes?.percentage_step) || 33.33;
      return { on, frac, label: on ? (Number.isFinite(pct) ? `Level ${Math.max(1, Math.round(pct / step))}` : "On") : "Off", unavailable: !f || BAD.includes(f.state) };
    }
    const s = this._st("speed_sensor");
    const raw = String(s?.state ?? "unavailable").toLowerCase();
    const lvl = Number(raw);
    const max = c.max_level || 6;
    const on = Number.isFinite(lvl) ? lvl > 0 : !["off", ...BAD].includes(raw);
    return { on, frac: on ? Math.min(1, (Number.isFinite(lvl) ? lvl : max / 2) / max) : 0, label: on ? `Level ${raw}` : "Off", unavailable: !s || BAD.includes(raw) };
  }

  _lightOn() {
    const c = this._config;
    if (c.light) return isOn(this._st("light"));
    return String(this._st("light_sensor")?.state ?? "").toLowerCase() === "on";
  }

  model() {
    const c = this._config;
    const fan = this._levels();
    const lit = this._lightOn();
    const watts = num(this._st("power"));
    const spin = fan.on ? Math.max(.28, 1.6 - 1.3 * fan.frac) : 1;
    const hasLight = !!(c.light || c.light_sensor || c.light_script);
    const hasFanCtl = !!(c.entity || c.fan_on_script || c.fan_off_script);
    return {
      name: "Ceiling Fan",
      active: fan.on || lit, unavailable: fan.unavailable,
      cls: [fan.on ? "spinning" : "", lit ? "lit" : ""],
      vars: { "--spin": `${spin.toFixed(2)}s` },
      status: fan.unavailable ? "Unavailable" : [fan.on ? `Fan ${fan.label.toLowerCase()}` : "Fan off", hasLight ? (lit ? "light on" : "light off") : ""].filter(Boolean).join(" · "),
      tiles: [
        { icon: "mdi:fan", val: fan.label, lbl: "Fan", entity: c.entity || c.speed_sensor },
        hasLight && { icon: "mdi:lightbulb", val: lit ? "On" : "Off", lbl: "Light", entity: c.light || c.light_sensor },
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power },
      ],
      controls: [
        hasLight && { key: "light", icon: "mdi:lightbulb", label: "Light", on: lit },
        hasFanCtl && { key: "fan", icon: "mdi:fan", label: "Fan", on: fan.on },
        c.entity && { key: "slower", icon: "mdi:fan-minus", title: "Slower", disabled: !fan.on },
        c.entity && { key: "faster", icon: "mdi:fan-plus", title: "Faster" },
      ],
    };
  }

  control(key) {
    const c = this._config;
    const fanOn = this._levels().on;
    if (key === "light") {
      if (c.light) return this._call("light", "toggle", { entity_id: c.light });
      if (c.light_script) return this._call("script", "turn_on", { entity_id: c.light_script });
    }
    if (key === "fan") {
      if (c.entity) return this._call("fan", "toggle", { entity_id: c.entity });
      const s = fanOn ? c.fan_off_script : c.fan_on_script;
      if (s) return this._call("script", "turn_on", { entity_id: s });
    }
    if (key === "slower" && c.entity) return this._call("fan", "decrease_speed", { entity_id: c.entity });
    if (key === "faster" && c.entity) return this._call("fan", fanOn ? "increase_speed" : "turn_on", { entity_id: c.entity });
  }
}
ilRegister("il-ceiling-fan-card", IlCeilingFanCard, "IL – Ceiling fan with light",
  "Nisko-style (straight blades, drum light) or curved-blade ceiling fan: blades spin in perspective at the real speed, light glows; fan/light entities or RF sensors + scripts.");
