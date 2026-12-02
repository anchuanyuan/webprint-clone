/*!
 * CLodopFuncs.js - webprint-clone browser SDK
 *
 * Drop-in style replacement for the Lodop / C-Lodop front-end object:
 *   <script src="http://localhost:8000/CLodopFuncs.js"></script>
 *   var LODOP = getLodop();        // or window.getCLodop()
 *   LODOP.PRINT_INIT("job name");
 *   LODOP.ADD_PRINT_TEXT(50, 50, 300, 30, "hello");
 *   LODOP.PRINT();                 // silent print through the local service
 *
 * Coordinates follow Lodop's usual convention: CSS pixels at 96 dpi.
 * SET_PRINT_PAGESIZE width/height are in 1/10 mm, like Lodop.
 */
(function (global) {
  'use strict';

  var VERSION = '1.0.0';
  var FALLBACK_HOSTS = ['http://localhost:8000', 'http://localhost:18000'];

  function detectSelfOrigin() {
    try {
      var s = global.document && global.document.currentScript && global.document.currentScript.src;
      if (s) {
        var u = new global.URL(s, global.location.href);
        if (/^https?:$/.test(u.protocol) && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) return u.origin;
      }
    } catch (e) {}
    return '';
  }
  var SELF_ORIGIN = detectSelfOrigin();
  var SDK_HOSTS = SELF_ORIGIN ? [SELF_ORIGIN].concat(FALLBACK_HOSTS) : FALLBACK_HOSTS;
  var ACTIVE_HOST = SDK_HOSTS[0];

  function pick(p, def) { return (p === undefined || p === null || p === '') ? def : p; }
  function px(v) { return (v === undefined || v === null) ? 0 : v; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function nl2br(s) { return esc(s).replace(/\r?\n/g, '<br/>'); }
  function normInt(v, d) { var n = parseInt(v, 10); return isNaN(n) ? d : n; }

  // Resolve relative URLs inside HTML snippets so the renderer can load them.
  function absolutize(html) {
    if (!html || typeof html !== 'string') return '';
    if (!global.document || !global.document.createElement) return html;
    var doc = global.document.implementation.createHTMLDocument('');
    doc.body.innerHTML = html;
    var base = global.location && global.location.href;
    if (!base) return html;
    var attrs = ['src', 'href', 'poster', 'data'];
    var nodes = doc.body.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) {
      for (var a = 0; a < attrs.length; a++) {
        var val = nodes[i].getAttribute(attrs[a]);
        if (val && !/^(https?:|data:|blob:|file:|\/\/|#)/i.test(val)) {
          try { nodes[i].setAttribute(attrs[a], new global.URL(val, base).href); } catch (e) {}
        }
      }
    }
    // Preserve inline <style> blocks and head-ish fragments.
    return doc.body.innerHTML;
  }

  // ---------- Code128 ----------
  var C128 = [
    '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
    '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
    '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
    '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
    '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
    '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
    '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
    '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
    '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
    '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
    '114131','311141','411131','211412','211214','211232','2331112'
  ];

  function c128Values(text, type) {
    var s = String(text == null ? '' : text);
    var values = [];
    var mode = 'B', start = 104;
    if (type === '128A') { mode = 'A'; start = 103; }
    else if (type === '128C') { mode = 'C'; start = 105; }
    else if (type === '128Auto' || type === 'EAN128A' || type === 'EAN128B' || type === 'EAN128C') {
      if (/^\d+$/.test(s) && s.length >= 6) mode = 'C';
    }
    if (mode === 'C') {
      if (s.length % 2 === 1) { values.push(104, s.charCodeAt(0) - 32); s = s.slice(1); }
      else values.push(105);
      for (var i = 0; i < s.length; i += 2) values.push(parseInt(s.substr(i, 2), 10));
    } else if (mode === 'A') {
      values.push(103);
      for (var j = 0; j < s.length; j++) {
        var c = s.charCodeAt(j);
        values.push(c < 32 ? c + 64 : (c === 32 ? 32 : c - 32));
      }
    } else {
      values.push(104);
      for (var k = 0; k < s.length; k++) {
        var cc = s.charCodeAt(k);
        values.push(cc >= 32 && cc <= 126 ? cc - 32 : 0);
      }
    }
    // strip duplicate start if we pushed one above in C odd branch
    if (values.length > 1 && values[0] === values[1] && (values[0] === 104 || values[0] === 105)) values.shift();
    var sum = values[0];
    for (var m = 1; m < values.length; m++) sum += values[m] * m;
    values.push(sum % 103);
    values.push(106);
    return values;
  }

  function svgBars(patterns, valueText, quiet) {
    var units = 0, i;
    quiet = quiet == null ? 10 : quiet;
    var modules = [];
    for (i = 0; i < patterns.length; i++) {
      var p = patterns[i];
      for (var k = 0; k < p.length; k++) modules.push(parseInt(p[k], 10));
    }
    for (i = 0; i < modules.length; i++) units += modules[i];
    units += quiet * 2;
    var x = quiet, bars = '', isBar = true;
    for (i = 0; i < modules.length; i++) {
      if (isBar) bars += '<rect x="' + x + '" y="0" width="' + modules[i] + '" height="100" fill="#000"/>';
      x += modules[i];
      isBar = !isBar;
    }
    var label = valueText ? '<text x="' + (units / 2) + '" y="118" text-anchor="middle" font-family="monospace" font-size="12" fill="#000">' + esc(valueText) + '</text>' : '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + units + ' 124" preserveAspectRatio="none" style="width:100%;height:100%">' + bars + label + '</svg>';
  }

  function barcodeSvg(type, value) {
    var t = String(type || '').toUpperCase();
    if (t.indexOf('128') >= 0) {
        var vals = c128Values(value, t);
        var pats = [];
        for (var i = 0; i < vals.length; i++) pats.push(C128[vals[i]]);
        return svgBars(pats, value);
    }
    if (t === 'CODE39' || t === '39EXTENDED') {
      var map = {
        '0':'nnnwwnwnn','1':'wnnwnnnnw','2':'nnwwnnnnw','3':'wnwwnnnnn','4':'nnnwwnnnw',
        '5':'wnnwwnnnn','6':'nnwwwnnnn','7':'nnnwnnwnw','8':'wnnwnnwnn','9':'nnwwnnwnn',
        'A':'wnnnnwnnw','B':'nnwnnwnnw','C':'wnwnnwnnn','D':'nnnnwwnnw','E':'wnnnwwnnn',
        'F':'nnwnwwnnn','G':'nnnnnwwnw','H':'wnnnnwwnn','I':'nnwnnwwnn','J':'nnnnwwwnn',
        '-':'nwnnnnwnw','.':'wnwnnnwnn',' ':'nwwnnnwnn','$':'nwnwnwnnn','/':'nwnwnnnwn',
        '+':'nwnnnwnwn','%':'nnnwnwnwn','*':'nwnnwnwnn'
      };
      var s = String(value == null ? '' : value).toUpperCase();
      if (s.charAt(0) !== '*') s = '*' + s + '*';
      var pats39 = [];
      for (var a = 0; a < s.length; a++) pats39.push(map[s.charAt(a)] || map[' ']);
      var out = [], bar = true;
      for (var b = 0; b < pats39.length; b++) {
        var seq = pats39[b];
        for (var c = 0; c < seq.length; c++) {
          out.push(seq.charAt(c) === 'w' ? 3 : 1);
          if (c < seq.length - 1) out.push(1);
        }
        out.push(bar ? 1 : 1); bar = !bar;
      }
      var svg39 = '', x = 10, on = true;
      for (var d = 0; d < out.length; d++) {
        if (on) svg39 += '<rect x="' + x + '" y="0" width="' + out[d] + '" height="100" fill="#000"/>';
        x += out[d]; on = !on;
      }
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (x + 10) + ' 124" preserveAspectRatio="none" style="width:100%;height:100%">' + svg39 +
        '<text x="' + ((x + 10) / 2) + '" y="118" text-anchor="middle" font-family="monospace" font-size="12">' + esc(s) + '</text></svg>';
    }
    if (t.indexOf('EAN13') >= 0) {
      var L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
      var G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
      var R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
      var PAR = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
      var raw = String(value || '').replace(/\D/g, '');
      while (raw.length < 12) raw += '0';
      raw = raw.substr(0, 12);
      var parity = PAR[parseInt(raw.charAt(0), 10)];
      var digits = raw.substr(1);
      var all = '101', i;
      for (i = 0; i < 6; i++) all += (parity.charAt(i) === 'L' ? L : G)[parseInt(digits.charAt(i), 10)];
      all += '01010';
      for (i = 6; i < 12; i++) all += R[parseInt(digits.charAt(i), 10)];
      all += '101';
      var total = 0;
      for (i = 0; i < 12; i++) total += parseInt(raw.charAt(i), 10) * (i % 2 === 0 ? 1 : 3);
      var check = (10 - total % 10) % 10;
      var bars = '', xx = 10;
      for (i = 0; i < all.length; i++) {
        if (all.charAt(i) === '1') bars += '<rect x="' + xx + '" y="0" width="1" height="100" fill="#000"/>';
        xx++;
      }
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (xx + 10) + ' 124" preserveAspectRatio="none" style="width:100%;height:100%">' + bars +
        '<text x="' + ((xx + 10) / 2) + '" y="118" text-anchor="middle" font-family="monospace" font-size="12">' + esc(raw + check) + '</text></svg>';
    }
    // Fallback for QRCode / DataMatrix / PDF417 and unknown types.
    return '<div style="width:100%;height:100%;border:1px dashed #999;display:flex;align-items:center;justify-content:center;' +
      'font-size:11px;color:#666;text-align:center">' + esc(type) + '<br/>' + esc(value) + '</div>';
  }

  // ---------- LODOP object ----------
  function LodopInstance() {
    this.VERSION = VERSION;
    this.CVERSION = VERSION;
    this._reset();
  }

  LodopInstance.prototype._reset = function () {
    this._name = '';
    this._items = [];
    this._style = { FontSize: 9, FontName: 'Arial', Bold: 0, Italic: 0, Underline: 0, FontColor: '#000', Alignment: 0 };
    this._paper = { orient: 0, width: 0, height: 0, name: 'A4' };
    this._printer = { index: -1, name: '', copies: 1 };
    this._modes = {};
    this._base = { top: 0, left: 0, width: 0, height: 0 };
  };

  LodopInstance.prototype.PRINT_INIT = function (name) {
    this._reset();
    this._name = String(name || '');
    return true;
  };

  LodopInstance.prototype.PRINT_INITA = function (top, left, width, height, name) {
    this.PRINT_INIT(name);
    this._base = { top: px(top), left: px(left), width: px(width), height: px(height) };
    return true;
  };

  LodopInstance.prototype.SET_PRINT_STYLE = function (name, value) {
    this._style[name] = value;
    return true;
  };

  LodopInstance.prototype.SET_PRINT_STYLEA = function (index, name, value) {
    var i = normInt(index, 0);
    if (i === 0) {
      for (var k = 0; k < this._items.length; k++) this._items[k].style[name] = value;
    } else if (this._items[i - 1]) {
      this._items[i - 1].style[name] = value;
    }
    return true;
  };

  LodopInstance.prototype.GET_PRINT_STYLEA = function (index, name) {
    var i = normInt(index, 0);
    if (i === 0) return this._style[name];
    return this._items[i - 1] ? this._items[i - 1].style[name] : '';
  };

  LodopInstance.prototype._add = function (type, t, l, w, h, html, extra) {
    var style = {};
    for (var k in this._style) if (Object.prototype.hasOwnProperty.call(this._style, k)) style[k] = this._style[k];
    var item = {
      type: type,
      x: px(l), y: px(t), w: w, h: h,
      html: html || '',
      style: style
    };
    if (extra) for (var e in extra) if (Object.prototype.hasOwnProperty.call(extra, e)) item[e] = extra[e];
    this._items.push(item);
    return this._items.length;
  };

  LodopInstance.prototype.ADD_PRINT_TEXT = function (t, l, w, h, text) {
    return this._add('text', t, l, w, h, String(text == null ? '' : text));
  };

  LodopInstance.prototype.ADD_PRINT_HTM = function (t, l, w, h, html) {
    return this._add('html', t, l, w, h, absolutize(html));
  };

  LodopInstance.prototype.ADD_PRINT_HTML = LodopInstance.prototype.ADD_PRINT_HTM;

  LodopInstance.prototype.ADD_PRINT_TABLE = function (t, l, w, h, html) {
    return this._add('table', t, l, w, h, absolutize(html));
  };

  LodopInstance.prototype.ADD_PRINT_RECT = function (t, l, w, h, lineStyle, lineWidth) {
    return this._add('rect', t, l, w, h, '', { lineStyle: normInt(lineStyle, 0), lineWidth: normInt(lineWidth, 1) });
  };

  LodopInstance.prototype.ADD_PRINT_LINE = function (t1, l1, t2, l2, lineStyle, lineWidth) {
    return this._add('line', 0, 0, 0, 0, '', {
      x1: px(l1), y1: px(t1), x2: px(l2), y2: px(t2),
      lineStyle: normInt(lineStyle, 0), lineWidth: normInt(lineWidth, 1)
    });
  };

  LodopInstance.prototype.ADD_PRINT_IMAGE = function (t, l, w, h, src) {
    var s = String(src == null ? '' : src);
    var html = /^\s*<[a-z!]/i.test(s) ? absolutize(s) : '<img src="' + esc(absolutize(s)) + '" style="width:100%;height:100%;object-fit:contain"/>';
    return this._add('html', t, l, w, h, html);
  };

  LodopInstance.prototype.ADD_PRINT_BARCODE = function (t, l, w, h, type, value) {
    return this._add('barcode', t, l, w, h, barcodeSvg(type, value), { barcodeType: String(type || '') });
  };

  LodopInstance.prototype.ADD_PRINT_SHAPE = function (type, t, l, w, h, lineStyle, lineWidth, fillColor) {
    if (type === 0) return this.ADD_PRINT_RECT(t, l, w, h, lineStyle, lineWidth);
    if (type === 1) return this.ADD_PRINT_RECT(t, l, w, h, lineStyle, lineWidth);
    return this.ADD_PRINT_RECT(t, l, w, h, lineStyle, lineWidth);
  };

  LodopInstance.prototype.SET_PRINT_PAGESIZE = function (orient, width, height, name) {
    this._paper = { orient: normInt(orient, 0), width: normInt(width, 0), height: normInt(height, 0), name: String(name || '') };
    return true;
  };

  LodopInstance.prototype.SET_PRINTER_INDEX = function (v) {
    if (typeof v === 'string') this._printer.name = v;
    else this._printer.index = normInt(v, -1);
    return true;
  };
  LodopInstance.prototype.SET_PRINTER_INDEXA = LodopInstance.prototype.SET_PRINTER_INDEX;

  LodopInstance.prototype.SET_PRINT_COPIES = function (n) {
    this._printer.copies = Math.max(1, Math.min(999, normInt(n, 1)));
    return true;
  };

  LodopInstance.prototype.SET_PRINT_MODE = function (name, value) {
    this._modes[name] = value;
    if (name === 'CUSTOM_TASK_NAME') this._name = String(value || '');
    return true;
  };

  LodopInstance.prototype.GET_PRINT_MODE = function (name) { return this._modes[name]; };

  LodopInstance.prototype.CLEAR = function () { this._reset(); return true; };
  LodopInstance.prototype.CLEAR_PRINT_MODE = function () { this._modes = {}; return true; };

  LodopInstance.prototype._job = function () {
    return {
      v: 1,
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      name: this._name,
      createdAt: new Date().toISOString(),
      paper: this._paper,
      printer: this._printer,
      modes: this._modes,
      items: this._items
    };
  };

  LodopInstance.prototype._post = function (path, job, cb) {
    var body = JSON.stringify(job);
    var idx = 0;
    var done = function (ok, data) { if (typeof cb === 'function') cb(ok, data); };
    function attempt() {
      if (idx >= SDK_HOSTS.length) {
        done(false, { ok: false, message: '本地打印服务未启动 (local print service unreachable)' });
        return;
      }
      var base = SDK_HOSTS[idx++];
      var x = new XMLHttpRequest();
      var settled = false;
      var finish = function (ok, data) {
        if (settled) return;
        settled = true;
        done(ok, data);
      };
      try {
        x.open('POST', base + path, true);
        x.setRequestHeader('Content-Type', 'application/json;charset=utf-8');
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || settled) return;
          var data = null;
          try { data = JSON.parse(x.responseText); } catch (e) {}
          if (x.status >= 200 && x.status < 300 && (!data || data.ok !== false)) {
            ACTIVE_HOST = base;
            finish(true, data);
          } else if (data && data.ok === false && data.message) {
            finish(false, data);
          } else attempt();
        };
        x.onerror = function () { attempt(); };
        x.send(body);
      } catch (e) { attempt(); }
    }
    attempt();
    return true;
  };

  LodopInstance.prototype._get = function (path, cb) {
    var idx = 0;
    function attempt() {
      if (idx >= SDK_HOSTS.length) { cb(false, { ok: false, message: '本地打印服务未启动' }); return; }
      var base = SDK_HOSTS[idx++];
      var x = new XMLHttpRequest();
      var settled = false;
      try {
        x.open('GET', base + path, true);
        x.onreadystatechange = function () {
          if (x.readyState !== 4 || settled) return;
          var d = null;
          try { d = JSON.parse(x.responseText); } catch (e) {}
          if (x.status >= 200 && x.status < 300 && d && d.ok) {
            settled = true; ACTIVE_HOST = base; cb(true, d);
          } else if (d && d.ok === false && d.cancelled) {
            settled = true; cb(false, d);
          } else attempt();
        };
        x.onerror = function () { attempt(); };
        x.send();
      } catch (e) { attempt(); }
    }
    attempt();
    return true;
  };

  LodopInstance.prototype.PRINT = function (cb) {
    var self = this;
    var job = this._job();
    var result = this._post('/api/print', job, function (ok, data) {
      if (typeof self.ON_Return === 'function') self.ON_Return(ok ? 1 : 0, data && data.message ? data.message : '');
      if (typeof cb === 'function') cb(ok, data);
    });
    if (!this._modes.NOCLEAR_AFTER_PRINT) this._items = [];
    return result;
  };

  LodopInstance.prototype.PRINTA = function () {
    var self = this;
    var job = this._job();
    this._get('/api/select-printer', function (ok, data) {
      if (ok) {
        job.printer = job.printer || {};
        job.printer.name = data.printer;
        job.printer.copies = data.copies || job.printer.copies;
        if (data.landscape) job.paper = { orient: 1, width: 0, height: 0, name: job.paper && job.paper.name || 'A4' };
        self._post('/api/print', job, function () {});
      } else {
        // 用户取消（或原生对话框不可用）时什么都不做：不打印，也不弹网页版选择器。
        if (typeof self.ON_Return === 'function') {
          self.ON_Return(0, data && data.message ? data.message : '用户取消了打印机选择');
        }
      }
    });
    return true;
  };

  LodopInstance.prototype.PREVIEW = function () {
    var self = this;
    var job = this._job();
    this._post('/api/preview', job, function (ok, data) {
      if (!ok || !data || !data.id) return;
      var url = ACTIVE_HOST + '/preview.html?id=' + encodeURIComponent(data.id);
      global.open(url, '_blank', 'width=1000,height=760');
    });
    if (!this._modes.NOCLEAR_AFTER_PRINT) this._items = [];
    return true;
  };

  LodopInstance.prototype.PRINT_SETUP = LodopInstance.prototype.PREVIEW;
  LodopInstance.prototype.PRINT_SETUP_DESIGN = LodopInstance.prototype.PREVIEW;
  LodopInstance.prototype.PRINT_VIEW = LodopInstance.prototype.PREVIEW;
  LodopInstance.prototype.OPEN_PREVIEW = LodopInstance.prototype.PREVIEW;
  LodopInstance.prototype.CLOSE_PREVIEW = function () { return true; };
  LodopInstance.prototype.GET_PREVIEW = function () { return this._job(); };
  LodopInstance.prototype.SET_PREVIEW_WINDOW = function () { return true; };
  LodopInstance.prototype.SET_PRINT_MODE_EX = LodopInstance.prototype.SET_PRINT_MODE;

  // Misc Lodop stubs used by real-world pages.
  LodopInstance.prototype.SET_LANGUAGE = function () { return true; };
  LodopInstance.prototype.SET_PRINT_MODEA = LodopInstance.prototype.SET_PRINT_MODE;
  LodopInstance.prototype.SET_PRINT_STYLEB = LodopInstance.prototype.SET_PRINT_STYLE;
  LodopInstance.prototype.SEND_PRINT_DATA = function () { return true; };
  LodopInstance.prototype.SEND_PRINT_DATA_AS = function () { return true; };
  LodopInstance.prototype.SET_PRINT_DATA = function () { return true; };
  LodopInstance.prototype.GET_PRINT_DATA = function () { return ''; };
  LodopInstance.prototype.SET_PRINTER_INDEX_BY_NAME = LodopInstance.prototype.SET_PRINTER_INDEX;
  LodopInstance.prototype.GET_PRINTER_INDEX = function () { return this._printer.index; };
  LodopInstance.prototype.GET_PRINTER_COUNT = function () { return 0; };
  LodopInstance.prototype.CHECK_IS_INSTALL = function () { return true; };

  var singleton = new LodopInstance();

  global.getCLodop = function () { return singleton; };
  global.getLodop = global.getCLodop;
  if (!global.LODOP) global.LODOP = singleton;
  global.__WEBPRINT_CLODOP__ = VERSION;

  // Expose constructor for advanced use.
  global.WebPrintLodop = LodopInstance;
})(typeof window !== 'undefined' ? window : this);
