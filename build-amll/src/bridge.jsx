/*
 * AMLL 完整播放器界面桥接层
 *
 * 为什么需要这一层：
 *   `PrebuiltLyricPlayer` 不接 props，它所有数据都从 jotai atoms 里读。
 *   所以这里建一个独立的 jotai store，把夜航播放器的状态写进去，
 *   再把界面上的交互（播放/暂停、拖进度、上一首下一首、音量）反向抛出来，
 *   由主脚本接到自己那套 <audio> 上。
 *
 * 组件来源：@applemusic-like-lyrics/react-full（AGPL-3.0，见 vendor/amll/LICENSE）
 */
import React from "react";
import { createRoot } from "react-dom/client";
import { Provider, createStore } from "jotai";
import {
  PrebuiltLyricPlayer,
  musicIdAtom,
  musicNameAtom,
  musicArtistsAtom,
  musicAlbumNameAtom,
  musicCoverAtom,
  musicDurationAtom,
  musicPlayingAtom,
  musicPlayingPositionAtom,
  musicVolumeAtom,
  musicLyricLinesAtom,
  musicQualityAtom,
  onPlayOrResumeAtom,
  onSeekPositionAtom,
  onRequestPrevSongAtom,
  onRequestNextSongAtom,
  onChangeVolumeAtom,
  onToggleShuffleAtom,
  onCycleRepeatModeAtom,
  onClickControlThumbAtom,
  onRequestOpenMenuAtom,
  onLyricLineClickAtom,
  isLyricPageOpenedAtom,
  lyricBackgroundFPSAtom,
  lyricBackgroundRendererAtom,
  CSS_BACKGROUND_RENDERER_ID,
  lyricBackgroundRenderScaleAtom,
  lyricBackgroundStaticModeAtom,
  cssBackgroundPropertyAtom,
  playerControlsTypeAtom,
  musicQualityTagAtom,
  enableLyricTranslationLineAtom,
  enableLyricRomanLineAtom,
  enableLyricSwapTransRomanLineAtom,
  enableLyricLineBlurEffectAtom,
  enableLyricLineScaleEffectAtom,
  enableLyricLineSpringAnimationAtom,
  lyricSizePresetAtom,
  lyricFontWeightAtom,
  lyricWordFadeWidthAtom,
  lyricFontFamilyAtom,
  lyricLetterSpacingAtom,
  showMusicNameAtom,
  showMusicArtistsAtom,
  showMusicAlbumAtom,
  showVolumeControlAtom,
  showBottomControlAtom,
  showRemainingTimeAtom,
  hideLyricViewAtom,
  isShuffleEnabledAtom,
  repeatModeAtom,
} from "@applemusic-like-lyrics/react-full";
import { PixiRenderer } from "@applemusic-like-lyrics/core";
import { utils as pixiUtils } from "@pixi/core";
import "@applemusic-like-lyrics/core/style.css";
import "@applemusic-like-lyrics/react-full/style.css";

const store = createStore();
// Keep the lyric UI pre-mounted for the cover handoff, but keep expensive
// textures and a GPU renderer out of all ordinary playback screens. Static
// mode alone stops the ticker; it does not free the hidden WebGL canvas.
// PixiRenderer.onResize() writes the scaled size and calls app.resize(),
// which immediately overwrites it with the unscaled canvas client rect.
// Let the existing ResizeObserver drive Pixi directly. Define 1x as the
// old CSS-pixel size (including on high-DPI Windows) so fixing the knob
// never raises the previous default. Text and cover art are not in this canvas.
class ScaledPixiBackground extends PixiRenderer {
  constructor(canvas) {
    super(canvas);
    this.app.resizeTo = null;
    this.albumImages = new WeakSet();
    this.albumLoad = null;
    this.disposed = false;
    this.resizePending = null;
    this.resizeTimer = 0;
    this.lastResizeAt = 0;
    this.canvas.dataset.rikaBgPending = "";
    this.onContextLost = () => { this.canvas.dataset.rikaBgPending = ""; };
    this.onContextRestored = () => {
      if (!this.disposed && this.curContainer) this.presentFirstFrame();
    };
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
  }


  // Upstream creates a TextureCache entry for each album image. A destroyed
  // application releases its canvas but leaves the current image in that
  // module-wide cache unless its owning texture is explicitly destroyed.
  // Use a separate image per request so no image or texture is shared with
  // the real cover, CSS backgrounds, or another player/renderer.
  async setAlbum(album, isVideo = false) {
    if (this.disposed || !album) return;
    if (typeof album !== "string" || isVideo) {
      const previous = this.curContainer;
      await super.setAlbum(album, isVideo);
      if (!this.disposed && this.curContainer && this.curContainer !== previous &&
          this.canvas.hasAttribute("data-rika-bg-pending")) this.presentFirstFrame();
      return;
    }
    if (!album.trim()) return;
    this.albumLoad?.abort();
    const request = new AbortController();
    this.albumLoad = request;
    const img = new Image();
    this.albumImages.add(img);
    img.crossOrigin = "anonymous";
    const forgetRequest = () => { if (this.albumLoad === request) this.albumLoad = null; };
    try {
      let ready = false;
      // Retain the upstream image retry count, but stop immediately on close
      // or when a newer album supersedes this request.
      for (let attempt = 0; attempt < 5 && !ready && !request.signal.aborted; attempt++) {
        if (attempt) img.removeAttribute("src");
        ready = await new Promise((resolve) => {
          const finish = (loaded) => {
            request.signal.removeEventListener("abort", abort);
            img.onload = img.onerror = null;
            resolve(loaded);
          };
          const abort = () => {
            img.removeAttribute("src");
            finish(false);
          };
          request.signal.addEventListener("abort", abort, { once: true });
          img.onload = () => finish(img.naturalWidth > 0);
          img.onerror = () => finish(false);
          img.src = album;
        });
      }
      if (!ready || this.disposed || request.signal.aborted) return;
      // Keep the original Pixi sprite arrangement and cross-fades.
      await super.setAlbum(img, false);
      // The first Pixi container starts fully transparent over an opaque black
      // framebuffer. Publish only after real, current artwork has been drawn;
      // subsequent albums still use AMLL's original cross-fade.
      if (!this.disposed && !request.signal.aborted &&
          this.curContainer?.children?.[0]?.texture?.baseTexture?.resource?.source === img &&
          this.canvas.hasAttribute("data-rika-bg-pending")) this.presentFirstFrame();
    } catch (err) {
      if (!this.disposed && !request.signal.aborted) console.warn("[amll] background artwork unavailable", err);
    } finally {
      forgetRequest();
      // A result can race close while Pixi prepares the resource. If it
      // never joined the stage, that exact image's cache entry has no owner.
      const texture = pixiUtils.TextureCache[img._pixiId];
      if (texture?.baseTexture?.resource?.source === img &&
          !this.app?.stage?.children.some(group => group.children?.some(sprite => sprite.texture === texture))) {
        this.releaseAlbumTexture(texture);
      }
    }
  }

  releaseAlbumTexture(texture) {
    const base = texture?.baseTexture;
    if (!this.albumImages.has(base?.resource?.source)) return;
    // Texture.destroy(true) also removes a cache alias named after the
    // URL, which could be a different texture's alias. Release these exact
    // two objects instead (their IDs are unique to our image element).
    texture.destroy();
    if (!base.destroyed) base.destroy();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.albumLoad?.abort();
    clearTimeout(this.resizeTimer);
    this.resizePending = null;
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    const stage = this.app.stage;
    this.app.ticker.stop();
    const textures = new Set();
    for (const group of stage.children) {
      for (const sprite of group.children || []) {
        const texture = sprite.texture;
        if (this.albumImages.has(texture?.baseTexture?.resource?.source)) textures.add(texture);
      }
    }
    // All four animated sprites can point to the same owned texture.
    for (const child of stage.removeChildren()) child.destroy({ children: true });
    for (const texture of textures) this.releaseAlbumTexture(texture);
    for (const filter of stage.filters || []) filter.destroy();
    stage.filters = null;
    super.dispose();
  }

  // The CSS box can stretch the most recent complete frame while the
  // window is being dragged, instead of reallocating GL targets on each event.
  onResize(width, height) {
    if (this.disposed || !(width > 0 && height > 0) || !this.app?.renderer) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(width / dpr));
    const h = Math.max(1, Math.round(height / dpr));
    this.resizePending = [w, h];
    if (this.resizeTimer) return;
    const delay = Math.max(0, 90 - (performance.now() - this.lastResizeAt));
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = 0;
      this.flushResize();
    }, delay);
  }
  setRenderScale(scale) {
    // Upstream additionally rebuilt the filters even if the backing
    // dimensions were unchanged. Keep one authoritative resize path.
    this.currerntRenderScale = scale;
    this.onResize(this.canvas.clientWidth * window.devicePixelRatio * scale,
      this.canvas.clientHeight * window.devicePixelRatio * scale);
  }
  rebuildFilters() {
    const min = Math.min(this.canvas.width, this.canvas.height);
    const radius = (this.canvas.width + this.canvas.height) / 2;
    const tier = Number(min > 768) + Number(min > 1536);
    const filters = this.app?.stage?.filters;
    if (filters?.length && this.rikaFilterTier === tier &&
        "radius" in filters[filters.length - 1] && "radius" in filters[filters.length - 2]) {
      // Only the two pinch radii depend on dimensions in this size tier.
      // Retain their direction and all expensive blur/filter allocations.
      filters[filters.length - 1].radius = radius;
      filters[filters.length - 2].radius = radius;
      return;
    }
    const oldCenters = filters?.slice(-2).map(f => f.center).map(c =>
      c ? (Array.isArray(c) ? [...c] : [c.x, c.y]) : null);
    super.rebuildFilters();
    this.rikaFilterTier = tier;
    // Threshold crossings add/remove blur passes, not randomize the image.
    if (oldCenters?.length === 2 && oldCenters.every(Boolean)) {
      this.app.stage.filters.slice(-2).forEach((f, i) => { f.center = oldCenters[i]; });
    }
  }
  flushResize() {
    if (this.disposed || !this.resizePending || !this.app?.renderer || this.app.renderer.gl?.isContextLost()) return;
    const [w, h] = this.resizePending;
    this.resizePending = null;
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.lastResizeAt = performance.now();
    this.app.renderer.resize(w, h);
    this.rebuildFilters();
    // After changing the drawing buffer, draw before yielding to Chromium.
    // A paused/static renderer must not expose a cleared framebuffer.
    if (this.curContainer) {
      this.onTick(0);
      this.app.render();
    }
  }
  presentFirstFrame() {
    if (this.disposed || !this.curContainer || this.app?.renderer?.gl?.isContextLost()) return;
    clearTimeout(this.resizeTimer);
    this.resizeTimer = 0;
    this.flushResize();
    this.curContainer.alpha = 1;
    this.onTick(0);
    this.app.render();
    delete this.canvas.dataset.rikaBgPending;
  }
}
const configuredBackground = store.get(lyricBackgroundRendererAtom);
const lyricBackgroundActive = configuredBackground.renderer === PixiRenderer
  ? { ...configuredBackground, renderer: ScaledPixiBackground }
  : configuredBackground;
const lyricBackgroundSleeping = { renderer: CSS_BACKGROUND_RENDERER_ID };
store.set(lyricBackgroundRendererAtom, lyricBackgroundSleeping);

/* ---------- 数据 atom 映射：主脚本按字段名写入 ---------- */
const DATA_ATOMS = {
  id: musicIdAtom,
  name: musicNameAtom,
  artists: musicArtistsAtom, // [{ name, id }]
  album: musicAlbumNameAtom,
  cover: musicCoverAtom,
  duration: musicDurationAtom,
  playing: musicPlayingAtom,
  position: musicPlayingPositionAtom, // 毫秒
  volume: musicVolumeAtom, // 0..1
  lines: musicLyricLinesAtom, // LyricLine[]
  quality: musicQualityAtom,
};

/* ---------- AMLL 原版配置 atom 映射 ---------- */
const CONFIG_ATOMS = {
  enableTranslation: enableLyricTranslationLineAtom,
  enableRoman: enableLyricRomanLineAtom,
  swapTransRoman: enableLyricSwapTransRomanLineAtom,
  enableBlur: enableLyricLineBlurEffectAtom,
  enableScale: enableLyricLineScaleEffectAtom,
  enableSpring: enableLyricLineSpringAnimationAtom,
  hideLyricView: hideLyricViewAtom,
  sizePreset: lyricSizePresetAtom,
  fontWeight: lyricFontWeightAtom,
  wordFadeWidth: lyricWordFadeWidthAtom,
  fontFamily: lyricFontFamilyAtom,
  letterSpacing: lyricLetterSpacingAtom,
  showMusicName: showMusicNameAtom,
  showMusicArtists: showMusicArtistsAtom,
  showMusicAlbum: showMusicAlbumAtom,
  showVolumeControl: showVolumeControlAtom,
  showBottomControl: showBottomControlAtom,
  showRemainingTime: showRemainingTimeAtom,
  bgFPS: lyricBackgroundFPSAtom,
  bgScale: lyricBackgroundRenderScaleAtom,
  bgStatic: lyricBackgroundStaticModeAtom,
  cssBg: cssBackgroundPropertyAtom,
  controlsType: playerControlsTypeAtom,
  qualityTag: musicQualityTagAtom,
};

/* ---------- 交互回调：主脚本注册，界面触发 ---------- */
const hooks = {
  play: null, // 点播放/暂停
  seek: null, // 拖进度（毫秒）
  prev: null,
  next: null,
  volume: null, // 0..1
  cycleRepeat: null,
  toggleShuffle: null,
  close: null, // 点顶部横条
  menu: null, // 点「⋯」菜单按钮
  lyricClick: null,
};

/** 事件 atom 的形状是 { onEmit?: (...args) => void } */
function emitter(key) {
  return {
    onEmit: (...args) => {
      const fn = hooks[key];
      if (typeof fn === "function") return fn(...args);
      return undefined;
    },
  };
}

/* ---------- 初始值，避免首帧读到 undefined ---------- */
store.set(isLyricPageOpenedAtom, false);
store.set(musicIdAtom, "");
store.set(musicNameAtom, "");
store.set(musicArtistsAtom, []);
store.set(musicAlbumNameAtom, "");
store.set(musicCoverAtom, "");
store.set(musicDurationAtom, 0);
store.set(musicPlayingAtom, false);
store.set(musicPlayingPositionAtom, 0);
store.set(musicVolumeAtom, 1);
store.set(musicLyricLinesAtom, []);
store.set(musicQualityAtom, {
  type: "none",
  codec: "",
  channels: 2,
  sampleRate: 44100,
  sampleFormat: "",
});

/*
 * 歌词字体/字重/字距一律用 AMLL 原版默认值，不再覆盖。
 * （原先这里设 700 / 自定义字族 / -0.01em 是自定样式，已移除）
 */

store.set(isShuffleEnabledAtom, true);
store.set(repeatModeAtom, "off");

store.set(onPlayOrResumeAtom, emitter("play"));
store.set(onSeekPositionAtom, emitter("seek"));
store.set(onRequestPrevSongAtom, emitter("prev"));
store.set(onRequestNextSongAtom, emitter("next"));
store.set(onChangeVolumeAtom, emitter("volume"));
store.set(onToggleShuffleAtom, emitter("toggleShuffle"));
store.set(onCycleRepeatModeAtom, emitter("cycleRepeat"));
store.set(onClickControlThumbAtom, emitter("close"));
store.set(onRequestOpenMenuAtom, emitter("menu"));
store.set(onLyricLineClickAtom, emitter("lyricClick"));

/* ---------- 挂载 ---------- */
let reactRoot = null;
let mounted = false;
let mountHost = null;

function App() {
  return React.createElement(PrebuiltLyricPlayer, {
    id: "amll-full-player",
    style: { width: "100%", height: "100%" },
  });
}

window.__amllFull = {
  ok: true,
  hooks,

  mount(el) {
    if (mounted || !el) return false;
    try {
      mountHost = el;
      el.dataset.rikaBgState = "sleep";
      reactRoot = createRoot(el);
      reactRoot.render(
        React.createElement(Provider, { store }, React.createElement(App)),
      );
      mounted = true;
      return true;
    } catch (err) {
      window.__amllFull.ok = false;
      window.__amllFull.error = String((err && err.message) || err);
      return false;
    }
  },

  /** 批量写状态；只处理认识的字段，其余忽略 */
  set(patch) {
    if (!patch || typeof patch !== "object") return;
    for (const key of Object.keys(patch)) {
      const atom = DATA_ATOMS[key];
      if (!atom) continue;
      const value = patch[key];
      if (value === undefined) continue;
      try {
        store.set(atom, value);
      } catch (err) {
        // 单个字段写失败不该打断整轮更新
        console.warn("[amll-full] 写入 " + key + " 失败：", err);
      }
    }
  },

  /**
   * 同步随机 / 循环两个按钮的状态。
   * AMLL 的 RepeatMode 是 off / one / all，我们是 order / one / shuffle，
   * 所以映射一下：order → off，one → one，shuffle → all。
   */
  setModes(modes) {
    if (!modes || typeof modes !== "object") return;
    try {
      if (typeof modes.shuffle === "boolean") store.set(isShuffleEnabledAtom, modes.shuffle);
      if (modes.repeat) {
        const map = { order: "off", one: "one", shuffle: "all" };
        store.set(repeatModeAtom, map[modes.repeat] || "off");
      }
    } catch (err) {
      console.warn("[amll-full] 设置播放模式失败：", err);
    }
  },

  /** 读取当前模式（调试用） */
  getModes() {
    try {
      return {
        shuffle: store.get(isShuffleEnabledAtom),
        repeat: store.get(repeatModeAtom),
      };
    } catch (err) {
      return null;
    }
  },

  /** 背景帧率（设置里那一档），0 表示静态 */
  setBackgroundFPS(fps) {
    try {
      store.set(lyricBackgroundFPSAtom, Number(fps) || 0);
    } catch (err) {}
  },

  /** 歌词页开关，AMLL 用它决定一些动效 */

  // The lyric player needs its own frame loop in every visible mode. A
  // CSS or full-cover background is not a signal to disable the lyric text.
  setLyricPresentation(open, useRenderer, fps, retainRenderer = false) {
    try {
      const current = store.get(lyricBackgroundRendererAtom);
      const active = (open && useRenderer) || (retainRenderer && current === lyricBackgroundActive);
      const next = active ? lyricBackgroundActive : lyricBackgroundSleeping;
      if (mountHost) mountHost.dataset.rikaBgState = active ?
        (next.renderer === CSS_BACKGROUND_RENDERER_ID ? "css" : "live") : "sleep";
      store.set(isLyricPageOpenedAtom, !!open);
      store.set(lyricBackgroundFPSAtom, Math.max(1, Number(fps) || 1));
      if (current !== next) store.set(lyricBackgroundRendererAtom, next);
    } catch (err) {}
  },

  /** 读取全部 AMLL 原版配置 */
  getConfigValue(key) {
    const atom = CONFIG_ATOMS[key];
    return atom ? store.get(atom) : undefined;
  },

  getConfig() {
    const out = {};
    for (const k of Object.keys(CONFIG_ATOMS)) {
      try { out[k] = store.get(CONFIG_ATOMS[k]); } catch (err) {}
    }
    return out;
  },

  /** 写入单项 AMLL 原版配置（atomWithStorage 会自动持久化到 localStorage） */
  setConfig(key, value) {
    const atom = CONFIG_ATOMS[key];
    if (!atom) return false;
    try {
      store.set(atom, value);
      return true;
    } catch (err) {
      console.warn("[amll-full] 设置配置 " + key + " 失败：", err);
      return false;
    }
  },
};

window.dispatchEvent(new CustomEvent("amll-full-ready", { detail: window.__amllFull }));
