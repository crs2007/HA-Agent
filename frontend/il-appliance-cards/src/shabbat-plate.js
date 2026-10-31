/* ------------------------------------------------------------------ */
/* Shabbat hot plate (plata)                                           */
/* ------------------------------------------------------------------ */
class IlShabbatPlateCard extends IlApplianceCardBase {
  static get accent() { return "heat"; }
  static get required() { return ["switch"]; }
  static getStubConfig() { return { switch: "", power: "" }; }

  entities() {
    const c = this._config;
    return [c.switch, c.power, c.energy, c.temperature, c.shabbat_entity, c.entry, c.exit];
  }

  get css() { return `
    .plate-glow { opacity: 0; transition: opacity .8s; }
    .heat .plate-glow { opacity: 1; animation: il-plate-glow 2.4s ease-in-out infinite; }
    .coil { stroke: #4a4f57; transition: stroke .8s; }
    .heat .coil { stroke: #ff5a2a; }
    .shimmer path { opacity: 0; }
    .heat .shimmer path { animation: il-shimmer 2.6s ease-in-out infinite; }
    .heat .shimmer path:nth-child(2) { animation-delay: .8s; }
    .heat .shimmer path:nth-child(3) { animation-delay: 1.6s; }
    .steam path { opacity: 0; transform-box: fill-box; transform-origin: 50% 100%; }
    .heat .steam path { animation: il-steam 3.2s ease-out infinite; }
    .heat .steam path:nth-child(2) { animation-delay: 1.1s; }
    .heat .steam path:nth-child(3) { animation-delay: 2.2s; }
    .led { fill: #3a3f46; }
    .on .led { fill: #ff3b30; filter: drop-shadow(0 0 3px #ff3b30); }
    .candle-flame { opacity: 0; transform-origin: 50% 100%; transform-box: fill-box; }
    .shabbat .candle-flame { opacity: 1; animation: il-flicker 1.4s ease-in-out infinite alternate; }
    @keyframes il-plate-glow { 50% { opacity: .65; } }
    @keyframes il-shimmer { 0% { opacity: 0; transform: translateY(4px); } 40% { opacity: .7; } 100% { opacity: 0; transform: translateY(-10px); } }
    @keyframes il-steam { 0% { opacity: 0; transform: translateY(6px) scaleX(.8); } 30% { opacity: .75; } 100% { opacity: 0; transform: translateY(-16px) scaleX(1.3); } }
    @keyframes il-flicker { from { transform: scale(1, 1); } to { transform: scale(.85, 1.12) translateX(.3px); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="pl-top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2f36"/><stop offset="1" stop-color="#15181d"/></linearGradient>
      <linearGradient id="pl-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9dde2"/><stop offset="1" stop-color="#9aa1aa"/></linearGradient>
      <radialGradient id="pl-glow" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="#ff6a2a" stop-opacity=".85"/><stop offset="1" stop-color="#ff6a2a" stop-opacity="0"/></radialGradient>
      <linearGradient id="pot" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8d949c"/><stop offset=".45" stop-color="#e8ebee"/><stop offset="1" stop-color="#7d838b"/></linearGradient>
    </defs>
    <!-- Shabbat candles -->
    <g>
      <rect x="10" y="22" width="5" height="22" rx="1" fill="#f3efe4"/><rect x="18" y="22" width="5" height="22" rx="1" fill="#f3efe4"/>
      <rect x="8" y="43" width="17" height="4" rx="1.5" fill="#c9a24a"/>
      <path class="candle-flame" d="M12.5 13c2 3 2.5 5 0 8-2.5-3-2-5 0-8z" fill="#ffb300"/>
      <path class="candle-flame" d="M20.5 13c2 3 2.5 5 0 8-2.5-3-2-5 0-8z" fill="#ffb300"/>
    </g>
    <!-- steam -->
    <g class="steam" stroke="#cfd8dc" stroke-width="2.2" fill="none" stroke-linecap="round">
      <path d="M48 46c-4-5 4-8 0-13"/><path d="M58 44c-4-5 4-8 0-13"/><path d="M88 52c-4-5 4-8 0-13"/>
    </g>
    <!-- heat shimmer over the bare part of the plate -->
    <g class="shimmer" stroke="#ff8a3d" stroke-width="1.6" fill="none" stroke-linecap="round">
      <path d="M22 84c-3-3 3-5 0-8"/><path d="M30 86c-3-3 3-5 0-8"/><path d="M104 86c-3-3 3-5 0-8"/>
    </g>
    <!-- pots -->
    <g>
      <rect x="36" y="56" width="34" height="34" rx="4" fill="url(#pot)"/>
      <rect x="33" y="53" width="40" height="6" rx="3" fill="#b8bec5"/>
      <rect x="50" y="48" width="6" height="5" rx="2" fill="#4a4f57"/>
      <rect x="28" y="64" width="8" height="3" rx="1.5" fill="#4a4f57"/><rect x="70" y="64" width="8" height="3" rx="1.5" fill="#4a4f57"/>
      <rect x="78" y="66" width="26" height="24" rx="3" fill="url(#pot)"/>
      <rect x="76" y="62" width="30" height="5" rx="2.5" fill="#b8bec5"/>
      <rect x="88" y="58" width="6" height="4" rx="2" fill="#4a4f57"/>
    </g>
    <!-- plate -->
    <ellipse class="plate-glow" cx="60" cy="96" rx="56" ry="14" fill="url(#pl-glow)"/>
    <rect x="8" y="90" width="104" height="12" rx="3" fill="url(#pl-top)"/>
    <path class="coil" d="M16 96h88" stroke-width="2" stroke-dasharray="7 3" fill="none"/>
    <rect x="12" y="102" width="96" height="16" rx="3" fill="url(#pl-body)"/>
    <circle class="led" cx="100" cy="110" r="2.6"/>
    <rect x="18" y="108" width="22" height="4" rx="2" fill="#7d838b"/>
    <rect x="16" y="118" width="8" height="5" rx="1.5" fill="#5f656d"/><rect x="96" y="118" width="8" height="5" rx="1.5" fill="#5f656d"/>
  </svg>`; }

  model() {
    const c = this._config;
    const sw = this._st("switch"), pw = this._st("power");
    const watts = num(pw);
    const thr = c.threshold ?? 20;
    const unavailable = !sw || BAD.includes(sw.state);
    const on = isOn(sw);
    const heating = on && (watts == null || watts > thr);
    const shabbat = isOn(this._st("shabbat_entity"));
    const status = unavailable ? "Unavailable" : heating ? "Heating" : on ? "On · idle" : "Off";
    const temp = num(this._st("temperature"));
    const entry = this._st("entry"), exit = this._st("exit");
    return {
      name: "Shabbat Plate",
      active: heating, unavailable,
      cls: [on ? "on" : "", heating ? "heat" : "", shabbat ? "shabbat" : ""],
      status: on && !heating ? status : heating ? `${status} · ${since(sw)}` : status,
      badge: shabbat ? { icon: "mdi:candle", text: "Shabbat mode" } : null,
      tiles: [
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts)} W`, lbl: "Power", entity: c.power },
        c.energy && { icon: "mdi:lightning-bolt-circle", val: `${fmt(num(this._st("energy")), 1)} kWh`, lbl: "Energy", entity: c.energy },
        c.temperature && { icon: "mdi:thermometer", val: temp == null ? "—" : `${fmt(temp)} °C`, lbl: "Device temp", entity: c.temperature, warn: temp != null && temp > (c.temperature_warn ?? 70) },
        (entry || exit) && { icon: "mdi:candle", val: `${entry?.state ?? "—"} → ${exit?.state ?? "—"}`, lbl: "Shabbat in / out", entity: c.entry || c.exit },
      ],
    };
  }
}
ilRegister("il-shabbat-plate-card", IlShabbatPlateCard, "IL – Shabbat hot plate",
  "Animated Shabbat hot plate (plata) with heat glow, steaming pots, candle-lighting times and Shabbat mode badge.");
