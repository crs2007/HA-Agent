/* ------------------------------------------------------------------ */
/* Automatic air freshener (AirWick Freshmatic-style) on an ESP relay  */
/* ------------------------------------------------------------------ */
const IL_PUFF_MS = 12000;

class IlAirwickCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["button"]; }
  static getStubConfig() { return { button: "" }; }

  entities() {
    const c = this._config;
    return [c.button, c.status, c.automation];
  }

  get css() { return `
    .wrap { --c: var(--appliance-airwick-color, #66bb6a); }
    .cloud path { opacity: 0; transform-box: fill-box; transform-origin: 0% 50%; }
    .puff .cloud path { animation: il-aw-puff 2.4s ease-out 2; }
    .puff .cloud path:nth-child(2) { animation-delay: .25s; }
    .puff .cloud path:nth-child(3) { animation-delay: .5s; }
    .nozzle { fill: #6e7378; }
    .puff .nozzle { fill: var(--c); }
    .armed .led { fill: var(--c); filter: drop-shadow(0 0 2px var(--c)); animation: il-aw-led 3s ease-in-out infinite; }
    .led { fill: #c9cdd1; }
    @keyframes il-aw-puff { 0% { opacity: 0; transform: translate(0, 0) scale(.4); } 25% { opacity: .85; } 100% { opacity: 0; transform: translate(22px, -10px) scale(1.6); } }
    @keyframes il-aw-led { 50% { opacity: .3; } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="aw-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d9dcdf"/><stop offset=".35" stop-color="#ffffff"/><stop offset=".75" stop-color="#eef0f2"/><stop offset="1" stop-color="#c3c7cb"/></linearGradient>
    </defs>
    <ellipse cx="54" cy="130" rx="22" ry="3.5" fill="rgba(0,0,0,.22)"/>
    <!-- scent cloud -->
    <g class="cloud" fill="#e3f2e5">
      <path d="M66 40c4-6 12-5 13 1 6-1 8 6 3 8 2 5-5 7-8 4-4 4-11 1-9-4-4-2-3-8 1-9z"/>
      <path d="M72 34c3-4 9-3 10 1 4 0 5 4 2 6 1 4-4 5-6 2-3 3-8 0-6-3-3-2-2-6 0-6z"/>
      <path d="M70 46c3-4 9-3 10 1 4 0 5 4 2 6 1 4-4 5-6 2-3 3-8 0-6-3-3-2-2-6 0-6z"/>
    </g>
    <!-- tall body, slanted top -->
    <path d="M36 18 Q38 12 46 13 L70 22 Q74 24 73 30 L70 70 L76 120 Q76 128 66 128 H42 Q32 128 32 120 L38 70 L35 26 Q34 20 36 18 Z" fill="url(#aw-body)" stroke="#c4c8cc" stroke-width=".8"/>
    <path d="M38 70 Q54 74 70 70" fill="none" stroke="#cfd3d7" stroke-width="1"/>
    <!-- spray window -->
    <path d="M48 32 Q54 26 58 34 Q62 46 54 50 Q46 50 46 42 Q46 36 48 32 Z" fill="#e7eaed" stroke="#cdd1d5" stroke-width=".8"/>
    <path class="nozzle" d="M52 36 Q56 34 57 40 Q57 46 53 46 Q50 45 50 41 Q50 37 52 36 Z"/>
    <!-- embossed grass -->
    <g stroke="#d6dadd" stroke-width=".8" fill="none" stroke-linecap="round">
      <path d="M40 126 Q41 104 39 90"/><path d="M45 126 Q46 100 48 86"/><path d="M52 126 Q50 106 53 92"/><path d="M60 126 Q61 102 58 88"/><path d="M66 126 Q65 108 68 94"/><path d="M71 126 Q70 112 71 100"/>
    </g>
    <circle class="led" cx="54" cy="64" r="1.6"/>
  </svg>`; }

  _toggleEntity() { return null; }

  _nextRun() {
    const times = this._config.schedule || [];
    if (!times.length) return null;
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    const list = times.map((t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + (m || 0); }).sort((a, b) => a - b);
    const next = list.find((m) => m > mins) ?? list[0];
    return `${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}${next <= mins ? " (tomorrow)" : ""}`;
  }

  model() {
    const c = this._config;
    const btn = this._st("button");
    const conn = this._st("status");
    const auto = this._st("automation");
    const lastTs = btn && !BAD.includes(btn.state) ? new Date(btn.state).getTime() : NaN;
    const ago = Date.now() - lastTs;
    const puff = Number.isFinite(ago) && ago >= 0 && ago < IL_PUFF_MS;
    if (puff) { clearTimeout(this._puffTimer); this._puffTimer = setTimeout(() => { this._sig = null; if (this._hass) this.hass = this._hass; }, IL_PUFF_MS - ago + 50); }
    const offline = conn ? conn.state !== "on" : !btn || BAD.includes(btn.state) && !Number.isFinite(lastTs);
    const armed = auto ? isOn(auto) : true;
    const agoTxt = Number.isFinite(lastTs) ? since({ last_changed: btn.state }) : null;
    const lastTxt = agoTxt == null ? "—" : agoTxt === "now" ? "Just now" : `${agoTxt} ago`;
    return {
      name: "Air Freshener",
      active: puff, unavailable: !btn,
      alert: offline,
      cls: [puff ? "puff" : "", armed && !offline ? "armed" : ""],
      status: offline ? "Offline" : puff ? "Spraying" : armed ? "Auto" : "Manual only",
      tiles: [
        { icon: "mdi:spray", val: lastTxt, lbl: "Last spray", entity: c.button },
        c.schedule && { icon: "mdi:clock-outline", val: armed ? this._nextRun() : "Paused", lbl: "Next spray", entity: c.automation },
        c.status && { icon: "mdi:wifi", val: offline ? "Offline" : "Online", lbl: "Device", entity: c.status, warn: offline },
      ],
      controls: [
        { key: "spray", icon: "mdi:spray", label: "Spray now", disabled: offline },
        c.automation && { key: "auto", icon: armed ? "mdi:timer-outline" : "mdi:timer-off-outline", label: armed ? "Auto on" : "Auto off", on: armed },
      ],
    };
  }

  control(key) {
    const c = this._config;
    if (key === "spray") return this._call("button", "press", { entity_id: c.button });
    if (key === "auto" && c.automation) return this._call("automation", isOn(this._st("automation")) ? "turn_off" : "turn_on", { entity_id: c.automation });
  }
}
ilRegister("il-airwick-card", IlAirwickCard, "IL – Automatic air freshener",
  "AirWick-style freshener: puffs a scent cloud when it sprays, shows last / next spray, Spray now and automation on/off.");
