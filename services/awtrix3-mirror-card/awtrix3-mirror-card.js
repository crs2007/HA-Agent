/*
 * AWTRIX 3 Mirror Card — live dashboard mirror of an AWTRIX 3 pixel clock (Ulanzi TC001).
 *
 * How it works (no firmware change needed, AWTRIX 3 >= 0.9x):
 *   - subscribes to   <prefix>/screen      through HA's websocket (mqtt/subscribe, admin only)
 *   - every interval publishes <prefix>/sendscreen through mqtt.publish
 *   - the clock answers with a JSON array of width*height 24-bit RGB ints (row by row)
 *   - polling runs only while the card is on screen AND the browser tab is visible
 *
 * Config:
 *   type: custom:awtrix3-mirror-card
 *   prefix: awtrix_kitchen                     # required, the clock's MQTT prefix
 *   name: Kitchen clock                        # optional title (omit for no header)
 *   entity: light.kitchen_awtrix_kitchen_matrix  # optional: shows "Display off", tap = more-info
 *   app_entity: sensor.kitchen_awtrix_kitchen_current_app  # optional: current app in the header
 *   interval: 2000                             # optional ms between frames (min 500)
 *   width: 32                                  # optional matrix width (height = pixels / width)
 *   glow: true                                 # optional LED glow effect
 *
 * Source of truth: HA_Agent/services/awtrix3-mirror-card/ — deployed to /config/www/.
 */
const VERSION = '1.0.0';

class Awtrix3MirrorCard extends HTMLElement {
  static getStubConfig() {
    return { prefix: 'awtrix_kitchen', name: 'Kitchen clock' };
  }

  setConfig(config) {
    if (!config || !config.prefix) throw new Error('awtrix3-mirror-card: "prefix" is required');
    this._config = {
      interval: 2000,
      width: 32,
      glow: true,
      ...config,
    };
    this._config.interval = Math.max(500, Number(this._config.interval) || 2000);
    this._config.width = Math.max(8, Number(this._config.width) || 32);
    this._build();
    if (this._hass) this._restart();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) this._restart();
    this._updateHeader();
  }

  getCardSize() {
    return this._config && this._config.name ? 3 : 2;
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: this._config && this._config.name ? 3 : 2 };
  }

  connectedCallback() {
    this._connected = true;
    if (!this._io) {
      this._io = new IntersectionObserver((entries) => {
        this._inView = entries.some((e) => e.isIntersecting);
        this._schedule();
      });
    }
    this._io.observe(this);
    this._onVis = () => this._schedule();
    document.addEventListener('visibilitychange', this._onVis);
    this._onResize = () => this._draw();
    window.addEventListener('resize', this._onResize);
    this._restart();
  }

  disconnectedCallback() {
    this._connected = false;
    if (this._io) this._io.disconnect();
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('resize', this._onResize);
    this._stopPolling();
    this._unsubscribe();
  }

  // ---------- DOM ----------
  _build() {
    if (!this._root) {
      this._root = this.attachShadow({ mode: 'open' });
    }
    this._root.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { padding: 12px; overflow: hidden; }
        .head { display: flex; justify-content: space-between; align-items: baseline;
                margin: 0 4px 8px; font-size: 14px; color: var(--primary-text-color); }
        .head .name { font-weight: 500; }
        .head .app { color: var(--secondary-text-color); font-size: 12px; }
        .bezel { position: relative; background: #050505; border-radius: 10px; padding: 8px;
                 box-shadow: inset 0 0 0 2px #1c1c1c, 0 2px 6px rgba(0,0,0,.35); cursor: pointer; }
        canvas { display: block; width: 100%; height: auto; }
        .overlay { position: absolute; inset: 0; display: none; align-items: center;
                   justify-content: center; text-align: center; padding: 8px;
                   color: #bbb; font-size: 13px; background: rgba(5,5,5,.72); border-radius: 10px; }
        .overlay.show { display: flex; }
      </style>
      <ha-card>
        ${this._config.name ? `<div class="head"><span class="name"></span><span class="app"></span></div>` : ''}
        <div class="bezel">
          <canvas></canvas>
          <div class="overlay"></div>
        </div>
      </ha-card>`;
    this._canvas = this._root.querySelector('canvas');
    this._overlay = this._root.querySelector('.overlay');
    this._nameEl = this._root.querySelector('.name');
    this._appEl = this._root.querySelector('.app');
    this._root.querySelector('.bezel').addEventListener('click', () => this._moreInfo());
    this._pixels = null;
    this._draw();
  }

  _updateHeader() {
    if (!this._hass || !this._config) return;
    if (this._nameEl) this._nameEl.textContent = this._config.name;
    if (this._appEl) {
      const s = this._config.app_entity && this._hass.states[this._config.app_entity];
      this._appEl.textContent = s && !['unknown', 'unavailable'].includes(s.state) ? s.state : '';
    }
    this._updateOverlay();
  }

  _updateOverlay() {
    if (!this._overlay || !this._hass) return;
    let msg = '';
    const ent = this._config.entity && this._hass.states[this._config.entity];
    if (this._error) msg = this._error;
    else if (ent && ent.state === 'unavailable') msg = 'Clock offline';
    else if (ent && ent.state === 'off') msg = 'Display off';
    else if (!this._pixels) msg = 'Waiting for the clock…';
    else if (this._lastFrame && Date.now() - this._lastFrame > this._config.interval * 5 + 4000)
      msg = 'No answer from the clock';
    this._overlay.textContent = msg;
    this._overlay.classList.toggle('show', !!msg);
  }

  _moreInfo() {
    if (!this._config.entity) return;
    const ev = new Event('hass-more-info', { bubbles: true, composed: true });
    ev.detail = { entityId: this._config.entity };
    this.dispatchEvent(ev);
  }

  // ---------- drawing ----------
  _draw() {
    const c = this._canvas;
    if (!c) return;
    const w = this._config.width;
    const px = this._pixels;
    const h = px && px.length >= w ? Math.floor(px.length / w) : 8;
    const cssW = c.clientWidth || 320;
    const dpr = window.devicePixelRatio || 1;
    const pitch = (cssW / w) * dpr;
    const W = Math.round(pitch * w);
    const H = Math.round(pitch * h);
    if (c.width !== W || c.height !== H) {
      c.width = W;
      c.height = H;
    }
    const g = c.getContext('2d');
    g.fillStyle = '#050505';
    g.fillRect(0, 0, W, H);
    const r = pitch * 0.4;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = px ? px[y * w + x] | 0 : 0;
        const cx = x * pitch + pitch / 2;
        const cy = y * pitch + pitch / 2;
        g.beginPath();
        g.arc(cx, cy, r, 0, Math.PI * 2);
        if (v) {
          const rr = (v >> 16) & 255, gg = (v >> 8) & 255, bb = v & 255;
          const col = `rgb(${rr},${gg},${bb})`;
          g.fillStyle = col;
          if (this._config.glow) {
            g.shadowColor = col;
            g.shadowBlur = pitch * 0.9;
          }
        } else {
          g.fillStyle = '#161616';
          g.shadowBlur = 0;
        }
        g.fill();
        g.shadowBlur = 0;
      }
    }
  }

  // ---------- data ----------
  async _restart() {
    if (!this._hass || !this._config || !this._connected) return;
    this._unsubscribe();
    this._error = '';
    if (this._hass.user && this._hass.user.is_admin === false) {
      this._error = 'Live view needs an admin user (Home Assistant only lets admins listen to MQTT)';
      this._updateOverlay();
      return;
    }
    const topic = `${this._config.prefix}/screen`;
    try {
      this._unsub = await this._hass.connection.subscribeMessage(
        (msg) => this._onScreen(msg),
        { type: 'mqtt/subscribe', topic },
      );
    } catch (e) {
      this._error = `Can't listen to ${topic}: ${(e && e.message) || e}`;
    }
    this._updateOverlay();
    this._schedule();
  }

  _unsubscribe() {
    if (this._unsub) {
      try { this._unsub(); } catch (_) { /* ignore */ }
      this._unsub = null;
    }
  }

  _onScreen(msg) {
    let arr;
    try {
      arr = JSON.parse(msg.payload);
    } catch (_) {
      return;
    }
    if (arr && !Array.isArray(arr) && Array.isArray(arr.pixels)) arr = arr.pixels; // NG-style payload
    if (!Array.isArray(arr) || arr.length < this._config.width) return;
    this._pixels = arr;
    this._lastFrame = Date.now();
    this._draw();
    this._updateOverlay();
  }

  _active() {
    return this._connected && this._inView !== false && document.visibilityState === 'visible' && !!this._unsub;
  }

  _schedule() {
    if (this._active()) {
      if (!this._timer) {
        this._request();
        this._timer = setInterval(() => this._request(), this._config.interval);
      }
    } else {
      this._stopPolling();
    }
  }

  _stopPolling() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _request() {
    if (!this._hass) return;
    const ent = this._config.entity && this._hass.states[this._config.entity];
    if (ent && ent.state === 'unavailable') {
      this._updateOverlay();
      return;
    }
    this._hass
      .callService('mqtt', 'publish', { topic: `${this._config.prefix}/sendscreen`, payload: '' })
      .catch((e) => {
        this._error = `Can't ask the clock for a frame: ${(e && e.message) || e}`;
        this._updateOverlay();
      });
    this._updateOverlay();
  }
}

customElements.define('awtrix3-mirror-card', Awtrix3MirrorCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'awtrix3-mirror-card',
  name: 'AWTRIX 3 Mirror',
  description: 'Live mirror of an AWTRIX 3 pixel clock (Ulanzi TC001) over MQTT.',
  preview: false,
});
console.info(`%c AWTRIX3-MIRROR-CARD %c v${VERSION} `, 'background:#222;color:#4fa3ff', 'background:#4fa3ff;color:#000');
