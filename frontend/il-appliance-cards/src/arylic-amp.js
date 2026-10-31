/* ------------------------------------------------------------------ */
/* Arylic A30+/A50+ streaming amp (silver box, black face, antennas)   */
/* ------------------------------------------------------------------ */
const IL_VU_COLS = 4;
const IL_VU_ROWS = 6;
const ilVuGrid = (x0, cls) => {
  let s = "";
  for (let col = 0; col < IL_VU_COLS; col++) for (let row = 0; row < IL_VU_ROWS; row++)
    s += `<circle class="${cls}" style="--r:${IL_VU_ROWS - 1 - row}; animation-delay:${(col * 0.13 + row * 0.04).toFixed(2)}s" cx="${x0 + col * 2.2}" cy="${84 + row * 2.2}" r=".65"/>`;
  return s;
};

class IlArylicAmpCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() {
    const c = this._config;
    return [c.entity, c.input, c.switch];
  }

  get css() { return `
    .wrap { --c: var(--appliance-arylic-color, #29b6f6); }
    .vu { fill: #4a4d52; }
    .awake .vu { fill: #9ea3a8; }
    .playing .vu { animation: il-ar-vu .7s ease-in-out infinite alternate; }
    .logo { fill: #7d8186; transition: fill .4s; }
    .awake .logo { fill: #e9ecef; }
    @keyframes il-ar-vu { 0% { fill: #4a4d52; } 60% { fill: var(--c); filter: drop-shadow(0 0 1px var(--c)); } 100% { fill: #9ea3a8; } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="ar-top" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6f7f8"/><stop offset=".6" stop-color="#d5d8db"/><stop offset="1" stop-color="#b9bdc1"/></linearGradient>
      <linearGradient id="ar-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#c3c7cb"/><stop offset="1" stop-color="#e6e8ea"/></linearGradient>
      <linearGradient id="ar-face" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a2c2f"/><stop offset="1" stop-color="#0d0e0f"/></linearGradient>
    </defs>
    <ellipse cx="62" cy="112" rx="52" ry="6" fill="rgba(0,0,0,.22)"/>
    <!-- antennas -->
    <rect x="22" y="24" width="4" height="46" rx="2" fill="#1a1b1d" transform="rotate(-4 24 70)"/>
    <rect x="66" y="16" width="4" height="46" rx="2" fill="#1a1b1d"/>
    <rect x="21" y="66" width="6" height="6" rx="1.5" fill="#2a2c2f"/><rect x="65" y="58" width="6" height="6" rx="1.5" fill="#2a2c2f"/>
    <!-- chassis: top, left side, face -->
    <path d="M28 66 L74 56 L112 70 L66 82 Z" fill="url(#ar-top)"/>
    <path d="M28 66 L66 82 L66 108 L28 92 Z" fill="url(#ar-side)"/>
    <path d="M66 82 L112 70 L112 94 L66 108 Z" fill="url(#ar-face)"/>
    <path d="M66 82 L112 70" stroke="#ffffff" stroke-opacity=".6" stroke-width=".6"/>
    <!-- face: logo + VU dot grids (skewed into the face plane) -->
    <g transform="matrix(1 -0.26 0 1 0 17.2)">
      <g>${ilVuGrid(70, "vu")}</g>
      <g>${ilVuGrid(101, "vu")}</g>
      <text class="logo" x="80" y="94" font-size="7" font-family="sans-serif" font-weight="300">Arylic</text>
    </g>
  </svg>`; }

  _toggleEntity() { return this._config.switch || null; }

  model() {
    const c = this._config;
    const mp = this._st("entity");
    const a = mp?.attributes || {};
    const st = String(mp?.state ?? "unavailable").toLowerCase();
    const offline = !mp || BAD.includes(st);
    const playing = st === "playing";
    const vol = Number(a.volume_level);
    const input = this._st("input");
    const src = input && !BAD.includes(input.state) ? input.state : a.source;
    const hasPower = !!(c.power_on || c.power_off);
    return {
      name: "Arylic Amp",
      active: playing, unavailable: offline && !hasPower,
      cls: [!offline && st !== "off" ? "awake" : "", playing ? "playing" : ""],
      status: offline ? (hasPower ? "Standby" : "Unavailable") : playing ? `Playing${a.media_title ? ` · ${a.media_title}` : ""}` : st === "paused" ? "Paused" : "Ready",
      tiles: [
        { icon: "mdi:volume-high", val: Number.isFinite(vol) && !offline ? `${Math.round(vol * 100)} %` : "—", lbl: "Volume", entity: c.entity },
        { icon: "mdi:import", val: offline ? "—" : src || "—", lbl: "Input", entity: c.input || c.entity },
      ],
      controls: [
        hasPower && (offline
          ? c.power_on && { key: "power_on", icon: "mdi:power", label: "Power on" }
          : c.power_off && { key: "power_off", icon: "mdi:power-sleep", label: "Standby" }),
        !offline && { key: "play", icon: playing ? "mdi:pause" : "mdi:play", title: playing ? "Pause" : "Play", on: playing },
        !offline && { key: "vol_down", icon: "mdi:volume-minus", title: "Volume down" },
        !offline && { key: "vol_up", icon: "mdi:volume-plus", title: "Volume up" },
      ],
    };
  }

  control(key) {
    const c = this._config;
    if (key === "power_on" || key === "power_off") return this._call("script", "turn_on", { entity_id: c[key] });
    const map = { play: "media_play_pause", vol_down: "volume_down", vol_up: "volume_up" };
    if (map[key]) this._call("media_player", map[key], { entity_id: c.entity });
  }
}
ilRegister("il-arylic-amp-card", IlArylicAmpCard, "IL – Arylic amp",
  "Arylic A30+/A50+ box with antennas: the two dot grids on the black face pulse as a VU meter while playing; Power on / Standby via scripts.");
