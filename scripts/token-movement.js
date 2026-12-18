const PATH_COLOR = 0x777777;
const FOOTPRINT_DURATION = 3500;
const tracks = new Map();
const fading = new Set();
let footprintLayer;
let ticker;

Hooks.once('init', () => {
  const Ruler = CONFIG.Token.rulerClass;
  if (!Ruler?.prototype._getSegmentStyle) return;

  CONFIG.Token.rulerClass = class TomeTokenRuler extends Ruler {
    #path;
    #phase = new WeakMap();

    refresh(data) {
      this.#path?.clear();
      this.#phase = new WeakMap();
      return super.refresh(data);
    }

    _getSegmentStyle(waypoint) {
      const style = super._getSegmentStyle(waypoint);
      if (!style.width || !waypoint.previous || !this.visible) return style;
      const {x, y} = waypoint.previous.center;
      const dx = waypoint.center.x - x;
      const dy = waypoint.center.y - y;
      const length = Math.hypot(dx, dy);
      if (!length) return style;
      if (!this.#path) {
        this.#path = this.token.layer._rulerPaths.addChild(new PIXI.Graphics());
        this.#path.eventMode = 'none';
      }

      const scale = canvas.dimensions.uiScale;
      const dash = 12 * scale;
      const period = 20 * scale;
      const phase = this.#phase.get(waypoint.previous) ?? 0;
      this.#phase.set(waypoint, (phase + length) % period);
      this.#path.lineStyle(style.width * .8, PATH_COLOR, waypoint.unreachable ? .35 : .65);
      for (let start = -phase; start < length; start += period) {
        const from = Math.max(0, start) / length;
        const to = Math.min(length, start + dash) / length;
        if (to <= from) continue;
        this.#path.moveTo(x + dx * from, y + dy * from);
        this.#path.lineTo(x + dx * to, y + dy * to);
      }
      return {...style, width: 0};
    }

    _getWaypointStyle(waypoint) {
      const style = super._getWaypointStyle(waypoint);
      return {...style, color: PATH_COLOR, alpha: (style.alpha ?? 1) * .65};
    }

    _getGridHighlightStyle() {
      return {alpha: 0};
    }

    _onVisibleChange() {
      super._onVisibleChange();
      if (this.#path) this.#path.visible = this.visible;
      if (!this.visible) this.#path?.clear();
    }

    clear() {
      super.clear();
      this.#path?.clear();
    }

    destroy() {
      this.#path?.destroy();
      this.#path = undefined;
      super.destroy();
    }
  };
});

function isVisible(token) {
  return token.visible && !token.isPreview && (!token.document.hidden || game.user.isGM);
}

function recordPosition(token) {
  if (!canvas.interface || !canvas.app?.ticker || !isVisible(token)) return forget(token);
  const {x, y} = token.center;
  const size = Math.min(token.w, token.h);
  if (!Number.isFinite(size) || size <= 0) return;
  const previous = tracks.get(token);
  if (!previous) {
    tracks.set(token, {x, y, remainder: 0, side: 1, prints: []});
    return;
  }
  const dx = x - previous.x;
  const dy = y - previous.y;
  const length = Math.hypot(dx, dy);
  if (!length) return;
  const spacing = Math.max(6, size * .29);
  const limit = Math.max(size, canvas.dimensions?.size ?? 0) * 4;
  if (length <= limit) {
    const now = performance.now();
    for (let offset = spacing - Math.min(previous.remainder, spacing); offset <= length; offset += spacing) {
      const side = previous.side;
      const lateral = size * .09 * side;
      const px = previous.x + (dx * offset - dy * lateral) / length;
      const py = previous.y + (dy * offset + dx * lateral) / length;
      addFootprint(previous, px, py, size, Math.atan2(dy, dx) + Math.PI / 2 + side * .14, now);
      previous.side = -side;
    }
  }
  previous.remainder = length <= limit ? (previous.remainder + length) % spacing : 0;
  previous.x = x;
  previous.y = y;
  if (!previous.prints.length) return;
  fading.add(token);
  if (!ticker) {
    ticker = canvas.app.ticker;
    ticker.add(fadeFootprints);
  }
}

function addFootprint(track, x, y, size, rotation, time) {
  if (!footprintLayer) {
    footprintLayer = canvas.interface.addChild(new PIXI.Container());
    footprintLayer.name = 'TomeFootprints';
    footprintLayer.eventMode = 'none';
  }
  if (track.prints.length >= 48) track.prints.shift().mark.destroy();
  const mark = footprintLayer.addChild(new PIXI.Graphics());
  mark.position.set(x, y);
  mark.rotation = rotation;
  mark.scale.set(size);
  mark.lineStyle(.013, 0xede6d7, .65);
  mark.beginFill(0x302a23);
  mark.drawEllipse(0, -.048, .038, .064);
  mark.drawRoundedRect(-.026, .027, .052, .06, .013);
  mark.endFill();
  mark.visible = false;
  track.prints.push({mark, time});
}

function fadeFootprints() {
  const now = performance.now();
  for (const token of fading) {
    if (!isVisible(token) || token.destroyed) {
      forget(token);
      continue;
    }
    const {prints} = tracks.get(token);
    const {x, y} = token.center;
    const clearance = Math.min(token.w, token.h) * .46;
    while (prints.length && now - prints[0].time >= FOOTPRINT_DURATION) prints.shift().mark.destroy();
    for (const {mark, time} of prints) {
      mark.alpha = .8 * (1 - ((now - time) / FOOTPRINT_DURATION) ** 2);
      mark.visible = Math.hypot(mark.x - x, mark.y - y) >= clearance &&
        (game.user.isGM || !canvas.visibility?.tokenVision ||
          canvas.visibility.testVisibility(mark.position, {tolerance: 0, object: token}));
    }
    if (!prints.length) fading.delete(token);
  }
  if (!fading.size) stopFading();
}

function stopFading() {
  ticker?.remove(fadeFootprints);
  ticker = undefined;
}

function forget(token) {
  for (const {mark} of tracks.get(token)?.prints ?? []) mark.destroy();
  tracks.delete(token);
  fading.delete(token);
  if (!fading.size) stopFading();
}

Hooks.on('refreshToken', recordPosition);
Hooks.on('destroyToken', forget);
Hooks.on('canvasTearDown', () => {
  stopFading();
  tracks.clear();
  fading.clear();
  if (!footprintLayer?.destroyed) footprintLayer?.destroy({children: true});
  footprintLayer = undefined;
});
