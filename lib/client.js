// dsh-video-player — browser half.
//
// Floating, draggable, resizable player. The SOURCE (Stash base URL, channel,
// link, starting scene) lives in the real DSH settings page registered by the
// host half: Settings → dsh-video-player. This client polls
// GET /api/dsh-video-player/config and pushes quick changes back with POST, so
// the settings page and the floating window stay in sync. Window geometry
// (size/opacity/position) stays local (localStorage) so dragging never fights
// the settings page.
//
// The client is self-contained (plain DOM, no client-runtime service), so it
// injects nothing and activates immediately.

window.__ModuleLoader__.load({
  id: "dsh-video-player",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    //#region constants
    var GEO_KEY = "dsh-video-player:geometry";
    var CHANNELS = [
      { id: "stash", label: "Stash" },
      { id: "custom", label: "Custom link" },
      { id: "youtube", label: "YouTube" },
      { id: "twitch", label: "Twitch" },
      { id: "jellyfin", label: "Jellyfin" }
    ];
    var GEO_DEFAULTS = { w: 480, h: 320, opacity: 1, left: 40, top: 80 };
    var SOURCE_DEFAULTS = { base: "http://host.docker.internal:9999", channel: "stash", url: "", scene: 1 };
    //#endregion

    //#region geometry persistence (local only)
    function loadGeo() {
      try {
        var raw = localStorage.getItem(GEO_KEY);
        if (raw) { var p = JSON.parse(raw); for (var k in GEO_DEFAULTS) { if (typeof p[k] === "undefined") p[k] = GEO_DEFAULTS[k]; } return p; }
      } catch (e) { /* ignore */ }
      var c = {}; for (var k2 in GEO_DEFAULTS) c[k2] = GEO_DEFAULTS[k2]; return c;
    }
    function saveGeo() {
      try { localStorage.setItem(GEO_KEY, JSON.stringify(geo)); } catch (e) { /* ignore */ }
    }
    var geo = loadGeo();
    //#endregion

    //#region helpers
    function sceneUrl(no) {
      var b = src.base.replace(/\/+$/, "");
      return b + "/scene/" + no + "/stream";
    }
    function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
    function el(tag, style, text) {
      var e = document.createElement(tag);
      if (style) e.style.cssText = style;
      if (text != null) e.textContent = text;
      return e;
    }
    function channelLabel(id) {
      for (var i = 0; i < CHANNELS.length; i++) { if (CHANNELS[i].id === id) return CHANNELS[i].label; }
      return null;
    }
    function youtubeEmbed(url) {
      var id = null;
      var m = /(?:youtube\.com\/(?:watch\?.*v=|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(url);
      if (m) id = m[1];
      if (!id && /^[A-Za-z0-9_-]{6,}$/.test(url.trim())) id = url.trim();
      return id ? "https://www.youtube.com/embed/" + id + "?autoplay=1" : null;
    }
    function twitchEmbed(url) {
      var m = /twitch\.tv\/([A-Za-z0-9_]+)/.exec(url);
      if (!m) return null;
      var parent = window.location.hostname || "localhost";
      return "https://player.twitch.tv/?channel=" + encodeURIComponent(m[1]) + "&parent=" + encodeURIComponent(parent);
    }
    function detectChannel(url) {
      if (!url) return null;
      var u = url.toLowerCase();
      if (/(youtube\.com|youtu\.be)/.test(u)) return "youtube";
      if (/twitch\.tv/.test(u)) return "twitch";
      if (/(jellyfin|:8096|:8097)/.test(u)) return "jellyfin";
      if (/\.(mp4|webm|ogv|mov|m4v|mkv)(\?.*)?$/.test(url)) return "custom";
      return null;
    }
    //#endregion

    var src = { base: SOURCE_DEFAULTS.base, channel: SOURCE_DEFAULTS.channel, url: SOURCE_DEFAULTS.url, scene: SOURCE_DEFAULTS.scene };
    var dirtyUntil = 0;

    //#region settings API (host settings page)
    async function fetchConfig() {
      try {
        var r = await fetch("/api/dsh-video-player/config");
        if (!r.ok) return;
        var data = await r.json();
        if (Date.now() < dirtyUntil) return;
        var changed = false;
        for (var k in SOURCE_DEFAULTS) {
          if (typeof data[k] !== "undefined" && data[k] !== src[k]) { src[k] = data[k]; changed = true; }
        }
        if (changed) syncSourceUi();
      } catch (e) { /* host route absent: keep local source */ }
    }
    function pushConfig(patch) {
      dirtyUntil = Date.now() + 3000;
      try {
        fetch("/api/dsh-video-player/config", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch)
        }).catch(function () {});
      } catch (e) { /* ignore */ }
    }
    //#endregion

    //#region apply
    function apply(ctx) {
      var container = el("div", "position:fixed;z-index:99999;background:#000;border:1px solid #333;" +
        "border-radius:8px;box-shadow:0 8px 40px rgba(0,0,0,.6);display:flex;flex-direction:column;" +
        "overflow:hidden;font-family:system-ui,sans-serif;user-select:none;");
      container.dataset.dshPlugin = "dsh-video-player";
      container.style.width = geo.w + "px";
      container.style.height = geo.h + "px";
      container.style.left = geo.left + "px";
      container.style.top = geo.top + "px";
      container.style.opacity = String(geo.opacity);

      var bar = el("div", "display:flex;align-items:center;gap:6px;padding:5px 8px;background:#111;" +
        "color:#eee;font-size:12px;cursor:grab;white-space:nowrap;");
      var btn = "background:#2b2b2b;border:1px solid #444;color:#eee;border-radius:4px;padding:2px 8px;font-size:12px;cursor:pointer;line-height:1.4;";
      var inputS = "background:#1a1a1a;border:1px solid #444;color:#eee;border-radius:4px;padding:2px 6px;font-size:12px;text-align:center;";
      var videoStyle = "flex:1 1 auto;width:100%;height:100%;background:#000;display:block;object-fit:contain;";
      var statusStyle = "color:#888;font-size:11px;padding:0 8px 3px;word-break:break-all;";

      // status (declared before use by onMediaError)
      var status = el("div", statusStyle, "");

      // media host holds either <video> or <iframe>
      var mediaHost = el("div", "flex:1 1 auto;position:relative;background:#000;overflow:hidden;");
      var video = null, iframe = null;

      function onMediaError() {
        status.textContent = (src.channel === "stash"
          ? "Scene " + src.scene + " not available \u2014 check the Stash base in Settings \u2192 dsh-video-player."
          : "Couldn't play: " + (video && video.src ? video.src : (src.url || "(empty link)")));
      }

      function ensureVideo() {
        if (video) { video.style.display = "block"; if (iframe) iframe.style.display = "none"; return video; }
        video = el("video", videoStyle);
        video.controls = true; video.playsInline = true;
        video.addEventListener("error", onMediaError);
        mediaHost.appendChild(video);
        if (iframe) iframe.style.display = "none";
        return video;
      }
      function ensureIframe() {
        if (iframe) { iframe.style.display = "block"; if (video) video.style.display = "none"; return iframe; }
        iframe = el("iframe", "position:absolute;inset:0;width:100%;height:100%;border:none;display:block;");
        iframe.setAttribute("allow", "autoplay; fullscreen; encrypted-media; picture-in-picture");
        iframe.setAttribute("allowfullscreen", "");
        mediaHost.appendChild(iframe);
        if (video) video.style.display = "none";
        return iframe;
      }

      // --- title bar controls ---
      var title = el("span", "font-weight:600;margin-right:4px;", "Video");

      // custom channel dropdown
      var chanWrap = el("div", "position:relative;", null);
      var channelSel = el("button", btn, channelLabel(src.channel) || "Stash");
      var chanMenu = el("div", "position:absolute;top:100%;left:0;margin-top:2px;background:#1a1a1a;border:1px solid #444;border-radius:6px;padding:4px;display:none;flex-direction:column;min-width:130px;z-index:100001;", null);
      for (var ci = 0; ci < CHANNELS.length; ci++) {
        (function (ch) {
          var b = el("button", "background:transparent;border:none;color:#eee;text-align:left;padding:4px 8px;font-size:12px;cursor:pointer;border-radius:4px;", ch.label);
          b.addEventListener("mouseenter", function () { b.style.background = "#333"; });
          b.addEventListener("mouseleave", function () { b.style.background = "transparent"; });
          b.addEventListener("click", function (e) {
            e.stopPropagation();
            chanMenu.style.display = "none";
            setChannel(ch.id);
          });
          chanMenu.appendChild(b);
        })(CHANNELS[ci]);
      }
      channelSel.addEventListener("click", function (e) { e.stopPropagation(); chanMenu.style.display = chanMenu.style.display === "flex" ? "none" : "flex"; });
      setTimeout(function () { document.addEventListener("click", function () { chanMenu.style.display = "none"; }); }, 0);
      chanWrap.appendChild(channelSel);
      chanWrap.appendChild(chanMenu);

      // scene controls (stash)
      var prevBtn = el("button", btn, "\u25C0");
      var nextBtn = el("button", btn, "\u25B6");
      var sceneInput = el("input", inputS, null);
      sceneInput.type = "number"; sceneInput.min = "0"; sceneInput.value = String(src.scene);
      sceneInput.style.width = "46px";
      var goBtn = el("button", btn, "Go");

      // url input (link channels)
      var urlInput = el("input", inputS + ";flex:1 1 auto;text-align:left;min-width:70px;", null);
      urlInput.type = "text"; urlInput.placeholder = "Paste a link\u2026"; urlInput.value = src.url || "";
      var playLink = el("button", btn, "\u25B6");

      var gearBtn = el("button", btn, "\u2699");
      var hideBtn = el("button", btn + ";margin-left:auto;", "\u2715");

      bar.appendChild(title);
      bar.appendChild(chanWrap);
      bar.appendChild(prevBtn);
      bar.appendChild(nextBtn);
      bar.appendChild(sceneInput);
      bar.appendChild(goBtn);
      bar.appendChild(urlInput);
      bar.appendChild(playLink);
      bar.appendChild(gearBtn);
      bar.appendChild(hideBtn);

      container.appendChild(bar);
      container.appendChild(mediaHost);
      container.appendChild(status);

      // resize handle
      var handle = el("div", "position:absolute;width:16px;height:16px;right:0;bottom:0;cursor:nwse-resize;" +
        "background:linear-gradient(135deg,transparent 50%,#555 50%);");
      container.appendChild(handle);

      document.body.appendChild(container);

      //#region channel visibility
      function isSceneChannel() { return src.channel === "stash"; }
      function applyChannelVisibility() {
        var sceneOn = isSceneChannel();
        prevBtn.style.display = sceneOn ? "" : "none";
        nextBtn.style.display = sceneOn ? "" : "none";
        sceneInput.style.display = sceneOn ? "" : "none";
        goBtn.style.display = sceneOn ? "" : "none";
        urlInput.style.display = sceneOn ? "none" : "";
        playLink.style.display = sceneOn ? "none" : "";
        title.textContent = sceneOn ? "Stash" : "Video";
      }
      //#endregion

      //#region media source
      function applySource() {
        var s = "";
        if (src.channel === "stash") {
          s = sceneUrl(src.scene);
          ensureVideo(); video.src = s;
          try { video.load(); video.play().catch(function () {}); } catch (e) {}
        } else if (src.channel === "youtube") {
          s = youtubeEmbed(src.url);
          if (s) { ensureIframe(); iframe.src = s; } else { status.textContent = "Couldn't read a YouTube id from: " + src.url; }
        } else if (src.channel === "twitch") {
          s = twitchEmbed(src.url);
          if (s) { ensureIframe(); iframe.src = s; } else { status.textContent = "Couldn't read a Twitch channel from: " + src.url; }
        } else {
          s = src.url;
          ensureVideo(); video.src = s;
          try { video.load(); video.play().catch(function () {}); } catch (e) {}
        }
        status.textContent = s || "";
      }
      //#endregion

      //#region source sync
      function syncSourceUi() {
        channelSel.textContent = channelLabel(src.channel) || "Stash";
        urlInput.value = src.url || "";
        sceneInput.value = String(src.scene);
        applyChannelVisibility();
        applySource();
      }
      function setChannel(id) {
        if (!channelLabel(id)) id = "stash";
        src.channel = id;
        channelSel.textContent = channelLabel(id);
        applyChannelVisibility();
        applySource();
        pushConfig({ channel: id });
      }
      function setScene(no) {
        src.scene = Math.max(0, Math.floor(no));
        sceneInput.value = String(src.scene);
        if (isSceneChannel()) applySource();
        pushConfig({ scene: src.scene });
      }
      function playFromField() {
        src.url = urlInput.value.trim();
        var detected = detectChannel(src.url);
        if (detected) {
          src.channel = detected;
          channelSel.textContent = channelLabel(detected);
        }
        applyChannelVisibility();
        applySource();
        pushConfig({ url: src.url, channel: src.channel });
      }
      //#endregion

      //#region wiring
      prevBtn.addEventListener("click", function () { setScene(src.scene - 1); });
      nextBtn.addEventListener("click", function () { setScene(src.scene + 1); });
      goBtn.addEventListener("click", function () { setScene(Number(sceneInput.value) || src.scene); });
      sceneInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { setScene(Number(sceneInput.value) || src.scene); } });
      urlInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { playFromField(); } });
      playLink.addEventListener("click", function () { playFromField(); });
      urlInput.addEventListener("paste", function () {
        setTimeout(function () { if (urlInput.value.trim()) playFromField(); }, 0);
      });
      urlInput.addEventListener("change", function () { if (urlInput.value.trim()) playFromField(); });
      //#endregion

      //#region config panel (gear) — geometry only
      var panel = el("div", "position:absolute;top:32px;right:8px;z-index:100000;background:#161616;border:1px solid #444;" +
        "border-radius:8px;padding:10px;display:none;flex-direction:column;gap:8px;width:260px;color:#eee;font-size:12px;");
      function fieldRow(label) {
        var row = el("div", "display:flex;align-items:center;gap:6px;");
        row.appendChild(el("span", "width:72px;color:#aaa;", label + ":"));
        return row;
      }

      var cfgTitle = el("div", "font-weight:600;", "Window");
      var cfgBaseInput = el("input", inputS + ";flex:1;text-align:left;", null); cfgBaseInput.value = src.base;
      var cfgBaseRow = fieldRow("Stash base"); cfgBaseRow.appendChild(cfgBaseInput);
      var wInput = el("input", inputS + ";flex:1;", null); wInput.type = "number"; wInput.value = String(geo.w);
      var hInput = el("input", inputS + ";flex:1;", null); hInput.type = "number"; hInput.value = String(geo.h);
      var opacityInput = el("input", inputS + ";flex:1;", null); opacityInput.type = "range"; opacityInput.min = "0.3"; opacityInput.max = "1"; opacityInput.step = "0.05"; opacityInput.value = String(geo.opacity);
      var wRow = fieldRow("Width"); wRow.appendChild(wInput);
      var hRow = fieldRow("Height"); hRow.appendChild(hInput);
      var opRow = fieldRow("Opacity"); opRow.appendChild(opacityInput);
      var hint = el("div", "color:#777;font-size:11px;margin-top:-4px;", "Channel & source: use the dropdown / link field above. Stash base is the scene server root.");
      var applyCfg = el("button", btn, "Apply");
      var closeCfg = el("button", btn, "Close");
      applyCfg.addEventListener("click", function () {
        geo.w = clamp(parseInt(wInput.value, 10) || geo.w, 200, 1600);
        geo.h = clamp(parseInt(hInput.value, 10) || geo.h, 140, 1200);
        geo.opacity = clamp(parseFloat(opacityInput.value) || 1, 0.3, 1);
        container.style.width = geo.w + "px";
        container.style.height = geo.h + "px";
        container.style.opacity = String(geo.opacity);
        saveGeo();
        // Stash base (scene server root) — only used by the Stash channel.
        src.base = cfgBaseInput.value.trim() || src.base;
        applySource();
        pushConfig({ base: src.base });
      });
      closeCfg.addEventListener("click", function () { panel.style.display = "none"; });
      gearBtn.addEventListener("click", function () { panel.style.display = panel.style.display === "flex" ? "none" : "flex"; });

      panel.appendChild(cfgTitle);
      panel.appendChild(cfgBaseRow);
      panel.appendChild(wRow);
      panel.appendChild(hRow);
      panel.appendChild(opRow);
      panel.appendChild(hint);
      var cfgBtns = el("div", "display:flex;gap:6px;"); cfgBtns.appendChild(applyCfg); cfgBtns.appendChild(closeCfg);
      panel.appendChild(cfgBtns);
      container.appendChild(panel);
      //#endregion

      //#region dragging
      var drag = { on: false, dx: 0, dy: 0 };
      // Don't start a drag from an interactive child (inputs, buttons, select)
      // — otherwise the link/type field and every button would only drag the
      // window and never receive clicks/keyboard focus.
      function onBarDown(e) {
        var t = e.target;
        if (t && t.closest && t.closest("input,button,select,textarea,label")) return;
        drag.on = true; drag.dx = e.clientX - container.offsetLeft; drag.dy = e.clientY - container.offsetTop; e.preventDefault();
      }
      function onMove(e) { if (drag.on) { container.style.left = Math.max(0, e.clientX - drag.dx) + "px"; container.style.top = Math.max(0, e.clientY - drag.dy) + "px"; } }
      function onUp() { if (drag.on) { drag.on = false; geo.left = container.offsetLeft; geo.top = container.offsetTop; saveGeo(); } }
      bar.addEventListener("mousedown", onBarDown);
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      //#endregion

      //#region resizing
      var resizing = false, rsX = 0, rsY = 0, rsW = 0, rsH = 0;
      function onRMove(ev) { if (!resizing) return; var w = Math.max(200, rsW + (ev.clientX - rsX)); var h = Math.max(140, rsH + (ev.clientY - rsY)); geo.w = w; geo.h = h; container.style.width = w + "px"; container.style.height = h + "px"; }
      function onRUp() { if (resizing) { resizing = false; window.removeEventListener("mousemove", onRMove); window.removeEventListener("mouseup", onRUp); saveGeo(); } }
      function onHandleDown(e) { resizing = true; rsX = e.clientX; rsY = e.clientY; rsW = geo.w; rsH = geo.h; window.addEventListener("mousemove", onRMove); window.addEventListener("mouseup", onRUp); e.preventDefault(); e.stopPropagation(); }
      handle.addEventListener("mousedown", onHandleDown);
      //#endregion

      //#region hide / show
      var summon = el("button", "position:fixed;right:16px;top:16px;z-index:99999;background:#2b2b2b;border:1px solid #444;color:#eee;border-radius:20px;padding:6px 12px;font-size:12px;cursor:pointer;display:none;", "\u25B6 Video");
      function onHide() { container.style.display = "none"; summon.style.display = "block"; }
      function onShow() { container.style.display = "flex"; summon.style.display = "none"; }
      hideBtn.addEventListener("click", onHide);
      summon.addEventListener("click", onShow);
      document.body.appendChild(summon);
      //#endregion

      //#region settings poll loop
      fetchConfig();
      var pollTimer = setInterval(fetchConfig, 2500);
      //#endregion

      //#region cleanup
      function dispose() {
        clearInterval(pollTimer);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("mousemove", onRMove);
        window.removeEventListener("mouseup", onRUp);
        container.remove();
        summon.remove();
      }
      if (ctx && typeof ctx.effect === "function") { ctx.effect(function () { return dispose; }, "dsh-video-player: lifecycle"); }
      window.addEventListener("beforeunload", dispose);
      //#endregion

      // initial paint
      applyChannelVisibility();
      applySource();
    }
    //#endregion

    exports.apply = apply;
    exports.inject = [];
    return module.exports;
  }
});
