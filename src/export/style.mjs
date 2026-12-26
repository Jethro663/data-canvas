/**
 * Style and script that go inside an exported project file (see page.mjs).
 *
 * STYLE: light or dark follows the reader's system. Without the script every
 * item is shown under the other, so the file still reads in a viewer that runs
 * no scripts (mail previews, some phones). Printing also shows every item.
 *
 * SCRIPT: adds to the page what plain HTML cannot do: one item at a time
 * (chosen by the #address, so Back and shared links work), search, and zoom
 * for diagrams. It must not contain a closing script tag.
 */
export const STYLE = `
:root{--bg:#fff;--side:#f5f5f3;--text:#2b2b2b;--strong:#111;--muted:#666;--border:#d6d6d2;--link:#0a5ea8;--code:#f2f2ef;--err:#b3261e;--warn:#8a5a00;--ok:#2b6e30;--canvas:#fafaf8;--node:#fff;--line:#6b6b6b;--head:#dbe7f3;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#191919;--side:#212121;--text:#d2d2d2;--strong:#f2f2f2;--muted:#9c9c9c;--border:#3c3c3c;--link:#6cb2f2;--code:#262626;--err:#ff8a80;--warn:#e0b050;--ok:#8fd18f;--canvas:#1e1e1e;--node:#2a2a2a;--line:#a0a0a0;--head:#28405a;color-scheme:dark}}
*{box-sizing:border-box}
html{scroll-padding-top:16px;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.6 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
a{color:var(--link)}
:focus-visible{outline:2px solid var(--link);outline-offset:1px}
code,pre{font-family:ui-monospace,Consolas,'Cascadia Code',Menlo,monospace}
.muted{color:var(--muted)}
.page{display:grid;grid-template-columns:290px minmax(0,1fr);min-height:100vh}
nav{background:var(--side);border-right:1px solid var(--border);padding:20px 16px;font-size:14px;line-height:1.4}
@media (min-width:801px){.js nav{position:sticky;top:0;height:100vh;overflow-y:auto}}
nav .name{display:block;font-size:17px;font-weight:700;color:var(--strong);text-decoration:none;margin-bottom:12px;overflow-wrap:anywhere}
nav h2{font-size:12px;font-weight:600;color:var(--muted);margin:18px 0 4px}
nav ul{list-style:none;margin:0;padding:0}
nav li a{display:block;padding:5px 8px;margin:0 -8px;border-radius:4px;color:var(--text);text-decoration:none;overflow-wrap:anywhere}
nav li a:hover{background:var(--border)}
nav li a[aria-current]{background:var(--head);color:var(--strong);font-weight:600}
nav input{width:100%;font:inherit;font-size:16px;padding:6px 8px;border:1px solid var(--border);border-radius:4px;background:var(--bg);color:var(--text)}
nav button,.zoom button{font:inherit;font-size:14px;min-height:32px;padding:4px 12px;border:1px solid var(--border);border-radius:4px;background:var(--bg);color:var(--text);cursor:pointer}
.needs-js,.menu{display:none}
.js .needs-js{display:block}
main{padding:32px 40px 80px;min-width:0}
article{max-width:1200px;margin:0 auto 64px;scroll-margin-top:200px}
article>*{max-width:800px}
article>.dia,article>.wide,article>.zoom,article>details{max-width:none}
.js article{display:none}
.js article.on{display:block}
h1,h2,h3,h4{color:var(--strong);line-height:1.3;overflow-wrap:anywhere}
h1{font-size:30px;margin:0 0 8px}
.body h1{font-size:26px;margin-top:28px}
h2{font-size:22px;margin:36px 0 10px}h3{font-size:18px;margin:26px 0 8px}
.meta{display:flex;flex-wrap:wrap;gap:4px 14px;color:var(--muted);font-size:14px;margin:0 0 24px;overflow-wrap:anywhere}
.chip{border:1px solid currentColor;border-radius:4px;padding:0 6px;font-size:13px;white-space:nowrap}
.st-approved,.st-implemented{color:var(--ok)}.st-outdated,.st-archived{color:var(--warn)}
.bad{color:var(--err)}
.body{overflow-wrap:anywhere}
.body img{max-width:100%;height:auto}
:not(pre)>code{background:var(--code);padding:.1em .3em;border-radius:3px;font-size:.9em}
pre{background:var(--code);padding:12px 14px;border-radius:4px;overflow:auto;font-size:14px;line-height:1.5}
blockquote{margin:0;padding-left:1em;border-left:4px solid var(--border);color:var(--muted)}
hr{border:0;border-top:1px solid var(--border)}
.wide,.body table{overflow-x:auto}.body table{display:block}
table{border-collapse:collapse;font-size:15px;line-height:1.45}
th,td{border:1px solid var(--border);padding:6px 10px;text-align:left;vertical-align:top}
thead th{background:var(--side)}
td ul,th ul{list-style:none;margin:0;padding:0}
li.task{list-style:none;margin-left:-1.4em}li.task input{margin-right:8px}
details{margin:20px 0;border-top:1px solid var(--border)}
summary{cursor:pointer;padding:10px 0;font-weight:600;color:var(--strong)}
.zoom{display:none;gap:6px;margin:0 0 8px}.js .zoom{display:flex}.zoom button{min-width:40px}
.dia{border:1px solid var(--border);border-radius:4px;background:var(--canvas);overflow:auto;max-height:78vh;margin:0 0 20px}
.dia-size{overflow:hidden;margin:0 auto}
.js .dia{cursor:grab}.js .dia.drag{cursor:grabbing;user-select:none}
.dia-in{position:relative;transform-origin:0 0;font-size:13px;line-height:1.4}
.lines{position:absolute;left:0;top:0;pointer-events:none}
.ln{fill:none;stroke:var(--line);stroke-width:1.5}.dash{stroke-dasharray:6 4}.typed{stroke:var(--link)}
.ring{fill:var(--canvas);stroke:var(--line);stroke-width:1.5}
.lb{fill:var(--canvas)}.lt{fill:var(--text);font-size:12px;text-anchor:middle;dominant-baseline:central}
.jn,.ent,.gn{position:absolute;background:var(--node);color:var(--strong);border:1.5px solid var(--line);border-radius:6px}
.jn{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:6px 10px;overflow:hidden}
.jn .kind{font-size:10px;color:var(--muted)}
.jn .lbl{font-weight:600;white-space:pre-wrap;overflow-wrap:anywhere}
.jn .txt{font-size:11px;white-space:pre-wrap;margin-top:2px;overflow-wrap:anywhere}
.jn .open{font-size:11px}
.k-note{background:#fff8c5;color:#3b3b3b;border-color:#d4c36a;border-radius:2px}
@media (prefers-color-scheme:dark){.k-note{background:#4b4423;color:#f0e6b0;border-color:#7a6e3a}}
.k-note,.k-doc,.k-group,.k-boundary{align-items:flex-start;justify-content:flex-start;text-align:left}
.k-text{background:none;border-color:transparent}
.k-note .lbl,.k-text .lbl{font-weight:400}.k-text .lbl{font-size:15px}
.k-database{border-radius:50%/16px}.k-queue{border-radius:22px}.k-actor{border-radius:40px}.k-external{border-style:dashed}
.k-client{border-top-width:6px}.k-service{border-left-width:5px}.k-storage{border-radius:2px 2px 12px 12px}
.k-decision{clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%);border:0;background:color-mix(in srgb,var(--warn) 22%,var(--node))}
.k-doc{border-radius:2px 14px 2px 2px;border-color:var(--link)}.k-doc .open{margin-top:auto}
.k-group,.k-boundary{background:rgba(127,127,127,.06);border-style:dashed}.k-boundary{border-color:#c25b5b;background:rgba(209,105,105,.06)}
.ent{font-size:12px}
.ehead{height:28px;padding:0 10px;line-height:27px;font-weight:700;background:var(--head);border-bottom:1.5px solid var(--line);border-radius:5px 5px 0 0;white-space:nowrap}
.frow{height:22px;display:grid;grid-template-columns:26px minmax(0,1fr) auto;gap:6px;align-items:center;padding:0 10px 0 4px;white-space:nowrap}
.frow .nm,.frow .ty,.ehead{overflow:hidden;text-overflow:ellipsis}.frow .ty{max-width:160px}
.frow:nth-child(even){background:rgba(127,127,127,.07)}
.key{font-size:9px;font-weight:700;text-align:center;color:var(--warn)}.key.fk{color:var(--link)}
.nn{color:var(--err);margin-left:2px}.ty{color:var(--muted);font:11px ui-monospace,Consolas,Menlo,monospace}
.efoot{overflow:hidden;padding:3px 10px;color:var(--muted);font-size:11px;line-height:16px;border-top:1px solid var(--border)}
.efoot span{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.gn{padding:4px 10px;text-decoration:none;overflow:hidden;border-left-width:5px}
.gn b,.gn span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.gn span{font-size:11px;color:var(--muted)}
.t-doc{border-color:#4a8fd0}.t-board{border-color:#3d9aa8}.t-erd{border-color:#a56bb5}.t-missing{border-color:var(--err);border-style:dashed}
.defs{position:absolute;width:0;height:0}.defs .a{fill:var(--line)}.defs .b{fill:var(--link)}
@media (max-width:800px){
.page{display:block}nav{border-right:0;border-bottom:1px solid var(--border);padding:12px 16px}nav li a{padding:9px 8px}
.js nav .bar{display:flex;gap:12px;align-items:center;justify-content:space-between}.js nav .name{margin:0}.js .menu{display:block}
.js nav .list{display:none}.js nav.open .list{display:block;margin-top:12px}
main{padding:20px 16px 60px}h1{font-size:25px}}
@media print{nav,.zoom{display:none!important}.page{display:block}main{padding:0}.js article,article{display:block;break-before:page;max-width:none}.dia{overflow:hidden;max-height:none;break-inside:avoid}}
`;

export const SCRIPT = `
(function () {
  var d = document, nav = d.querySelector('nav'), menu = d.querySelector('.menu'), search = d.querySelector('nav input'), none = d.querySelector('.none');
  var articles = [].slice.call(d.querySelectorAll('article')), links = [].slice.call(d.querySelectorAll('nav li a')), project = d.title;
  d.documentElement.classList.add('js');

  function setOpen(open) { nav.classList.toggle('open', open); menu.setAttribute('aria-expanded', String(open)); }
  menu.onclick = function () { setOpen(!nav.classList.contains('open')); };

  /* Diagrams: scale the drawing, and size its wrapper so scrolling matches. */
  function zoom(dia, scale) {
    var w = +dia.dataset.w, h = +dia.dataset.h, size = dia.firstChild;
    scale = Math.max(0.1, Math.min(3, scale));
    var mx = (dia.scrollLeft + dia.clientWidth / 2) / (dia.scale || scale), my = (dia.scrollTop + dia.clientHeight / 2) / (dia.scale || scale);
    dia.scale = scale;
    size.style.width = w * scale + 'px'; size.style.height = h * scale + 'px';
    size.firstChild.style.transform = 'scale(' + scale + ')';
    dia.scrollLeft = mx * scale - dia.clientWidth / 2; dia.scrollTop = my * scale - dia.clientHeight / 2;
  }
  function fit(dia, least) { zoom(dia, Math.max(least, Math.min(1, (dia.clientWidth - 2) / dia.dataset.w, innerHeight * 0.76 / dia.dataset.h))); }
  [].forEach.call(d.querySelectorAll('.dia'), function (dia) {
    dia.previousElementSibling.onclick = function (e) {
      var by = e.target.dataset.zoom;
      if (by) { if (by === 'fit') fit(dia, 0); else zoom(dia, dia.scale * by); }
    };
    dia.addEventListener('wheel', function (e) { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(dia, dia.scale * Math.exp(-e.deltaY / 300)); } }, { passive: false });
    var from = null, moved = false;
    dia.addEventListener('pointerdown', function (e) { moved = false; if (e.pointerType === 'mouse' && e.button === 0) from = { x: e.clientX + dia.scrollLeft, y: e.clientY + dia.scrollTop }; });
    addEventListener('pointermove', function (e) {
      if (!from) return;
      var x = from.x - e.clientX, y = from.y - e.clientY;
      if (!moved && Math.abs(x - dia.scrollLeft) + Math.abs(y - dia.scrollTop) < 5) return;
      moved = true; dia.classList.add('drag'); dia.scrollLeft = x; dia.scrollTop = y;
    });
    addEventListener('pointerup', function () { from = null; dia.classList.remove('drag'); });
    dia.addEventListener('dragstart', function (e) { e.preventDefault(); });
    dia.addEventListener('click', function (e) { if (moved) { e.preventDefault(); moved = false; } }, true);
  });

  /* Show the item the address names; a heading's address shows the item it is in. */
  function show() {
    var id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch (e) { /* use it as it is */ }
    var target = d.getElementById(id), article = target && target.closest('article');
    if (!article) { article = articles[0]; target = article; }
    articles.forEach(function (a) { a.classList.toggle('on', a === article); });
    links.forEach(function (a) { if (a.getAttribute('href') === '#' + article.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    d.title = article === articles[0] ? project : article.querySelector('h1').textContent + ' · ' + project;
    setOpen(false);
    /* A phone starts at a size that can be read, and scrolls. */
    [].forEach.call(article.querySelectorAll('.dia'), function (dia) { if (!dia.scale) { fit(dia, 0.5); dia.scrollLeft = dia.scrollTop = 0; } });
    if (target === article) scrollTo(0, 0); else target.scrollIntoView();
  }
  addEventListener('hashchange', show);
  show();

  /* Search: keep the items that contain every typed word. */
  var text = {};
  search.oninput = function () {
    var words = search.value.toLowerCase().split(/\\s+/).filter(Boolean), hits = 0;
    links.forEach(function (a) {
      var id = a.getAttribute('href').slice(1);
      if (words.length && text[id] === undefined) text[id] = d.getElementById(id).textContent.toLowerCase();
      var hit = words.every(function (w) { return text[id].indexOf(w) >= 0; });
      a.parentNode.hidden = !hit; if (hit) hits++;
    });
    [].forEach.call(nav.querySelectorAll('section'), function (s) { s.hidden = !s.querySelector('li:not([hidden])'); });
    none.hidden = hits > 0;
  };

  addEventListener('beforeprint', function () { [].forEach.call(d.querySelectorAll('.dia'), function (dia) { dia.before = dia.scale; zoom(dia, Math.min(1, 680 / dia.dataset.w, 900 / dia.dataset.h)); }); });
  addEventListener('afterprint', function () { [].forEach.call(d.querySelectorAll('.dia'), function (dia) { if (dia.before) zoom(dia, dia.before); else dia.scale = 0; }); });
})();
`;
