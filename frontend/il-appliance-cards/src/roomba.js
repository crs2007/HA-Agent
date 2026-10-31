/* ------------------------------------------------------------------ */
/* iRobot Roomba (900-series silver / 600-series black)                */
/* ------------------------------------------------------------------ */
const IL_ROOMBA_TOPS = {
  /* 9xx: silver brushed plate, black camera panel, green CLEAN ring */
  "9": `
      <ellipse cx="60" cy="72" rx="50" ry="23" fill="url(#rb-silver)"/>
      <ellipse cx="60" cy="72" rx="50" ry="23" fill="none" stroke="#2b2e33" stroke-width="5"/>
      <ellipse cx="60" cy="72" rx="34" ry="15" fill="none" stroke="#c9ced4" stroke-width=".7"/>
      <ellipse cx="60" cy="72" rx="40" ry="18" fill="none" stroke="#c9ced4" stroke-width=".7"/>
      <path d="M47 84 L47 66 Q47 58 60 58 Q73 58 73 66 L73 84 Z" fill="#17191c"/>
      <rect x="55" y="60" width="10" height="5" rx="1.5" fill="#2e3237"/><circle cx="60" cy="62.5" r="1.6" fill="#5b6b7d"/>
      <ellipse class="ring" cx="60" cy="74" rx="5" ry="2.6" fill="#1f2226" stroke-width="1.4"/>
      <circle cx="52" cy="74" r="1.1" fill="#7d8590"/><circle cx="68" cy="74" r="1.1" fill="#7d8590"/>`,
  /* 6xx: black body, carry handle, silver CLEAN button */
  "6": `
      <ellipse cx="60" cy="72" rx="50" ry="23" fill="url(#rb-black)"/>
      <ellipse cx="60" cy="72" rx="50" ry="23" fill="none" stroke="#3a3e44" stroke-width="5"/>
      <ellipse cx="60" cy="71" rx="52.5" ry="24.5" fill="none" stroke="rgba(255,255,255,.22)" stroke-width=".8"/>
      <path d="M22 66 Q60 44 98 66" fill="none" stroke="#3a3e44" stroke-width="3.2" stroke-linecap="round"/>
      <ellipse cx="60" cy="72" rx="20" ry="9" fill="#1a1c1f" stroke="#33373c" stroke-width="1"/>
      <ellipse class="ring" cx="60" cy="72" rx="7" ry="3.4" fill="url(#rb-btn)" stroke-width="1.4"/>
      <text x="60" y="73.4" text-anchor="middle" font-size="2.6" font-family="sans-serif" fill="#55595e">CLEAN</text>
      <text x="60" y="86" text-anchor="middle" font-size="3.4" font-family="sans-serif" font-weight="700" fill="#8a8f96">iRobot</text>`,
};

class IlRoombaCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "", model: "971" }; }

  entities() {
    const c = this._config;
    return [c.entity, c.battery, c.bin_full, c.charging, c.missions, c.avg_mission, c.cleaning_time];
  }

  get css() { return `
    .wrap { --c: var(--appliance-roomba-color, #43a047); }
    .bot { transition: transform 1.2s ease-in-out; }
    .cleaning .bot { animation: il-wander 9s ease-in-out infinite; }
    .returning .bot { animation: il-return 3s ease-in-out infinite; }
    .brush { transform-box: fill-box; transform-origin: 50% 50%; }
    .cleaning .brush { animation: il-brush .35s linear infinite; }
    .ring { stroke: #3a3f46; }
    .cleaning .ring, .returning .ring { stroke: #4caf50; filter: drop-shadow(0 0 2px #4caf50); }
    .charging .ring { stroke: #ffb300; animation: il-breathe 2.4s ease-in-out infinite; }
    .error .ring { stroke: #f44336; animation: il-breathe .8s ease-in-out infinite; }
    .dock-led { fill: #3a3f46; }
    .docked .dock-led { fill: #4caf50; filter: drop-shadow(0 0 2px #4caf50); }
    .charging .dock-led { animation: il-breathe 2.4s ease-in-out infinite; }
    .dust circle { opacity: 0; }
    .cleaning .dust circle { animation: il-dust 1.6s ease-out infinite; }
    .cleaning .dust circle:nth-child(2) { animation-delay: .5s; }
    .cleaning .dust circle:nth-child(3) { animation-delay: 1s; }
    @keyframes il-wander { 0%, 100% { transform: translate(0, 8px); } 25% { transform: translate(-7px, 13px); } 50% { transform: translate(5px, 16px); } 75% { transform: translate(8px, 10px); } }
    @keyframes il-return { 0%, 100% { transform: translate(0, 10px); } 50% { transform: translate(0, 4px); } }
    @keyframes il-brush { to { transform: rotate(360deg); } }
    @keyframes il-breathe { 50% { opacity: .35; } }
    @keyframes il-dust { 0% { opacity: .8; transform: translate(0, 0); } 100% { opacity: 0; transform: translate(-6px, 4px); } }
  `; }

  get svg() {
    const series = String(this._config?.model || "971").trim()[0] === "6" ? "6" : "9";
    return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="rb-silver" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4f6f8"/><stop offset=".6" stop-color="#d7dce1"/><stop offset="1" stop-color="#b3bac2"/></linearGradient>
      <linearGradient id="rb-black" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c2f34"/><stop offset="1" stop-color="#16181b"/></linearGradient>
      <linearGradient id="rb-side" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3d4146"/><stop offset="1" stop-color="#15171a"/></linearGradient>
      <radialGradient id="rb-btn" cx=".4" cy=".35" r=".7"><stop offset="0" stop-color="#f1f3f5"/><stop offset="1" stop-color="#9ba2a9"/></radialGradient>
    </defs>
    <!-- Home base -->
    <g>
      <path d="M42 30 H78 L82 52 H38 Z" fill="#1d2023"/>
      <rect x="44" y="26" width="32" height="6" rx="3" fill="#2a2d31"/>
      <circle class="dock-led" cx="60" cy="38" r="1.8"/>
      <rect x="40" y="50" width="40" height="4" rx="1.5" fill="#14161a"/>
    </g>
    <ellipse cx="60" cy="108" rx="50" ry="10" fill="rgba(0,0,0,.28)"/>
    <g class="bot" style="transform: translate(0, 10px)">
      <!-- body side -->
      <path d="M10 72 V82 A50 23 0 0 0 110 82 V72 Z" fill="url(#rb-side)"/>
      <path d="M38 92 Q60 98 82 92 L82 86 Q60 92 38 86 Z" fill="#26292d" stroke="#3a3e44" stroke-width=".6"/>
      <path d="M44 89 H76 M44 91.5 H76" stroke="#3d4147" stroke-width=".7"/>
      ${IL_ROOMBA_TOPS[series]}
      <!-- side brush -->
      <g class="brush" stroke="#e8eaec" stroke-width="1.1" stroke-linecap="round">
        <path d="M22 92 l-12 3 M22 92 l7 -9 M22 92 l5 10"/><circle cx="22" cy="92" r="1.6" fill="#555a60" stroke="none"/>
      </g>
      <g class="dust" fill="#9e9e9e"><circle cx="12" cy="97" r="1"/><circle cx="16" cy="100" r=".8"/><circle cx="10" cy="93" r=".9"/></g>
    </g>
  </svg>`;
  }

  model() {
    const c = this._config;
    const v = this._st("entity");
    const raw = String(v?.state ?? "unavailable").toLowerCase();
    const unavailable = !v || BAD.includes(raw);
    const batt = num(this._st("battery"));
    const binFull = isOn(this._st("bin_full")) || v?.attributes?.bin_full === true;
    const charging = isOn(this._st("charging"));
    const cleaning = raw === "cleaning";
    const returning = raw === "returning";
    const docked = raw === "docked";
    const error = raw === "error";
    const LABEL = { cleaning: "Cleaning", docked: charging ? "Docked · charging" : "Docked", returning: "Returning to dock", paused: "Paused", idle: "Idle", error: "Error" };
    const avg = this._st("avg_mission");
    return {
      name: "Roomba",
      active: cleaning || returning, unavailable, alert: error || binFull,
      cls: [raw, charging ? "charging" : ""],
      status: unavailable ? "Unavailable" : (LABEL[raw] || raw) + (cleaning ? ` · ${since(v)}` : ""),
      badge: binFull ? { icon: "mdi:delete-alert", text: "Bin full", warn: true } : null,
      tiles: [
        c.battery && { icon: charging ? "mdi:battery-charging" : "mdi:battery", val: batt == null ? "—" : `${fmt(batt)} %`, lbl: "Battery", entity: c.battery, warn: batt != null && batt < 20 },
        { icon: "mdi:delete-variant", val: binFull ? "Full" : "OK", lbl: "Bin", entity: c.bin_full || c.entity, warn: binFull },
        c.missions && { icon: "mdi:counter", val: fmt(num(this._st("missions"))), lbl: "Missions", entity: c.missions },
        c.avg_mission && { icon: "mdi:timer-outline", val: avg && !BAD.includes(avg.state) ? `${fmt(num(avg))} ${avg.attributes.unit_of_measurement || "min"}` : "—", lbl: "Avg mission", entity: c.avg_mission },
      ],
      controls: unavailable ? [] : [
        cleaning ? { key: "pause", icon: "mdi:pause", label: "Pause" } : { key: "start", icon: "mdi:play", label: raw === "paused" ? "Resume" : "Clean" },
        { key: "dock", icon: "mdi:home-import-outline", label: "Dock", disabled: docked, on: returning },
      ],
    };
  }

  control(key) {
    const id = this._config.entity;
    const svc = { start: "start", pause: "pause", dock: "return_to_base" }[key];
    if (svc) this._call("vacuum", svc, { entity_id: id });
  }
}
ilRegister("il-roomba-card", IlRoombaCard, "IL – iRobot Roomba",
  "Roomba 9xx (silver) or 6xx (black) on its Home Base: wanders and spins its side brush while cleaning, ring colour follows charging / error.");
