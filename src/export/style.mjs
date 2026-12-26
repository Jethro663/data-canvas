/**
 * Style and script that go inside an exported project file (see page.mjs).
 *
 * LOOK: a code editor made for reading. Title bar with search, a strip of
 * views, the list of items, tabs, the open item, its outline and a status bar.
 * Three themes, dark first; the reader's choice is remembered. All colours are
 * the variables at the top.
 *
 * WITHOUT THE SCRIPT every item is shown under the other on one plain page, so
 * the file still reads in a viewer that runs no scripts (mail previews, some
 * phones). The frame therefore only exists under `.js`. Printing also shows
 * every item, always in the light colours.
 *
 * SCRIPT: adds to the page what plain HTML cannot do: one item at a time
 * (chosen by the #address, so Back and shared links work), tabs, outline,
 * search, themes, and zoom for diagrams. It must not contain a closing script tag.
 */
const LIGHT = "--bg:#fff;--raised:#f3f4f6;--hover:#e8eaee;--side:#f6f7f9;--bar:#e9ebef;--border:#d7dbe1;--text:#1f2328;--strong:#1f2328;--muted:#59626c;--accent:#0969da;--on-accent:#fff;--link:#0969da;--code:#eff1f4;--thead:#eef1f5;--row:#f8f9fb;--err:#c4222c;--warn:#8a5c00;--ok:#1a7f37;--canvas:#fff;--node:#f8f9fb;--line:#69727d;--head:#cde4ff;--note:#fff8c5;--note-text:#3b3b3b;--note-line:#d4c36a;color-scheme:light";

export const STYLE = `
:root{--bg:#1e1f22;--raised:#2b2d31;--hover:#313338;--side:#232428;--bar:#18191c;--border:#3a3c42;--text:#dcdee3;--strong:#dcdee3;--muted:#9aa0aa;--accent:#4fc1ff;--on-accent:#1e1f22;--link:#6cb6ff;--code:#2a2c31;--thead:#2b2f36;--row:#24262a;--err:#ff7b72;--warn:#d9a531;--ok:#3fb950;--canvas:#1e1f22;--node:#2b2d31;--line:#9aa0aa;--head:#264f78;--note:#4b4423;--note-text:#f0e6b0;--note-line:#7a6e3a;color-scheme:dark;
--ui:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;--read:var(--ui);--mono:ui-monospace,'Cascadia Code','JetBrains Mono',Menlo,Consolas,monospace;--size:15px;--width:980px}
:root[data-theme=light]{${LIGHT}}
:root[data-theme=book]{--bg:#f6efdf;--raised:#ede3cc;--hover:#e4d7ba;--side:#efe6d1;--bar:#e2d5b7;--border:#d3c39f;--text:#2f2618;--strong:#2f2618;--muted:#65563d;--accent:#8b3a1e;--on-accent:#fffaf0;--link:#8b3a1e;--code:#ebdfc4;--thead:#eadcbc;--row:#f7eedb;--err:#a8201a;--warn:#7a5200;--ok:#2f6b2f;--canvas:#fffaf0;--node:#f6efdf;--line:#7d6c50;--head:#e9cf9c;--note:#fbeaa6;--note-text:#3b3b3b;--note-line:#cdb55c;color-scheme:light;
--read:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,'Times New Roman',serif;--width:760px}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.45 var(--ui)}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
button{font:inherit;color:inherit;cursor:pointer}
:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
code,pre,.ext{font-family:var(--mono)}
.muted{color:var(--muted)}
.bad{color:var(--err)}
.dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--c,var(--muted))}
.st-draft{--c:#db8b3d}.st-proposed{--c:#58a6ff}.st-approved,.st-implemented{--c:#3fb950}.st-outdated{--c:#d29922}.st-archived{--c:#8b949e}
.chip{display:inline-flex;align-items:center;gap:6px;padding:1px 9px;border:1px solid var(--border);border-radius:99px;background:var(--bg);color:var(--text);font:11.5px/1.5 var(--ui);white-space:nowrap}

/* The frame: only with the script. */
.titlebar,.rail,.tabs,.bar-crumbs,.outline,.statusbar{display:none}
.js,.js body{height:100%}
.js body{overflow:hidden}
.js .app{display:grid;grid-template-rows:42px minmax(0,1fr) 24px;height:100vh;height:100dvh}
.js .titlebar{display:flex;align-items:center;gap:12px;padding:0 10px;background:var(--bar);border-bottom:1px solid var(--border)}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;color:var(--text);white-space:nowrap;min-width:0;max-width:300px}
.brand:hover{text-decoration:none}
.brand span:last-child{overflow:hidden;text-overflow:ellipsis}
.logo{flex:none;background:var(--accent);color:var(--on-accent);border-radius:5px;padding:1px 6px;font-size:11px;font-weight:800;letter-spacing:.05em}
.find{flex:0 1 460px;margin:0 auto;position:relative;min-width:0}
.find input{width:100%;font:inherit;padding:5px 34px 5px 10px;border:1px solid var(--border);border-radius:6px;background:var(--raised);color:var(--text)}
.find input::placeholder{color:var(--muted);opacity:1}
.find input:hover,.find input:focus{border-color:var(--accent);outline:0}
.find kbd{position:absolute;right:8px;top:50%;transform:translateY(-50%);font:11px var(--mono);padding:1px 6px;border:1px solid var(--border);border-radius:4px;color:var(--muted);pointer-events:none}
.find input:focus+kbd,.find input:not(:placeholder-shown)+kbd{display:none}
.tools{display:flex;gap:6px;align-items:center}
.tools>button{background:none;border:1px solid transparent;border-radius:5px;padding:3px 7px;color:var(--muted)}
.tools>button:hover{border-color:var(--border);color:var(--text)}
.themes,.zoom{border:1px solid var(--border);border-radius:6px;overflow:hidden}
.themes{display:flex}
.themes button,.zoom button{border:0;background:none;padding:3px 9px;color:var(--muted)}
.themes button:hover,.zoom button:hover{color:var(--text);background:var(--hover)}
.themes button[aria-pressed=true]{background:var(--accent);color:var(--on-accent)}
.js .frame{display:grid;grid-template-columns:52px 290px minmax(0,1fr);min-height:0}
.js .side-shut .frame{grid-template-columns:52px minmax(0,1fr)}.js .side-shut nav{display:none}
.js .rail{display:flex;flex-direction:column;align-items:center;gap:2px;padding-top:6px;background:var(--bar);border-right:1px solid var(--border)}
.rail>*{width:51px;padding:7px 0 5px;border:0;border-left:2px solid transparent;background:none;color:var(--muted);display:flex;flex-direction:column;align-items:center;gap:1px;font-size:10px}
.rail>*:hover{color:var(--text);text-decoration:none}
.rail span{font-size:18px;filter:grayscale(.4)}
.rail [aria-current],.rail [aria-expanded=true]{color:var(--text)}
.rail [aria-current]{border-left-color:var(--accent);background:var(--hover)}

/* The list of items */
nav{background:var(--side);padding-bottom:16px}
.js nav{border-right:1px solid var(--border);overflow:auto;min-height:0}
.panel-title,.outline h2{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0;padding:12px 14px 8px;font-weight:600}
nav ul{list-style:none;margin:0;padding:0}
nav li a,nav summary{display:flex;align-items:center;gap:7px;color:var(--text)}
nav li a{padding:5px 10px 5px 30px;border-left:2px solid transparent}
nav li a:hover{background:var(--raised);text-decoration:none}
nav li a[aria-current]{background:var(--hover);border-left-color:var(--accent)}
nav .top li a{padding-left:14px;font-weight:600}
nav .nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ext{font-size:10px;padding:0 4px;min-width:34px;text-align:center;border-radius:3px;background:var(--hover);color:var(--muted)}
nav details{margin:0}
nav summary{padding:4px 10px 4px 12px;margin-top:4px;font-weight:600;cursor:pointer;list-style:none}
nav summary::-webkit-details-marker{display:none}
nav summary::before{content:"▾";width:12px;color:var(--muted)}
nav details:not([open])>summary::before{content:"▸"}
nav .count{margin-left:auto;color:var(--muted);font-weight:400}
.none{padding:4px 14px;margin:0}

/* Tabs and the bar under them */
.js .editor{display:grid;grid-template-rows:auto auto minmax(0,1fr);min-width:0;min-height:0}
.js .tabs{display:flex;overflow-x:auto;background:var(--bar);border-bottom:1px solid var(--border);scrollbar-width:thin}
.tab{display:flex;align-items:center;flex:none;max-width:240px;border-right:1px solid var(--border);border-top:2px solid transparent;color:var(--muted)}
.tab.on{background:var(--bg);color:var(--text);border-top-color:var(--accent)}
.tab button{border:0;background:none;min-width:0}
.tab .go{display:flex;align-items:center;gap:7px;padding:7px 12px;white-space:nowrap}
.tab .go .nm{overflow:hidden;text-overflow:ellipsis}
.tab .go:not(:last-child){padding-right:4px}
.tab .shut{padding:0 5px;margin-right:5px;border-radius:3px;color:var(--muted)}
.tab .shut:hover{background:var(--hover);color:var(--text)}
.js .bar-crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:28px;padding:3px 16px;color:var(--muted);font-size:12px;border-bottom:1px solid var(--border);overflow-wrap:anywhere}
.crumb+.crumb::before{content:"›";opacity:.6;margin-right:6px}
.crumbs{margin:0 0 6px;color:var(--muted);font-size:12px}
.js article .crumbs,.crumbs .chip{display:none}
.js .view{display:grid;grid-template-columns:minmax(0,1fr) 230px;min-height:0}
.js .no-outline .view{grid-template-columns:minmax(0,1fr)}.js .no-outline .outline{display:none}
.js .outline{display:block;border-left:1px solid var(--border);overflow:auto;padding-bottom:30px;font-size:12px;background:var(--side)}
.outline a{display:block;padding:3px 12px;color:var(--muted);border-left:2px solid transparent;line-height:1.35;overflow-wrap:anywhere}
.outline a:hover{color:var(--text);text-decoration:none}
.outline a.on{color:var(--text);border-left-color:var(--accent);background:var(--raised)}
.outline .l3{padding-left:24px}.outline .l4{padding-left:36px}
.js .statusbar{display:flex;align-items:center;gap:16px;padding:0 12px;background:var(--accent);color:var(--on-accent);font-size:11.5px;white-space:nowrap;overflow:hidden}
.js[data-theme=book] .statusbar{background:#6e4a2a}
.statusbar .right{margin-left:auto;display:flex;gap:16px}
.statusbar .path{overflow:hidden;text-overflow:ellipsis}

/* The open item */
main{min-width:0}
main:focus{outline:0}
.js main{overflow:auto;min-height:0;padding:26px 34px 80px}
article{padding:26px 20px;border-top:1px solid var(--border)}
.js article{display:none;padding:0;border:0}
.js article.on{display:block}
article>*{max-width:var(--width);margin-inline:auto}
article.full>*{max-width:none}
h1,h2,h3,h4{color:var(--strong);line-height:1.25;overflow-wrap:anywhere;scroll-margin-top:14px}
h1{font-size:26px;margin-block:0 6px}
article>h2{font-size:17px;margin-block:34px 10px}
.lede{color:var(--muted);font-size:14.5px}
.notice{padding:10px 14px;margin-block:0 18px;border:1px solid color-mix(in srgb,var(--c) 55%,transparent);border-radius:8px;background:color-mix(in srgb,var(--c) 10%,transparent);--c:var(--accent)}
.notice.warn{--c:#d29922}.notice.err{--c:#f85149}
.notice ul{margin:6px 0;padding-left:20px}
.doc-head{margin-bottom:26px;padding:18px 20px;border:1px solid var(--border);border-radius:10px;background:var(--raised);font-size:13.5px}
.doc-head h1{font-size:21px;margin:8px 0 0}
.doc-head p{margin:8px 0 0}
.meta{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.body{font:var(--size)/1.68 var(--read);overflow-wrap:anywhere}
.body h1,.body h2,.body h3,.body h4{font-family:var(--ui)}
.body h1{font-size:1.6em;margin:1.4em 0 .5em}
.body h2{font-size:1.4em;margin:2em 0 .6em;padding-bottom:.3em;border-bottom:1px solid var(--border)}
.body h3{font-size:1.15em;margin:1.8em 0 .5em}
.body h4{font-size:1em;margin:1.5em 0 .4em}
.body>:first-child{margin-top:0}
.body img{max-width:100%;height:auto;border-radius:6px}
[data-theme=book] .body{background:#fffaf0;border:1px solid var(--border);border-radius:3px;box-shadow:0 10px 30px #5a46222e;padding:46px 56px 60px}
[data-theme=book] :is(.body h1,.body h2,.body h3,.body h4){font-family:var(--read)}
[data-theme=book] .body p{text-align:justify;hyphens:auto}
:not(pre)>code{background:var(--code);padding:1px 5px;border-radius:4px;font-size:.86em}
pre{background:var(--code);padding:14px 16px;border-radius:8px;overflow:auto;font-size:12.5px;line-height:1.5}
blockquote{margin:1em 0;padding:.2em 1em;border-left:3px solid var(--accent);color:var(--muted)}
hr{border:0;border-top:1px solid var(--border)}
.wide,.body table{overflow-x:auto}.body table{display:block}
table{border-collapse:collapse;font-size:13px;line-height:1.5}
.body table{font-size:.88em;margin:1em 0 1.6em}
th,td{border:1px solid var(--border);padding:7px 10px;text-align:left;vertical-align:top}
thead th{background:var(--thead)}
tbody tr:nth-child(even){background:var(--row)}
td ul,th ul{list-style:none;margin:0;padding:0}
li.task{list-style:none;margin-left:-1.4em}li.task input{margin-right:8px}
article>details{margin-block:12px;border:1px solid var(--border);border-radius:8px;background:var(--raised);padding:0 16px}
article>details>summary{cursor:pointer;padding:10px 0;font-weight:600;color:var(--strong)}
article>details[open]{padding-bottom:12px}

/* Overview: a cabinet with one drawer per kind of item, and a folder per item */
.cabinet{border:1px solid var(--border);border-radius:8px;padding:8px;background:var(--bar);display:grid;gap:8px;margin-top:22px}
.drawer{border:1px solid var(--border);border-radius:5px;background:var(--raised);min-width:0}
.drawer>summary{display:flex;align-items:center;gap:12px;padding:12px 16px;cursor:pointer;list-style:none}
.drawer>summary::-webkit-details-marker{display:none}
.drawer>summary:hover{background:var(--hover)}
.drawer h2{margin:0;min-width:132px;padding:5px 10px;border:1px solid var(--border);border-radius:3px;background:var(--bg);font-size:14px;font-weight:600}
.drawer b{font-size:16px;min-width:20px;text-align:center}
.drawer .hint{color:var(--muted);font-size:12.5px}
.drawer>summary::after{content:"";margin-left:auto;flex:none;width:64px;height:10px;border:2px solid var(--muted);border-top:0;border-radius:0 0 8px 8px}
.folders{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:14px;padding:14px 16px 16px;border-top:1px solid var(--border);border-radius:0 0 5px 5px;background:var(--bg)}
.folder{display:flex;flex-direction:column;align-items:flex-start;color:var(--text);min-width:0}
.folder:hover{text-decoration:none}
.folder .tag{display:flex;align-items:center;gap:6px;margin-left:10px;padding:3px 12px;border:1px solid var(--border);border-bottom:0;border-radius:6px 6px 0 0;background:var(--hover);color:var(--muted);font-size:12px}
.folder .in{flex:1;width:100%;display:flex;flex-direction:column;gap:6px;padding:12px 14px;border:1px solid var(--border);border-radius:6px;background:var(--raised);font-size:13.5px;overflow-wrap:anywhere}
.folder:hover .in{border-color:var(--accent)}
.folder strong{font-size:15.5px;line-height:1.3}
.folder .sum{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.folder small{color:var(--muted);font-size:12px;margin-top:auto}

/* What links here, this item, what it links to */
.links{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:14px;align-items:center}
.links h3{margin:0 0 6px;font-size:13px}
.links ul{list-style:none;margin:0;padding:0}
.links p{margin:0;color:var(--muted)}
.link-box{display:block;padding:8px 12px;margin:0 0 6px;border:1px solid var(--border);border-radius:5px;background:var(--raised);overflow-wrap:anywhere}
.link-box small{display:block;color:var(--muted);font-size:12px}
a.link-box:hover{border-color:var(--accent);text-decoration:none}
.links .here{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:18px}
.here .link-box{border-color:var(--accent);max-width:170px;margin:0;color:var(--text);font-size:13px}

.zoom{display:none;width:max-content;background:var(--raised);margin-bottom:8px}.js .zoom{display:flex;margin-inline:0}
.zoom button{min-width:38px;min-height:30px}.zoom button+button{border-left:1px solid var(--border)}
.dia{border:1px solid var(--border);border-radius:8px;background:var(--canvas);overflow:auto;max-height:78vh;margin:0 0 20px}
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
.k-note{background:var(--note);color:var(--note-text);border-color:var(--note-line);border-radius:2px}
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

@media (max-width:1080px){.js .view{grid-template-columns:minmax(0,1fr)}.js .outline{display:none}}
.only-small{display:none}
@media (max-width:820px){
.only-small{display:block}
.js .app{grid-template-rows:50px minmax(0,1fr) 24px}
.js .frame,.js .side-shut .frame{grid-template-columns:minmax(0,1fr)}
.js .rail,.brand span:last-child,.find kbd,.tools>.size{display:none}
.js .titlebar{gap:8px;padding:0 8px}.brand{flex:none}
.tools{gap:4px}.menu{border:0;background:none;font-size:18px;min-width:36px;min-height:40px;padding:0}
.find input{font-size:16px;padding:6px 8px}
.themes button{padding:8px 7px;font-size:12px}
.js nav,.js .side-shut nav{display:none;position:fixed;left:0;top:50px;bottom:24px;width:min(320px,86vw);z-index:5;box-shadow:0 10px 30px #0007}
.js .side-open nav{display:block}
nav li a{padding-block:9px}nav summary{padding-block:8px}
.tab .shut{min-width:30px;min-height:32px}
.js main{padding:18px 16px 60px}
[data-theme=book] .body{padding:22px 18px}
.drawer .hint{display:none}.drawer h2{min-width:0}
.links{grid-template-columns:minmax(0,1fr)}.links .here{flex-direction:column}.here>[aria-hidden]{transform:rotate(90deg)}
.statusbar .right :not(:last-child){display:none}
}
@media print{
:root,:root[data-theme]{${LIGHT};--read:var(--ui)}
.titlebar,.rail,.tabs,.bar-crumbs,.outline,.statusbar,nav,.zoom{display:none!important}
.js,.js body,.js .app{height:auto;overflow:visible}
.js .app,.js .frame,.js .editor,.js .view,.js main{display:block;overflow:visible;padding:0}
.js article,article{display:block;break-before:page;border:0;padding:0}
article:first-child{break-before:auto}
.js article .crumbs{display:block}
[data-theme] .body{background:none;border:0;box-shadow:none;padding:0}
.dia{overflow:hidden;max-height:none;break-inside:avoid}.folder,.link-box{break-inside:avoid}
}
`;

export const SCRIPT = `
(function () {
  var d = document, root = d.documentElement, q = function (s) { return d.querySelector(s); }, all = function (s, el) { return [].slice.call((el || d).querySelectorAll(s)); };
  var app = q('.app'), main = q('main'), search = q('.find input'), none = q('.none'), tabs = q('.tabs'), outline = q('.outline div'), toggles = all('.toggle');
  var articles = all('article'), links = all('nav li a'), project = d.title, small = matchMedia('(max-width:820px)');
  root.classList.add('js');

  function make(tag, cls, text) { var el = d.createElement(tag); if (cls) el.className = cls; if (text) el.textContent = text; return el; }
  /* Some browsers refuse storage to a file on disk: the choice then lasts until the page closes. */
  function saved(key, value) { try { if (value === undefined) return localStorage.getItem('jdc-export:' + key); localStorage.setItem('jdc-export:' + key, value); } catch (e) { return null; } }

  function theme(name) {
    root.dataset.theme = name;
    all('.themes button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.set === name)); });
    q('.in-theme').textContent = name.charAt(0).toUpperCase() + name.slice(1) + ' theme';
  }
  all('.themes button').forEach(function (b) { b.onclick = function () { theme(b.dataset.set); saved('theme', b.dataset.set); }; });
  theme(['dark', 'light', 'book'].indexOf(saved('theme')) < 0 ? 'dark' : saved('theme'));

  var size = 15;
  function setSize(to) { size = Math.max(12, Math.min(24, to || 15)); root.style.setProperty('--size', size + 'px'); }
  all('.size').forEach(function (b) { b.onclick = function () { setSize(size + +b.dataset.by); saved('size', size); }; });
  setSize(+saved('size'));

  /* The list: beside the item on a wide screen, over it on a small one. */
  function side(open) {
    app.classList.toggle(small.matches ? 'side-open' : 'side-shut', small.matches ? open : !open);
    toggles.forEach(function (b) { b.setAttribute('aria-expanded', String(open)); });
  }
  function sideOpen() { return small.matches ? app.classList.contains('side-open') : !app.classList.contains('side-shut'); }
  toggles.forEach(function (b) { b.onclick = function () { side(!sideOpen()); }; });
  function onSize() { app.classList.remove('side-open'); toggles.forEach(function (b) { b.setAttribute('aria-expanded', String(sideOpen())); }); }
  small.addEventListener('change', onSize);
  onSize();
  main.addEventListener('pointerdown', function () { if (small.matches) side(false); });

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

  /* Tabs: every item that was opened, in that order. The first page stays. */
  var open = [articles[0]], current;
  function linkOf(article) { return links.filter(function (a) { return a.getAttribute('href') === '#' + article.id; })[0]; }
  function go(article) { if (location.hash === '#' + article.id) show(); else location.hash = article.id; }
  function shut(article) {
    var i = open.indexOf(article);
    open.splice(i, 1);
    if (article === current) go(open[i] || open[i - 1]); else drawTabs();
  }
  function drawTabs() {
    tabs.textContent = '';
    open.forEach(function (article, i) {
      var link = linkOf(article), tab = make('span', 'tab' + (article === current ? ' on' : '')), b = make('button', 'go'), name = link.querySelector('.nm').textContent;
      b.type = 'button'; b.title = name;
      b.append(link.firstElementChild.cloneNode(true), make('span', 'nm', name));
      if (article === current) b.setAttribute('aria-current', 'page');
      b.onclick = function () { go(article); };
      tab.append(b);
      if (i) {
        var x = make('button', 'shut', '✕');
        x.type = 'button'; x.setAttribute('aria-label', 'Close ' + name);
        x.onclick = function () { shut(article); };
        b.onauxclick = function (e) { if (e.button === 1) shut(article); };
        tab.append(x);
      }
      tabs.append(tab);
      if (article === current) tabs.scrollLeft = Math.max(0, tab.offsetLeft - tabs.offsetLeft - 40);
    });
  }

  /* Outline: the headings of the open item that can be seen. */
  var heads = [];
  function drawOutline() {
    heads = all('h2,h3,h4', current).filter(function (h) { return h.closest('summary') || !h.closest('details:not([open]),.links'); }).map(function (h) {
      var a = make('a', 'l' + h.tagName.charAt(1), h.textContent);
      a.href = '#' + (h.id || current.id);
      a.onclick = function (e) { e.preventDefault(); h.scrollIntoView(); if (h.id) history.replaceState(null, '', '#' + h.id); };
      return { h: h, a: a };
    });
    outline.textContent = '';
    heads.forEach(function (x) { outline.append(x.a); });
    app.classList.toggle('no-outline', heads.length < 2);
    mark();
  }
  function mark() {
    var top = main.getBoundingClientRect().top + 40, on = heads[0];
    heads.forEach(function (x) { if (x.h.getBoundingClientRect().top <= top) on = x; });
    if (main.scrollTop > 0 && main.scrollTop + main.clientHeight >= main.scrollHeight - 2) on = heads[heads.length - 1];
    heads.forEach(function (x) { x.a.classList.toggle('on', x === on); });
  }
  main.addEventListener('scroll', mark, { passive: true });

  /* Show the item the address names; a heading's address shows the item it is in. */
  function show(e) {
    var id = location.hash.slice(1);
    try { id = decodeURIComponent(id); } catch (err) { /* use it as it is */ }
    var target = d.getElementById(id), article = target && target.closest('article');
    if (!article) { article = articles[0]; target = article; }
    current = article;
    if (open.indexOf(article) < 0) open.push(article);
    articles.forEach(function (a) { a.classList.toggle('on', a === article); });
    links.concat(all('.rail a')).forEach(function (a) { if (a.getAttribute('href') === '#' + article.id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    d.title = article === articles[0] ? project : linkOf(article).querySelector('.nm').textContent + ' · ' + project;
    if (small.matches) side(false);
    linkOf(article).scrollIntoView({ block: 'nearest' });
    drawTabs();
    drawOutline();
    q('.bar-crumbs').replaceChildren.apply(q('.bar-crumbs'), all('.crumbs > *', article).map(function (n) { return n.cloneNode(true); }));
    q('.path').textContent = article.dataset.path || linkOf(article).querySelector('.nm').textContent;
    q('.words').textContent = article.dataset.words ? article.dataset.words + ' words' : '';
    /* A phone starts at a size that can be read, and scrolls. */
    all('.dia', article).forEach(function (dia) { if (!dia.scale) { fit(dia, 0.5); dia.scrollLeft = dia.scrollTop = 0; } });
    if (target === article) main.scrollTop = 0; else target.scrollIntoView();
    /* The item now has the focus, so the arrow keys scroll it. */
    if (e) main.focus({ preventScroll: true });
  }
  addEventListener('hashchange', show);
  show();

  /* Search: keep the items that contain every typed word. */
  var text = {};
  function hits() { return links.filter(function (a) { return !a.parentNode.hidden; }); }
  search.oninput = function () {
    var words = search.value.toLowerCase().split(/\\s+/).filter(Boolean);
    links.forEach(function (a) {
      var id = a.getAttribute('href').slice(1);
      if (words.length && text[id] === undefined) text[id] = d.getElementById(id).textContent.toLowerCase();
      a.parentNode.hidden = !words.every(function (w) { return text[id].indexOf(w) >= 0; });
    });
    all('nav section, nav details').forEach(function (s) { s.hidden = !s.querySelector('li:not([hidden])'); if (words.length && s.tagName === 'DETAILS') s.open = true; });
    none.hidden = hits().length > 0;
    if (words.length) side(true);
  };
  search.onkeydown = function (e) {
    if (e.key === 'Escape') { search.value = ''; search.oninput(); search.blur(); }
    /* The first three pages mention every item, so an item comes before them. */
    if (e.key === 'Enter' && search.value.trim()) { var hit = hits().filter(function (a) { return a.closest('details'); })[0] || hits()[0]; if (hit) go(d.getElementById(hit.getAttribute('href').slice(1))); }
  };
  addEventListener('keydown', function (e) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    e.preventDefault(); search.focus(); search.select();
  });

  addEventListener('beforeprint', function () { [].forEach.call(d.querySelectorAll('.dia'), function (dia) { dia.before = dia.scale; zoom(dia, Math.min(1, 680 / dia.dataset.w, 900 / dia.dataset.h)); }); });
  addEventListener('afterprint', function () { [].forEach.call(d.querySelectorAll('.dia'), function (dia) { if (dia.before) zoom(dia, dia.before); else dia.scale = 0; }); });
})();
`;
