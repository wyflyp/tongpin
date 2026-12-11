// 同频 · store.js —— 全部持久化/同步的唯一入口（设计.md R10/R17）
// 页面逻辑禁止直接 localStorage/fetch。换通道（Sites backend / MQTT / WebRTC）
// 只替换本文件的实现，接口签名不变。
(function (global) {
  'use strict';

  // ---- 接口定义（参考实现：LocalStorage + BroadcastChannel，本机演示通道） ----
  // saveCapsule(c)      c = {id, unlockAt, status, audioMeta, textB, sealedA, sealedB, openedAt}
  // loadCapsule(id)     -> c | null
  // putHoldState(id, role, holding)   role = 'a'|'b'；写入即时心跳并经 BroadcastChannel 广播
  // getHoldState(id)    -> {a:boolean, b:boolean, aAt:number, bAt:number}
  // markOpened(id, at)
  // saveAudio(id, blob) / loadAudio(id) -> Blob|null
  //
  // 诚实边界：本实现仅在"同一设备"内同步按住状态（双标签页/分屏）。
  // 跨设备真实双人 = M3'(F0 MQTT → F WebRTC) / M4'(凭证交换)。调用方通过
  // store.channel 感知当前通道能力，UI 必须如实展示（"本地演示通道"）。

  var NS = 'tongpin:';
  var caps = function (id) { try { return JSON.parse(localStorage.getItem(NS + 'c:' + id)); } catch (e) { return null; } };

  function channelName(id) { return NS + 'hold:' + id; }
  var chans = {};
  function bus(id) {
    if (!chans[id] && 'BroadcastChannel' in global) {
      chans[id] = new BroadcastChannel(channelName(id));
    }
    return chans[id] || null;
  }

  var store = {
    channel: 'local',           // 'local' | 'backend' | 'mqtt' | 'webrtc'
    label: '本地演示通道 · 同设备', // UI 诚实标注用
    crossDevice: false,

    saveCapsule: function (c) { localStorage.setItem(NS + 'c:' + c.id, JSON.stringify(c)); return c; },
    loadCapsule: function (id) { return caps(id); },

    putHoldState: function (id, role, holding) {
      var key = NS + 'h:' + id;
      var s; try { s = JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { s = {}; }
      s[role] = { holding: !!holding, at: Date.now() };
      localStorage.setItem(key, JSON.stringify(s));
      var b = bus(id); if (b) b.postMessage({ role: role, holding: !!holding, at: Date.now() });
    },

    getHoldState: function (id) {
      var s; try { s = JSON.parse(localStorage.getItem(NS + 'h:' + id)) || {}; } catch (e) { s = {}; }
      var fresh = function (r) { return r && r.holding && (Date.now() - r.at < 2500); };
      return { a: fresh(s.a), b: fresh(s.b), aAt: s.a ? s.a.at : 0, bAt: s.b ? s.b.at : 0 };
    },

    onPeerHold: function (id, cb) {           // 同设备对侧实时（BroadcastChannel）
      var b = bus(id); if (b) b.onmessage = function (ev) { cb(ev.data); };
    },

    markOpened: function (id, at) {
      var c = caps(id); if (!c) return null;
      c.status = 'opened'; c.openedAt = at || Date.now();
      localStorage.setItem(NS + 'c:' + id, JSON.stringify(c));
      return c;
    },

    saveAudio: function (id, blob) {
      return new Promise(function (resolve) {
        var r = new FileReader();
        r.onload = function () { try { localStorage.setItem(NS + 'a:' + id, JSON.stringify({ type: blob.type, data: r.result })); } catch (e) {} resolve(); };
        r.readAsDataURL(blob);
      });
    },
    loadAudio: function (id) {
      var raw; try { raw = JSON.parse(localStorage.getItem(NS + 'a:' + id)); } catch (e) { return null; }
      return raw || null;   // {type, data:dataURL}
    }
  };

  global.TongpinStore = store;
})(window);
