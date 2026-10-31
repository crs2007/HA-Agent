/* ------------------------------------------------------------------ */
/* Tami4 water bar (boil button pressed by a FingerBot)                */
/* ------------------------------------------------------------------ */
class IlTami4Card extends IlApplianceCardBase {
  static get accent() { return "heat"; }
  static get required() { return ["switch"]; }
  static getStubConfig() { return { switch: "" }; }

  entities() {
    const c = this._config;
    return [c.switch, c.power, c.fingerbot, c.fingerbot_battery, c.boil_script];
  }

  get css() { return `
    .wrap { --c: var(--appliance-tami-color, #ff7043); }
    .steam path { opacity: 0; transform-box: fill-box; transform-origin: 50% 100%; }
    .boiling .steam path { animation: il-t4-steam 2.6s ease-out infinite; }
    .boiling .steam path:nth-child(2) { animation-delay: .9s; }
    .boiling .steam path:nth-child(3) { animation-delay: 1.8s; }
    .boil-led { fill: #c9ccd0; }
    .boiling .boil-led { fill: #ff5722; filter: drop-shadow(0 0 3px #ff5722); animation: il-t4-blink 1.2s ease-in-out infinite; }
    .ready-led { fill: #c9ccd0; }
    .on:not(.boiling) .ready-led { fill: #29b6f6; filter: drop-shadow(0 0 2px #29b6f6); }
    .finger { transform: translateY(-6px); transition: transform .3s; }
    .pressing .finger { animation: il-t4-press 1.2s ease-in-out 3; }
    .water { fill: #9fd8f5; opacity: .55; }
    .boiling .water { fill: #ffccbc; }
    .bubbles circle { opacity: 0; }
    .boiling .bubbles circle { animation: il-t4-bub 1.6s ease-in infinite; }
    .boiling .bubbles circle:nth-child(2) { animation-delay: .5s; }
    .boiling .bubbles circle:nth-child(3) { animation-delay: 1s; }
    @keyframes il-t4-steam { 0% { opacity: 0; transform: translateY(4px) scale(.7); } 30% { opacity: .7; } 100% { opacity: 0; transform: translateY(-14px) scale(1.4); } }
    @keyframes il-t4-blink { 50% { opacity: .45; } }
    @keyframes il-t4-press { 0%, 100% { transform: translateY(-6px); } 40%, 60% { transform: translateY(0); } }
    @keyframes il-t4-bub { 0% { opacity: 0; transform: translateY(0); } 30% { opacity: .9; } 100% { opacity: 0; transform: translateY(-9px); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="t4-body" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b9bcbf"/><stop offset=".3" stop-color="#e9eaeb"/><stop offset=".7" stop-color="#dfe0e1"/><stop offset="1" stop-color="#a9acaf"/></linearGradient>
      <linearGradient id="t4-niche" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5d6064"/><stop offset="1" stop-color="#8d9094"/></linearGradient>
      <linearGradient id="t4-glass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity=".25"/><stop offset=".5" stop-color="#ffffff" stop-opacity=".7"/><stop offset="1" stop-color="#ffffff" stop-opacity=".2"/></linearGradient>
    </defs>
    <ellipse cx="60" cy="128" rx="40" ry="4" fill="rgba(0,0,0,.25)"/>
    <!-- steam from the top vent -->
    <g class="steam" fill="#eceff1">
      <path d="M52 22c-6-4-3-11 2-12 4-1 7 4 3 8 4 0 5 5-5 4z"/>
      <path d="M60 20c-6-4-3-11 2-12 4-1 7 4 3 8 4 0 5 5-5 4z"/>
      <path d="M68 22c-6-4-3-11 2-12 4-1 7 4 3 8 4 0 5 5-5 4z"/>
    </g>
    <!-- body -->
    <path d="M22 26 Q22 20 30 20 H90 Q98 20 98 26 L96 108 Q96 126 78 126 H42 Q24 126 24 108 Z" fill="url(#t4-body)" stroke="#9fa3a7" stroke-width=".8"/>
    <!-- buttons -->
    <rect x="72" y="28" width="16" height="5" rx="2.5" fill="#f1f2f3" stroke="#b3b6b9" stroke-width=".6"/>
    <circle class="ready-led" cx="76" cy="30.5" r="1.3"/><circle class="boil-led" cx="84" cy="30.5" r="1.3"/>
    <rect x="76" y="37" width="7" height="5" rx="2" fill="#f1f2f3" stroke="#b3b6b9" stroke-width=".6"/>
    <rect x="73" y="46" width="14" height="5" rx="2.5" fill="#f1f2f3" stroke="#b3b6b9" stroke-width=".6"/>
    <!-- FingerBot pressing the boil button -->
    <g class="finger"><rect x="80" y="19" width="8" height="8" rx="2" fill="#fafafa" stroke="#9fa3a7" stroke-width=".6"/><rect x="82.5" y="26" width="3" height="3" rx="1" fill="#ff7043"/></g>
    <!-- dispensing niche -->
    <path d="M38 52 Q38 40 52 40 H62 Q76 40 76 52 V100 Q76 106 70 106 H44 Q38 106 38 100 Z" fill="url(#t4-niche)"/>
    <rect x="54" y="40" width="7" height="6" rx="1.5" fill="#c9ccd0"/>
    <!-- glass -->
    <path d="M47 70 L49 94 H66 L68 70 Z" fill="url(#t4-glass)" stroke="#e5e7e9" stroke-width=".8"/>
    <path class="water" d="M47.8 78 L49 94 H66 L67.2 78 Z"/>
    <g class="bubbles" fill="#ffffff"><circle cx="53" cy="90" r=".9"/><circle cx="58" cy="91" r="1.1"/><circle cx="62" cy="89" r=".8"/></g>
    <!-- drip tray -->
    <rect x="42" y="95" width="31" height="4" rx="1" fill="#b6b9bc" stroke="#8d9094" stroke-width=".5"/>
  </svg>`; }

  model() {
    const c = this._config;
    const sw = this._st("switch");
    const fb = this._st("fingerbot");
    const unavailable = !sw || BAD.includes(sw.state);
    const on = isOn(sw);
    const watts = num(this._st("power"));
    const boiling = on && watts != null && watts > (c.threshold ?? 300);
    const pressedRecently = fb && Date.now() - new Date(fb.last_changed).getTime() < 15000;
    if (pressedRecently) { clearTimeout(this._pressTimer); this._pressTimer = setTimeout(() => { this._sig = null; if (this._hass) this.hass = this._hass; }, 15000); }
    const bat = num(this._st("fingerbot_battery"));
    return {
      name: "Tami4",
      active: boiling, unavailable,
      cls: [on ? "on" : "", boiling ? "boiling" : "", pressedRecently ? "pressing" : ""],
      status: unavailable ? "Unavailable" : boiling ? `Boiling · ${fmt(watts)} W` : on ? "Ready" : "Off",
      badge: bat != null && bat < 20 ? { icon: "mdi:battery-alert", text: "FingerBot battery low", warn: true } : null,
      tiles: [
        c.power && { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts)} W`, lbl: "Power", entity: c.power },
        c.fingerbot && { icon: "mdi:gesture-tap-button", val: since(fb), lbl: "Last press", entity: c.fingerbot },
        c.fingerbot_battery && { icon: "mdi:battery", val: bat == null ? "—" : `${fmt(bat)} %`, lbl: "FingerBot", entity: c.fingerbot_battery, warn: bat != null && bat < 20 },
      ],
      controls: unavailable || !c.boil_script ? [] : [
        { key: "boil", icon: "mdi:kettle-steam", label: boiling ? "Boiling…" : "Boil", on: boiling, disabled: !on || boiling },
      ],
    };
  }

  control(key) {
    if (key === "boil" && this._config.boil_script) this._call("script", "turn_on", { entity_id: this._config.boil_script });
  }
}
ilRegister("il-tami4-card", IlTami4Card, "IL – Tami4 water bar",
  "Tami4 bar with a FingerBot on the boil button: steam, bubbles and a glowing boil LED while it heats; Boil button runs your script.");
