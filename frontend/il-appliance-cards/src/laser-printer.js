/* ------------------------------------------------------------------ */
/* Mono laser printer (Brother / IPP / SNMP status sensors)            */
/* ------------------------------------------------------------------ */
const IL_PRINTER_PROBLEMS = [
  ["paper_jam", "Paper jam"], ["no_paper", "Out of paper"], ["door_open", "Cover open"],
  ["no_toner", "Toner empty"], ["low_toner", "Toner low"],
];

class IlLaserPrinterCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() {
    const c = this._config;
    return [c.entity, c.toner, c.pages, c.message, ...IL_PRINTER_PROBLEMS.map(([k]) => c[k])];
  }

  get css() { return `
    .sheet { transform: translateY(0); opacity: 0; }
    .printing .sheet { animation: il-sheet 2.8s ease-in infinite; }
    .warmup .fuser { animation: il-fuser 1.2s ease-in-out infinite; }
    .fuser { fill: #3a3f46; }
    .printing .fuser { fill: #ff8a3d; }
    .led { fill: #3a3f46; }
    .ready .led { fill: #43a047; filter: drop-shadow(0 0 2px #43a047); }
    .printing .led, .warmup .led { fill: #43a047; animation: il-blink 1s steps(2) infinite; }
    .alert .led { fill: #ffa000; filter: drop-shadow(0 0 3px #ffa000); animation: il-blink .7s steps(2) infinite; }
    .toner-fill { transition: width .6s; }
    @keyframes il-sheet { 0% { opacity: 0; transform: translateY(-4px); } 15% { opacity: 1; } 70% { opacity: 1; transform: translateY(18px); } 100% { opacity: 0; transform: translateY(22px); } }
    @keyframes il-fuser { 50% { fill: #ff8a3d; } }
    @keyframes il-blink { 50% { opacity: .2; } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="lp-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b4048"/><stop offset="1" stop-color="#1f2328"/></linearGradient>
      <linearGradient id="lp-top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4c525b"/><stop offset="1" stop-color="#30353c"/></linearGradient>
    </defs>
    <!-- body -->
    <rect x="12" y="44" width="96" height="64" rx="8" fill="url(#lp-body)"/>
    <path d="M18 44 Q60 30 102 44 Z" fill="url(#lp-top)"/>
    <!-- output tray slot + sheet -->
    <rect x="28" y="50" width="64" height="5" rx="2.5" fill="#111418"/>
    <rect class="fuser" x="32" y="51.5" width="56" height="2" rx="1"/>
    <g class="sheet"><rect x="34" y="38" width="52" height="18" rx="1" fill="#fafafa" stroke="#d0d4d8" stroke-width=".6"/>
      <path d="M40 43h30M40 47h38M40 51h24" stroke="#9ea4aa" stroke-width="1.2"/></g>
    <!-- front panel -->
    <rect x="18" y="68" width="84" height="2" fill="#2a2e34"/>
    <circle class="led" cx="90" cy="60" r="2.4"/>
    <rect x="72" y="58" width="12" height="4" rx="2" fill="#2a2e34"/>
    <!-- paper cassette -->
    <rect x="16" y="92" width="88" height="14" rx="3" fill="#2a2e34"/>
    <rect x="48" y="97" width="24" height="3" rx="1.5" fill="#4c525b"/>
    <!-- toner gauge -->
    <rect x="24" y="76" width="44" height="6" rx="3" fill="#15181c"/>
    <rect class="toner-fill" x="24" y="76" height="6" rx="3" fill="var(--c)" style="width: calc(44px * var(--toner, .5))"/>
    <text x="72" y="82" font-size="7" font-family="sans-serif" fill="#9ea4aa">TONER</text>
    <rect x="16" y="108" width="8" height="5" rx="1.5" fill="#15181c"/><rect x="96" y="108" width="8" height="5" rx="1.5" fill="#15181c"/>
  </svg>`; }

  _toggleEntity() { return null; }

  model() {
    const c = this._config;
    const main = this._st("entity");
    const raw = String(main?.state ?? "unavailable").toLowerCase();
    const unavailable = !main || BAD.includes(raw);
    const problems = IL_PRINTER_PROBLEMS.filter(([k]) => c[k] && isOn(this._st(k))).map(([, label]) => label);
    const blocking = problems.filter((p) => p !== "Toner low");
    const toner = num(this._st("toner"));
    const pages = num(this._st("pages"));
    const printing = raw === "printing";
    const warmup = raw === "warmup";
    const msg = this._st("message");
    let status;
    if (unavailable) status = "Offline";
    else if (blocking.length) status = blocking.join(" · ");
    else if (printing) status = "Printing";
    else if (warmup) status = "Warming up";
    else if (raw === "idle") status = problems.length ? `Ready · ${problems[0]}` : "Ready";
    else status = msg && !BAD.includes(msg.state) ? msg.state : raw.charAt(0).toUpperCase() + raw.slice(1);
    return {
      name: "Printer",
      active: printing || warmup, alert: blocking.length > 0, unavailable,
      cls: [printing ? "printing" : "", warmup ? "warmup" : "", raw === "idle" && !blocking.length ? "ready" : ""],
      vars: { "--toner": toner == null ? ".5" : String(Math.max(0.03, Math.min(1, toner / 100))) },
      status,
      badge: problems.includes("Toner low") ? { icon: "mdi:water-alert", text: "Toner low" } : null,
      tiles: [
        c.toner && { icon: "mdi:water-percent", val: toner == null ? "—" : `${fmt(toner)} %`, lbl: "Toner", entity: c.toner, warn: toner != null && toner <= (c.toner_warn ?? 10) },
        c.pages && { icon: "mdi:file-document-multiple", val: fmt(pages), lbl: "Total pages", entity: c.pages },
      ],
    };
  }
}
ilRegister("il-laser-printer-card", IlLaserPrinterCard, "IL – Laser printer",
  "Mono laser printer with paper feed animation, status LED, toner gauge and jam / paper / cover alerts.");
