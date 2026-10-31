/* ------------------------------------------------------------------ */
/* Samsung Galaxy Tab (wall/kiosk tablet) with a smart charger outlet  */
/* ------------------------------------------------------------------ */
class IlTabletCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["battery"]; }
  static getStubConfig() { return { battery: "" }; }

  entities() {
    const c = this._config;
    return [c.battery, c.battery_state, c.charger_type, c.switch];
  }

  get css() { return `
    .wrap { --c: var(--appliance-tablet-color, #43a047); }
    .bolt { opacity: 0; }
    .charging .bolt { opacity: 1; animation: il-tb-bolt 1.6s ease-in-out infinite; }
    .fill { transition: width .6s; }
    .low .fill { fill: #f44336; }
    .screen-art { transition: opacity .6s; }
    .hex { transform-box: fill-box; transform-origin: 50% 50%; animation: il-tb-hex 14s linear infinite; }
    @keyframes il-tb-bolt { 50% { opacity: .35; } }
    @keyframes il-tb-hex { to { transform: rotate(360deg); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="tb-back" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6a6d72"/><stop offset="1" stop-color="#3c3f43"/></linearGradient>
      <linearGradient id="tb-screen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb199"/><stop offset=".5" stop-color="#f48aa0"/><stop offset="1" stop-color="#ffd2b8"/></linearGradient>
      <clipPath id="tb-clip"><rect x="14" y="52" width="92" height="60" rx="2"/></clipPath>
    </defs>
    <ellipse cx="60" cy="124" rx="48" ry="4" fill="rgba(0,0,0,.22)"/>
    <!-- back of the tablet -->
    <g transform="rotate(-10 60 60)">
      <rect x="18" y="26" width="92" height="62" rx="6" fill="url(#tb-back)"/>
      <circle cx="100" cy="34" r="3" fill="#222" stroke="#555" stroke-width=".8"/>
      <text x="26" y="36" font-size="3.6" font-family="sans-serif" fill="#8b8e92" letter-spacing=".4">SAMSUNG</text>
    </g>
    <!-- front -->
    <rect x="10" y="48" width="100" height="68" rx="6" fill="#141517"/>
    <rect x="14" y="52" width="92" height="60" rx="2" fill="url(#tb-screen)"/>
    <g class="screen-art" clip-path="url(#tb-clip)" fill="none" stroke="#ffffff" stroke-opacity=".35">
      <path class="hex" d="M78 64 L92 72 L92 88 L78 96 L64 88 L64 72 Z" stroke-width="5"/>
      <path class="hex" d="M78 70 L87 75 L87 85 L78 90 L69 85 L69 75 Z" stroke-width="3"/>
      <circle cx="40" cy="96" r="30" stroke-width="7" stroke-opacity=".18"/>
    </g>
    <!-- battery widget on screen -->
    <rect x="20" y="58" width="34" height="12" rx="3" fill="rgba(0,0,0,.28)"/>
    <rect x="23" y="61" width="22" height="6" rx="1.5" fill="none" stroke="#fff" stroke-width=".9"/>
    <rect x="45.4" y="62.8" width="1.6" height="2.4" rx=".5" fill="#fff"/>
    <rect class="fill" x="24" y="62" height="4" rx="1" fill="#fff" style="width: calc(20px * var(--bat, .5))"/>
    <path class="bolt" d="M50 59.5 L47.5 64.6 H50 L48.6 68.5 L52.4 62.8 H49.8 Z" fill="#ffeb3b"/>
    <!-- S Pen -->
    <path d="M70 116 L98 92" stroke="#eceff1" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M98 92 L100.5 89.8" stroke="#b0bec5" stroke-width="1.6" stroke-linecap="round"/>
  </svg>`; }

  _toggleEntity() { return this._config.switch || null; }

  model() {
    const c = this._config;
    const b = this._st("battery");
    const st = this._st("battery_state");
    const sw = this._st("switch");
    const ct = this._st("charger_type");
    const pct = num(b);
    const unavailable = !b || BAD.includes(b.state);
    const state = String(st?.state ?? "").toLowerCase();
    const charging = state === "charging" || state === "full" && isOn(sw);
    const low = pct != null && pct <= (c.low ?? 20);
    const stateTxt = state ? state[0].toUpperCase() + state.slice(1).replace(/_/g, " ") : "—";
    return {
      name: "Tablet",
      active: charging, unavailable, alert: low && !charging,
      cls: [charging ? "charging" : "", low ? "low" : ""],
      vars: { "--bat": pct == null ? ".5" : String(Math.max(.04, Math.min(1, pct / 100))) },
      status: unavailable ? "Unavailable" : `${pct == null ? "—" : fmt(pct) + " %"} · ${stateTxt}`,
      tiles: [
        { icon: charging ? "mdi:battery-charging" : "mdi:battery", val: pct == null ? "—" : `${fmt(pct)} %`, lbl: "Battery", entity: c.battery, warn: low },
        c.battery_state && { icon: "mdi:battery-sync", val: stateTxt, lbl: "State", entity: c.battery_state },
        c.switch && { icon: "mdi:power-plug", val: isOn(sw) ? "On" : "Off", lbl: "Charger", entity: c.switch },
        c.charger_type && ct && !BAD.includes(ct.state) && ct.state !== "none" && { icon: "mdi:usb-c-port", val: ct.state.toUpperCase(), lbl: "Charger type", entity: c.charger_type },
      ],
    };
  }
}
ilRegister("il-tablet-card", IlTabletCard, "IL – Samsung tablet",
  "Galaxy Tab with S Pen: on-screen battery widget, charging bolt, and the smart charger outlet as power button.");
