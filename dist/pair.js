// 同频 · 路B「真双人」客户端。
// 只发同源请求到平台 Function：/functions/v1/app/api/...。
// 这里没有数据库地址、没有存储凭证、也没有任何可以直接拼路径的入口 ——
// 配对码能不能对上、另一半归谁，都由服务端判定（function/routes.mjs）。
// v1.1：A 这一侧的内存里不该出现 B 的钥匙。它拿到的是一张邀请函的路径，
// 点开的人从服务端领走自己那一半的凭证（设计决策见 docs/设计.md R50）。
(function () {
  'use strict';

  var BASE = '/functions/v1/app/api';

  function request(path, payload, method) {
    var options = {
      method: method || 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
    };
    if (method !== 'GET') {
      options.headers = { 'content-type': 'application/json' };
      options.body = JSON.stringify(payload || {});
    }
    return fetch(BASE + path, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (body) {
        if (response.status === 404 && body.error !== 'not_found') {
          // 站点还没带上 Function（旧产物）：说成通道不可用，而不是"配对码不对"
          var missing = new Error('function_unavailable');
          missing.code = 'function_unavailable';
          throw missing;
        }
        if (!response.ok || body.ok !== true) {
          var error = new Error(body.error || ('HTTP ' + response.status));
          error.code = body.error || 'http_' + response.status;
          error.status = response.status;
          throw error;
        }
        return body;
      });
    }, function () {
      var offline = new Error('network_unreachable');
      offline.code = 'network_unreachable';
      throw offline;
    });
  }

  function format(code) {
    if (!code) return '';
    var compact = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
    return compact.length === 8 ? compact.slice(0, 4) + '·' + compact.slice(4) : compact;
  }

  // 链接里的 ?pair=CODE 是房间坐标；?i=INVITE 是转交邀请函，?t=TOKEN 是上一版直接放钥匙的老链接。
  // 配对码可以念出来，凭证不该被念出来 —— 所以它们只随链接走，也不进任何展示位。
  function compact(raw, length) {
    if (!raw) return null;
    var value = String(raw).toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '');
    return value.length === length ? value : null;
  }

  function param(name, length) {
    try {
      return compact(new URL(location.href).searchParams.get(name), length);
    } catch (e) {
      return null;
    }
  }

  // 每一次写自己都要带上"这一半"的凭证：A 用 create 交给它的 token_a，
  // B 用点开邀请函时服务端交给它的那把钥匙。谁都没有对方的。
  function mine(payload, token) {
    if (token) payload.token = token;
    return payload;
  }

  window.TongpinPair = {
    health: function () { return request('/health', null, 'GET'); },
    create: function () { return request('/pair/create', {}); },
    invite: function (code, token) { return request('/pair/invite', mine({ code: code }, token)); },
    join: function (code, credential) {
      var payload = { code: code };
      if (credential && credential.invite) payload.invite = credential.invite;
      if (credential && credential.token) payload.token = credential.token;
      return request('/pair/join', payload);
    },
    sync: function (code, role, holding, token) {
      return request('/pair/state', mine({ code: code, role: role, holding: Boolean(holding) }, token));
    },
    open: function (code, role, token) {
      return request('/pair/open', mine({ code: code, role: role }, token));
    },
    format: format,
    codeFromUrl: function () { return param('pair', 8); },
    inviteFromUrl: function () { return param('i', 16); },
    tokenFromUrl: function () { return param('t', 16); },
  };
})();
