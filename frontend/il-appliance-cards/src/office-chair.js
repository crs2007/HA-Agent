/* ------------------------------------------------------------------ */
/* Mesh office chair with an occupancy / pressure sensor               */
/* ------------------------------------------------------------------ */
class IlOfficeChairCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() {
    const c = this._config;
    return [c.entity, c.battery];
  }

  get css() { return `
    .wrap { --c: var(--appliance-chair-color, #26a69a); }
    .seat { transition: transform .5s cubic-bezier(.3,1.6,.5,1); transform-box: fill-box; transform-origin: 50% 100%; }
    .seated .seat { transform: scaleY(.82); }
    .back { transition: transform .6s ease; transform-box: fill-box; transform-origin: 50% 100%; }
    .seated .back { transform: rotate(-3deg); }
    .glow { opacity: 0; transition: opacity .5s; }
    .seated .glow { opacity: 1; animation: il-ch-glow 3s ease-in-out infinite; }
    .stretch .glow { animation-duration: 1s; }
    @keyframes il-ch-glow { 50% { opacity: .45; } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <pattern id="ch-mesh" width="3" height="2.4" patternUnits="userSpaceOnUse"><path d="M0 1.2 H3" stroke="#a88f6a" stroke-width=".5"/><path d="M1.5 0 V2.4" stroke="#c9b48f" stroke-width=".35"/></pattern>
      <linearGradient id="ch-mesh-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#efe3cc"/><stop offset="1" stop-color="#c9b28c"/></linearGradient>
      <linearGradient id="ch-frame" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#a9adb1"/><stop offset=".5" stop-color="#e3e5e7"/><stop offset="1" stop-color="#8f9397"/></linearGradient>
      <linearGradient id="ch-seat" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cdbba4"/><stop offset="1" stop-color="#9f8d76"/></linearGradient>
      <radialGradient id="ch-glow" cx=".5" cy=".5" r=".5"><stop offset="0" style="stop-color: var(--c); stop-opacity: .5"/><stop offset="1" style="stop-color: var(--c); stop-opacity: 0"/></radialGradient>
    </defs>
    <ellipse class="glow" cx="60" cy="72" rx="50" ry="56" fill="url(#ch-glow)"/>
    <ellipse cx="60" cy="130" rx="40" ry="4" fill="rgba(0,0,0,.22)"/>
    <!-- mesh back -->
    <g class="back">
      <path d="M44 16 Q66 10 86 14 Q90 40 84 72 L56 76 Q46 46 44 16 Z" fill="url(#ch-mesh-bg)"/>
      <path d="M44 16 Q66 10 86 14 Q90 40 84 72 L56 76 Q46 46 44 16 Z" fill="url(#ch-mesh)"/>
      <path d="M44 16 Q66 10 86 14 Q90 40 84 72 L56 76 Q46 46 44 16 Z" fill="none" stroke="#b9a483" stroke-width="1.6"/>
      <path d="M86 14 Q93 44 86 80" fill="none" stroke="url(#ch-frame)" stroke-width="3" stroke-linecap="round"/>
    </g>
    <!-- arms -->
    <path d="M34 64 Q36 76 42 84" fill="none" stroke="url(#ch-frame)" stroke-width="3.2" stroke-linecap="round"/>
    <rect x="24" y="60" width="22" height="5" rx="2.5" fill="#4a4d51"/>
    <path d="M84 66 Q86 76 82 84" fill="none" stroke="url(#ch-frame)" stroke-width="3.2" stroke-linecap="round"/>
    <rect x="74" y="62" width="22" height="5" rx="2.5" fill="#4a4d51"/>
    <!-- seat -->
    <path class="seat" d="M32 82 Q34 76 48 76 H82 Q92 76 90 82 L86 90 Q60 94 36 90 Z" fill="url(#ch-seat)"/>
    <rect x="42" y="90" width="40" height="5" rx="2" fill="#2f3235"/>
    <path d="M36 96 H48" stroke="#2f3235" stroke-width="2.4" stroke-linecap="round"/>
    <!-- gas lift + star base -->
    <rect x="58.5" y="95" width="5" height="17" rx="1.5" fill="#1f2124"/>
    <g fill="url(#ch-frame)">
      <path d="M61 112 L28 120 L30 123 L61 116 Z"/><path d="M61 112 L94 120 L92 123 L61 116 Z"/>
      <path d="M61 112 L44 126 L47 128 L62 116 Z"/><path d="M61 112 L78 126 L75 128 L60 116 Z"/>
      <path d="M61 112 L61 128 L63 128 L63 114 Z"/>
    </g>
    <g fill="#1d1f22"><circle cx="29" cy="125" r="3.2"/><circle cx="93" cy="125" r="3.2"/><circle cx="45" cy="130" r="3.2"/><circle cx="77" cy="130" r="3.2"/><circle cx="62" cy="131" r="3.2"/></g>
  </svg>`; }

  _toggleEntity() { return null; }

  model() {
    const c = this._config;
    const s = this._st("entity");
    const unavailable = !s || BAD.includes(s.state);
    const seated = isOn(s);
    const mins = s ? (Date.now() - new Date(s.last_changed).getTime()) / 60000 : 0;
    const stretch = seated && mins >= (c.stretch_after ?? 50);
    const bat = num(this._st("battery"));
    if (seated) { clearTimeout(this._tick); this._tick = setTimeout(() => { this._sig = null; if (this._hass) this.hass = this._hass; }, 60000); }
    return {
      name: "Chair",
      active: seated, unavailable,
      cls: [seated ? "seated" : "", stretch ? "stretch" : ""],
      status: unavailable ? "Unavailable" : seated ? `Occupied · ${since(s)}` : "Free",
      badge: stretch ? { icon: "mdi:human-handsup", text: "Time to stretch", warn: true } : null,
      tiles: [
        { icon: seated ? "mdi:seat" : "mdi:seat-outline", val: seated ? "Occupied" : "Free", lbl: "Seat", entity: c.entity },
        { icon: "mdi:history", val: since(s), lbl: seated ? "Sitting for" : "Free for", entity: c.entity, warn: stretch },
        c.battery && { icon: "mdi:battery", val: bat == null ? "—" : `${fmt(bat)} %`, lbl: "Sensor battery", entity: c.battery, warn: bat != null && bat < 15 },
      ],
    };
  }
}
ilRegister("il-office-chair-card", IlOfficeChairCard, "IL – Office chair",
  "Mesh office chair: seat compresses and glows while occupied, sitting timer and a 'Time to stretch' badge after stretch_after minutes.");
