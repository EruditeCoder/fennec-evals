/* The report page's script. It reads the report from the JSON block and draws it. Everything a tape said reaches the page through
   textContent, never as markup: a tape holds text from other people's systems. */
(function () {
  'use strict';
  var R = JSON.parse(document.getElementById('data').textContent);
  var NS = 'http://www.w3.org/2000/svg';
  var WORDS = { worse: 'worse', better: 'better', changed: 'changed', same: 'the same', left: 'left the tape', mismatch: 'not the recorded request', error: 'failed', skipped: 'not run' };
  var ORDER = ['worse', 'better', 'changed', 'same', 'left', 'mismatch', 'error', 'skipped'];
  var ALWAYS = ['worse', 'better', 'changed', 'same'];

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function sv(tag, attrs) { var e = document.createElementNS(NS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }

  /* a verdict's mark: a shape first, a colour second */
  function mark(v) {
    var s = sv('svg', { viewBox: '0 0 14 14', 'class': 'mk mk-' + v, 'aria-hidden': 'true' });
    var line = { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' };
    if (v === 'worse') s.appendChild(sv('path', { d: 'M1.5 3h11L7 12.5z', fill: 'currentColor' }));
    else if (v === 'better') s.appendChild(sv('circle', { cx: 7, cy: 7, r: 5.5, fill: 'currentColor' }));
    else if (v === 'changed') { s.appendChild(sv('circle', Object.assign({ cx: 7, cy: 7, r: 5.2 }, line))); s.appendChild(sv('path', { d: 'M7 1.8a5.2 5.2 0 0 1 0 10.4z', fill: 'currentColor' })); }
    else if (v === 'same') s.appendChild(sv('circle', Object.assign({ cx: 7, cy: 7, r: 5.2 }, line)));
    else if (v === 'left') s.appendChild(sv('circle', Object.assign({ cx: 7, cy: 7, r: 5.2, 'stroke-dasharray': '2.2 2.2' }, line)));
    else if (v === 'mismatch') s.appendChild(sv('rect', Object.assign({ x: 2, y: 2, width: 10, height: 10 }, line)));
    else if (v === 'error') s.appendChild(sv('path', Object.assign({ d: 'M2.5 2.5l9 9M11.5 2.5l-9 9', 'stroke-linecap': 'round' }, line)));
    else s.appendChild(sv('path', Object.assign({ d: 'M3 7h8', 'stroke-linecap': 'round' }, line)));
    return s;
  }
  function passMark(pass) { return mark(pass ? 'better' : 'worse'); }

  function usd(n) { return n === null || n === undefined ? null : '$' + (n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n.toFixed(4)); }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  function tokens(n) { return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n); }
  function secs(ms) { return ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms'; }
  function when(iso) { var d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  function shown(v) { return typeof v === 'string' ? v : JSON.stringify(v); }
  function shortId(id) { return id.length > 28 ? id.slice(0, 8) + '…' + id.slice(-6) : id; }

  /* ---- the head ---- */
  var main = document.querySelector('main');
  var n = R.totals.tapes;
  add(main, el('h1', null, (R.agent || 'Agent') + ': ' + count(n, 'recorded turn') + ', ' + (R.mode === 'exact' ? 'replayed exactly' : 'replayed') + (R.variant ? ' as ' + R.variant : '')));
  var meta = [when(R.at), R.mode === 'exact' ? 'every model reply served from the tape' : 'live model, tools answered from the tape'];
  if (R.repeat > 1) meta.push(R.repeat + ' runs of each');
  if (R.maxUsd !== null) meta.push('spend cap ' + usd(R.maxUsd));
  add(main, el('p', 'meta', meta.join(' · ')));
  if (R.note) add(main, el('p', 'meta', R.note));

  var tally = el('section', 'tally');
  ORDER.forEach(function (v) {
    var c = R.totals.verdicts[v] || 0;
    if (!c && ALWAYS.indexOf(v) < 0) return;
    var cell = el('div', c ? '' : 'zero');
    add(cell, el('div', 'n', c), add(el('div', 'w'), mark(v), el('span', null, WORDS[v])));
    tally.appendChild(cell);
  });
  main.appendChild(tally);

  var money = el('p', 'money');
  function say(text, strong, tail) { add(money, document.createTextNode(text), strong ? el('b', null, strong) : null, document.createTextNode(tail || '')); }
  if (R.totals.usdBefore !== null) say('The recorded turns cost ', usd(R.totals.usdBefore), '. ');
  if (R.mode === 'live' && R.totals.usdAfter !== null) say('Replayed, they cost ', usd(R.totals.usdAfter), R.repeat > 1 ? ' a run. ' : '. ');
  if (R.mode === 'live' && R.totals.spent !== null) say('This batch spent ', usd(R.totals.spent), '. ');
  var u = R.totals.usageAfter, allIn = u.input + u.cacheRead + u.cacheWrite;
  if (R.mode === 'live' && allIn > 0) say('', Math.round((100 * u.cacheRead) / allIn) + '%', ' of the input was read from cache.');
  if (R.mode === 'exact') say('An exact replay calls no model and costs nothing.');
  if (money.childNodes.length) main.appendChild(money);

  /* ---- the cases ---- */
  var filter = 'all';
  var present = ORDER.filter(function (v) { return R.totals.verdicts[v]; });
  var filters = el('nav', 'filters');
  var list = el('ol', 'cases');
  function drawFilters() {
    filters.textContent = '';
    if (present.length < 2) return;
    [['all', 'All', n]].concat(present.map(function (v) { return [v, WORDS[v].charAt(0).toUpperCase() + WORDS[v].slice(1), R.totals.verdicts[v]]; })).forEach(function (f) {
      var b = add(el('button', null, f[1]), el('span', 'c', f[2]));
      b.setAttribute('aria-pressed', String(filter === f[0]));
      b.onclick = function () { filter = f[0]; drawFilters(); drawList(); };
      filters.appendChild(b);
    });
  }

  function checksLine(c) {
    if (!c.checks.length || !c.runs.length) return '';
    var before = c.checks.filter(function (k) { return k.before; }).length;
    var now = c.checks.filter(function (k) { return k.of > 0 && k.passed === k.of; }).length;
    return before === now ? count(now, 'check') + ' of ' + c.checks.length + ' pass' : 'checks ' + before + ' → ' + now + ' of ' + c.checks.length;
  }
  function avg(xs) { return xs.length && xs.every(function (x) { return x !== null; }) ? xs.reduce(function (a, b) { return a + b; }, 0) / xs.length : null; }
  function costLine(c) {
    var a = c.before.usd, b = avg(c.runs.map(function (r) { return r.usd; }));
    if (a === null || b === null || R.mode === 'exact') return '';
    return usd(a) + ' → ' + usd(b);
  }

  function diffBox(lines) {
    var box = el('div', 'diff');
    function row(l) { return add(el('div', l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''), el('i', null, l.t === ' ' ? '' : l.t), el('span', null, l.s)); }
    var i = 0;
    while (i < lines.length) {
      if (lines[i].t !== ' ') { box.appendChild(row(lines[i++])); continue; }
      var j = i;
      while (j < lines.length && lines[j].t === ' ') j++;
      var run = lines.slice(i, j);
      if (run.length <= 8) run.forEach(function (l) { box.appendChild(row(l)); });
      else (function (run) {
        var lead = i === 0 ? 0 : 3, trail = j === lines.length ? 0 : 3;
        run.slice(0, lead).forEach(function (l) { box.appendChild(row(l)); });
        var hidden = run.slice(lead, run.length - trail);
        var b = el('button', null, count(hidden.length, 'line') + ' the same');
        b.onclick = function () { var f = document.createDocumentFragment(); hidden.forEach(function (l) { f.appendChild(row(l)); }); b.replaceWith(f); };
        box.appendChild(b);
        run.slice(run.length - trail).forEach(function (l) { box.appendChild(row(l)); });
      })(run);
      i = j;
    }
    return box;
  }

  function pathList(title, steps, parts) {
    var col = add(el('div'), title ? el('h3', null, title) : null);
    if (!steps.length) return add(col, el('div', 'none', 'No tool was called.'));
    var ol = el('ol');
    steps.forEach(function (s, i) {
      var li = el('li', i === parts ? 'parts' : '');
      var head = add(el('span', 'nm'), document.createTextNode(s.name));
      add(li, head, s.served ? document.createTextNode(' ') : null, s.served ? el('span', 'chip', s.served === 'nearest' ? 'answered by the nearest recorded call' : 'answered by your fallback') : null,
        s.error ? el('span', 'chip', 'failed') : null, el('span', 'in', s.input));
      ol.appendChild(li);
    });
    return add(col, ol);
  }

  function numbers(c, r) {
    var t = el('div', 'grid figs');
    add(t, add(el('div', 'r head'), el('span'), el('span', null, 'Recording'), el('span', null, 'Now')));
    function line(name, a, b) { add(t, add(el('div', 'r'), el('span', 'quiet', name), el('span', 'num', a), el('span', 'num', b))); }
    line('Model calls', c.before.calls, r.calls);
    line('Tool calls', c.before.path.length, r.path.length);
    function io(u) { return tokens(u.input + u.cacheRead + u.cacheWrite) + ' in, ' + tokens(u.output) + ' out'; }
    line('Tokens', io(c.before.usage), io(r.usage));
    if (c.before.usd !== null && r.usd !== null && R.mode === 'live') line('Cost', usd(c.before.usd), usd(r.usd));
    if (R.mode === 'live') line('Time', secs(c.before.ms), secs(r.ms));
    return t;
  }

  function detail(c) {
    var d = el('div', 'detail');
    if (!c.runs.length) return d;
    var which = 0, body = el('div');
    if (c.runs.length > 1) {
      var tabs = el('div', 'runs');
      c.runs.forEach(function (_, i) {
        var b = el('button', null, 'Run ' + (i + 1));
        b.setAttribute('aria-pressed', String(i === 0));
        b.onclick = function () { which = i; [].forEach.call(tabs.children, function (x, k) { x.setAttribute('aria-pressed', String(k === i)); }); draw(); };
        tabs.appendChild(b);
      });
      d.appendChild(tabs);
    }
    function draw() {
      var r = c.runs[which];
      body.textContent = '';
      if (r.mismatch) {
        var m = r.mismatch, band = el('div', 'band');
        add(band, el('div', null, 'Model call ' + (m.call + 1) + (m.label ? ' (' + m.label + ')' : '') + (m.difference ? ' differs from the recording at' : ' is not in the recording.')));
        if (m.difference) add(band, el('div', 'mono', m.difference.path), el('div', 'mono quiet', 'recorded: ' + shown(m.difference.before)), el('div', 'mono quiet', 'now: ' + shown(m.difference.after)));
        body.appendChild(band);
      }
      if (r.left) {
        var lb = el('div', 'band');
        add(lb, el('div', null, 'The turn stopped at a call the recording has no answer for:'), el('div', 'mono', r.left.name + ' ' + shown(r.left.input)));
        if (r.left.nearest && r.left.nearest.difference) add(lb, el('div', 'mono quiet', 'the recording asked ' + shown(r.left.nearest.difference.before) + ' at ' + r.left.nearest.difference.path));
        body.appendChild(lb);
      }
      if (r.error) add(body, add(el('div', 'band'), el('div', null, 'The turn failed:'), el('div', 'mono', r.error)));
      if (c.checks.length && which === 0) {
        add(body, el('h2', null, 'Checks'));
        var t = el('div', 'grid checks');
        add(t, add(el('div', 'r head'), el('span', null, 'Check'), el('span', null, 'Recording'), el('span', null, 'Now'), el('span')));
        c.checks.forEach(function (k) {
          var now = el('span', 'st');
          if (k.of === 0) now.textContent = 'not run';
          else add(now, passMark(k.passed === k.of), el('span', null, k.of > 1 ? k.passed + ' of ' + k.of + ' pass' : k.passed ? 'passes' : 'fails'));
          add(t, add(el('div', 'r'), el('span', null, k.name), add(el('span', 'st'), passMark(k.before), el('span', null, k.before ? 'passes' : 'fails')), now, k.notes.length ? el('span', 'note', k.notes.join(' · ')) : null));
        });
        body.appendChild(t);
      }
      if (c.judge && which === 0) add(body, el('h2', null, 'Judge'), el('p', 'lead', (c.judge.winner === 'tie' ? 'A tie. ' : c.judge.winner === 'after' ? 'Preferred the new answer. ' : 'Preferred the recording. ') + (c.judge.why || '')));
      var stopped = !!(r.mismatch || r.error);
      if (stopped && c.before.path.length) {
        add(body, el('h2', null, 'Tool calls of the recording'));
        add(body, add(el('div', 'paths one'), pathList('', c.before.path, -1)));
      } else if (!stopped && (c.before.path.length || r.path.length)) {
        add(body, el('h2', null, r.parts < 0 ? 'Tool calls, the same in both' : 'Tool calls, parting at step ' + (r.parts + 1)));
        add(body, add(el('div', 'paths'), pathList('Recording', c.before.path, r.parts), pathList('Now', r.path, r.parts)));
      }
      if (!r.left && !r.mismatch && !r.error) {
        var same = r.text === c.before.text;
        add(body, el('h2', null, same ? 'Output, the same in both' : 'Output'));
        add(body, diffBox(r.diff));
      } else if (c.before.text) {
        add(body, el('h2', null, 'Output of the recording'));
        add(body, diffBox(c.before.text.split('\n').map(function (s) { return { t: ' ', s: s }; })));
      }
      if (!stopped) add(body, el('h2', null, 'Figures'), numbers(c, r));
    }
    draw();
    return add(d, body);
  }

  function drawList() {
    list.textContent = '';
    var shown = R.cases.filter(function (c) { return filter === 'all' || c.verdict === filter; });
    shown.forEach(function (c) {
      var li = el('li'), row = el('button', 'row');
      row.setAttribute('aria-expanded', 'false');
      var id = add(el('div', 'id'), el('b', 'mono', shortId(c.id)), c.kind ? el('span', 'chip', c.kind) : null);
      id.firstChild.title = c.id;
      add(row, mark(c.verdict), add(el('div', 'what'), id, el('div', 'why', c.why)), el('span', 'fig', checksLine(c)), el('span', 'fig', costLine(c)), el('span', 'chev'));
      row.setAttribute('aria-label', c.id + ': ' + WORDS[c.verdict]);
      var open = null;
      row.onclick = function () {
        if (open) { open.remove(); open = null; } else { open = detail(c); li.appendChild(open); }
        row.setAttribute('aria-expanded', String(!!open));
      };
      add(li, row);
      list.appendChild(li);
    });
    if (!shown.length) list.appendChild(el('li', 'empty', n ? 'No turn has this verdict.' : 'No tape was found. Record a turn first, then run this again.'));
  }
  drawFilters();
  add(main, filters, list);
  drawList();

  /* ---- light or dark: the system's until the reader picks; the button says what a press gives ---- */
  var root = document.documentElement, pick = document.getElementById('theme');
  function dark() { return root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; }
  function label() { pick.textContent = dark() ? 'Light' : 'Dark'; }
  try { var kept = localStorage.getItem('fennec-evals-theme'); if (kept) root.dataset.theme = kept; } catch (e) { /* a file opened from disk may have no storage */ }
  pick.onclick = function () { root.dataset.theme = dark() ? 'light' : 'dark'; try { localStorage.setItem('fennec-evals-theme', root.dataset.theme); } catch (e) { /* as above */ } label(); };
  label();
})();
