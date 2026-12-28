function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * GitHub Desktop-inspired PCB Git Workbench (Dark EDA-blue theme).
 * Left column: Changes (with checkbox scoped rollback + bottom Commit box) & History (Git commits + Checkpoints).
 * Right column: Live 1:1 Real PCB CAD Diff viewport (zoom/pan/layer toggles) + Guardrail status bar.
 */
export function renderDesktopWorkbenchHtml(projectName: string, apiBase = ''): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>edagit Desktop — ${escapeHtml(projectName)}</title>
  <style>
    :root {
      --eda-blue: #1677ff;
      --eda-blue-hover: #3b8bff;
      --eda-blue-soft: rgba(22, 119, 255, 0.16);
      --bg: #1e1e1e;
      --bg-panel: #252526;
      --bg-elev: #2d2d30;
      --border: #3c3c3c;
      --text: #e4e4e7;
      --text-muted: #9ca3af;
      --green: #3fb950;
      --red: #f85149;
      --amber: #e3b341;
    }
    * { box-sizing: border-box; scrollbar-width: thin; scrollbar-color: #424245 transparent; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: #424245; border-radius: 3px; }
    ::-webkit-scrollbar-thumb:hover { background: #5a5a5f; }
    html, body { margin: 0; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--text); font-size: 13px; overflow: hidden; }
    .app { display: flex; flex-direction: column; height: 100vh; }

    /* GitHub Desktop Top Bar */
    .topbar { height: 50px; background: var(--bg-panel); border-bottom: 1px solid var(--border); display: flex; align-items: stretch; justify-content: space-between; flex-shrink: 0; }
    .top-cells { display: flex; align-items: stretch; }
    .top-cell { display: flex; flex-direction: column; justify-content: center; padding: 0 16px; border-right: 1px solid var(--border); min-width: 145px; }
    .top-cell .lbl { font-size: 10px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.4px; }
    .top-cell .val { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 6px; margin-top: 1px; }
    .brand-badge { background: var(--eda-blue); color: #fff; font-size: 11px; padding: 1px 6px; border-radius: 3px; font-weight: 700; }
    .top-actions { display: flex; align-items: center; gap: 8px; padding: 0 14px; }

    .btn { background: #2d2d30; border: 1px solid var(--border); color: var(--text); padding: 5px 11px; border-radius: 3px; font-size: 12px; cursor: pointer; font-weight: 500; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; flex-shrink: 0; }
    .btn:hover:not(:disabled) { border-color: var(--eda-blue); color: #60a5fa; }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary { background: var(--eda-blue); border-color: var(--eda-blue); color: #fff; }
    .btn-primary:hover:not(:disabled) { background: var(--eda-blue-hover); color: #fff; }
    .btn-danger { background: rgba(248,81,73,0.14); border-color: rgba(248,81,73,0.45); color: #ff7b72; }
    .btn-danger:hover:not(:disabled) { background: rgba(248,81,73,0.24); color: #ffa198; }
    .btn-xs { padding: 2px 7px; font-size: 11px; border-radius: 3px; }

    /* Main Split: Left 330px GitHub Desktop Sidebar + Right Live PCB Canvas */
    .main { flex: 1; display: grid; grid-template-columns: 330px 1fr; min-height: 0; }
    .left-col { display: flex; flex-direction: column; border-right: 1px solid var(--border); background: var(--bg-panel); min-height: 0; }
    .tab-bar { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--border); flex-shrink: 0; }
    .tab { padding: 10px 12px; text-align: center; font-weight: 600; font-size: 12px; color: var(--text-muted); cursor: pointer; border-bottom: 2px solid transparent; background: var(--bg-panel); border-top: none; border-left: none; border-right: none; }
    .tab.active { color: var(--text); border-bottom-color: var(--eda-blue); background: var(--bg-elev); }
    .count-pill { background: #3c3c3c; color: var(--text); font-size: 11px; padding: 0 6px; border-radius: 3px; margin-left: 5px; }

    .pane { display: none; flex: 1; flex-direction: column; min-height: 0; }
    .pane.active { display: flex; }
    .scroll-list { flex: 1; overflow-y: auto; }
    .sec-hd { padding: 6px 12px; font-size: 11px; font-weight: 600; color: var(--text-muted); background: var(--bg); border-bottom: 1px solid var(--border); border-top: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; }
    .sec-hd:first-child { border-top: none; }

    .item-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 12px; border-bottom: 1px solid #323234; cursor: pointer; }
    .item-row:hover { background: var(--eda-blue-soft); }
    .item-row.selected { background: var(--eda-blue-soft); border-left: 2px solid var(--eda-blue); padding-left: 10px; }
    .item-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .item-title { font-family: ui-monospace, Consolas, monospace; font-weight: 600; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .item-sub { font-size: 11px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px; }
    .badge { font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 3px; flex-shrink: 0; }
    .b-added { background: rgba(63,185,80,0.18); color: var(--green); }
    .b-removed { background: rgba(248,81,73,0.18); color: var(--red); }
    .b-modified { background: rgba(227,179,65,0.2); color: var(--amber); }

    /* Scoped Rollback Action Strip + GitHub Desktop Commit Box */
    .rollback-strip { padding: 8px 12px; background: var(--bg-elev); border-top: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-shrink: 0; }
    .commit-box { padding: 10px 12px; background: var(--bg-panel); border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; }
    .commit-input { width: 100%; background: var(--bg); border: 1px solid var(--border); border-radius: 3px; color: var(--text); padding: 7px 9px; font-size: 12px; outline: none; }
    .commit-input:focus { border-color: var(--eda-blue); }

    /* History Commit Items */
    .commit-item { padding: 9px 12px; border-bottom: 1px solid #323234; cursor: pointer; }
    .commit-item:hover { background: var(--eda-blue-soft); }
    .commit-item.active { background: var(--eda-blue-soft); border-left: 3px solid var(--eda-blue); padding-left: 9px; }
    .commit-msg { font-size: 12px; font-weight: 600; color: var(--text); margin-bottom: 3px; }
    .commit-meta { font-size: 11px; color: var(--text-muted); font-family: ui-monospace, Consolas, monospace; display: flex; justify-content: space-between; }

    /* Right Column: Guard Banner + CAD Toolbar + Real PCB SVG */
    .right-col { display: flex; flex-direction: column; min-height: 0; background: #1e1e1e; }
    .guard-bar { padding: 7px 14px; border-bottom: 1px solid var(--border); background: var(--bg-elev); display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12px; flex-shrink: 0; }
    .guard-bar.blocked { background: rgba(248,81,73,0.12); border-bottom-color: rgba(248,81,73,0.4); }
    .guard-bar.pass { background: rgba(63,185,80,0.08); }
    .cad-toolbar { min-height: 38px; background: var(--bg-panel); border-bottom: 1px solid var(--border); padding: 5px 12px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; flex-shrink: 0; }
    .tool-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
    .chk { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-muted); cursor: pointer; user-select: none; white-space: nowrap; flex-shrink: 0; }
    #board-select, #sheet-select { max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cad-stage { flex: 1; position: relative; overflow: hidden; cursor: grab; background: #f8fafc; }
    .cad-stage.dark-pcb { background: #000000; }
    .cad-stage:active { cursor: grabbing; }
    .cad-svg { width: 100%; height: 100%; display: block; }
    .toast { position: fixed; right: 18px; bottom: 18px; background: var(--bg-elev); border: 1px solid var(--eda-blue); color: var(--text); padding: 9px 14px; border-radius: 6px; font-size: 12px; box-shadow: 0 8px 24px rgba(0,0,0,0.45); display: none; z-index: 99; }

    /* Real PCB SVG Layer Styling */
    .grid-line { stroke: #e5ebf3; }
    .grid-dot { fill: #cbd5e1; }
    .board-substrate { fill: rgba(22, 119, 255, 0.04); }
    .dim-label { fill: #59636e; font-family: ui-monospace, Consolas, monospace; }
    .fp-silk { stroke: #334155; }
    .fp-assembly { stroke: #666666; }
    .pad-top { fill: #dc2626; fill-opacity: 0.85; stroke: #991b1b; stroke-width: 1; }
    .pad-bot { fill: #1677ff; fill-opacity: 0.85; stroke: #1d4ed8; stroke-width: 1; }
    .pad-multi { fill: #64748b; stroke: #334155; stroke-width: 1.5; }
    .pad-diff-added { fill: #16a34a; fill-opacity: 0.85; stroke: #15803d; stroke-width: 1.5; }
    .pad-diff-removed { fill: #dc2626; fill-opacity: 0.55; stroke: #b91c1c; stroke-width: 1.5; stroke-dasharray: 4,2; }
    .pour-top { fill: #dc2626; fill-opacity: 0.14; stroke: #dc2626; stroke-width: 3; stroke-opacity: 0.65; }
    .pour-bot { fill: #1677ff; fill-opacity: 0.14; stroke: #1677ff; stroke-width: 3; stroke-opacity: 0.65; }
    .keepout-poly { fill: url(#keepoutHatch); stroke: #dc2626; stroke-width: 4; stroke-dasharray: 10,6; }
    .cutout-poly { fill: #ffffff; stroke: #854d0e; stroke-width: 5; }
    .drill-hole { fill: #ffffff; stroke: #334155; stroke-width: 1; }
    .copper-top { stroke: #dc2626; opacity: 0.85; }
    .copper-bot { stroke: #1677ff; opacity: 0.85; }
    .diff-added-stroke { stroke: #3fb950; }
    .diff-removed-stroke { stroke: #f85149; stroke-dasharray: 12,6; }
    .silk-text { fill: #334155; font-family: ui-monospace, Consolas, monospace; font-weight: 600; }
    .silk-text-added { fill: #3fb950; font-family: ui-monospace, Consolas, monospace; font-weight: 700; }
    .silk-text-removed { fill: #f85149; font-family: ui-monospace, Consolas, monospace; text-decoration: line-through; }
    .comp-designator { fill: #1f2328; font-weight: 700; font-family: ui-monospace, Consolas, monospace; }
    .comp-designator.status-added { fill: #15803d; }
    .comp-designator.status-removed { fill: #b91c1c; }
    .comp-designator.status-modified { fill: #b45309; }
    /* Native EasyEDA Pro Cross-Probe Highlight & Dim (crisp, plain, no glow, no boxes) */
    .has-highlight .pcb-comp,
    .has-highlight .sch-comp,
    .has-highlight .layer-tracks line,
    .has-highlight .layer-tracks path,
    .has-highlight .layer-vias .via-item,
    .has-highlight .layer-pours polygon,
    .has-highlight .layer-silk text,
    .has-highlight .layer-pads > g {
      opacity: 0.5;
      transition: opacity 0.1s ease;
    }
    .has-highlight .pcb-comp.focused,
    .has-highlight .sch-comp.focused,
    .has-highlight .net-geom.focused {
      opacity: 1 !important;
    }
    .has-highlight line.net-geom.focused.copper-top,
    .has-highlight path.net-geom.focused.copper-top {
      stroke: #ff9aa2 !important;
      opacity: 1 !important;
    }
    .has-highlight line.net-geom.focused.copper-bot,
    .has-highlight path.net-geom.focused.copper-bot {
      stroke: #80c4ff !important;
      opacity: 1 !important;
    }
    .has-highlight .via-item.focused .pad-multi,
    .has-highlight .net-geom.focused .pad-top,
    .has-highlight .net-geom.focused .pad-bot,
    .has-highlight .net-geom.focused .pad-multi {
      fill: #ffffff !important;
      stroke: #ffffff !important;
    }
    .has-highlight .pcb-comp.focused .pad-top,
    .has-highlight .pcb-comp.focused .pad-bot,
    .has-highlight .pcb-comp.focused .pad-multi {
      fill: #ff9aa2 !important;
      stroke: #ffffff !important;
    }
    .has-highlight .pcb-comp.focused .fp-silk {
      stroke: #ffffff !important;
    }
    .has-highlight .pcb-comp.focused .comp-designator {
      fill: #ffffff !important;
    }

    .dark-pcb .grid-line { stroke: #181c24; }
    .dark-pcb .grid-dot { fill: #2c3038; }
    .dark-pcb .board-substrate { fill: rgba(255, 255, 255, 0.015); }
    .dark-pcb .dim-label { fill: #c026d3; }
    .dark-pcb .fp-silk { stroke: #facc15; }
    .fp-silk-bot { stroke: #0d9488; }
    .dark-pcb .fp-silk-bot { stroke: #38d9a9; }
    .pour-inner { fill-opacity: 0.35; stroke-width: 1.5; stroke-opacity: 0.75; }
    .copper-inner { opacity: 0.9; }
    .dark-pcb .fp-assembly { stroke: #666666; }
    .dark-pcb .pad-top { fill: #ff1a1a; fill-opacity: 0.95; stroke: #ff1a1a; }
    .dark-pcb .pad-bot { fill: #2979ff; fill-opacity: 0.95; stroke: #2979ff; }
    .dark-pcb .pad-multi { fill: #b8c0cc; stroke: #8f98a6; stroke-width: 1; }
    .dark-pcb .copper-top { stroke: #ff1a1a; opacity: 1; }
    .dark-pcb .copper-bot { stroke: #2979ff; opacity: 1; }
    .dark-pcb .pour-top { fill: #ff1a1a; fill-opacity: 0.65; stroke: #ff1a1a; stroke-width: 1.5; stroke-opacity: 0.85; }
    .dark-pcb .pour-bot { fill: #2979ff; fill-opacity: 0.65; stroke: #2979ff; stroke-width: 1.5; stroke-opacity: 0.85; }
    .dark-pcb .cutout-poly { fill: #000000; stroke: #c026d3; }
    .dark-pcb .drill-hole { fill: #000000; stroke: #b8c0cc; stroke-width: 1; }
    .dark-pcb .silk-text { fill: #facc15; }
    .dark-pcb .silk-text-bot { fill: #38d9a9; font-family: ui-monospace, Consolas, monospace; font-weight: 600; }
    .dark-pcb .comp-designator { fill: #facc15; }
    .dark-pcb .comp-designator.status-added { fill: #4ade80; }
    .dark-pcb .comp-designator.status-removed { fill: #f87171; }
    .dark-pcb .comp-designator.status-modified { fill: #fbbf24; }

    .hide-silk .layer-silk { display: none; }
    .hide-pads .layer-pads { display: none; }
    .hide-tracks .layer-tracks, .hide-tracks .layer-vias { display: none; }
    .hide-regions .layer-pours, .hide-regions .layer-keepouts, .hide-regions .layer-cutouts { display: none; }
    .hide-diff .layer-diff { display: none; }
    body:not(.show-sch) #sheet-select, body:not(.show-sch) #full-sheet,
    .show-sch #btn-theme, .show-sch #board-select, .show-sch .cad-toolbar .tool-group:last-child { display:none !important; }
    #sheet-select { background:#2b3037; color:#eee; font-size:12px; max-width:220px; border:1px solid #555; border-radius:3px; padding:3px; }
    .show-sch .cad-stage { background:white; }
    .show-sch .has-highlight .sch-wire { opacity:0.24; }
    .show-sch .has-highlight .sch-wire.focused { stroke:#006eff; fill:#006eff; opacity:1; }
    .sch-comp[data-status="removed"] { opacity:0.42; stroke-dasharray:3 2; }
    .show-sch .sch-comp.focused text { fill:#006dff; }
  </style>
</head>
<body>
  <div class="app">
    <header class="topbar">
      <div class="top-cells">
        <div class="top-cell">
          <div class="lbl">Current Project</div>
          <div class="val"><span class="brand-badge">edagit</span> <span id="proj-name">${escapeHtml(projectName)}</span></div>
        </div>
        <div class="top-cell">
          <div class="lbl">Current Branch</div>
          <div class="val" id="branch-name">main</div>
        </div>
        <div class="top-cell">
          <div class="lbl">Compare View</div>
          <div class="val" id="compare-label" style="font-family:monospace;font-size:12px;">HEAD → WORKTREE</div>
        </div>
      </div>
      <div class="top-actions">
        <button class="btn" onclick="refreshAll()">↻ 刷新</button>
        <button class="btn" onclick="doCheckpoint()">+ 快照 (Checkpoint)</button>
        <button class="btn" id="btn-undo" onclick="doUndo()" disabled>↺ 取消回滚 (Undo)</button>
      </div>
    </header>

    <div class="main">
      <aside class="left-col">
        <div class="tab-bar">
          <button class="tab active" id="tab-changes" onclick="switchTab('changes')">Changes <span class="count-pill" id="cnt-changes">0</span></button>
          <button class="tab" id="tab-history" onclick="switchTab('history')">History <span class="count-pill" id="cnt-history">0</span></button>
        </div>

        <div class="pane active" id="pane-changes">
          <div class="scroll-list" id="changes-list"></div>
          <div class="rollback-strip">
            <span style="font-size:11px;color:var(--text-muted);" id="sel-count">已勾选 0 项</span>
            <div style="display:flex;align-items:center;gap:6px;">
              <select id="rb-domain" style="background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:3px;font-size:11px;padding:2px 4px;">
                <option value="all">全部域</option>
                <option value="pcb">仅 PCB</option>
                <option value="sch">仅原理图</option>
              </select>
              <button class="btn btn-danger btn-xs" id="btn-rb-sel" onclick="rollbackSelected()" disabled>局部回滚</button>
            </div>
          </div>
          <div class="commit-box">
            <input class="commit-input" id="commit-msg" placeholder="Summary (如: feat: 新增 R5 并完成 7 根走线)" />
            <button class="btn btn-primary" style="justify-content:center;" onclick="doCommit()">Commit to <span id="commit-branch">main</span></button>
          </div>
        </div>

        <div class="pane" id="pane-history">
          <div class="scroll-list" id="history-list"></div>
        </div>
      </aside>

      <section class="right-col">
        <div class="guard-bar" id="guard-bar">正在加载工程状态...</div>
        <div class="cad-toolbar">
          <div class="tool-group">
            <button class="btn btn-xs active" id="btn-view-pcb" onclick="switchCadView('pcb')">PCB 视图</button>
            <button class="btn btn-xs" id="btn-view-sch" onclick="switchCadView('sch')">原理图视图</button>
            <select id="sheet-select" aria-label="原理图页"></select>
            <button class="btn btn-xs" id="full-sheet" onclick="vb = { ...cachedViews.sch.sheetBox }; applyVB()">整页图框</button>
            <select id="board-select" onchange="onBoardChange(this.value)" style="display:none;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:3px;font-size:11px;padding:2px 6px;"></select>
            <button class="btn btn-xs" onclick="resetView()">适应画布</button>
            <button class="btn btn-xs" onclick="zoomBy(0.8)">放大 +</button>
            <button class="btn btn-xs" onclick="zoomBy(1.25)">缩小 -</button>
            <button class="btn btn-xs" id="btn-theme" onclick="togglePcbTheme()">切换浅色图纸</button>
          </div>
          <div class="tool-group">
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-pads', !this.checked)" />焊盘</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-silk', !this.checked)" />丝印</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-tracks', !this.checked)" />走线/过孔</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-regions', !this.checked)" />铺铜/禁区/挖槽</label>
            <label class="chk"><input type="checkbox" checked onchange="toggleLayer('hide-diff', !this.checked)" />Diff标注</label>
          </div>
        </div>
        <div class="cad-stage dark-pcb" id="cad-stage">
          <div style="display:flex;align-items:center;justify-content:center;height:100%;color:#8b949e;font-size:13px;">正在加载 PCB 视图...</div>
        </div>
      </section>
    </div>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    const API_BASE = ${JSON.stringify(apiBase)};
    let currentBase = 'HEAD';
    let currentTarget = 'WORKTREE';
    let initVB = { minX: 0, minY: 0, width: 800, height: 450 };
    let vb = { ...initVB };
    let selectedComps = new Set();
    let selectedNets = new Set();
    let activeTab = 'changes';
    let diffReqSeq = 0;
    let activeCadView = 'pcb';
    let selectedBoard = '';
    let selectedSheet = '';
    let componentSheets = new Map(), netSheets = new Map();
    let cachedViews = { pcb: null, sch: null };

    function showToast(msg) {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.style.display = 'block';
      clearTimeout(window.__toastTimer);
      window.__toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3200);
    }

    function switchTab(name) {
      activeTab = name;
      document.getElementById('tab-changes').classList.toggle('active', name === 'changes');
      document.getElementById('tab-history').classList.toggle('active', name === 'history');
      document.getElementById('pane-changes').classList.toggle('active', name === 'changes');
      document.getElementById('pane-history').classList.toggle('active', name === 'history');
      if (name === 'changes') {
        loadDiff('HEAD', 'WORKTREE');
      }
    }

    async function loadStatus() {
      let res;
      try {
        res = await fetch(API_BASE + '/api/status');
      } catch {
        const targetUrl = API_BASE || 'http://127.0.0.1:19876';
        const gBar = document.getElementById('guard-bar');
        gBar.className = 'guard-bar blocked';
        gBar.innerHTML = '<div>⚠️ 未连接到本地 edagit 服务 (' + escapeHtmlClient(targetUrl) + ')，请先在终端运行 <code>edagit serve &lt;工程目录&gt;</code> 后点击右上角「↻ 刷新」</div>';
        return;
      }
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        showToast('读取状态失败: ' + (data.error || ('HTTP ' + res.status)));
        return;
      }
      document.getElementById('proj-name').textContent = data.projectName;
      document.getElementById('branch-name').textContent = data.branch;
      document.getElementById('commit-branch').textContent = data.branch;
      document.getElementById('btn-undo').disabled = !data.undos || data.undos.length === 0;
      document.getElementById('btn-undo').textContent = data.undos && data.undos.length > 0
        ? '↺ 取消回滚 (' + data.undos.length + ')'
        : '↺ 取消回滚 (Undo)';

      const boardSel = document.getElementById('board-select');
      const boards = data.boards || [];
      if (boards.length > 1) {
        boardSel.style.display = 'inline-block';
        if (!selectedBoard || !boards.includes(selectedBoard)) selectedBoard = boards[0];
        boardSel.innerHTML = boards.map(b => '<option value="' + escapeHtmlClient(b) + '"' + (b === selectedBoard ? ' selected' : '') + '>' + escapeHtmlClient(b) + '</option>').join('');
      } else {
        boardSel.style.display = 'none';
        selectedBoard = boards[0] || '';
      }

      const histCount = (data.commits?.length || 0) + (data.checkpoints?.length || 0);
      document.getElementById('cnt-history').textContent = String(histCount);

      const hList = document.getElementById('history-list');
      let html = '';
      if (data.checkpoints && data.checkpoints.length > 0) {
        html += '<div class="sec-hd"><span>本地安全快照 (Checkpoints)</span><span>' + data.checkpoints.length + '</span></div>';
        for (const cp of data.checkpoints) {
          html += '<div class="commit-item" onclick="selectHistoryDiff(\\'checkpoint:' + cp + '\\', \\'WORKTREE\\', this)">' +
            '<div class="commit-msg">checkpoint:' + escapeHtmlClient(cp) + '</div>' +
            '<div class="commit-meta"><span>对比当前工作区</span><span>本地快照</span></div></div>';
        }
      }
      html += '<div class="sec-hd"><span>Git 提交历史 (Commits)</span><span>' + (data.commits?.length || 0) + '</span></div>';
      const commits = data.commits || [];
      for (let i = 0; i < commits.length; i++) {
        const c = commits[i];
        const prev = i < commits.length - 1 ? commits[i + 1].hash : 'EMPTY';
        html += '<div class="commit-item" onclick="selectHistoryDiff(\\'' + prev + '\\', \\'' + c.hash + '\\', this)">' +
          '<div class="commit-msg">' + escapeHtmlClient(c.subject) + '</div>' +
          '<div class="commit-meta"><span>' + c.hash + '</span><span>' + c.date + '</span></div></div>';
      }
      hList.innerHTML = html;
    }

    function escapeHtmlClient(s) {
      return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }

    function selectHistoryDiff(base, target, el) {
      document.querySelectorAll('.commit-item').forEach(x => x.classList.remove('active'));
      if (el) el.classList.add('active');
      loadDiff(base, target);
    }

    function updateSelectionUI() {
      const total = selectedComps.size + selectedNets.size;
      document.getElementById('sel-count').textContent = '已勾选 ' + total + ' 项';
      document.getElementById('btn-rb-sel').disabled = total === 0 || currentTarget !== 'WORKTREE';
    }

    function toggleCompSel(des, checked) {
      if (checked) selectedComps.add(des); else selectedComps.delete(des);
      updateSelectionUI();
    }
    function toggleNetSel(net, checked) {
      if (checked) selectedNets.add(net); else selectedNets.delete(net);
      updateSelectionUI();
    }

    async function loadDiff(base, target, preserveView = false) {
      currentBase = base;
      currentTarget = target;
      selectedComps.clear();
      selectedNets.clear();
      updateSelectionUI();
      document.getElementById('compare-label').textContent = base + ' → ' + target;

      const mySeq = ++diffReqSeq;
      document.getElementById('changes-list').replaceChildren();
      let res;
      try {
        const boardQs = selectedBoard ? '&board=' + encodeURIComponent(selectedBoard) : '';
        res = await fetch(API_BASE + '/api/diff?base=' + encodeURIComponent(base) + '&target=' + encodeURIComponent(target) + boardQs + '&sheet=' + encodeURIComponent(selectedSheet));
      } catch {
        if (mySeq !== diffReqSeq) return;
        const targetUrl = API_BASE || 'http://127.0.0.1:19876';
        const gBar = document.getElementById('guard-bar');
        gBar.className = 'guard-bar blocked';
        gBar.innerHTML = '<div>⚠️ 未连接到本地 edagit 服务 (' + escapeHtmlClient(targetUrl) + ')，请先在终端运行 <code>edagit serve &lt;工程目录&gt;</code> 后点击右上角「↻ 刷新」</div>';
        const stage = document.getElementById('cad-stage');
        stage.innerHTML = '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:#8b949e;gap:10px;padding:20px;text-align:center;">' +
          '<div style="font-size:14px;color:#e6edf3;font-weight:600;">未检测到本地 edagit 服务</div>' +
          '<div style="font-family:ui-monospace,Consolas,monospace;background:#252526;border:1px solid #3c3c3c;padding:8px 14px;border-radius:3px;color:#60a5fa;">edagit serve &lt;你的 .eprj3 工程目录&gt;</div>' +
          '<div style="font-size:12px;">启动后点击右上角「↻ 刷新」即可加载真实 PCB Diff 视图</div></div>';
        return;
      }
      if (mySeq !== diffReqSeq) return;
      let data;
      try {
        data = await res.json();
      } catch {
        showToast('解析响应失败: HTTP ' + res.status);
        return;
      }
      if (mySeq !== diffReqSeq) return;
      if (!res.ok || data.ok === false) {
        const errMsg = data.error || ('HTTP ' + res.status);
        const gBar = document.getElementById('guard-bar');
        gBar.className = 'guard-bar blocked';
        gBar.innerHTML = '<div>❌ 加载对比失败: ' + escapeHtmlClient(errMsg) + '</div>';
        showToast('加载失败: ' + errMsg);
        return;
      }

      // Cache both PCB and Schematic views and render the active one
      cachedViews.pcb = { svg: data.svg, viewBox: data.viewBox };
      cachedViews.sch = data.schSvg ? { svg: data.schSvg, viewBox: data.schViewBox, sheetBox: data.sheetBox } : null;
      selectedSheet = data.selectedSheet || '';
      componentSheets = new Map(data.diff.components.map(c => [c.designator, (c.after || c.before).filePath]));
      netSheets = new Map(data.netSheets || []);
      const sheetSelect = document.getElementById('sheet-select');
      sheetSelect.replaceChildren(...(data.sheets || []).map(file => new Option(file, file, false, file === selectedSheet)));
      sheetSelect.onchange = () => {
        selectedSheet = sheetSelect.value;
        loadDiff(currentBase, currentTarget);
      };
      const chosen = activeCadView === 'sch' && cachedViews.sch ? cachedViews.sch : cachedViews.pcb;
      const prevVB = preserveView ? { ...vb } : null;
      const stage = document.getElementById('cad-stage');
      stage.innerHTML = chosen.svg;
      initVB = chosen.viewBox;
      vb = prevVB || { ...initVB };
      if (preserveView) applyVB();

      // Render Guard Bar
      const gBar = document.getElementById('guard-bar');
      if (data.guard) {
        gBar.className = 'guard-bar ' + (data.guard.passed ? 'pass' : 'blocked');
        const vCount = data.guard.violations.length;
        const firstMsg = vCount > 0 ? ' · ' + data.guard.violations[0].message : ' · 离线策略检查通过，尚未执行客户端 DRC';
        gBar.innerHTML = '<div><strong>' + (data.guard.passed ? '✅ Guard PASS' : '❌ Guard BLOCKED') + '</strong> (' + vCount + ' 条提示)' + escapeHtmlClient(firstMsg) + '</div>' +
          '<div style="font-family:monospace;font-size:11px;color:var(--text-muted);">走线 +' + data.diff.summary.pcbRoutesAdded + '/-' + data.diff.summary.pcbRoutesRemoved + ' · 过孔 +' + data.diff.summary.pcbViasAdded + ' · 铺铜 ' + data.diff.summary.pcbPoursChanged + ' · 丝印 ' + data.diff.summary.pcbSilksChanged + '</div>';
      } else {
        gBar.className = 'guard-bar';
        gBar.innerHTML = '<div>ℹ️ 未检测到 eda-guard.yaml（可运行 edagit init 生成保护区策略）</div>';
      }

      // Render Left Changes List
      const d = data.diff;
      const totalChanges = d.components.length + d.nets.length + d.rules.length;
      if (target === 'WORKTREE') {
        document.getElementById('cnt-changes').textContent = String(totalChanges);
      }

      const isWorktree = target === 'WORKTREE';
      let html = '';

      html += '<div class="sec-hd"><span>器件变更 (Components)</span><span>' + d.components.length + '</span></div>';
      if (d.components.length === 0) {
        html += '<div style="padding:10px 12px;color:var(--text-muted);font-size:12px;">工作区无器件变更</div>';
      }
      for (const c of d.components) {
        const ent = c.after || c.before || {};
        html += '<div class="item-row" data-ref="' + escapeHtmlClient(c.designator) + '" onclick="focusComponent(this.dataset.ref, this)">' +
          '<div class="item-left">' +
          (isWorktree ? '<input type="checkbox" onclick="event.stopPropagation();toggleCompSel(this.closest(&quot;.item-row&quot;).dataset.ref, this.checked)" />' : '') +
          '<span class="badge b-' + c.kind + '">' + c.kind[0].toUpperCase() + '</span>' +
          '<div><div class="item-title">' + escapeHtmlClient(c.designator) + '</div><div class="item-sub">' + escapeHtmlClient((ent.value || '-') + ' · ' + (ent.footprint || '-')) + '</div></div>' +
          '</div>' +
          (isWorktree ? '<button class="btn btn-xs" onclick="event.stopPropagation();quickRollbackComp(this.parentElement.dataset.ref)">回滚</button>' : '') +
          '</div>';
      }

      html += '<div class="sec-hd"><span>网络拓扑变更 (Nets)</span><span>' + d.nets.length + '</span></div>';
      for (const n of d.nets) {
        const delta = (n.addedPins.length ? '+' + n.addedPins.join(',') : '') + ' ' + (n.removedPins.length ? '-' + n.removedPins.join(',') : '');
        html += '<div class="item-row" data-ref="' + escapeHtmlClient(n.name) + '" onclick="focusNet(this.dataset.ref, this)">' +
          '<div class="item-left">' +
          (isWorktree ? '<input type="checkbox" onclick="event.stopPropagation();toggleNetSel(this.closest(&quot;.item-row&quot;).dataset.ref, this.checked)" />' : '') +
          '<span class="badge b-' + n.kind + '">' + n.kind[0].toUpperCase() + '</span>' +
          '<div><div class="item-title">' + escapeHtmlClient(n.name) + '</div><div class="item-sub">' + escapeHtmlClient(delta.trim() || 'changed') + '</div></div>' +
          '</div>' +
          (isWorktree ? '<button class="btn btn-xs" onclick="event.stopPropagation();quickRollbackNet(this.parentElement.dataset.ref)">回滚</button>' : '') +
          '</div>';
      }

      html += '<div class="sec-hd"><span>PCB 物理几何汇总</span><span>' +
        (d.summary.pcbRoutesAdded + d.summary.pcbRoutesRemoved + d.summary.pcbPadsChanged + d.summary.pcbPoursChanged + d.summary.pcbKeepoutsChanged + d.summary.pcbCutoutsChanged + d.summary.pcbSilksChanged + (d.summary.pcbLayersChanged || 0) + (d.summary.pcbStackupChanged || 0) + (d.summary.panelChanged || 0)) +
        '</span></div>';
      html += '<div style="padding:8px 12px;font-size:11px;color:var(--text-muted);line-height:1.8;font-family:monospace;">' +
        '走线 Routes: +' + d.summary.pcbRoutesAdded + ' / -' + d.summary.pcbRoutesRemoved + ' (' + d.summary.pcbTracksAdded + ' seg)<br/>' +
        '过孔 Vias: +' + d.summary.pcbViasAdded + ' / -' + d.summary.pcbViasRemoved + ' · 焊盘/孔: ' + d.summary.pcbPadsChanged + '<br/>' +
        '铺铜: ' + d.summary.pcbPoursChanged + ' · 禁区: ' + d.summary.pcbKeepoutsChanged + ' · 挖槽: ' + d.summary.pcbCutoutsChanged + '<br/>' +
        '丝印: ' + d.summary.pcbSilksChanged + ' · 泪滴: ' + d.summary.pcbTeardropsChanged +
        ((d.summary.pcbLayersChanged || d.summary.pcbStackupChanged || d.summary.panelChanged)
          ? '<br/>叠层/图层: ' + (d.summary.pcbStackupChanged || 0) + '/' + (d.summary.pcbLayersChanged || 0) + ' · 拼板: ' + (d.summary.panelChanged || 0)
          : '') +
        '</div>';

      document.getElementById('changes-list').innerHTML = html;
    }

    async function quickRollbackComp(des) {
      const res = await fetch(API_BASE + '/api/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: currentBase, board: selectedBoard, components: [des] }),
      });
      const data = await res.json();
      if (data.ok) {
        showToast('已局部回滚 ' + des + '（嘉立创EDA将自动热刷新）');
        await refreshAll();
      } else {
        showToast('回滚失败: ' + data.error);
      }
    }

    async function quickRollbackNet(netName) {
      const res = await fetch(API_BASE + '/api/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: currentBase, board: selectedBoard, nets: [netName] }),
      });
      const data = await res.json();
      if (data.ok) {
        showToast('已按网络回滚 ' + netName + '（含 PCB 走线/过孔/铺铜/泪滴）');
        await refreshAll();
      } else {
        showToast('回滚失败: ' + data.error);
      }
    }

    function onBoardChange(val) {
      selectedBoard = val;
      selectedSheet = '';
      loadDiff(currentBase, currentTarget, false);
    }

    async function rollbackSelected() {
      const domainEl = document.getElementById('rb-domain');
      const domain = domainEl ? domainEl.value : 'all';
      const res = await fetch(API_BASE + '/api/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base: currentBase,
          board: selectedBoard,
          components: [...selectedComps],
          nets: [...selectedNets],
          domain,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        showToast('已局部回滚 ' + data.result.writtenRecords + ' 条记录，可用 Undo 撤销');
        await refreshAll();
      } else {
        showToast('回滚失败: ' + data.error);
      }
    }

    async function doUndo() {
      const res = await fetch(API_BASE + '/api/undo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json();
      if (data.ok) {
        showToast('已撤销上次局部回滚 (' + data.result.undoId + ')');
        await refreshAll();
      } else {
        showToast('撤销失败: ' + data.error);
      }
    }

    async function doCheckpoint() {
      const name = prompt('输入快照名称（留空自动按时间命名）:', '');
      if (name === null) return;
      const res = await fetch(API_BASE + '/api/checkpoint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() || undefined }),
      });
      const data = await res.json();
      if (data.ok) {
        showToast('已创建快照 checkpoint:' + data.checkpoint.name);
        await loadStatus();
      } else {
        showToast('创建快照失败: ' + data.error);
      }
    }

    async function doCommit() {
      const input = document.getElementById('commit-msg');
      const message = input.value.trim();
      if (!message) { showToast('请先填写 Commit 说明'); return; }
      const res = await fetch(API_BASE + '/api/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      const data = await res.json();
      if (data.ok) {
        input.value = '';
        showToast('已提交 ' + data.commitHash + ': ' + data.message);
        await refreshAll();
      } else {
        showToast('提交失败: ' + data.error);
      }
    }

    async function refreshAll() {
      await loadStatus();
      await loadDiff(currentBase, currentTarget);
    }

    // CAD Zoom / Pan / Layer / View Controls
    function applyVB() {
      const svg = stageEl.querySelector('svg');
      if (svg) svg.setAttribute('viewBox', vb.minX + ' ' + vb.minY + ' ' + vb.width + ' ' + vb.height);
    }
    function switchCadView(name) {
      const entry = cachedViews[name];
      if (!entry) return;
      activeCadView = name;
      document.body.classList.toggle('show-sch', name === 'sch');
      stageEl.classList.remove('has-highlight');
      document.getElementById('btn-view-pcb').classList.toggle('active', name === 'pcb');
      document.getElementById('btn-view-sch').classList.toggle('active', name === 'sch');
      stageEl.innerHTML = entry.svg;
      initVB = entry.viewBox;
      vb = { ...initVB };
      applyVB();
    }
    function resetView() { vb = { ...initVB }; applyVB(); }
    function zoomBy(factor, rx = 0.5, ry = 0.5) {
      const nw = vb.width * factor, nh = vb.height * factor;
      vb.minX += (vb.width - nw) * rx;
      vb.minY += (vb.height - nh) * ry;
      vb.width = nw; vb.height = nh;
      applyVB();
    }
    const stageEl = document.getElementById('cad-stage');
    stageEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = stageEl.getBoundingClientRect();
      zoomBy(e.deltaY > 0 ? 1.15 : 0.87, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    }, { passive: false });
    let dragging = false, moved = false, sx = 0, sy = 0, svb = null;
    stageEl.addEventListener('mousedown', (e) => { dragging = true; moved = false; sx = e.clientX; sy = e.clientY; svb = { ...vb }; });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > 4) moved = true;
      const r = stageEl.getBoundingClientRect();
      vb.minX = svb.minX - (e.clientX - sx) * (svb.width / r.width);
      vb.minY = svb.minY - (e.clientY - sy) * (svb.height / r.height);
      applyVB();
    });
    window.addEventListener('mouseup', () => {
      if (dragging && !moved) clearHighlight();
      dragging = false;
    });

    function togglePcbTheme() {
      const dark = stageEl.classList.toggle('dark-pcb');
      document.getElementById('btn-theme').textContent = dark ? '切换浅色图纸' : '切换深色铜层';
    }
    function toggleLayer(cls, hidden) { stageEl.classList.toggle(cls, hidden); }
    function clearHighlight() {
      stageEl.classList.remove('has-highlight');
      document.querySelectorAll('.focused').forEach(el => el.classList.remove('focused'));
      document.querySelectorAll('.item-row.selected').forEach(el => el.classList.remove('selected'));
    }
    function frameElements(els) {
      if (!els.length) return;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const el of els) {
        try {
          const b = el.getBBox();
          if (b.width === 0 && b.height === 0) continue;
          minX = Math.min(minX, b.x);
          minY = Math.min(minY, b.y);
          maxX = Math.max(maxX, b.x + b.width);
          maxY = Math.max(maxY, b.y + b.height);
        } catch {}
      }
      if (!Number.isFinite(minX)) return;
      const sch = document.body.classList.contains('show-sch');
      const bw = Math.max(maxX - minX, sch ? 78 : 200);
      const bh = Math.max(maxY - minY, sch ? 48 : 140);
      const pad = Math.max(bw, bh) * (sch ? 0.18 : 0.45);
      vb.width = bw + pad * 2;
      vb.height = bh + pad * 1.4;
      vb.minX = (minX + maxX - vb.width) / 2;
      vb.minY = (minY + maxY - vb.height) / 2;
      applyVB();
    }
    async function locateSheet(file, focus) {
      if (activeCadView !== 'sch' || !file || file === selectedSheet || !file.endsWith('.esch2')) return;
      selectedSheet = file;
      const seq = diffReqSeq + 1;
      await loadDiff(currentBase, currentTarget);
      if (seq === diffReqSeq && selectedSheet === file && activeCadView === 'sch') focus();
    }
    function focusComponent(id, rowEl) {
      clearHighlight();
      if (rowEl) rowEl.classList.add('selected');
      const matches = [...stageEl.querySelectorAll('.pcb-comp[data-id="' + CSS.escape(id) + '"], .sch-comp[data-id="' + CSS.escape(id) + '"]')];
      if (!matches.length) return locateSheet(componentSheets.get(id), () => focusComponent(id));
      stageEl.classList.add('has-highlight');
      matches.forEach(el => el.classList.add('focused'));
      frameElements(matches);
    }
    function focusNet(netName, rowEl) {
      clearHighlight();
      if (rowEl) rowEl.classList.add('selected');
      const matched = [];
      stageEl.querySelectorAll('[data-net]').forEach(el => {
        if (el.getAttribute('data-net') === netName) {
          el.classList.add('focused');
          matched.push(el);
        }
      });
      if (matched.length > 0) {
        stageEl.classList.add('has-highlight');
        if (activeCadView === 'sch') frameElements(matched);
      } else {
        locateSheet(netSheets.get(netName), () => focusNet(netName));
      }
    }

    let liveEventSource = null;
    function connectLiveEvents() {
      if (typeof EventSource === 'undefined') return;
      if (liveEventSource) {
        try { liveEventSource.close(); } catch {}
        liveEventSource = null;
      }
      try {
        const es = new EventSource(API_BASE + '/api/events');
        liveEventSource = es;
        es.onmessage = async (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg && msg.type === 'changed') {
              await loadStatus();
              if (currentTarget === 'WORKTREE') {
                await loadDiff(currentBase, currentTarget, true);
                showToast('检测到工程已保存，已自动刷新');
              }
            }
          } catch {}
        };
        es.onerror = () => {
          try { es.close(); } catch {}
          if (liveEventSource === es) liveEventSource = null;
          setTimeout(connectLiveEvents, 3000);
        };
      } catch {}
    }

    refreshAll();
    connectLiveEvents();
  </script>
</body>
</html>`;
}
