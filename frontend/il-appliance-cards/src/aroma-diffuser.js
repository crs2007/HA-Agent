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
    .ring { stroke: #e3dfdc; transition: stroke .6s; }
    .lit .ring { stroke: var(--glow, #ffb74d); filter: drop-shadow(0 0 3px var(--glow, #ffb74d)); }
    .inner-glow { opacity: 0; transition: opacity .6s; }
    .lit .inner-glow { opacity: .35; }
    .btn-mist { stroke: #c9c4bf; }
    .misting .btn-mist { stroke: #ff9100; filter: drop-shadow(0 0 2px #ff9100); }
    .btn-light { stroke: #c9c4bf; }
    .lit .btn-light { stroke: #ff9100; filter: drop-shadow(0 0 2px #ff9100); }
    @keyframes il-mist {
      0% { opacity: 0; transform: translateY(6px) scale(.7); }
      30% { opacity: calc(.35 + var(--mist, 1) * .3); }
      100% { opacity: 0; transform: translateY(-20px) scale(1.5); }
    }
  `; }

  get svg() {
    const wood = (this._config?.finish || "wood") === "wood";
    const body = wood
      ? `<radialGradient id="ad-body" cx=".38" cy=".38" r=".8"><stop offset="0" stop-color="#ecd2a8"/><stop offset=".6" stop-color="#d8b07a"/><stop offset="1" stop-color="#b4864f"/></radialGradient>`
      : `<radialGradient id="ad-body" cx=".38" cy=".38" r=".75"><stop offset="0" stop-color="#ffffff"/><stop offset=".65" stop-color="#f1efed"/><stop offset="1" stop-color="#cfcbc7"/></radialGradient>`;
    const grain = wood ? `
    <g clip-path="url(#ad-clip)" fill="none" stroke="#a87443" stroke-opacity=".38" stroke-width=".9">
      <path d="M30 70 Q46 64 52 76 Q58 90 80 84 Q92 80 100 86"/><path d="M24 84 Q40 76 50 90 Q60 104 84 96 Q94 92 102 100"/>
      <path d="M36 60 Q50 58 56 66 Q64 76 86 70"/><path d="M22 100 Q38 94 48 106 Q58 116 90 110"/>
      <path d="M58 34 Q56 46 62 56 Q70 66 88 64" stroke-opacity=".25"/><path d="M40 112 Q52 104 70 112" stroke-opacity=".3"/>
    </g>` : "";
    return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      ${body}
      <radialGradient id="ad-halo" cx=".5" cy=".5" r=".5"><stop offset="0" style="stop-color: var(--glow, #ffb74d); stop-opacity: .55"/><stop offset="1" style="stop-color: var(--glow, #ffb74d); stop-opacity: 0"/></radialGradient>
      <clipPath id="ad-clip"><path d="M56 30 Q55 50 40 62 Q20 76 22 96 Q24 114 60 116 Q96 114 98 96 Q100 76 80 62 Q65 50 64 30 Z"/></clipPath>
    </defs>
    <ellipse class="halo" cx="60" cy="96" rx="52" ry="26" fill="url(#ad-halo)"/>
    <ellipse cx="60" cy="118" rx="36" ry="4" fill="rgba(0,0,0,.22)"/>
    <g class="mist" fill="#e8eef3">
      <path d="M60 32c-9-6-4-16 2-18 6-2 11 6 4 12 6 0 7 8 -6 6z"/>
      <path d="M54 30c-8-5-3-14 3-15 6-1 9 6 3 10 5 1 5 7-6 5z"/>
      <path d="M66 31c-7-6-2-14 4-14 5 0 8 6 2 10 5 1 4 7-6 4z"/>
    </g>
    <!-- onion-shaped ceramic body with a narrow spout -->
    <path d="M56 30 Q55 50 40 62 Q20 76 22 96 Q24 114 60 116 Q96 114 98 96 Q100 76 80 62 Q65 50 64 30 Z" fill="url(#ad-body)" stroke="#c4bfba" stroke-width=".8"/>
    ${grain}
    <ellipse class="inner-glow" cx="60" cy="104" rx="40" ry="12" fill="var(--glow, #ffb74d)" clip-path="url(#ad-clip)"/>
    <ellipse cx="60" cy="30" rx="4" ry="1.4" fill="#d9d5d1" stroke="#c4bfba" stroke-width=".6"/>
    <!-- seam light -->
    <path class="ring" d="M22.6 89 Q60 97 97.4 89" fill="none" stroke-width="1.3"/>
    <!-- LIGHT / MIST buttons + timer marks -->
    <g font-family="sans-serif" font-size="2.6" fill="#8d8781" text-anchor="middle">
      <text x="49" y="94.5">1H</text><text x="56" y="94.5">3H</text><text x="64" y="94.5">6H</text><text x="71" y="94.5">ON</text>
    </g>
    <rect class="btn-light" x="45" y="96" width="14" height="5" rx="2.5" fill="#f4f2f0" stroke-width="1"/>
    <rect class="btn-mist" x="61" y="96" width="14" height="5" rx="2.5" fill="#f4f2f0" stroke-width="1"/>
    <g font-family="sans-serif" font-size="2.4" font-weight="700" fill="#b0aaa4" text-anchor="middle"><text x="52" y="99.4">LIGHT</text><text x="68" y="99.4">MIST</text></g>
    <rect x="36" y="114" width="6" height="2.5" rx="1" fill="#bdb8b3"/><rect x="78" y="114" width="6" height="2.5" rx="1" fill="#bdb8b3"/>
  </svg>`;
  }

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
      controls: [
        c.script && { key: "activate", icon: "mdi:creation", label: "Activate aroma" },
      ],
    };
  }

  control(key) {
    if (key === "activate" && this._config.script) this._call("script", "turn_on", { entity_id: this._config.script });
  }
}
ilRegister("il-aroma-diffuser-card", IlAromaDiffuserCard, "IL – Aroma diffuser",
  "Ceramic aroma diffuser with animated mist (follows preset), mood-light halo, timer and socket power.");
