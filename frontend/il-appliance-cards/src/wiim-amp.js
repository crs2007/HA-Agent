/* ------------------------------------------------------------------ */
/* Streaming amplifier (WiiM Amp Ultra-style: silver top, glass front, */
/* colour screen with now-playing, volume knob)                        */
/* ------------------------------------------------------------------ */
const IL_KNOB_R = 11;
const IL_KNOB_LEN = 2 * Math.PI * IL_KNOB_R;
const clip = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

class IlWiimAmpCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }
  getCardSize() { return 4; }

  entities() {
    const c = this._config;
    return [c.entity, c.switch, c.power, c.input, c.sample_rate, c.bit_depth];
  }

  get css() { return `
    .wrap { --c: var(--appliance-amp-color, #ff9f1c); }
    .screen-on { opacity: 0; transition: opacity .5s; }
    .awake .screen-on { opacity: 1; }
    .vol { transition: stroke-dashoffset .5s; transform: rotate(-90deg); transform-box: fill-box; transform-origin: 50% 50%; }
    .eq rect { transform-box: fill-box; transform-origin: 50% 100%; transform: scaleY(.25); }
    .playing .eq rect { animation: il-eq .9s ease-in-out infinite alternate; }
    .playing .eq rect:nth-child(2) { animation-duration: .7s; }
    .playing .eq rect:nth-child(3) { animation-duration: 1.1s; }
    .playing .eq rect:nth-child(4) { animation-duration: .8s; }
    .glyph { fill: #f5a623; }
    @keyframes il-eq { from { transform: scaleY(.2); } to { transform: scaleY(1); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <linearGradient id="wm-top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3f4f5"/><stop offset="1" stop-color="#c9ccd0"/></linearGradient>
      <linearGradient id="wm-front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c1d20"/><stop offset=".5" stop-color="#0b0b0c"/><stop offset="1" stop-color="#18191b"/></linearGradient>
      <linearGradient id="wm-knob" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f6f7f8"/><stop offset="1" stop-color="#9aa0a6"/></linearGradient>
      <clipPath id="wm-art-clip"><rect x="13" y="61" width="21" height="21" rx="1.5"/></clipPath>
    </defs>
    <ellipse cx="60" cy="108" rx="54" ry="5" fill="rgba(0,0,0,.25)"/>
    <!-- chassis -->
    <path d="M10 42 Q11 36 18 36 H102 Q109 36 110 42 L114 52 H6 Z" fill="url(#wm-top)"/>
    <text x="60" y="46" text-anchor="middle" font-size="5.5" font-weight="800" font-family="sans-serif" fill="#6f747a" letter-spacing=".6" transform="rotate(180 60 44.5)">WiiM</text>
    <rect x="4" y="52" width="112" height="46" rx="5" fill="#d4d7da"/>
    <rect x="6" y="53.5" width="108" height="43" rx="4" fill="url(#wm-front)"/>
    <rect x="8" y="98" width="104" height="4" rx="2" fill="#b9bdc1"/>
    <!-- screen -->
    <rect x="10" y="58" width="56" height="34" rx="1.5" fill="#050506"/>
    <g class="screen-on">
      <rect x="13" y="61" width="21" height="21" rx="1.5" fill="#1d2a4a"/>
      <image id="wm-art" x="13" y="61" width="21" height="21" preserveAspectRatio="xMidYMid slice" clip-path="url(#wm-art-clip)"/>
      <text id="wm-src" x="37" y="65" font-size="3.4" font-family="sans-serif" fill="#9aa0a6"></text>
      <text id="wm-title" x="37" y="72" font-size="4.6" font-weight="700" font-family="sans-serif" fill="#ffffff"></text>
      <text id="wm-artist" x="37" y="77.5" font-size="3.6" font-family="sans-serif" fill="#c8ccd0"></text>
      <g class="eq" fill="var(--c)"><rect x="37" y="79" width="2" height="4"/><rect x="40" y="79" width="2" height="4"/><rect x="43" y="79" width="2" height="4"/><rect x="46" y="79" width="2" height="4"/></g>
      <rect x="13" y="86" width="50" height=".8" fill="#3a3d41"/>
      <rect id="wm-prog" x="13" y="86" width="0" height=".8" fill="#e8eaec"/>
      <text id="wm-fmt" x="63" y="90.6" text-anchor="end" font-size="2.8" font-family="sans-serif" fill="#9aa0a6"></text>
    </g>
    <!-- knob -->
    <circle cx="94" cy="75" r="15" fill="#0f1011"/>
    <circle cx="94" cy="75" r="${IL_KNOB_R}" fill="none" stroke="#2a2c2f" stroke-width="2.2"/>
    <circle class="vol" cx="94" cy="75" r="${IL_KNOB_R}" fill="none" stroke="var(--c)" stroke-width="2.2" stroke-linecap="round"
      stroke-dasharray="${IL_KNOB_LEN.toFixed(2)}" style="stroke-dashoffset: calc(${IL_KNOB_LEN.toFixed(2)} * (1 - var(--vol, 0)))"/>
    <circle cx="94" cy="75" r="8.6" fill="none" stroke="url(#wm-knob)" stroke-width="1.6"/>
    <path id="wm-glyph" class="glyph" d="M92 72 L97.5 75 L92 78 Z"/>
    <circle cx="108" cy="90" r="1.5" fill="#1d1e20" stroke="#3a3c3f" stroke-width=".6"/>
  </svg>`; }

  _toggleEntity() { return this._config.switch || null; }

  model() {
    const c = this._config;
    const mp = this._st("entity");
    const a = mp?.attributes || {};
    const st = String(mp?.state ?? "unavailable").toLowerCase();
    const outlet = this._st("switch");
    const unavailable = !mp || BAD.includes(st);
    const powered = outlet ? isOn(outlet) : !["off", "standby"].includes(st) && !unavailable;
    const playing = st === "playing";
    const vol = Number(a.volume_level);
    const sr = num(this._st("sample_rate")), bd = num(this._st("bit_depth"));
    const fmtTxt = [bd ? `${fmt(bd)}bit` : "", sr ? `${fmt(sr >= 1000 ? sr / 1000 : sr, 1)}kHz` : ""].filter(Boolean).join(" | ");
    const input = this._st("input");
    const src = input && !BAD.includes(input.state) ? input.state : a.source;
    const watts = num(this._st("power"));
    let status;
    if (outlet && !isOn(outlet)) status = "Outlet off";
    else if (unavailable) status = "Unavailable";
    else if (playing) status = `Playing · ${a.media_title || src || ""}`.replace(/ · $/, "");
    else if (st === "paused") status = "Paused";
    else status = st === "idle" ? "Ready" : st.charAt(0).toUpperCase() + st.slice(1);
    this._screen = { a, src, fmtTxt, powered: powered && !unavailable, playing };
    const muted = a.is_volume_muted === true;
    return {
      name: "WiiM Amp Ultra",
      active: playing, unavailable: unavailable && !outlet,
      cls: [powered && !unavailable ? "awake" : "", playing ? "playing" : ""],
      vars: { "--vol": Number.isFinite(vol) && !muted ? vol.toFixed(2) : "0" },
      status,
      tiles: [
        { icon: "mdi:volume-high", val: muted ? "Muted" : Number.isFinite(vol) ? `${Math.round(vol * 100)} %` : "—", lbl: "Volume", entity: c.entity },
        { icon: "mdi:import", val: src || "—", lbl: "Input", entity: c.input || c.entity },
        fmtTxt ? { icon: "mdi:sine-wave", val: fmtTxt, lbl: "Audio", entity: c.sample_rate || c.bit_depth } : { icon: "mdi:equalizer", val: a.sound_mode || "—", lbl: "EQ", entity: c.entity },
        c.power ? { icon: "mdi:flash", val: watts == null ? "—" : `${fmt(watts, 1)} W`, lbl: "Power", entity: c.power } : null,
      ],
      controls: unavailable ? [] : [
        { key: "prev", icon: "mdi:skip-previous", title: "Previous" },
        { key: "play", icon: playing ? "mdi:pause" : "mdi:play", title: playing ? "Pause" : "Play", on: playing },
        { key: "next", icon: "mdi:skip-next", title: "Next" },
        { key: "vol_down", icon: "mdi:volume-minus", title: "Volume down" },
        { key: "mute", icon: muted ? "mdi:volume-off" : "mdi:volume-mute", title: muted ? "Unmute" : "Mute", on: muted },
        { key: "vol_up", icon: "mdi:volume-plus", title: "Volume up" },
      ],
    };
  }

  afterRender(root) {
    const s = this._screen;
    if (!s) return;
    const { a } = s;
    const art = root.getElementById("wm-art");
    const pic = a.entity_picture_local || a.entity_picture;
    if (pic && art.getAttribute("href") !== pic) art.setAttribute("href", pic);
    if (!pic) art.removeAttribute("href");
    root.getElementById("wm-src").textContent = clip(s.src || "", 22);
    root.getElementById("wm-title").textContent = clip(a.media_title || (s.powered ? "WiiM" : ""), 14);
    root.getElementById("wm-artist").textContent = clip(a.media_artist || "", 18);
    root.getElementById("wm-fmt").textContent = s.fmtTxt;
    let frac = 0;
    if (a.media_duration && a.media_position != null) {
      const pos = a.media_position + (s.playing && a.media_position_updated_at ? (Date.now() - new Date(a.media_position_updated_at).getTime()) / 1000 : 0);
      frac = Math.max(0, Math.min(1, pos / a.media_duration));
    }
    root.getElementById("wm-prog").setAttribute("width", (50 * frac).toFixed(1));
    root.getElementById("wm-glyph").setAttribute("d", s.playing ? "M91.5 71.5 h2.2 v7 h-2.2 Z M95 71.5 h2.2 v7 H95 Z" : "M92 72 L97.5 75 L92 78 Z");
  }

  control(key) {
    const id = this._config.entity;
    const map = { prev: "media_previous_track", play: "media_play_pause", next: "media_next_track", vol_down: "volume_down", vol_up: "volume_up" };
    if (key === "mute") return this._call("media_player", "volume_mute", { entity_id: id, is_volume_muted: !this._st("entity")?.attributes?.is_volume_muted });
    if (map[key]) this._call("media_player", map[key], { entity_id: id });
  }
}
ilRegister("il-wiim-amp-card", IlWiimAmpCard, "IL – Streaming amplifier (WiiM)",
  "WiiM Amp Ultra-style streamer: the front screen shows the real album art, title, artist and format; knob ring tracks volume; transport + volume controls.");
