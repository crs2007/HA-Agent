/* ------------------------------------------------------------------ */
/* RGB corner floor lamp (LED pole on a tripod)                        */
/* ------------------------------------------------------------------ */
const kelvinToRgb = (k) => {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return [r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))));
};

class IlFloorLampCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() { return [this._config.entity, this._config.power]; }

  get css() { return `
    .wrap { --c: var(--lamp, var(--ac-active)); }
    .illus { background: radial-gradient(circle at 50% 45%, rgba(127,127,127,.10), rgba(127,127,127,.03) 70%); }
    .glow { opacity: 0; transition: opacity .6s, fill .6s; }
    .lit .glow { opacity: calc(.25 + var(--bri, 1) * .75); }
    .tube { fill: #26282b; transition: fill .6s; }
    .lit .tube { fill: var(--lamp); filter: drop-shadow(0 0 3px var(--lamp)); }
    .lit.fx .glow, .lit.fx .tube { animation: il-hue 6s linear infinite; }
    @keyframes il-hue { to { filter: hue-rotate(360deg); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <radialGradient id="fl-glow" cx=".5" cy=".5" r=".5">
        <stop offset="0" style="stop-color: var(--lamp, #fff); stop-opacity: .85"/>
        <stop offset=".55" style="stop-color: var(--lamp, #fff); stop-opacity: .28"/>
        <stop offset="1" style="stop-color: var(--lamp, #fff); stop-opacity: 0"/>
      </radialGradient>
    </defs>
    <ellipse class="glow" cx="60" cy="62" rx="34" ry="62" fill="url(#fl-glow)"/>
    <!-- pole -->
    <rect x="56.5" y="8" width="7" height="110" rx="2" fill="#1b1c1e"/>
    <rect class="tube" x="59" y="12" width="2.4" height="104" rx="1.2"/>
    <rect x="55.5" y="5" width="9" height="6" rx="1.5" fill="#111213"/>
    <!-- tripod base -->
    <path d="M60 118 L34 132 M60 118 L86 132 M60 118 L60 128" stroke="#141516" stroke-width="4" stroke-linecap="round"/>
    <rect x="55" y="114" width="10" height="7" rx="2" fill="#111213"/>
  </svg>`; }

  _toggleEntity() { return this._config.entity; }

  _color(l) {
    const a = l?.attributes || {};
    if (Array.isArray(a.rgb_color)) return a.rgb_color;
    if (a.color_temp_kelvin) return kelvinToRgb(a.color_temp_kelvin);
    return [255, 214, 170];
  }

  model() {
    const c = this._config;
    const l = this._st("entity");
    const unavailable = !l || BAD.includes(l.state);
    const on = isOn(l);
    const bri = Number(l?.attributes?.brightness);
    const pct = Number.isFinite(bri) ? Math.round(bri / 2.55) : null;
    const rgb = this._color(l);
    const fx = l?.attributes?.effect;
    const animated = on && fx && !["off", "none", "Scene"].includes(fx);
    const a = l?.attributes || {};
    const colorTxt = !on ? "—" : a.color_mode === "color_temp" && a.color_temp_kelvin ? `${a.color_temp_kelvin} K`
      : `#${rgb.map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    const watts = num(this._st("power"));
    return {
      name: "Floor Lamp",
      active: on, unavailable,
      cls: [on ? "lit" : "", animated ? "fx" : ""],
      vars: { "--lamp": `rgb(${rgb.join(",")})`, "--bri": pct == null ? "1" : (pct / 100).toFixed(2) },
      status: unavailable ? "Unavailable" : on ? `On${pct != null ? ` · ${pct}%` : ""}${fx && fx !== "off" ? ` · ${fx}` : ""}` : "Off",
      tiles: [
        { icon: "mdi:brightness-6", val: on && pct != null ? `${pct} %` : "—", lbl: "Brightness", entity: c.entity },
        { icon: "mdi:palette", val: colorTxt, lbl: "Colour", entity: c.entity },
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power },
      ],
      controls: unavailable ? [] : [
        { key: "dim", icon: "mdi:brightness-4", title: "Dimmer", disabled: !on },
        { key: "bright", icon: "mdi:brightness-7", title: "Brighter" },
        ...(c.presets || [[255, 147, 41], [255, 0, 80], [0, 160, 255], [120, 255, 80]]).slice(0, 4).map((p, i) =>
          ({ key: `preset${i}`, icon: "mdi:circle", title: `rgb(${p.join(",")})`, swatch: p })),
      ],
    };
  }

  afterRender(root, m) {
    root.querySelectorAll(".ctl").forEach((b, i) => {
      const s = m.controls[i]?.swatch;
      if (s) b.querySelector("ha-icon").style.color = `rgb(${s.join(",")})`;
    });
  }

  control(key) {
    const id = this._config.entity;
    if (key === "dim") return this._call("light", "turn_on", { entity_id: id, brightness_step_pct: -20 });
    if (key === "bright") return this._call("light", "turn_on", { entity_id: id, brightness_step_pct: 20 });
    const i = Number(key.replace("preset", ""));
    const p = (this._config.presets || [[255, 147, 41], [255, 0, 80], [0, 160, 255], [120, 255, 80]])[i];
    if (p) this._call("light", "turn_on", { entity_id: id, rgb_color: p });
  }
}
ilRegister("il-floor-lamp-card", IlFloorLampCard, "IL – RGB corner floor lamp",
  "LED corner pole lamp on a tripod that glows in the light's real colour and brightness, with dim/brighten and colour presets.");
