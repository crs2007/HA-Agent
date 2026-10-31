/* ------------------------------------------------------------------ */
/* Google Nest Mini smart speaker                                      */
/* ------------------------------------------------------------------ */
class IlNestMiniCard extends IlApplianceCardBase {
  static get accent() { return "active"; }
  static get required() { return ["entity"]; }
  static getStubConfig() { return { entity: "" }; }

  entities() { return [this._config.entity]; }

  get css() { return `
    .wrap { --c: var(--appliance-nest-color, #4285f4); }
    .dot-led { fill: #d9dcdf; transition: fill .4s; }
    .awake .dot-led { fill: #ffffff; filter: drop-shadow(0 0 1.5px #ffffff); }
    .playing .dot-led { animation: il-nm-wave 1.2s ease-in-out infinite; }
    .playing .dot-led:nth-of-type(2) { animation-delay: .15s; }
    .playing .dot-led:nth-of-type(3) { animation-delay: .3s; }
    .playing .dot-led:nth-of-type(4) { animation-delay: .45s; }
    .muted .dot-led { fill: #ffa726; filter: drop-shadow(0 0 2px #ffa726); animation: none; }
    .notes path { opacity: 0; }
    .playing .notes path { animation: il-nm-note 2.4s ease-out infinite; }
    .playing .notes path:nth-child(2) { animation-delay: 1.2s; }
    @keyframes il-nm-wave { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-1.6px); } }
    @keyframes il-nm-note { 0% { opacity: 0; transform: translate(0, 0); } 25% { opacity: .9; } 100% { opacity: 0; transform: translate(8px, -16px); } }
  `; }

  get svg() { return `
  <svg viewBox="0 0 120 140" aria-hidden="true">
    <defs>
      <radialGradient id="nm-body" cx=".42" cy=".3" r=".8"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#e6e8ea"/><stop offset="1" stop-color="#c3c7cb"/></radialGradient>
      <pattern id="nm-fabric" width="2.2" height="2.2" patternUnits="userSpaceOnUse"><circle cx="1.1" cy="1.1" r=".45" fill="#b8bcc0" fill-opacity=".55"/></pattern>
      <clipPath id="nm-clip"><path d="M14 92 Q14 58 60 56 Q106 58 106 92 Q106 108 60 110 Q14 108 14 92 Z"/></clipPath>
    </defs>
    <path d="M60 10 V56" stroke="#e3e5e7" stroke-width="2.4"/>
    <g class="notes" fill="var(--c)">
      <path d="M86 52 v-9 l7 -2 v8 a2.6 2 0 1 1 -1.6 -1.8 v-4 l-3.8 1.1 v6.6 a2.6 2 0 1 1 -1.6 -1.8 z"/>
      <path d="M28 54 v-8 a2.6 2 0 1 0 1.6 1.8 v-4 l4 -1 v-1.6 l-5.6 1.6 z"/>
    </g>
    <ellipse cx="60" cy="116" rx="44" ry="5" fill="rgba(0,0,0,.2)"/>
    <path d="M18 100 Q20 112 60 113 Q100 112 102 100" fill="#d7dadd"/>
    <path d="M14 92 Q14 58 60 56 Q106 58 106 92 Q106 108 60 110 Q14 108 14 92 Z" fill="url(#nm-body)" stroke="#aeb3b8" stroke-width=".9"/>
    <rect x="10" y="50" width="100" height="66" fill="url(#nm-fabric)" clip-path="url(#nm-clip)"/>
    <g>
      <circle class="dot-led" cx="51" cy="68" r="1.9"/><circle class="dot-led" cx="57" cy="67.4" r="1.9"/>
      <circle class="dot-led" cx="63" cy="67.4" r="1.9"/><circle class="dot-led" cx="69" cy="68" r="1.9"/>
    </g>
  </svg>`; }

  _toggleEntity() { return null; }

  model() {
    const c = this._config;
    const mp = this._st("entity");
    const a = mp?.attributes || {};
    const st = String(mp?.state ?? "unavailable").toLowerCase();
    const unavailable = !mp || BAD.includes(st);
    const playing = st === "playing";
    const muted = a.is_volume_muted === true;
    const vol = Number(a.volume_level);
    const track = [a.media_title, a.media_artist].filter(Boolean).join(" · ");
    return {
      name: "Nest Mini",
      active: playing, unavailable,
      cls: [playing ? "playing" : "", !unavailable && st !== "off" ? "awake" : "", muted ? "muted" : ""],
      status: unavailable ? "Unavailable" : playing ? (track || "Playing") : st === "paused" ? "Paused" : muted ? "Muted" : st === "off" ? "Off" : "Idle",
      tiles: [
        { icon: muted ? "mdi:volume-off" : "mdi:volume-high", val: muted ? "Muted" : Number.isFinite(vol) ? `${Math.round(vol * 100)} %` : "—", lbl: "Volume", entity: c.entity },
        (playing || st === "paused") && a.media_title && { icon: "mdi:music", val: a.media_title, lbl: a.media_artist || "Track", entity: c.entity },
      ],
      controls: unavailable ? [] : [
        { key: "play", icon: playing ? "mdi:pause" : "mdi:play", title: playing ? "Pause" : "Play", on: playing },
        { key: "vol_down", icon: "mdi:volume-minus", title: "Volume down" },
        { key: "vol_up", icon: "mdi:volume-plus", title: "Volume up" },
      ],
    };
  }

  control(key) {
    const id = this._config.entity;
    const map = { play: "media_play_pause", vol_down: "volume_down", vol_up: "volume_up" };
    if (map[key]) this._call("media_player", map[key], { entity_id: id });
  }
}
ilRegister("il-nest-mini-card", IlNestMiniCard, "IL – Google Nest Mini",
  "Nest Mini fabric speaker: the four LEDs wave while it plays (orange when muted), music notes float up; play/pause and volume.");
