/* ------------------------------------------------------------------ */
/* Aroma diffuser                                                      */
/* ------------------------------------------------------------------ */
class IlAromaDiffuserCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() {
    const c = this._config;
    return [c.entity, c.switch, c.power, c.light, c.remaining, c.problem];
  }

  get css() { return `
    .wrap { --c: var(--appliance-aroma-color, #9c7ce8); }
    .mist path { opacity: 0; transform-box: fill-box; transform-origin: 50% 100%; }
    .misting .mist path { animation: il-mist calc(3.6s / var(--mist, 1)) ease-out infinite; }
    .misting .mist path:nth-child(2) { animation-delay: calc(1.2s / var(--mist, 1)); }
    .misting .mist path:nth-child(3) { animation-delay: calc(2.4s / var(--mist, 1)); }
    .pulse .mist path { animation-iteration-count: 1; }
    .halo { opacity: 0; transition: opacity .6s; }
    .lit .halo { opacity: .85; }
    .ring { fill: #3a3f46; transition: fill .6s; }
    .lit .ring { fill: var(--glow, #ffb74d); filter: drop-shadow(0 0 4px var(--glow, #ffb74d)); }
    @keyframes il-mist {
      0% { opacity: 0; transform: translateY(6px) scale(.7); }
      30% { opacity: calc(.35 + var(--mist, 1) * .3); }
      100% { opacity: 0; transform: translateY(-34px) scale(1.5); }
    }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="ad-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#c9b79c"/><stop offset=".45" stop-color="#f3ead9"/><stop offset="1" stop-color="#b39f82"/></linearGradient>
      <radialGradient id="ad-halo" cx=".5" cy=".5" r=".5"><stop offset="0" style="stop-color: var(--glow, #ffb74d); stop-opacity: .55"/><stop offset="1" style="stop-color: var(--glow, #ffb74d); stop-opacity: 0"/></radialGradient>
    </defs>
    <ellipse class="halo" cx="60" cy="108" rx="48" ry="14" fill="url(#ad-halo)"/>
    <g class="mist" fill="#e8eef3">
      <path d="M60 56c-9-6-4-16 2-18 6-2 11 6 4 12 6 0 7 8 -6 6z"/>
      <path d="M54 54c-8-5-3-14 3-15 6-1 9 6 3 10 5 1 5 7-6 5z"/>
      <path d="M66 55c-7-6-2-14 4-14 5 0 8 6 2 10 5 1 4 7-6 4z"/>
    </g>
    <!-- diffuser body: ceramic cone -->
    <path d="M42 60 Q60 50 78 60 L90 112 Q60 122 30 112 Z" fill="url(#ad-body)" stroke="#a8977c" stroke-width="1"/>
    <path d="M38 80 Q60 90 82 80" stroke="#d8c8ad" stroke-width="2" fill="none"/>
    <path d="M34 96 Q60 106 86 96" stroke="#d8c8ad" stroke-width="2" fill="none"/>
    <ellipse cx="60" cy="59" rx="10" ry="3" fill="#7f6f58"/>
    <path class="ring" d="M30 112 Q60 122 90 112 L90 116 Q60 126 30 116 Z"/>
    <circle cx="60" cy="104" r="3" fill="#7f6f58"/>
  </svg>`; }

  _toggleEntity() { return this._config.switch || this._config.entity; }

  model() {
    const c = this._config;
    const main = this._st("entity"), sw = this._st("switch"), light = this._st("light");
    const watts = num(this._st("power"));
    const fanOn = isOn(main);
    const unavailable = !main || (BAD.includes(main.state) && !isOn(sw));
    const preset = main?.attributes?.preset_mode;
    const misting = fanOn || (main && BAD.includes(main.state) && watts != null && watts > (c.threshold ?? 1));
    const level = preset === "high" ? 1.6 : preset === "intermittent" ? .7 : 1;
    const rgb = light?.attributes?.rgb_color;
    const rem = this._st("remaining");
    const problem = isOn(this._st("problem"));
    const status = problem ? "Problem – check water" : unavailable ? (sw && !isOn(sw) ? "Socket off" : "Unavailable")
      : misting ? `Misting${preset ? ` · ${preset}` : ""}` : "Off";
    return {
      name: "Aroma Diffuser",
      active: !!misting, alert: problem, unavailable: unavailable && !misting,
      cls: [misting ? "misting" : "", isOn(light) ? "lit" : "", preset === "intermittent" ? "pulse" : ""],
      vars: { "--mist": String(level), "--glow": rgb ? `rgb(${rgb.join(",")})` : "#ffb74d" },
      status,
      tiles: [
        { icon: "mdi:weather-fog", val: preset ? preset[0].toUpperCase() + preset.slice(1) : fanOn ? "On" : "Off", lbl: "Mist", entity: c.entity },
        c.remaining && { icon: "mdi:timer-sand", val: BAD.includes(rem?.state) || !rem ? "—" : `${rem.state} ${rem.attributes.unit_of_measurement || ""}`.trim(), lbl: "Time left", entity: c.remaining },
        c.light && { icon: "mdi:lightbulb", val: isOn(light) ? "On" : "Off", lbl: "Mood light", entity: c.light },
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power },
      ],
    };
  }
}
ilRegister("il-aroma-diffuser-card", IlAromaDiffuserCard, "IL – Aroma diffuser",
  "Ceramic aroma diffuser with animated mist (follows preset), mood-light halo, timer and socket power.");
