/* =============================================================================
 * YSM Lite —— 界面栈（照官方 YesSteveModel 的 GUI 源码复刻）
 *
 * 出处：src/main/java/com/elfmcys/ysm/client/gui/{PlayerModelScreen,ConfigScreen,
 *       DisclaimerScreen,ExtraPlayerConfigScreen}.java 与 AndroidCompat.addYsmSkinButton
 *
 * 官方坐标是「GUI 像素」硬编码的固定窗口：
 *   PlayerModelScreen   420 x 235，x=(width-420)/2, y=(height-235)/2
 *   ConfigScreen        420 x 265
 *   DisclaimerScreen    正文宽 400，整体按文字高度居中
 *   ExtraPlayerConfig   全屏（红框 + 绿/蓝方块）
 * 引擎的 GUI 空间（ui.w x ui.h）在手机上往往比 420 窄，所以这里统一算一个
 * 缩放系数 k，把官方坐标整块缩放居中 —— 布局数值本身完全照抄官方。
 * ========================================================================== */
'use strict';
(function () {
  const root = typeof window !== 'undefined' ? window : globalThis;

  /* ---- 官方配色（取自源码里的 0xAARRGGBB 常量） ---- */
  const PANEL = '#222222';        // fillGradient(x, y, ..., 0xFF222222)
  const TEXT = '#F3EFE0';         // 0xFFF3EFE0
  const CARD = '#434242';         // CatalogModelButton 默认底色 0xFF434242
  const CARD_LOCKED = '#000000';  // 需授权时 0x7F000000
  const SELECT = '#1E90FF';       // FlatColorButton.isSelect
  const BTN = '#3A3A3A';
  const BTN_HL = '#575757';
  const BTN_DIS = '#2A2A2A';
  const RED = '#FF0000';
  const GREEN = '#00FF9F';
  const BLUE = '#00009F';
  const DIM = '#AAAAAA';

  let ctxRef = null;   // bind() 传进来的模组上下文
  let built = null;    // 首次 create() 时构建的类集合

  /* ------------------------------ 坐标变换 ------------------------------ */
  // 官方固定窗口 (W x H) → 屏幕矩形；k 允许放大到 2 倍（平板），不低于 0.4
  function fit(ui, W, H, pad) {
    const p = pad === undefined ? 6 : pad;
    let k = Math.min((ui.w - p * 2) / W, (ui.h - p * 2) / H);
    k = Math.max(0.4, Math.min(k, 2));
    return { k, ox: Math.round((ui.w - W * k) / 2), oy: Math.round((ui.h - H * k) / 2), W, H };
  }
  const sx = (R, x) => R.ox + x * R.k;
  const sy = (R, y) => R.oy + y * R.k;
  const toLocal = (R, mx, my) => [(mx - R.ox) / R.k, (my - R.oy) / R.k];
  const inner = (R, mx, my) => {
    const [lx, ly] = toLocal(R, mx, my);
    return [lx, ly, lx >= 0 && ly >= 0 && lx < R.W && ly < R.H];
  };

  // 在官方坐标空间里画：c 已 translate+scale。
  // 注意：文字不能跟着浮点缩放走 —— 引擎的 Font 把 8px 位图直接 blit 到 ctx，
  // 一旦 ctx 带 0.74 这种非整数缩放，字就糊成一团。所以这里把缩放信息挂到 ui 上，
  // 文字走 FT（见下）按整数倍屏幕坐标单独画。
  let CUR = null;   // { ui, R }
  function layer(ui, R, fn) {
    const c = ui.ctx;
    c.save();
    c.translate(R.ox, R.oy);
    c.scale(R.k, R.k);
    CUR = { ui, R };
    try { fn(c); } finally { CUR = null; c.restore(); }
  }

  // 文字专用：入参是官方坐标。引擎的 Font 是 8px 位图，直接受 ctx 缩放影响，
  // 所以这里先让 Font 渲染成一张位图，再按当前 k 画进 layer —— 布局与图形一致，
  // 又不会因为 ctx.scale(0.74) 把字糊掉（放大缩小时才开平滑）。
  const FT = {
    draw(c, text, x, y, color, shadow) {
      if (!CUR) return Font.draw(c, text, x, y, color, shadow);
      const { ui, R } = CUR;
      const st = String(text == null ? '' : text);
      if (!st) return;
      // Font.render 返回的是 2 倍 GUI 分辨率的位图，要按一半尺寸画回 GUI 空间
      const cv = Font.render ? Font.render(st, color, shadow) : null;
      if (!cv) { Font.draw(c, st, x, y, color, shadow); return; }
      const prev = c.imageSmoothingEnabled;
      c.imageSmoothingEnabled = R.k > 1.05;
      c.drawImage(cv, Math.round(x), Math.round(y), cv.width / 2, cv.height / 2);
      c.imageSmoothingEnabled = prev;
    },
    // 官方坐标下的文字宽度（布局用）
    width(text) {
      return Font.width(text);
    },
    center(c, text, cx, y, color, shadow) {
      if (!CUR) return Font.center(c, text, cx, y, color, shadow);
      return FT.draw(c, text, cx - Font.width(text) / 2, y, color, shadow);
    },
  };

  /** 在 layer 坐标里画一张图片。图源为空/还没 onload 时返回 false，调用方回退到文字。 */
  function blit(c, img, x, y, w, h, pad) {
    if (!img || !img.complete || !img.naturalWidth) return false;
    const p = pad === undefined ? 0 : pad;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const iw2 = w - p * 2, ih2 = h - p * 2;
    if (iw2 <= 0 || ih2 <= 0) return false;
    // object-fit: contain，避免贴图（多半是正方形）被拉变形
    const k = Math.min(iw2 / iw, ih2 / ih);
    const dw = iw * k, dh = ih * k;
    const dx = x + p + (iw2 - dw) / 2, dy = y + p + (ih2 - dh) / 2;
    const prev = c.imageSmoothingEnabled;
    c.imageSmoothingEnabled = k < 1;
    c.drawImage(img, dx, dy, dw, dh);
    c.imageSmoothingEnabled = prev;
    return true;
  }

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function fill(c, x, y, w, h, col) {
    c.fillStyle = col;
    c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }
  function stroke(c, x, y, w, h, col) {
    c.strokeStyle = col; c.lineWidth = 1;
    c.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w) - 1, Math.round(h) - 1);
  }
  // 官方 FlatColorButton：纯色底 + 1px 亮边 + 居中文字
  function flatButton(c, x, y, w, h, label, opts) {
    const o = opts || {};
    const hov = o.hover, sel = o.select, dis = o.disabled;
    fill(c, x, y, w, h, sel ? SELECT : dis ? BTN_DIS : hov ? BTN_HL : BTN);
    stroke(c, x, y, w, h, sel ? '#9BD0FF' : 'rgba(255,255,255,0.18)');
    if (label) {
      const col = dis ? '#6E6E6E' : TEXT;
      const tw = Font.width(label);
      FT.draw(c, label, x + (w - tw) / 2, y + (h - 8) / 2, col);
    }
  }
  // 官方 Checkbox：左边 20x20 方框（对勾），右边文字；整体宽度由调用方给
  function checkbox(c, x, y, w, h, label, on) {
    fill(c, x, y, 20, 20, on ? '#2E7D32' : BTN);
    stroke(c, x, y, 20, 20, 'rgba(255,255,255,0.28)');
    if (on) {
      c.strokeStyle = '#B9F6CA'; c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x + 5, y + 10); c.lineTo(x + 9, y + 14); c.lineTo(x + 16, y + 5);
      c.stroke();
    }
    FT.draw(c, label, x + 26, y + (h - 8) / 2 + 1, TEXT);
  }

  function build(MenuScreen) {
  /* ---- 给 MenuScreen 补一个通用的 back() ---------------------------------
   * 多个界面（轮盘 / 贴图页 / 配置 / 按键 / 额外渲染）都写了 this.back() 或
   * onEsc() { this.back(); }，但 back 只在 ModelScreen 里定义过 —— 这些类
   * 直接 extends MenuScreen，点了就 "this.back is not a function"。
   * 统一在基类上补一个：有 parent 就回上一页，没有就 ui.close()。
   *
   * 为什么必须 ui.close() 而不是 ui.open(null)：
   *   ui.open(null) 只把 screen 置空，不调 game.capturePointer()，
   *   指针没被重新捕获，之后的触摸全被"菜单分支"吃掉 —— 界面没了但人动不了、
   *   也再打不开任何界面（用户实测卡死，截图里世界正常渲染但没有 HUD）。
   *   ui.close() 会 releasePointer/收光标/hideInput，是干净的退出路径。
   */
  if (!MenuScreen.prototype.back) {
    MenuScreen.prototype.back = function () {
      const ui = this.game && this.game.ui;
      if (!ui) return;
      const parent = this.parent || null;
      if (parent) ui.open(parent);
      else ui.close();
    };
  }

  /* ============================== 协议页 ============================== */
  // 官方 DisclaimerScreen：正文宽 400、居中，底部 y+totalHeight-50 勾选框（20 高），
  // y+totalHeight-20 处 300x20 的关闭按钮。
  const DISCLAIMER = [
    '该模组允许替换默认的玩家模型，可以自由修改外观与动画。',
    '模型、贴图与动画文件均来自基岩版格式（Bedrock），版权归原作者所有。',
    '请勿将本模组用于任何商业用途，也不要二次倒卖别人分享的模型。',
    '继续使用即表示你已阅读并同意以上条款。',
  ];
  // 落款：官方 dev/1.20 的协议页没有这行，这里补上，方便用户确认装的版本
  const CREDIT = 'YSM Lite v0.0.2 · 作者 LingYin';
  const DISCLAIMER_LINE = 10;      // 官方 font.lineHeight

  class DisclaimerScreen extends MenuScreen {
    constructor(g, next) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.next = next || null;
      this.read = !!ctxRef.cfg().disclaimerRead;
      this.R = null;
    }
    layout() {
      const u = this.game.ui;
      const textH = DISCLAIMER.length * DISCLAIMER_LINE + 6;
      const total = textH + 20 + 20 + 10 + 20;   // 官方 totalHeight 结构
      this.R = fit(u, 400, total, 10);
      this.total = total;
    }
    draw(ui) {
      ui.menuBackground();
      ui.dim(0.35);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      layer(ui, R, (c) => {
        fill(c, 0, 0, 400, this.total, 'rgba(34,34,34,0.94)');
        stroke(c, 0, 0, 400, this.total, 'rgba(255,255,255,0.12)');
        let ty = 8;
        for (const line of DISCLAIMER) {
          FT.draw(c, line, 12, ty, TEXT);
          ty += DISCLAIMER_LINE;
        }
        FT.draw(c, CREDIT, 12, this.total - 62, 'rgba(190,190,190,0.9)');
        const cbY = this.total - 50;
        checkbox(c, 200 - 92, cbY, 184, 20, '我已经阅读并同意本使用条款', this.read);
        flatButton(c, (400 - 300) / 2, this.total - 20, 300, 20, '关闭', { hover: hov(50, this.total - 20, 300, 20) });
      });
    }
    mouseDown(ui, mx, my, button) {
      if (button !== 0) return;
      const R = this.R; if (!R) return;
      const [lx, ly, ok] = inner(R, mx, my); if (!ok) return;
      if (ly >= this.total - 50 && ly < this.total - 30 && lx > 20 && lx < 380) {
        this.read = !this.read;
        Sound.init(); Sound.click();
        return;
      }
      if (ly >= this.total - 20 && ly < this.total && lx >= 50 && lx <= 350) {
        Sound.init(); Sound.click();
        if (this.read) {
          ctxRef.cfg().disclaimerRead = true;
          ctxRef.saveCfg();
          this.game.ui.open(this.next ? this.next() : new ModelScreen(this.game, null));
        } else {
          this.game.ui.close();
        }
      }
    }
    key(ui, ev) { if (ev.key === 'Escape') { this.game.ui.close(); return true; } return false; }
    onEsc() { this.game.ui.close(); }
  }

  /* ========================= 模型信息页 ========================= */
  // 官方 ModelInfoScreen：窗口 420x235，作者头像一页 5 个。单机版没有头像资源，
  // 改为按 CatalogModelTooltipFormatter 的顺序用文字列出 name/tips/authors/license/统计，
  // 再加最多 2 条 link。入口是选择器左栏的「ⓘ」按钮（官方 x+5,y+5 的 model.info 按钮）。
  class ModelInfoScreen extends MenuScreen {
    constructor(g, parent, meta, id) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.parent = parent || null;
      this.meta = meta || {};
      this.id = id || '';
      this.R = null;
    }
    layout() { this.R = fit(this.game.ui, 400, 235, 6); }
    draw(ui) {
      this._ui = ui || this.game.ui;
      ui.menuBackground(); ui.dim(0.35);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      const lines = modelInfoLines(this.meta, this.id, 370);
      layer(ui, R, (c) => {
        fill(c, 0, 0, 400, 235, 'rgba(34,34,34,0.96)');
        stroke(c, 0, 0, 400, 235, 'rgba(255,255,255,0.12)');
        let y = 10;
        for (const l of lines) {
          if (y > 202) break;
          FT.draw(c, l.text, 10, y, l.color);
          y += 11;
        }
        // 链接（官方最多 2 个；单机版只列文字，不打开浏览器）
        const links = this.meta.link;
        if (links && y <= 202) {
          const arr = Array.isArray(links) ? links
            : (typeof links === 'object'
              ? Object.keys(links).slice(0, 2).map((k) => k + ': ' + links[k])
              : [String(links)]);
          for (const s of arr.slice(0, 2)) {
            for (const ln of wrapCJK(String(s), 370, 1)) {
              if (y > 202) break;
              FT.draw(c, ln, 10, y, '#7FBFFF'); y += 11;
            }
          }
        }
        flatButton(c, 160, 214, 80, 18, '返回', { hover: hov(160, 214, 80, 18) });
      });
    }
    mouseDown(ui, mx, my, button) {
      if (button !== 0) return;
      const R = this.R; if (!R) return;
      const [lx, ly, ok] = inner(R, mx, my); if (!ok) return;
      if (ly >= 214 && ly < 232 && lx >= 160 && lx < 240) {
        Sound.init(); Sound.click(); this.back();
      }
    }
    key(ui, ev) { if (ev.key === 'Escape') { this.back(); return true; } return false; }
    back() {
      const ui = this._ui || (this.game && this.game.ui);
      if (!ui) return;
      if (this.parent) ui.open(this.parent);
      else ui.close();
    }
    onEsc() { this.back(); }
  }

  /* =========================== 模型选择器 =========================== */
  // 官方 PlayerModelScreen：窗口 420x235。
  //   左栏 0..135（预览），右栏 138..420（列表）
  //   搜索框 (144, 6, 140, 16)；卡片 5 列 x 2 行，52x90，起点 (143,28)，步进 (55,93)
  //   分页按钮 (198, 215, 52, 14) / (308, 215, 52, 14)，页码居中在 252..308
  //   右上工具条 (397/377/357, 5, 18x18)；分类按钮 (328/308/288, 5, 18x18)
  //   左栏底部显示当前模型名（y+205 起，宽 125 居中，每行 10）
  class ModelScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.parent = parent || null;
      this.page = 0;
      this.search = '';
      this.cat = 'all';          // all | auth | star
      this.yaw = 0.6;
      this.R = null;
      this.focusSearch = false;
      this._drag = null;
      this._hintT = 0;
      this._hoverMeta = null;   // 当前悬停卡片的 {meta,id}，draw 末尾用来出 tooltip
    }
    get items() {
      const cat = ctxRef.catalog() || {};
      const order = ctxRef.list() || [];
      const stars = (ctxRef.stars && ctxRef.stars()) || {};
      const q = this.search.trim().toLowerCase();
      const out = [];
      for (const n of order) {
        const meta = cat[n] || {};
        const label = meta.label || n;
        // 官方搜索语法：@作者、#文件夹（各自只在该字段里找）
        if (q) {
          let hay;
          if (q[0] === '@') {
            const a = (meta.authors || []).map((x) => (typeof x === 'string' ? x : (x && x.name) || '')).join(' ');
            hay = a.toLowerCase();
          } else if (q[0] === '#') {
            hay = n.toLowerCase();
          } else {
            const a = (meta.authors || []).map((x) => (typeof x === 'string' ? x : (x && x.name) || '')).join(' ');
            hay = (label + ' ' + n + ' ' + a + ' ' + (meta.tips || '')).toLowerCase();
          }
          const needle = (q[0] === '@' || q[0] === '#') ? q.slice(1) : q;
          if (needle && !hay.includes(needle)) continue;
        }
        // 收藏页只显示星标
        if (this.cat === 'star' && !stars[n]) continue;
        // 授权页：单机版没有授权系统，保持空
        if (this.cat === 'auth') continue;
        out.push({ id: n, label, meta, star: !!stars[n] });
      }
      return out;
    }
    get maxPage() { return Math.max(0, Math.ceil(this.items.length / 10) - 1); }

    layout() {
      const u = this.game.ui;
      this.R = fit(u, 420, 235, 4);
      if (this.page > this.maxPage) this.page = this.maxPage;
    }
    draw(ui) {
      ui.menuBackground();
      ui.dim(0.3);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      const items = this.items;
      const start = this.page * 10;
      const cur = ctxRef.cfg().model;

      // 左栏 3D 预览（复用引擎 playerPreview：它按 Skins.modelOf/texOf 出图）
      this._preview(ui, R);

      // 自动缓慢旋转
      if (!this._drag) this.yaw += 0.006;

      layer(ui, R, (c) => {
        // 右栏底板
        fill(c, 138, 0, 282, 235, 'rgba(34,34,34,0.94)');
        // 搜索框（官方 EditBox x+144,y+6,140x16）
        fill(c, 144, 6, 140, 16, this.focusSearch ? '#3C3C3C' : '#2C2C2C');
        stroke(c, 144, 6, 140, 16, this.focusSearch ? '#9BD0FF' : 'rgba(255,255,255,0.16)');
        const shown = this.search || (this.focusSearch ? '' : '搜索模型……');
        FT.draw(c, shown, 148, 10, this.search || this.focusSearch ? TEXT : '#777777');

        // 官方 PlayerModelScreen.addHeaderButtons 的第一个按钮：x+5,y+5,20x20
        // 的 model.info —— 打开当前模型的 ModelInfoScreen（作者/许可/tips）。
        fill(c, 5, 5, 20, 20, hov(5, 5, 20, 20) ? BTN_HL : BTN);
        stroke(c, 5, 5, 20, 20, 'rgba(255,255,255,0.18)');
        FT.draw(c, 'ⓘ', 5 + (20 - Font.width('ⓘ')) / 2, 11, TEXT);
        // 官方 FlatIconButton(x+28, y+5, 79, 20)：打开贴图/动画预览页
        fill(c, 28, 5, 79, 20, hov(28, 5, 79, 20) ? BTN_HL : BTN);
        stroke(c, 28, 5, 79, 20, 'rgba(255,255,255,0.18)');
        FT.draw(c, '贴图 / 动画', 28 + (79 - Font.width('贴图 / 动画')) / 2, 11, TEXT);

        // 工具条右侧（配置 / 下载 / 文件夹），官方 18x18 @ y=5
        const tools = [
          { x: 397, t: '⚙', tip: '配置', on: () => this.game.ui.open(new ConfigScreen(this.game, this)) },
          { x: 377, t: '⬇', tip: '下载', on: () => this.game.ui.open(new DownloadScreen(this.game, this)) },
          { x: 357, t: '📁', tip: '打开模型文件夹', on: () => this.game.ui.open(new OpenModelFolderScreen(this.game, this)) },
        ];
        for (const t of tools) {
          fill(c, t.x, 5, 18, 18, hov(t.x, 5, 18, 18) ? BTN_HL : BTN);
          stroke(c, t.x, 5, 18, 18, 'rgba(255,255,255,0.18)');
          const tw = Font.width(t.t);
          FT.draw(c, t.t, t.x + (18 - tw) / 2, 10, TEXT);
        }
        // 分类按钮（全部 / 授权 / 收藏）—— 单机版只有「全部」有效
        const cats = [
          { x: 328, k: 'all', t: '全' },
          { x: 308, k: 'auth', t: '授' },
          { x: 288, k: 'star', t: '藏' },
        ];
        for (const ct of cats) {
          const on = this.cat === ct.k;
          fill(c, ct.x, 5, 18, 18, on ? SELECT : hov(ct.x, 5, 18, 18) ? BTN_HL : BTN);
          stroke(c, ct.x, 5, 18, 18, 'rgba(255,255,255,0.18)');
          FT.draw(c, ct.t, ct.x + (18 - Font.width(ct.t)) / 2, 10, on ? '#FFFFFF' : TEXT);
        }
        // 卡片网格
        this._hoverMeta = null;
        for (let slot = 0; slot < 10; slot++) {
          const it = items[start + slot];
          const cx = 143 + 55 * (slot % 5);
          const cy = 28 + 93 * (slot / 5 | 0);
          if (!it) { fill(c, cx, cy, 52, 90, 'rgba(52,52,52,0.45)'); stroke(c, cx, cy, 52, 90, 'rgba(255,255,255,0.06)'); continue; }
          const sel = it.id === cur;
          const hovCard = hov(cx, cy, 52, 90);
          if (hovCard) this._hoverMeta = { meta: it.meta, id: it.id, x: cx, y: cy };
          fill(c, cx, cy, 52, 90, ctxRef.isLoading(it.id) ? '#2A2A2A' : CARD);
          if (hovCard) fill(c, cx, cy, 52, 90, 'rgba(255,255,255,0.07)');
          // 名称（官方在 height-19 / height-10 两行居中）
          const nameLines = wrapCJK(it.label, 50, 2);
          for (let i = 0; i < nameLines.length; i++) {
            const w2 = Font.width(nameLines[i]);
            FT.draw(c, nameLines[i], cx + (52 - w2) / 2, cy + 90 - 19 + i * 9, TEXT);
          }
          // 卡片缩略图（官方 CatalogModelButton 的 renderButton 会画一层模型预览图）
          // 原实现只画了名字，卡片区一片空 —— 用户反馈「只显示名称」。
          // 走 ctxRef.thumb(id)（models/_thumbs/<id>.png，离线软渲染好的 128x128），
          // 走不到就退回「用名字首字画一个大字块的占位」。
          {
            const th = ctxRef.thumb ? ctxRef.thumb(it.id) : null;
            const tx = cx + 3, ty = cy + 3, tw2 = 46, th2 = 62;
            if (!blit(c, th, tx, ty, tw2, th2)) {
              // 占位：深色底 + 首字，至少能看出这是张卡
              fill(c, tx, ty, tw2, th2, 'rgba(0,0,0,0.28)');
              const ch0 = String(it.label || it.id || '?').replace(/[（(].*$/, '').charAt(0) || '?';
              const cw = Font.width(ch0);
              FT.draw(c, ch0, cx + Math.round((52 - cw) / 2), cy + 26, 'rgba(243,239,224,0.35)');
            }
          }
          if (ctxRef.isLoading(it.id)) {
            const dots = '.'.repeat(1 + ((performance.now() / 300 | 0) % 3));
            FT.draw(c, dots, cx + 24, cy + 40, TEXT);
          }
          // 收藏星标（官方 star：点一下切换，收藏页只显示星标项）
          {
            const sy0 = cy + 3;
            fill(c, cx + 34, sy0, 14, 14, it.star ? 'rgba(255,200,60,0.85)' : 'rgba(0,0,0,0.45)');
            FT.draw(c, it.star ? '★' : '☆', cx + 36, sy0 + 3, it.star ? '#3A2A08' : 'rgba(255,255,255,0.6)');
          }
          // 选中/悬停描边（官方 fillGradient 四边 0xFFF3EFE0）
          if (sel || hovCard) stroke(c, cx, cy, 52, 90, sel ? '#FFFFFF' : 'rgba(243,239,224,0.55)');
        }
        // 分页
        const hasPrev = this.page > 0, hasNext = this.page < this.maxPage;
        flatButton(c, 198, 215, 52, 14, '前一页', { hover: hov(198, 215, 52, 14), disabled: !hasPrev });
        flatButton(c, 308, 215, 52, 14, '后一页', { hover: hov(308, 215, 52, 14), disabled: !hasNext });
        // 手机上没有 ESC 键：必须有一个看得见的出口。
        // 引擎的 closeRect() 只给 ContainerScreen 画关闭按钮，普通菜单没有，
        // 所以这里自己画一个「关闭」放在分页右边。
        flatButton(c, 366, 215, 50, 14, '关闭', { hover: hov(366, 215, 50, 14) });
        const pg = (this.page + 1) + '/' + (this.maxPage + 1);
        const pgw = Font.width(pg);
        FT.draw(c, pg, 138 + (282 - pgw) / 2, 219, TEXT);
        // 左栏底部：当前模型名（官方 y+205，宽 125 居中，每行 10）
        const curMeta = (ctxRef.catalog() || {})[cur] || {};
        const nm = curMeta.label || cur || '（无模型）';
        const lines = wrapCJK(nm, 125, 3);
        for (let i = 0; i < lines.length; i++) {
          const w2 = Font.width(lines[i]);
          FT.draw(c, lines[i], (135 - w2) / 2, 202 + i * 10, TEXT);
        }
        FT.draw(c, '拖动可以转动', 2, 226, '#6A6A6A');
      });

      // 提示条
      if (this._hintT > performance.now()) {
        const msg = this._hintMsg || '';
        // 长消息（比如「这是 YSGP 加密包…」）单行放不下会被截断，
        // 而且 2.2 秒就消失，用户根本来不及看。这里：长消息自动折行、
        // 加高背景、延长到 6 秒，并且失败类消息用红色。
        const maxW = Math.min(ui.w - 24, 420);
        const lines = wrapCJK(msg, maxW - 12, 4);
        const lh = 10;
        const boxH = lines.length * lh + 10;
        const w2 = Math.min(maxW, Math.max.apply(null, lines.map((l) => Font.width(l))) + 12);
        const bx = (ui.w - w2) / 2, by = ui.h - boxH - 8;
        const bad = /失败|解不开|错误|不支持|加密/.test(msg);
        fill(ui.ctx, bx, by, w2, boxH, 'rgba(0,0,0,0.86)');
        stroke(ui.ctx, bx, by, w2, boxH, bad ? 'rgba(255,90,90,0.55)' : 'rgba(255,255,255,0.18)');
        for (let i = 0; i < lines.length; i++) {
          FT.draw(ui.ctx, lines[i], bx + 6, by + 5 + i * lh, bad ? '#FF8888' : '#FFD24A');
        }
      }
      // 卡片悬停提示：照官方 CatalogModelTooltipFormatter 输出 name/tips/
      // authors/license/统计。用引擎 ui.tooltip，坐标是屏幕 GUI 坐标。
      if (this._hoverMeta && ui.tooltip) {
        const hm = this._hoverMeta;
        const lines = modelInfoLines(hm.meta, hm.id, 180);
        ui.tooltip(lines, sx(this.R, hm.x + 26), sy(this.R, hm.y + 45));
      }
    }
    _say(msg) { this._hintMsg = msg; this._hintT = performance.now() + 2200; }
    _preview(ui, R) {
      const c = ui.ctx, g = this.game;
      // ⚠ 必须取整：引擎的 playerPreview 里 W = w * scale，然后
      //   new Uint8Array(W*H*4) 与 readPixels(0,0,W,H) 都要整数。
      // 传 135*k = 79.515 这种小数会让 Uint8Array 长度被截断，
      // 逐行 subarray 的终点算成 149869.87 → "Offset is out of bounds"，
      // 3D 预览永远画不出来（用户截图实测）。
      const px = sx(R, 0), py = sy(R, 0);
      const pw = Math.max(16, Math.round(135 * R.k)), ph = Math.max(16, Math.round(200 * R.k));
      fill(c, px, py, pw, ph, 'rgb(34,34,34)');
      // 引擎的 3D 预览（与 SkinsScreen 同一路）
      try {
        const cv = g.renderer && g.renderer.playerPreview
          ? g.renderer.playerPreview(g, ui, px, py, pw, ph, { yaw: this.yaw }) : null;
        if (cv) { c.imageSmoothingEnabled = false; c.drawImage(cv, px, py, pw, ph); }
        else {
          const thumb = ctxRef.thumb ? ctxRef.thumb(ctxRef.cfg().model) : null;
          if (!blit(c, thumb, px + 6, py + 30, pw - 12, ph - 60)) {
            FT.draw(c, '（预览不可用）', px + 8, py + ph / 2, DIM);
            FT.draw(c, '没有 playerPreview / 缩略图', px + 8, py + ph / 2 + 12, '#777777');
          } else FT.draw(c, '预览不可用，显示缩略图', px + 8, py + ph - 18, DIM);
        }
      } catch (e) {
        // 以前这里把异常整个吞掉，只显示「（预览出错）」，没法排查。
        // 现在：① 打日志（Alt+B 调试条也会带出最后一条）；② 屏幕上换成缩略图；
        // ③ 提示行给出简短原因。引擎 FBO 回读失败在部分设备上是环境问题，
        //    有缩略图兜底后界面依然可用。
        console.error('[ysm] 预览失败', e);
        this._previewErr = (e && e.message) || String(e);
        // 把原因画到界面上：以前只存不显示，用户只看到一块黑，没法判断是模型问题还是设备问题
        try {
          FT.draw(c, '预览失败：' + String(this._previewErr).slice(0, 40), px + 6, py + ph - 42, '#FF8888');
          // 引擎在 renderer._pvDiag 里留了完整的回读诊断，直接摊开
          const d = g.renderer && g.renderer._pvDiag;
          if (d) {
            const line = 'fb=' + d.fb + ' prog=' + d.prog + ' model=' + d.model +
              ' parts=' + d.parts + ' tex=' + d.tex + ' err=' + d.err;
            FT.draw(c, String(line).slice(0, 52), px + 6, py + ph - 30, '#FFAA55');
          }
        } catch (_) { }
        const thumb = ctxRef.thumb ? ctxRef.thumb(ctxRef.cfg().model) : null;
        if (!blit(c, thumb, px + 6, py + 30, pw - 12, ph - 60)) {
          FT.draw(c, '（预览出错）', px + 8, py + ph / 2, DIM);
        } else {
          FT.draw(c, '预览不可用，显示缩略图', px + 8, py + ph - 18, DIM);
        }
      }
    }

    // ---- 交互 ----
    _hit(R, mx, my, x, y, w, h) {
      const [lx, ly, ok] = inner(R, mx, my);
      return ok && lx >= x && ly >= y && lx < x + w && ly < y + h;
    }
    mouseDown(ui, mx, my, button) {
      const R = this.R; if (!R) return;
      const [lx, ly, ok] = inner(R, mx, my);
      if (button !== 0) return;
      Sound.init();
      // 左栏「ⓘ」模型信息（官方 x+5,y+5 的 model.info 按钮）—— 放在拖拽
      // 之前，否则整个左栏的拖动判定会先 return，按钮永远点不到。
      if (this._hit(R, mx, my, 5, 5, 20, 20)) {
        const cat = ctxRef.catalog() || {};
        const id = ctxRef.cfg().model;
        ui.open(new ModelInfoScreen(this.game, this, cat[id] || {}, id));
        return;
      }
      // 官方 x+28,y+5,79x20 的 model.texture 按钮 → 贴图/动画预览页
      if (this._hit(R, mx, my, 28, 5, 79, 20)) {
        Sound.click();
        ui.open(new PlayerTextureScreen(this.game, this));
        return;
      }
      // 左栏预览拖动旋转
      if (ok && lx < 135 && ly < 200) { this._drag = { x: mx, yaw: this.yaw }; return; }
      // 搜索框
      if (this._hit(R, mx, my, 144, 6, 140, 16)) {
        this.focusSearch = true;
        ui.showInput(sx(R, 148), sy(R, 8), 132 * R.k, 12 * R.k, this.search,
          () => { this.focusSearch = false; this.layout(); },
          { max: 24, onInput: (v) => { this.search = v; this.page = 0; }, onEsc: () => { this.focusSearch = false; ui.hideInput(); } });
        return;
      }
      this.focusSearch = false; ui.hideInput();
      // 工具条
      if (this._hit(R, mx, my, 397, 5, 18, 18)) { Sound.click(); ui.open(new ConfigScreen(this.game, this)); return; }
      if (this._hit(R, mx, my, 377, 5, 18, 18)) { Sound.click(); ui.open(new DownloadScreen(this.game, this)); return; }
      if (this._hit(R, mx, my, 357, 5, 18, 18)) { Sound.click(); ui.open(new OpenModelFolderScreen(this.game, this)); return; }
      // 分类
      for (const [ct, k] of [[328, 'all'], [308, 'auth'], [288, 'star']]) {
        if (this._hit(R, mx, my, ct, 5, 18, 18)) {
          Sound.click();
          // 收藏已经实现了，不能再弹「没有收藏系统」
          if (k === 'auth') { this._say('单机版没有服务端授权系统，模型直接放 models/ 即可'); return; }
          this.cat = k; this.page = 0; return;
        }
      }
      // 卡片
      const items = this.items, start = this.page * 10;
      for (let slot = 0; slot < 10; slot++) {
        const cx = 143 + 55 * (slot % 5), cy = 28 + 93 * (slot / 5 | 0);
        if (!this._hit(R, mx, my, cx, cy, 52, 90)) continue;
        const it = items[start + slot];
        if (!it) return;
        // 卡片右上角的星标区域：切换收藏，不切换模型
        if (this._hit(R, mx, my, cx + 34, cy + 3, 14, 14)) {
          Sound.click();
          if (ctxRef.toggleStar) ctxRef.toggleStar(it.id);
          this.layout();
          return;
        }
        Sound.click();
        ctxRef.selectModel(it.id).then(() => { if (ui.screen === this) this.layout(); })
          .catch((e) => {
            const m = (e && e.message) || String(e);
            this._say('加载失败：' + m);
            // 失败原因比较长，多给点时间看
            this._hintT = performance.now() + 6000;
          });
        return;
      }
      // 分页
      if (this._hit(R, mx, my, 198, 215, 52, 14) && this.page > 0) { Sound.click(); this.page--; return; }
      if (this._hit(R, mx, my, 308, 215, 52, 14) && this.page < this.maxPage) { Sound.click(); this.page++; return; }
      // 关闭（手机的唯一出口）
      if (this._hit(R, mx, my, 366, 215, 50, 14)) { Sound.click(); this.back(); return; }
    }
    mouseMove(ui, mx, my) {
      if (this._drag && ui.mouse.down) this.yaw = this._drag.yaw + (mx - this._drag.x) * 0.02;
      else if (!ui.mouse.down) this._drag = null;
    }
    mouseUp() { this._drag = null; }
    wheel(ui, dy) {
      if (dy > 0 && this.page > 0) { this.page--; }
      else if (dy < 0 && this.page < this.maxPage) { this.page++; }
    }
    key(ui, ev) {
      if (this.focusSearch && ev.key === 'Escape') { this.focusSearch = false; ui.hideInput(); return true; }
      if (ev.key === 'Escape') { this.back(); return true; }
      if (ev.key === 'ArrowLeft' && this.page > 0) { this.page--; return true; }
      if (ev.key === 'ArrowRight' && this.page < this.maxPage) { this.page++; return true; }
      return false;
    }
    // 没有父界面时必须走 ui.close() 而不是 ui.open(null)：
    //   ui.open(null) 只把 screen 置空，**不调 game.capturePointer()**，
    //   指针没被重新捕获，之后的触摸全被"菜单分支"吃掉 —— 表现就是
    //   点了关闭之后界面没了、但人也动不了、再也打不开任何界面（用户实测卡死）。
    //   ui.close() 会 releasePointer/收光标/hideInput，是干净的退出路径。
    back() {
      const ui = this.game && this.game.ui;
      if (!ui) return;
      if (this.parent) ui.open(this.parent);
      else ui.close();
    }
    onEsc() { this.back(); }
  }

  /* ========================== 动画轮盘 ========================== */
  // 官方 AnimationRouletteScreen（key Z）：8 项环形排列，半径 65，
  // 起始角 π/8，每项 +π/4；中心 (x=width/2-70, y=height/2-8)。
  // 控件：锁定 (x-20,y-10,40,20)、翻页 <  (x+125,y-102,30,30) / > (x+240,y-102,30,30)、
  //       返回 (x+125,y-70,145,22)、页码 (x+157,y-87,81,15)、滚动配置 ↑(x+242,y-46,28,60) ↓(x+242,y+50,28,60)
  const ROULETTE_COUNT = 8;
  const ROULETTE_RADIUS = 65;
  class AnimationRouletteScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.parent = parent || null;
      this.page = 0;
      this.selectId = -1;
      this.timer = 0;
      this.R = null;
    }
    get items() {
      // 官方取 properties.extra_animation.extra0..extra7；没有就用 clips 里的 extra*
      const m = curModel();
      const clips = (ctxRef.clips && ctxRef.clips()) || [];
      const out = [];
      for (let i = 0; i < 32; i++) {
        const n = 'extra' + i;
        if (clips.indexOf(n) >= 0) out.push({ id: n, label: '轮盘动画 ' + i, clip: n });
      }
      if (!out.length) {
        for (const n of clips) if (/^extra\d+$/.test(n)) out.push({ id: n, label: n, clip: n });
      }
      return out;
    }
    get maxPage() { return Math.max(0, Math.ceil(this.items.length / ROULETTE_COUNT) - 1); }
    layout() {
      const u = this.game.ui;
      // 官方是绝对坐标（不是固定窗口），这里按 420x235 的窗口换算，保证和其它页一致
      this.R = fit(u, 420, 235, 4);
      this.page = Math.min(this.page, this.maxPage);
    }
    // 官方 this.x = width/2-70, this.y = height/2-8（GUI 页内坐标）
    get cx() { return 210 - 70; }
    get cy() { return 117.5 - 8; }
    draw(ui) {
      ui.menuBackground(); ui.dim(0.35);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      const items = this.items;
      const cx = this.cx, cy = this.cy;
      layer(ui, R, (c) => {
        // 轮盘底：8 个扇形（官方 drawRouletteBg 用顶点色四边形近似，这里用半透明圆环 + 分隔线）
        const start = Math.PI / ROULETTE_COUNT;
        if (items.length) {
          for (let i = 0; i < Math.min(ROULETTE_COUNT, items.length - this.page * ROULETTE_COUNT); i++) {
            const a0 = start + i * 2 * Math.PI / ROULETTE_COUNT - Math.PI / ROULETTE_COUNT;
            const a1 = a0 + 2 * Math.PI / ROULETTE_COUNT;
            const sel = (this.page * ROULETTE_COUNT + i) === this.selectId;
            c.beginPath();
            c.moveTo(cx, cy);
            c.arc(cx, cy, ROULETTE_RADIUS + 18, a0, a1);
            c.closePath();
            c.fillStyle = sel ? 'rgba(30,144,255,0.55)' : 'rgba(67,66,66,0.55)';
            c.fill();
            c.strokeStyle = 'rgba(255,255,255,0.16)';
            c.lineWidth = 1;
            c.stroke();
          }
        }
        // 项目文字（半径 65）
        const startDeg = Math.PI / ROULETTE_COUNT;
        for (let i = 0; i < Math.min(ROULETTE_COUNT, items.length - this.page * ROULETTE_COUNT); i++) {
          const ang = startDeg + i * 2 * Math.PI / ROULETTE_COUNT;
          const tx = cx + ROULETTE_RADIUS * Math.cos(ang);
          const ty = cy + ROULETTE_RADIUS * Math.sin(ang) - 4;
          const it = items[this.page * ROULETTE_COUNT + i];
          const txt = it.label.length > 6 ? it.label.slice(0, 5) + '…' : it.label;
          FT.draw(c, txt, tx - Font.width(txt) / 2, ty, TEXT);
          // 第 0 页显示按键绑定（官方 drawKeyMappingName：未绑定显示「无」）
          if (this.page === 0) {
            const k = ctxRef.keys ? (ctxRef.keys()['extra' + i] || '') : '';
            const kn = '[' + (k ? keyName(k) : '无') + ']';
            FT.draw(c, kn, tx - Font.width(kn) / 2, ty + 11, '#FFEE88');
          }
        }
        // 顶部路径文字（官方 roulette.path = 路径：根目录%s）
        const pathTxt = '路径：根目录' + (ctxRef.modDir ? ctxRef.modDir() : '');
        FT.draw(c, pathTxt.length > 40 ? pathTxt.slice(0, 39) + '…' : pathTxt, cx + 20, cy - 100, '#FFFFFF');
        // 翻页
        flatButton(c, cx + 125, cy - 102, 30, 30, '<', { hover: hov(cx + 125, cy - 102, 30, 30), disabled: this.page <= 0 });
        flatButton(c, cx + 240, cy - 102, 30, 30, '>', { hover: hov(cx + 240, cy - 102, 30, 30), disabled: this.page >= this.maxPage });
        // 页码（官方 drawPageText：x+157..x+238，y-87..y-72）
        fill(c, cx + 157, cy - 87, 81, 15, 'rgba(0,0,0,0.81)');
        const pg = (this.page + 1) + '/' + (this.maxPage + 1);
        FT.draw(c, pg, cx + 197 - Font.width(pg) / 2, cy - 83, '#55FFFF');
        // 返回（官方 model.return）
        flatButton(c, cx + 125, cy - 70, 145, 22, '返回', { hover: hov(cx + 125, cy - 70, 145, 22) });
        // 锁定按钮（官方 x-20,y-10,40x20，文案 lock_on / lock_off）
        const locked = !!ctxRef.cfg().rouletteLock;
        flatButton(c, cx - 20, cy - 10, 40, 20, locked ? '锁定：开' : '锁定：关',
          { hover: hov(cx - 20, cy - 10, 40, 20), select: locked });
        // 提示
        if (!items.length) {
          FT.draw(c, '当前模型没有轮盘动画（extra0..7）', cx - 60, cy + 6, '#FFAA00');
        }
      });
    }
    mouseDown(ui, mx, my, button) {
      if (button !== 0) return;
      const R = this.R; if (!R) return;
      Sound.init();
      const cx = this.cx, cy = this.cy;
      const hit = (x, y, w, h) => mx >= sx(R, x) && mx < sx(R, x + w) && my >= sy(R, y) && my < sy(R, y + h);
      if (hit(cx - 20, cy - 10, 40, 20)) { Sound.click(); this.toggleLock(); return; }
      if (hit(cx + 125, cy - 102, 30, 30) && this.page > 0) { Sound.click(); this.pageUp(); return; }
      if (hit(cx + 240, cy - 102, 30, 30) && this.page < this.maxPage) { Sound.click(); this.pageDown(); return; }
      if (hit(cx + 125, cy - 70, 145, 22)) { Sound.click(); this.back(); return; }
      // 点扇形：夹角在 ±π/8 内
      const [lx, ly] = toLocal(R, mx, my);
      const dx = lx - cx, dy = ly - cy;
      const r = Math.hypot(dx, dy);
      if (r > 20 && r < ROULETTE_RADIUS + 20) {
        let ang = Math.atan2(dy, dx);
        // 归一到 [π/8 - π/8, ...)：扇区 i 的中心角 = π/8 + i*π/4
        const startDeg = Math.PI / ROULETTE_COUNT;
        let best = -1, bestD = 1e9;
        const n = Math.min(ROULETTE_COUNT, this.items.length - this.page * ROULETTE_COUNT);
        for (let i = 0; i < n; i++) {
          const ai = startDeg + i * 2 * Math.PI / ROULETTE_COUNT;
          let d = Math.abs(((ang - ai + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          if (d < bestD) { bestD = d; best = i; }
        }
        if (best >= 0 && bestD < Math.PI / ROULETTE_COUNT) {
          Sound.click();
          this.selectId = this.page * ROULETTE_COUNT + best;
          const it = this.items[this.selectId];
          if (it && ctxRef.playClip) ctxRef.playClip(it.clip);
          // ui.open(null) 不会重新捕获指针 → 触摸被"菜单分支"吃掉，人会动不了。
          // 关界面一律走 ui.close()。
          ui.close();
          return;
        }
      }
    }
    pageUp() { if (this.page > 0) this.page--; }
    pageDown() { if (this.page < this.maxPage) this.page++; }
    toggleLock() {
      const c = ctxRef.cfg();
      c.rouletteLock = !c.rouletteLock;
      ctxRef.saveCfg();
    }
    wheel(ui, dy) {
      if (dy > 0) this.pageUp(); else this.pageDown();
    }
    key(ui, ev) {
      if (ev.key === 'Escape') { this.back(); return true; }
      if (ev.key === 'ArrowLeft') { this.pageUp(); return true; }
      if (ev.key === 'ArrowRight') { this.pageDown(); return true; }
      return false;
    }
    onEsc() { this.back(); }
  }
  function curModel() { return ctxRef && ctxRef.model ? ctxRef.model() : null; }

  /* ====================== 打开模型文件夹（官方 OpenModelFolderScreen） ======================
     官方：310 宽的两个按钮并排（打开 150x20 / 返回 150x20），y = height/2 + 60，
     上方 (width-400)/2, height/2-80 起 400 宽自动换行画 tips 文字。 */
  class OpenModelFolderScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.parent = parent || null;
      this.pauses = !!(g && g.state === 'play');
      this.R = null;
      this._hintMsg = '';
      this._hintT = 0;
    }
    layout() { this.R = fit(this.game.ui, 420, 235, 4); }
    // _hit / _say 在 ModelScreen 里定义，但这两个类不是它的子类（都直接 extends MenuScreen），
    // 却照着 ModelScreen 的写法用了 this._hit(...)。缺了就是
    // "this._hit is not a function" —— 打开「下载」界面当场崩（crash-2026-11-28_11.00.33）。
    // 这里各补一份，和 ModelScreen 的实现完全一致。
    _hit(R, mx, my, x, y, w, h) {
      const [lx, ly, ok] = inner(R, mx, my);
      return ok && lx >= x && ly >= y && lx < x + w && ly < y + h;
    }
    _say(msg) { this._hintMsg = msg; this._hintT = performance.now() + 2200; }
    draw(ui) {
      ui.menuBackground(); ui.dim(0.3);
      const R = this.R || (this.layout(), this.R);
      // 和 DownloadScreen 同样的问题：flatButton 直接画在官方坐标上、没套 layer()，
      // 按钮就落在屏幕左上角（很小一块），而 _hit 判的是"窗口居中"后的区域 —— 点不中。
      // 统一放进 layer()，里面已 translate+scale，所有坐标都用官方值。
      layer(ui, R, (c) => {
        fill(c, 0, 0, 420, 235, 'rgba(34,34,34,0.94)');
        stroke(c, 0, 0, 420, 235, 'rgba(255,255,255,0.12)');
        const hov = (x, y, w, h) => this._hit(R, ui.mouse.x, ui.mouse.y, x, y, w, h);
        // tips 文字：官方 drawWordWrap(400 宽)，这里按 34 字换行
        const tips = '可在打开的目录，或者它的子目录下放置如下三种形式的模型文件：\n\n'
          + '文件夹：文件夹内部应含有基岩版模型文件和材质；\n\n'
          + 'zip/7z 压缩包：压缩包内应直接含有基岩版模型文件和材质；\n\n'
          + 'ysm 文件：该格式为加密文件，无法编辑修改。';
        let yy = 30;
        for (const line of tips.split('\n')) {
          if (!line) { yy += 8; continue; }
          for (let i = 0; i < line.length; i += 34) {
            FT.draw(c, line.slice(i, i + 34), 12, yy, TEXT);
            yy += 11;
          }
        }
        // 两个按钮：官方 y=205
        flatButton(c, 55, 205, 150, 20, '打开模型文件夹', { hover: hov(55, 205, 150, 20) });
        flatButton(c, 215, 205, 150, 20, '返回', { hover: hov(215, 205, 150, 20) });
        if (this._hintMsg && performance.now() < this._hintT) {
          FT.draw(c, this._hintMsg, 10, 190, '#9BD0FF');
        }
      });
    }
    // ⚠ 签名必须是 (ui, mx, my, button)：引擎调用的是
    //   screen.mouseDown(this, mouse.x, mouse.y, button, shift)   （js/ui/ui.js:977）
    // 原来写成 mouseDown(ev)，ev 实际拿到的是 **ui 对象**，ev.x/ev.y 全是 undefined，
    // 于是 _hit 永远 false —— 按钮看得见但点不动（用户反馈「这两个页面返回不了」）。
    mouseDown(ui, mx, my, button) {
      if (button !== undefined && button !== 0) return true;
      const R = this.R || (this.layout(), this.R);
      if (this._hit(R, mx, my, 55, 205, 150, 20)) { Sound.click(); this._say('模型目录：' + ctxRef.modDir() + '/models/'); return true; }
      if (this._hit(R, mx, my, 215, 205, 150, 20)) { Sound.click(); this.back(); return true; }
      return true;
    }
    back() {
      const ui = this.game && this.game.ui;
      if (!ui) return;
      if (this.parent) ui.open(this.parent); else ui.close();
    }
    onEsc() { this.back(); }
  }

  /* ====================== 下载界面（官方 DownloadScreen：Coming Soon） ====================== */
  /* ====================== 模型下载页 ======================
   * 数据源：GitHub 上的社区模型仓库（Elaina69/Yes-Steve-Model-Repo，按作品分类）
   *   - 列表：api.github.com/contents/<分类>  （有 CORS）
   *   - 下载：cdn.jsdelivr.net/gh/<repo>@main/<分类>/<文件>  （有 CORS，走 CDN）
   * 下载完直接写进 models/，然后调用已有的 .ysm 解密链自动转换。
   */
  const GH_REPO = 'Elaina69/Yes-Steve-Model-Repo';
  const GH_BRANCH = 'main';
  const GH_API = 'https://api.github.com/repos/' + GH_REPO + '/contents/';

  /* ── 额外数据源：YSM 模型资源站 ──────────────────────────────────
   * https://sdf123098.github.io/YSM-model-pay/
   *   - models_data.js 里是 window.MODELS_DATA = [{author, ysms:[{name,path,sizeMB,preview}]}]
   *   - 1346 个模型 / 39 位作者，按作者分类
   *   - 下载走 GitHub raw（该站的 raw 路由）
   * 和原 GitHub 仓库并列，用户可在界面上切换数据源。 */
  const PAY_RAW = 'https://github.com/sdf123098/YSM-model-pay/raw/refs/heads/main/';
  const PAY_DATA = 'https://sdf123098.github.io/YSM-model-pay/models_data.js';
  /* 下载加速：gh-proxy 反代 GitHub，国内直连通常比 raw 快很多。
   * 两个数据源都优先走代理，失败再退回直连。 */
  const GH_PROXY = 'https://gh-proxy.com/';
  const PAY_BASES = [
    GH_PROXY + PAY_RAW,
    PAY_RAW,
  ];
  /* GitHub 仓库下载源（按顺序尝试）
   * ⚠ jsDelivr 对本仓库不可用：它有「单仓库 50MB」上限，
   *   而这个仓库 796MB，稍大的文件直接 403。 */
  const GH_CDNS = [
    GH_PROXY + 'https://raw.githubusercontent.com/' + GH_REPO + '/' + GH_BRANCH + '/',
    'https://raw.githubusercontent.com/' + GH_REPO + '/' + GH_BRANCH + '/',
    'https://ghproxy.net/https://raw.githubusercontent.com/' + GH_REPO + '/' + GH_BRANCH + '/',
    'https://cdn.jsdelivr.net/gh/' + GH_REPO + '@' + GH_BRANCH + '/',
  ];

  class DownloadScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.parent = parent || null;
      this.pauses = !!(g && g.state === 'play');
      this.R = null;
      this.cats = null;        // 分类列表
      this.cat = '';           // 当前分类
      this.items = [];         // 当前分类下的文件
      this.page = 0;
      this.loading = false;
      this.msg = '';
      this.busy = null;        // { name, got, total }
      this.top = 0;
      this.source = 'pay';     // 'pay' = 模型资源站（默认，模型多） / 'github' = 原仓库
      this.payData = null;     // 缓存的作者列表
      // 打开就自动拉分类列表（异步，失败只显示提示，不阻塞界面）
      setTimeout(() => { this.loadCats().then(() => this.layout && this.layout()); }, 0);
    }
    layout() { this.R = fit(this.game.ui, 420, 235, 4); }
    _hit(R, mx, my, x, y, w, h) {
      const [lx, ly, ok] = inner(R, mx, my);
      return ok && lx >= x && ly >= y && lx < x + w && ly < y + h;
    }

    /* ── 网络 ── */
    async fetchJSON(url) {
      const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }
    /** 加载资源站的 models_data.js（eval 出 window.MODELS_DATA） */
    async loadPayData() {
      if (this.payData) return this.payData;
      this.msg = '读取模型资源站…';
      const r = await fetch(PAY_DATA);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const txt = await r.text();
      // 数据是 `window.MODELS_DATA = [...]`；用 Function 求值，不污染全局
      const fn = new Function('window', 'var MODELS_DATA = null;' +
        txt.replace(/window\.MODELS_DATA\s*=/, 'MODELS_DATA =') + '; return MODELS_DATA;');
      this.payData = fn({}) || [];
      return this.payData;
    }

    async loadCats() {
      if (this.cats) return;
      this.loading = true; this.msg = '读取分类…';
      try {
        if (this.source === 'pay') {
          const list = await this.loadPayData();
          this.cats = list.map((a) => a.author).filter(Boolean).sort((a, b) => a.localeCompare(b));
          this.msg = '资源站：' + this.cats.length + ' 位作者';
        } else {
          const list = await this.fetchJSON(GH_API);
          this.cats = list.filter((x) => x.type === 'dir')
            .map((x) => x.name).sort((a, b) => a.localeCompare(b));
          this.msg = 'GitHub：' + this.cats.length + ' 个分类';
        }
      } catch (e) {
        this.msg = '读取分类失败：' + (e.message || e);
      }
      this.loading = false;
    }
    async openCat(name) {
      this.cat = name; this.page = 0; this.top = 0; this.items = [];
      this.loading = true; this.msg = '读取 ' + name + ' …';
      try {
        if (this.source === 'pay') {
          const list = await this.loadPayData();
          const author = list.find((a) => a.author === name);
          const ysms = (author && author.ysms) || [];
          this.items = ysms.map((y) => ({
            name: y.name,
            size: Math.round((y.sizeMB || 0) * 1048576),
            rel: y.path,                       // 资源站用原始 path（含中文）
            src: 'pay',
            preview: y.preview,
          })).sort((a, b) => a.name.localeCompare(b.name));
          this.msg = this.items.length + ' 个模型（资源站）';
        } else {
          const list = await this.fetchJSON(GH_API + encodeURIComponent(name));
          this.items = list
            .filter((x) => x.type === 'file' && /\.(ysm|zip|7z)$/i.test(x.name))
            .map((x) => ({ name: x.name, size: x.size || 0,
              rel: encodeURIComponent(name) + '/' + encodeURIComponent(x.name), src: 'github' }))
            .sort((a, b) => a.name.localeCompare(b.name));
          this.msg = this.items.length + ' 个模型（GitHub）';
        }
      } catch (e) {
        this.msg = '读取失败：' + (e.message || e);
      }
      this.loading = false;
    }
    /** 下载并写入 models/，然后走解密链 */
    async download(it) {
      if (this.busy) return;
      this.busy = { name: it.name, got: 0, total: it.size };
      this.msg = '连接中…';
      try {
        // 按数据源拼 URL：
        //   pay    → 资源站 raw（路径含中文，要 encodeURIComponent 逐段编码）
        //   github → 原仓库多 CDN 兜底
        let resp = null, lastErr = null;
        if (it.src === 'pay') {
          const rel = String(it.rel || '').split('/').map(encodeURIComponent).join('/');
          for (const base of PAY_BASES) {
            try {
              this.msg = '连接 ' + base.split('/')[2] + ' …';
              const r0 = await fetch(base + rel);
              if (r0.ok) { resp = r0; break; }
              lastErr = new Error('HTTP ' + r0.status);
            } catch (e) { lastErr = e; }
          }
        } else {
          const rel = it.rel || '';
          for (const base of GH_CDNS) {
            try {
              this.msg = '连接 ' + base.split('/')[2] + ' …';
              const r0 = await fetch(base + rel);
              if (r0.ok) { resp = r0; break; }
              lastErr = new Error('HTTP ' + r0.status);
            } catch (e) { lastErr = e; }
          }
        }
        if (!resp) throw lastErr || new Error('所有下载源都失败');
        this.msg = '下载中…';
        const total = Number(resp.headers.get('content-length')) || it.size || 0;
        const reader = resp.body && resp.body.getReader ? resp.body.getReader() : null;
        let bytes;
        if (reader) {
          const chunks = []; let got = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value); got += value.length;
            this.busy = { name: it.name, got, total };
            this.msg = '下载中 ' + Math.round(got / 1024) + ' KB' + (total ? ' / ' + Math.round(total / 1024) + ' KB' : '');
          }
          bytes = new Uint8Array(got);
          let o = 0; for (const ch of chunks) { bytes.set(ch, o); o += ch.length; }
        } else {
          const ab = await resp.arrayBuffer();
          bytes = new Uint8Array(ab);
          this.busy = { name: it.name, got: bytes.length, total: total || bytes.length };
        }
        this.msg = '写入文件…';
        const base = it.name.replace(/\.(ysm|zip|7z)$/i, '');
        const saveRel = 'models/' + base + '.' + (/\.ysm$/i.test(it.name) ? 'ysm' : 'zip');
        const fsApi = ctxRef && ctxRef.fsWrite;
        if (!fsApi) throw new Error('模组没有写文件权限');
        await fsApi(saveRel, bytes);
        this.msg = '已保存 ' + it.name + '，正在转换…';
        // 交给主模块：注册成待解压包并立即加载
        if (ctxRef && ctxRef.onDownloaded) await ctxRef.onDownloaded(base, saveRel);
        this.msg = '完成：' + it.name;
      } catch (e) {
        this.msg = '下载失败：' + (e.message || e);
      }
      this.busy = null;
    }

    draw(ui) {
      ui.menuBackground(); ui.dim(0.3);
      const R = this.R || (this.layout(), this.R);
      layer(ui, R, (c) => {
        fill(c, 0, 0, 420, 235, 'rgba(34,34,34,0.94)');
        stroke(c, 0, 0, 420, 235, 'rgba(255,255,255,0.12)');
        const hov = (x, y, w, h) => this._hit(R, ui.mouse.x, ui.mouse.y, x, y, w, h);
        flatButton(c, 5, 2, 50, 18, '返回', { hover: hov(5, 2, 50, 18) });
        if (this.cat) flatButton(c, 58, 2, 44, 18, '分类', { hover: hov(58, 2, 44, 18) });
        // 数据源切换：资源站（1346 个） / GitHub 仓库
        flatButton(c, 106, 2, 80, 18,
          this.source === 'pay' ? '源：资源站' : '源：GitHub',
          { hover: hov(106, 2, 80, 18) });
        // 标题
        const title = this.cat ? ('模型下载 · ' + this.cat) : '模型下载 · 选择作者';
        FT.draw(c, title, 192, 6, '#F3EFE0');

        // 列表区
        const LIST_Y = 26, ROW_H = 15, ROWS = 10;
        if (this.loading) {
          FT.draw(c, this.msg || '读取中…', 10, LIST_Y + 4, '#9AA4B8');
        } else if (!this.cat) {
          const cats = this.cats || [];
          for (let i = 0; i < ROWS; i++) {
            const n = cats[this.top + i];
            if (!n) break;
            const y = LIST_Y + i * ROW_H;
            if (hov(8, y, 300, ROW_H - 1)) fill(c, 8, y, 300, ROW_H - 1, 'rgba(255,255,255,0.08)');
            FT.draw(c, n, 12, y + 3, '#DDDDDD');
          }
          if (!cats.length) FT.draw(c, '没有分类（检查网络）', 10, LIST_Y + 4, '#FF8888');
        } else {
          for (let i = 0; i < ROWS; i++) {
            const it = this.items[this.top + i];
            if (!it) break;
            const y = LIST_Y + i * ROW_H;
            const hv = hov(8, y, 300, ROW_H - 1);
            if (hv) fill(c, 8, y, 300, ROW_H - 1, 'rgba(255,255,255,0.08)');
            const kb = it.size ? ('  ' + Math.round(it.size / 1024) + 'K') : '';
            FT.draw(c, it.name, 12, y + 3, hv ? '#FFFFFF' : '#CCCCCC');
            if (kb) FT.draw(c, kb, 300, y + 3, '#777777');
          }
          if (!this.items.length && !this.loading) FT.draw(c, '这个分类里没有模型', 10, LIST_Y + 4, '#777777');
          // 滚动条（有溢出才显示）
          const maxTop = Math.max(0, this.items.length - ROWS);
          if (maxTop > 0) {
            const trackH = ROWS * ROW_H - 2;
            const thumbH = Math.max(8, trackH * ROWS / this.items.length);
            const thumbY = LIST_Y + (trackH - thumbH) * (this.top / maxTop);
            fill(c, 404, LIST_Y, 3, trackH, 'rgba(255,255,255,0.10)');
            fill(c, 404, thumbY, 3, thumbH, 'rgba(255,255,255,0.45)');
          }
        }

        // 进度条
        if (this.busy) {
          const pct = this.busy.total ? Math.min(1, this.busy.got / this.busy.total) : 0;
          fill(c, 10, 196, 400, 10, '#222222');
          fill(c, 10, 196, 400 * pct, 10, '#1E6FA8');
          FT.draw(c, this.busy.name, 12, 188, '#9BD0FF');
        }
        // 提示行
        if (this.msg) FT.draw(c, String(this.msg).slice(0, 60), 10, 214, '#FFD24A');
        FT.draw(c, '来源：GitHub 社区模型仓库（免费公开）', 10, 226, '#666666');
      });
    }

    /* 滚动：手机触摸层只有在界面实现了 wheel() 时才会把手指拖动
     * 派发成 scrollBy（js/ui/touch.js:213 的 sc.wheel 判断）。
     * 没有 wheel 就只能点翻页按钮，列表长了滚不动。 */
    wheel(ui, dy) {
      // 统一用 top 滚动（不再用翻页，手机上手势更自然）
      const ROWS = 10;
      const n = this.cat ? this.items.length : (this.cats || []).length;
      const maxTop = Math.max(0, n - ROWS);
      this.top = Math.max(0, Math.min(maxTop, this.top + (dy > 0 ? -1 : 1)));
    }

    mouseDown(ui, mx, my, button) {
      if (button !== undefined && button !== 0) return true;
      const R = this.R || (this.layout(), this.R);
      if (this._hit(R, mx, my, 5, 2, 50, 18)) { Sound.click(); this.back(); return true; }
      if (this.cat && this._hit(R, mx, my, 58, 2, 44, 18)) { Sound.click(); this.cat = ''; this.items = []; this.page = 0; this.msg = ''; return true; }
      if (this._hit(R, mx, my, 106, 2, 80, 18)) {
        Sound.click();
        this.source = this.source === 'pay' ? 'github' : 'pay';
        this.cats = null; this.cat = ''; this.items = []; this.top = 0; this.msg = '';
        setTimeout(() => { this.loadCats(); }, 0);
        return true;
      }
      if (this.busy) return true;   // 下载中不响应列表点击

      const LIST_Y = 26, ROW_H = 15;
      if (my >= sy(R, LIST_Y) && my < sy(R, LIST_Y + 10 * ROW_H)) {
        const lx = (mx - R.ox) / R.k, ly = (my - R.oy) / R.k;
        const idx = Math.floor((ly - LIST_Y) / ROW_H);
        if (!this.cat) {
          const n = (this.cats || [])[this.top + idx];
          if (n) { Sound.click(); this.openCat(n); }
        } else {
          const it = this.items[this.top + idx];
          if (it) { Sound.click(); this.download(it); }
        }
      }
      return true;
    }
    back() {
      const ui = this.game && this.game.ui;
      if (!ui) return;
      if (this.parent) ui.open(this.parent); else ui.close();
    }
    onEsc() { this.back(); }
  }

  /* ====================== 贴图 / 动画预览页 ====================== */
  // 官方 PlayerTextureScreen extends ModelScreen，窗口同样 420x235，分三块：
  //   左 x+0..90   动画列表（11 槽 @ y+27+17*slot，80x16）+ 底部翻页
  //   中 x+93..299 3D 预览（206x235）+ 顶部三个图标（地面/重置/停止）
  //   右 x+302..420 贴图缩略图（4 槽 @ x+306+56*(i%2), y+5+104*(i/2)）+ 底部翻页
  // 文案走官方 gui.yes_steve_model.texture.* 与 model.{ground,reset,stop,return}
  const TEX_ANIM_PER_PAGE = 11;
  const TEX_TEX_PER_PAGE = 4;
  class PlayerTextureScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.parent = parent || null;
      this.animPage = 0;
      this.texPage = 0;
      this.anim = '';
      this.yaw = 0.6;
      this.showGround = true;
      this.R = null;
      this._drag = null;
      this._msg = '';
    }
    get anims() { return (ctxRef.clips && ctxRef.clips()) || []; }
    get texs() { return (ctxRef.variants && ctxRef.variants()) || []; }
    get maxAnimPage() { return Math.max(0, Math.ceil(this.anims.length / TEX_ANIM_PER_PAGE) - 1); }
    get maxTexPage() { return Math.max(0, Math.ceil(this.texs.length / TEX_TEX_PER_PAGE) - 1); }

    layout() {
      this.R = fit(this.game.ui, 420, 235, 4);
      this.animPage = Math.min(this.animPage, this.maxAnimPage);
      this.texPage = Math.min(this.texPage, this.maxTexPage);
    }
    draw(ui) {
      ui.menuBackground();
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      // ⚠ 顺序很重要：**先铺中间那块底板，再把 3D 预览盖上去**。
      //   原来的顺序是「先画预览 → 再画 rgba(34,34,34,0.90) 的中间面板」，
      //   等于在模型上面盖了一层 90% 不透明的黑纱 —— 人物糊成一团
      //   （用户反馈「还是被遮罩层挡住了」）。
      layer(ui, R, (c) => {
        // 三块背景（左侧 90 宽 / 中间 206 / 右侧 118）
        fill(c, 0, 22, 90, 213, 'rgba(34,34,34,0.94)');
        fill(c, 93, 0, 206, 235, 'rgba(34,34,34,0.96)');   // 中间底板：先铺
        fill(c, 302, 0, 118, 235, 'rgba(34,34,34,0.94)');
      });
      // 3D 预览画在底板之上（不在 layer 里，用屏幕像素坐标）
      this._preview(ui, R);
      layer(ui, R, (c) => {

        // 顶栏（官方 y..y+22 的横条）
        flatButton(c, 5, 0, 80, 18, '返回', { hover: hov(5, 0, 80, 18) });
        // 三个图标：地面 / 重置 / 停止（官方 x+245 / x+263 / x+281，16x16，y+2）
        const icons = [
          { x: 245, t: '地', tip: this.showGround ? '显示/隐藏地面（隐藏后更清楚）' : '显示/隐藏地面（已隐藏）',
            on: () => { this.showGround = !this.showGround; this._say(this.showGround ? '地面：显示' : '地面：隐藏'); } },
          { x: 263, t: '↺', tip: '重置视角',
            on: () => { this.yaw = 2.88; this._say('视角已重置'); } },
          { x: 281, t: '■', tip: '停止播放动画',
            on: () => { this.anim = ''; this._say('已停止播放（回到 idle）'); } },
        ];
        for (const it of icons) {
          flatButton(c, it.x, 2, 16, 16, it.t, { hover: hov(it.x, 2, 16, 16) });
        }

        // 动画列表（左右两页各 11 槽）
        const start = this.animPage * TEX_ANIM_PER_PAGE;
        for (let slot = 0; slot < TEX_ANIM_PER_PAGE; slot++) {
          const name = this.anims[start + slot];
          if (!name) break;
          const y = 27 + 17 * slot;
          flatButton(c, 5, y, 80, 16, name.length > 12 ? name.slice(0, 11) + '…' : name,
            { hover: hov(5, y, 80, 16), select: this.anim === name });
        }
        // 动画翻页（官方 x+11 / x+63，y+214，16x16）
        flatButton(c, 11, 214, 16, 16, '<', { hover: hov(11, 214, 16, 16), disabled: this.animPage <= 0 });
        flatButton(c, 63, 214, 16, 16, '>', { hover: hov(63, 214, 16, 16), disabled: this.animPage >= this.maxAnimPage });
        const ap = (this.animPage + 1) + '/' + (this.maxAnimPage + 1);
        FT.draw(c, ap, 5 + (80 - Font.width(ap)) / 2, 218, TEXT);

        // 贴图缩略图（4 槽 2x2）
        const tstart = this.texPage * TEX_TEX_PER_PAGE;
        for (let slot = 0; slot < TEX_TEX_PER_PAGE; slot++) {
          const v = this.texs[tstart + slot];
          if (!v) break;
          const bx = 306 + 56 * (slot % 2), by = 5 + 104 * ((slot / 2) | 0);
          const sel = (ctxRef.cfg().skin || '') === v.file ||
            (!ctxRef.cfg().skin && slot === tstart);
          fill(c, bx, by, 52, 90, sel ? SELECT : hov(bx, by, 52, 90) ? BTN_HL : CARD);
          // 贴图本身（官方 CatalogTextureButton 画的就是这张图）
          {
            const img = ctxRef.varTex ? ctxRef.varTex(v.file) : null;
            if (!blit(c, img, bx + 2, by + 2, 48, 66)) fill(c, bx + 2, by + 2, 48, 66, 'rgba(0,0,0,0.2)');
          }
          stroke(c, bx, by, 52, 90, sel ? '#9BD0FF' : 'rgba(255,255,255,0.18)');
          // 变体名（底部一行，官方也是把名字排在缩略图下面）
          const lines = wrapCJK(v.label || v.file || '', 48, 2);
          for (let i = 0; i < lines.length; i++) {
            FT.draw(c, lines[i], bx + (52 - Font.width(lines[i])) / 2, by + 90 - 17 + i * 9, TEXT);
          }
        }
        // 贴图翻页（官方 x+321 / x+383，y+213，18x18）
        flatButton(c, 321, 213, 18, 18, '<', { hover: hov(321, 213, 18, 18), disabled: this.texPage <= 0 });
        flatButton(c, 383, 213, 18, 18, '>', { hover: hov(383, 213, 18, 18), disabled: this.texPage >= this.maxTexPage });
        const tp = (this.texPage + 1) + '/' + (this.maxTexPage + 1);
        FT.draw(c, tp, 302 + (118 - Font.width(tp)) / 2, 223 - 4, TEXT);

        // 提示行
        if (this._msg) FT.draw(c, this._msg, 95, 226, '#FFDD66');
      });
    }
    _preview(ui, R) {
      const g = this.game;
      if (!g || !g.renderer) return;
      const px = Math.round(sx(R, 93)), py = Math.round(sy(R, 0));
      const pw = Math.max(16, Math.round(206 * R.k)), ph = Math.max(16, Math.round(235 * R.k));
      try {
        const cv = g.renderer.playerPreview
          ? g.renderer.playerPreview(g, ui, px, py, pw, ph, { yaw: this.yaw }) : null;
        if (cv && cv.width) { ui.ctx.drawImage(cv, px, py, pw, ph); return; }
        if (cv && cv.getContext) { ui.ctx.drawImage(cv, px, py, pw, ph); return; }
      } catch (e) { }
      layer(ui, R, (c) => FT.draw(c, '（预览不可用）', 100, 116, DIM));
    }
    mouseDown(ui, mx, my, button) {
      if (button !== 0) { return; }
      const R = this.R; if (!R) return;
      Sound.init();
      const inLeft = mx >= sx(R, 0) && mx < sx(R, 90) && my >= sy(R, 22) && my < sy(R, 235);
      const inMid = mx >= sx(R, 93) && mx < sx(R, 299);
      // 顶栏按钮
      const hit = (x, y, w, h) => mx >= sx(R, x) && mx < sx(R, x + w) && my >= sy(R, y) && my < sy(R, y + h);
      if (hit(5, 0, 80, 18)) { Sound.click(); this.back(); return; }
      if (hit(245, 2, 16, 16)) { Sound.click(); this.showGround = !this.showGround; return; }
      if (hit(263, 2, 16, 16)) { Sound.click(); this.yaw = 2.88; return; }
      if (hit(281, 2, 16, 16)) { Sound.click(); this.anim = ''; return; }
      if (hit(11, 214, 16, 16) && this.animPage > 0) { Sound.click(); this.animPage--; return; }
      if (hit(63, 214, 16, 16) && this.animPage < this.maxAnimPage) { Sound.click(); this.animPage++; return; }
      if (hit(321, 213, 18, 18) && this.texPage > 0) { Sound.click(); this.texPage--; return; }
      if (hit(383, 213, 18, 18) && this.texPage < this.maxTexPage) { Sound.click(); this.texPage++; return; }
      // 动画项
      const start = this.animPage * TEX_ANIM_PER_PAGE;
      for (let slot = 0; slot < TEX_ANIM_PER_PAGE; slot++) {
        const name = this.anims[start + slot];
        if (!name) break;
        const y = 27 + 17 * slot;
        if (mx >= sx(R, 5) && mx < sx(R, 85) && my >= sy(R, y) && my < sy(R, y + 16)) {
          Sound.click(); this.anim = name;
          // 真正让它播出来。
          // 原来只 `this.anim = name` + 调 `this.onPickAnim(name)`，
          // 而 onPickAnim 从来没有被赋值过（PlayerTextureScreen 构造时没传回调），
          // 所以点动画名只是改了个字段，画面上什么都没变 —— 用户反馈「动画还是没用」。
          // ctxRef.playClip 是 main.js 里现成的播放入口（会设 playCmd + playSeq）。
          if (typeof this.onPickAnim === 'function') { try { this.onPickAnim(name); } catch (e) { } }
          else if (ctxRef && typeof ctxRef.playClip === 'function') {
            try {
              ctxRef.playClip(name);
              // 名称必须真的在 clips 里，否则引擎那边静默跳过（playOnce 找不到就 return）
              const mm = ctxRef.model ? ctxRef.model() : null;
              const known = !!(mm && mm.clips && mm.clips[name]);
              this._say(known ? ('播放：' + name) : ('模型里没有这个动画：' + name));
            } catch (e) { }
          }
          return;
        }
      }
      // 贴图项
      const tstart = this.texPage * TEX_TEX_PER_PAGE;
      for (let slot = 0; slot < TEX_TEX_PER_PAGE; slot++) {
        const v = this.texs[tstart + slot];
        if (!v) break;
        const bx = 306 + 56 * (slot % 2), by = 5 + 104 * ((slot / 2) | 0);
        if (mx >= sx(R, bx) && mx < sx(R, bx + 52) && my >= sy(R, by) && my < sy(R, by + 90)) {
          Sound.click();
          if (ctxRef.setSkin) ctxRef.setSkin(v.file);
          return;
        }
      }
      // 中间拖动旋转
      if (inMid) { this._drag = { x: mx, yaw: this.yaw }; return; }
    }
    mouseMove(ui, mx, my) {
      if (this._drag && ui.mouse.down) this.yaw = this._drag.yaw + (mx - this._drag.x) * 0.02;
      else if (!ui.mouse.down) this._drag = null;
    }
    mouseUp() { this._drag = null; }
    wheel(ui, dy) {
      if (dy > 0) { if (this.texPage > 0) this.texPage--; }
      else if (this.texPage < this.maxTexPage) this.texPage++;
    }
    key(ui, ev) {
      if (ev.key === 'Escape') { this.back(); return true; }
      return false;
    }
    onEsc() { this.back(); }
    _say(m) { this._msg = m; }
  }

  /* ============================ 配置页 ============================ */
  // 官方 ConfigScreen：窗口 420x265
  //   返回按钮 (5,2,80,18)；音量滑条 (5,24,320,18)
  //   10 个复选框从 y+45 起、步进 22；PositionButton (5,264)
  // 官方 ConfigScreen 的 10 个 ConfigCheckBox（y+45 起步进 22），文案逐条照抄
  // assets/ysm/lang/zh_cn.json 的 gui.yes_steve_model.config.*
  const CONFIG_ITEMS = [
    ['disableSelf', '阻止渲染自身玩家模型'],
    ['disableOther', '阻止渲染其他玩家模型'],
    ['rouletteMsg', '是否显示轮盘动画播放信息'],
    ['disableSelfHands', '阻止渲染玩家自身手臂'],
    ['disablePlayerRender', '禁用额外玩家渲染'],
    ['disableProjectile', '阻止渲染自定义投掷物模型'],
    ['disableVehicle', '阻止渲染自定义载具模型'],
    ['disableFpAnim', '禁用其他模组第一人称动画'],
    ['disableLoadState', '禁用加载状态界面'],
    ['compatRenderer', '使用兼容渲染器'],
    // 官方 LivingRendererMixin 的等价：让生物也套模型
    ['mobModel', '让生物也使用模型（外观对，动画简化）'],
    // 官方 EntityMixin / LivingEntityMixin 的等价：碰撞箱按模型高度
    ['collideAdapt', '碰撞箱按模型高度自适应'],
  ];
  class ConfigScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.parent = parent || null;
      this.R = null;
      this.scroll = 0;          // 复选框区滚动偏移（行数）
    }
    /* 布局：窗口 420x292。
     * 复选框区：y 45 ~ 250（可滚动），底部按钮固定在 262。
     * 之前 12 项 × 22px 从 45 排到 309，把底部按钮顶出屏幕 —— 所以这里必须滚动。 */
    layout() { this.R = fit(this.game.ui, 420, 292, 4); }
    get rowH() { return 20; }
    get listTop() { return 45; }
    get listBottom() { return 258; }
    get visibleRows() { return Math.floor((this.listBottom - this.listTop) / this.rowH); }
    get maxScroll() { return Math.max(0, CONFIG_ITEMS.length - this.visibleRows); }
    /** 手机触摸层只有在界面实现了 wheel() 时才会把手指拖动派发成滚动 */
    wheel(ui, dy) {
      const d = dy > 0 ? -1 : 1;
      this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + d));
    }
    draw(ui) {
      ui.menuBackground(); ui.dim(0.3);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      const cfg = ctxRef.cfg();
      layer(ui, R, (c) => {
        fill(c, 0, 0, 420, 292, 'rgba(34,34,34,0.94)');
        stroke(c, 0, 0, 420, 292, 'rgba(255,255,255,0.12)');
        flatButton(c, 5, 2, 80, 18, '返回', { hover: hov(5, 2, 80, 18) });
        // 动画音量（官方 ForgeSlider(x+5, y+24, 320, 18, config.sound_volume, "%", 0, 100)）
        const sxp = 5, syp = 24, sw = 320, sh = 18;
        fill(c, sxp, syp, sw, sh, '#2C2C2C');
        stroke(c, sxp, syp, sw, sh, 'rgba(255,255,255,0.16)');
        fill(c, sxp + 2, syp + 2, Math.max(0, (sw - 4) * clamp(cfg.volume / 100, 0, 1)), sh - 4, '#1E6FA8');
        FT.draw(c, '动画音量：' + Math.round(cfg.volume) + '%', sxp + 8, syp + 5, '#FFFFFF');
        // 复选框（虚拟滚动：只画可见的几行）
        const rows = this.visibleRows;
        for (let r = 0; r < rows; r++) {
          const i = this.scroll + r;
          if (i >= CONFIG_ITEMS.length) break;
          const [k, label] = CONFIG_ITEMS[i];
          const on = this._on(k, cfg);
          checkbox(c, 5, this.listTop + r * this.rowH, 400, this.rowH - 1, label, on);
        }
        // 滚动条
        if (this.maxScroll > 0) {
          const trackY = this.listTop, trackH = this.listBottom - this.listTop;
          const thumbH = Math.max(10, trackH * rows / CONFIG_ITEMS.length);
          const thumbY = trackY + (trackH - thumbH) * (this.scroll / this.maxScroll);
          fill(c, 410, trackY, 3, trackH, 'rgba(255,255,255,0.10)');
          fill(c, 410, thumbY, 3, thumbH, 'rgba(255,255,255,0.45)');
        }
        // 底部按钮（固定在窗口底部，不参与滚动）
        flatButton(c, 5, 264, 110, 18, '加载状态界面位置', { hover: hov(5, 264, 110, 18) });
        flatButton(c, 120, 264, 90, 18, '按键绑定', { hover: hov(120, 264, 90, 18) });
        flatButton(c, 215, 264, 100, 18, '额外渲染配置', { hover: hov(215, 264, 100, 18) });
        flatButton(c, 320, 264, 95, 18, '重置', { hover: hov(320, 264, 95, 18) });
      });
    }
    _on(k, cfg) {
      // collideAdapt 不是布尔配置：它对应 cfg.collideScale（1=按模型，0=原版）
      if (k === 'collideAdapt') return cfg.collideScale !== 0;
      // 'selfModel'/'otherModel' 是官方语义（勾上=阻止渲染），默认 true
      return !!cfg[k];
    }
    mouseDown(ui, mx, my, button) {
      if (button !== 0) return;
      const R = this.R; if (!R) return;
      const [lx, ly, ok] = inner(R, mx, my); if (!ok) return;
      Sound.init();
      const cfg = ctxRef.cfg();
      if (lx >= 5 && lx < 85 && ly >= 2 && ly < 20) { Sound.click(); this.back(); return; }
      if (lx >= 5 && lx < 325 && ly >= 24 && ly < 42) {
        Sound.click();
        this._slider = true;
        this._slide(lx);
        return;
      }
      // 复选框：只有落在可视区内才判定（要加滚动偏移，否则点到的和看到的不一致）
      for (let r = 0; r < this.visibleRows; r++) {
        const i = this.scroll + r;
        if (i >= CONFIG_ITEMS.length) break;
        const y = this.listTop + r * this.rowH;
        if (ly >= y && ly < y + this.rowH - 1 && lx >= 5 && lx < 405) {
          Sound.click();
          this._toggle(CONFIG_ITEMS[i][0], cfg);
          this.layout();
          return;
        }
      }
      if (ly >= 264 && ly < 282) {
        if (lx >= 5 && lx < 115) { Sound.click(); this._say('加载状态界面在单机版没有独立窗口，位置固定居中'); return; }
        if (lx >= 120 && lx < 210) { Sound.click(); ui.open(new KeybindsScreen(this.game, this)); return; }
        if (lx >= 215 && lx < 315) { Sound.click(); ui.open(new ExtraPlayerScreen(this.game, this)); return; }
        if (lx >= 320 && lx < 415) { Sound.click(); this._say('已恢复默认设置'); ctxRef.resetCfg(); this.layout(); return; }
      }
    }
    _slide(lx) {
      const v = clamp((lx - 5) / 320, 0, 1);
      ctxRef.cfg().volume = Math.round(v * 100);
      ctxRef.saveCfg();
    }
    mouseMove(ui, mx, my) {
      if (!ui.mouse.down || !this._slider) return;
      const R = this.R; if (!R) return;
      const [lx] = toLocal(R, mx, my);
      this._slide(lx);
    }
    mouseUp() { this._slider = false; }
    _toggle(k, cfg) {
      if (k === 'collideAdapt') {
        // 布尔开关 ↔ 数值：关=0（用原版 1.8 格），开=1（按模型高度）
        cfg.collideScale = cfg.collideScale === 0 ? 1 : 0;
        if (ctxRef.setCollideScale) ctxRef.setCollideScale(cfg.collideScale);
        ctxRef.saveCfg();
        return;
      }
      cfg[k] = !cfg[k];
      // disableSelf/disableOther 是「阻止渲染」，与内核开关反向同步
      if (k === 'disableSelf') cfg.active = !cfg.disableSelf;
      if (k === 'disableOther') cfg.others = !cfg.disableOther;
      if (k === 'mobModel' && ctxRef.onMobModelToggle) ctxRef.onMobModelToggle(cfg.mobModel);
      ctxRef.saveCfg();
    }
    _say(m) { this._msg = m; }
    key(ui, ev) { if (ev.key === 'Escape') { this.back(); return true; } return false; }
    onEsc() { this.back(); }
  }

  /* ========================== 按键绑定页 ========================== */
  // 官方按键（key.yes_steve_model.*）：B 动画调试 / Y 玩家模型界面 / Z 轮盘动画 /
  //   F 额外玩家渲染配置 / 0..3 播放额外动画。每行右侧一个「重置」。
  // 官方按键（key.yes_steve_model.*，client/input/*Key.java 的默认绑定）：
  //   Alt+Y 玩家模型界面 / Alt+B 动画调试 / Alt+P 额外玩家渲染配置 /
  //   Z 轮盘动画 / Alt+L 锁定轮盘 / extra0..7 默认未绑定
  const YSM_KEYS = [
    ['openModel', '打开玩家模型界面', 'Alt+KeyY'],
    ['openDebug', '打开动画调试', 'Alt+KeyB'],
    ['openExtra', '打开额外玩家渲染配置', 'Alt+KeyP'],
    ['roulette', '打开轮盘动画', 'KeyZ'],
    ['lockRoulette', '锁定轮盘', 'Alt+KeyL'],
  ];
  for (let i = 0; i < 8; i++) YSM_KEYS.push(['extra' + i, '播放额外动画 ' + i, '']);
  class KeybindsScreen extends MenuScreen {
    constructor(g, parent) { super(g, ''); this.pauses = !!(g && g.state === 'play'); this.parent = parent || null; this.R = null; this.sel = null; }
    // 官方没有独立按键页（走原版「控制」），这里是我们自己的：13 条按两列排
    // （5 个主键 + extra0..7），避免超出手机屏幕。
    layout() { this.R = fit(this.game.ui, 400, 200, 6); }
    _col(i) { return i < 7 ? 0 : 1; }
    _row(i) { return i < 7 ? i : i - 7; }
    _pos(i) { return { cx: this._col(i) * 196, ry: this._row(i) * 20 }; }
    draw(ui) {
      ui.menuBackground(); ui.dim(0.35);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      const keys = ctxRef.keys();
      layer(ui, R, (c) => {
        fill(c, 0, 0, 400, 200, 'rgba(34,34,34,0.94)');
        stroke(c, 0, 0, 400, 200, 'rgba(255,255,255,0.12)');
        const tw = Font.width('按键绑定');
        FT.draw(c, '按键绑定', (400 - tw) / 2, 4, TEXT);
        for (let i = 0; i < YSM_KEYS.length; i++) {
          const [k, label, def] = YSM_KEYS[i];
          const { cx, ry } = this._pos(i);
          const y = 20 + ry;
          FT.draw(c, label, cx + 6, y + 6, TEXT);
          const code = keys[k] !== undefined ? keys[k] : def;
          const sel = this.sel === k;
          flatButton(c, cx + 128, y, 44, 18,
            sel ? '> ' + keyName(code) + ' <' : keyName(code),
            { hover: hov(cx + 128, y, 44, 18), select: sel });
          flatButton(c, cx + 174, y, 18, 18, '×',
            { hover: hov(cx + 174, y, 18, 18), disabled: code === def });
        }
        flatButton(c, 6, 182, 190, 18, '全部重置为官方默认', { hover: hov(6, 182, 190, 18) });
        flatButton(c, 204, 182, 190, 18, '完成', { hover: hov(204, 182, 190, 18) });
      });
    }
    mouseDown(ui, mx, my, button) {
      const R = this.R; if (!R) return;
      const [lx, ly, ok] = inner(R, mx, my); if (!ok) return;
      Sound.init();
      if (this.sel) { ctxRef.setKey(this.sel, 'Mouse' + button); this.sel = null; this.layout(); return; }
      if (button !== 0) return;
      for (let i = 0; i < YSM_KEYS.length; i++) {
        const [k, , def] = YSM_KEYS[i];
        const { cx, ry } = this._pos(i);
        const y = 20 + ry;
        if (ly >= y && ly < y + 18) {
          if (lx >= cx + 128 && lx < cx + 172) { Sound.click(); this.sel = k; this.layout(); return; }
          if (lx >= cx + 174 && lx < cx + 192) { Sound.click(); ctxRef.setKey(k, undefined); this.layout(); return; }
        }
      }
      if (ly >= 182 && ly < 200) {
        if (lx >= 6 && lx < 196) { Sound.click(); ctxRef.resetKeys(); this.layout(); return; }
        if (lx >= 204 && lx < 394) { Sound.click(); this.back(); return; }
      }
    }
    key(ui, ev) {
      if (this.sel) {
        if (ev.code === 'Escape') ctxRef.setKey(this.sel, '');
        else ctxRef.setKey(this.sel, (ev.altKey ? 'Alt+' : '') + (ev.code || ev.key));
        this.sel = null; this.layout(); return true;
      }
      if (ev.key === 'Escape') { this.back(); return true; }
      return false;
    }
    onEsc() { this.back(); }
  }

  /* ===================== 额外玩家渲染配置页 ===================== */
  // 官方 ExtraPlayerConfigScreen：全屏画红框 + 绿方块（左上，位置）+ 蓝方块（右下，缩放），
  //   Android 上 controlSize=16、左键拖动旋转；reset() 默认 (10,10,40,5)。
  class ExtraPlayerScreen extends MenuScreen {
    constructor(g, parent) {
      super(g, '');
      this.pauses = !!(g && g.state === 'play');
      this.parent = parent || null;
      const c = ctxRef.cfg();
      const e = (c.extra = c.extra || {});
      this.posX = e.posX === undefined ? 10 : e.posX;
      this.posY = e.posY === undefined ? 10 : e.posY;
      this.scale = e.scale === undefined ? 40 : e.scale;
      this.yaw = e.yaw === undefined ? 5 : e.yaw;
      this.controlSize = 16;
      this.drag = null;
      this.R = null;
      // 这个界面整个就是「拖拽」——不给引擎这个标记，触摸层会把手指当成
      // 列表滚动（moveMenu 里走 wheel/scrollBy 分支），mouseMove 永远收不到，
      // 绿方块/蓝方块/旋转全都拖不动（用户实测）。
      // 引擎的按钮布局编辑器用的就是同一个标记（js/ui/touch.js:204）。
      this.touchDrag = true;
    }
    layout() { this.R = fit(this.game.ui, 320, 240, 0); }
    draw(ui) {
      ui.menuBackground(); ui.dim(0.25);
      const R = this.R || (this.layout(), this.R);
      const hov = (x, y, w, h) => ui.hit({ x: sx(R, x), y: sy(R, y), w: w * R.k, h: h * R.k });
      const endX = this.posX + this.scale;
      const endY = this.posY + this.scale * 2;
      // 3D 预览占满全屏（官方在这里画的是第三人称玩家）
      this._preview(ui, R);
      layer(ui, R, (c) => {
        // 边框（0x9FFFFFFF）
        fill(c, 10, 0, 1, 240, 'rgba(255,255,255,0.62)');
        fill(c, 309, 0, 1, 240, 'rgba(255,255,255,0.62)');
        fill(c, 0, 10, 320, 1, 'rgba(255,255,255,0.62)');
        fill(c, 0, 229, 320, 1, 'rgba(255,255,255,0.62)');
        // 准星
        fill(c, 159, 0, 2, 240, 'rgba(255,255,255,0.62)');
        fill(c, 0, 119, 320, 1, 'rgba(255,255,255,0.62)');
        // 只画红框，**不再填半透明白**。
        // 原来那层 rgba(255,255,255,0.31) 是照官方「取景框」画的，但官方那是
        // 叠在真实世界画面上的辅助框；这里底下是自己的 3D 预览，
        // 那层白就把人物整个罩住了（用户反馈「模型被一个遮罩罩住」）。
        stroke(c, this.posX, this.posY, this.scale, this.scale * 2, RED);
        // 绿方块（左上）
        fill(c, this.posX - 8, this.posY - 8, 16, 16, GREEN);
        // 蓝方块（右下）
        fill(c, endX - 8, endY - 8, 16, 16, BLUE);
        // 右上提示（官方 5 行、右对齐、y=15 起、行高 10）
        const tips = ['拖动绿方块移动人物', '拖动蓝方块缩放人物', '拖动画面旋转人物', '点「重置」恢复默认', '点「返回」退出'];
        for (let i = 0; i < tips.length; i++) {
          const w2 = Font.width(tips[i]);
          FT.draw(c, tips[i], 305 - w2, 15 + i * 10, '#FFFFFF');
        }
        flatButton(c, 8, 210, 84, 20, '返回', { hover: hov(8, 210, 84, 20) });
        flatButton(c, 100, 210, 100, 20, '隐藏/显示', { hover: hov(100, 210, 100, 20), select: !!ctxRef.cfg().hideExtra });
        flatButton(c, 208, 210, 100, 20, '重置', { hover: hov(208, 210, 100, 20) });
      });
    }
    _preview(ui, R) {
      const c = ui.ctx, g = this.game;
      try {
        const cv = g.renderer && g.renderer.playerPreview
          ? g.renderer.playerPreview(g, ui, 0, 0, ui.w, ui.h, { yaw: this.yaw * 0.05 }) : null;
        if (cv) { c.imageSmoothingEnabled = false; c.drawImage(cv, 0, 0, ui.w, ui.h); }
      } catch (e) { }
    }
    mouseDown(ui, mx, my, button) {
      const R = this.R; if (!R) return;
      const [lx, ly, ok] = inner(R, mx, my); if (!ok) return;
      Sound.init();
      if (button !== 0) return;
      const endX = this.posX + this.scale, endY = this.posY + this.scale * 2;
      if (Math.abs(lx - this.posX) <= 16 && Math.abs(ly - this.posY) <= 16) { Sound.click(); this.drag = 'pos'; return; }
      if (Math.abs(lx - endX) <= 16 && Math.abs(ly - endY) <= 16) { Sound.click(); this.drag = 'scale'; return; }
      if (ly >= 210 && ly < 230) {
        if (lx >= 8 && lx < 92) { Sound.click(); this._save(); this.back(); return; }
        if (lx >= 100 && lx < 200) { Sound.click(); const cf = ctxRef.cfg(); cf.hideExtra = !cf.hideExtra; ctxRef.saveCfg(); return; }
        if (lx >= 208 && lx < 308) { Sound.click(); this._reset(); return; }
      }
      this.drag = 'yaw';
      this._dragX = mx;
    }
    mouseMove(ui, mx, my) {
      if (!ui.mouse.down || !this.drag) return;
      const R = this.R; if (!R) return;
      const [lx, ly] = toLocal(R, mx, my);
      if (this.drag === 'pos') { this.posX = Math.round(lx); this.posY = Math.round(ly); }
      else if (this.drag === 'scale') {
        const s1 = lx - this.posX, s2 = (ly - this.posY) / 2;
        this.scale = Math.max(8, Math.round(Math.min(s1, s2)));
      } else if (this.drag === 'yaw') {
        this.yaw += (mx - (this._dragX || mx)) * 2; this._dragX = mx;
      }
    }
    mouseUp() { this.drag = null; this._save(); }
    _reset() { this.posX = 10; this.posY = 10; this.scale = 40; this.yaw = 5; this._save(); }
    _save() {
      const cf = ctxRef.cfg();
      cf.extra = { posX: this.posX, posY: this.posY, scale: this.scale, yaw: this.yaw };
      ctxRef.saveCfg();
    }
    key(ui, ev) {
      if (ev.key === 'Escape') { this._save(); this.back(); return true; }
      if (ev.altKey && (ev.code === 'KeyR' || ev.key === 'r' || ev.key === 'R')) { this._reset(); return true; }
      return false;
    }
    onEsc() { this._save(); this.back(); }
  }


  /* ============================== 工具 ============================== */
  const KEY_CN2 = {
    KeyY: 'Y', KeyB: 'B', KeyF: 'F', KeyZ: 'Z', KeyR: 'R', KeyG: 'G', KeyH: 'H', KeyJ: 'J', KeyK: 'K', KeyL: 'L',
    KeyN: 'N', KeyM: 'M', KeyO: 'O', KeyP: 'P', KeyU: 'U', KeyI: 'I', KeyV: 'V', KeyC: 'C', KeyX: 'X',
    Digit0: '0', Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5', Digit6: '6', Digit7: '7',
    Digit8: '8', Digit9: '9', Space: '空格', Escape: 'Esc', Tab: 'Tab', ShiftLeft: '左Shift', ControlLeft: '左Ctrl',
  };
  function keyName(code) {
    if (!code) return '未指定';
    // 'Alt+KeyY' → 'Alt+Y'；单个键走中文表
    const parts = String(code).split('+').filter(Boolean);
    const mod = [];
    let base = code;
    for (const p of parts) {
      const q = p.toLowerCase();
      if (q === 'alt') mod.push('Alt');
      else if (q === 'ctrl' || q === 'control') mod.push('Ctrl');
      else if (q === 'shift') mod.push('Shift');
      else base = p;
    }
    let name;
    if (base.startsWith('Key')) name = base.slice(3);
    else if (base.startsWith('Digit')) name = base.slice(5);
    else if (KEY_CN2[base]) name = KEY_CN2[base];
    else if (base.startsWith('Mouse')) name = '鼠标' + (+base.slice(5) + 1);
    else name = base.length > 6 ? base.slice(0, 6) : base;
    return mod.length ? mod.join('+') + '+' + name : name;
  }
  // 按显示宽度断行（中文按 9px 估，超过 maxW 就换行），最多 maxLines 行，末行加省略号
  function wrapCJK(s, maxW, maxLines) {
    const src = String(s || '');
    const out = [];
    let line = '';
    const wrapsz = (t) => Font.width(t);
    for (const ch of src) {
      const w = wrapsz(ch);
      const add = w;
      if (Font.width(line) + add > maxW && line) { out.push(line); line = ch; if (out.length === maxLines) break; }
      else line += ch;
    }
    if (line && out.length < maxLines) out.push(line);
    if (!out.length) out.push('');
    if (out.length === maxLines && Font.width(out[maxLines - 1]) > maxW - 8 && src.length > out.join('').length) {
      let last = out[maxLines - 1];
      while (last && Font.width(last + '…') > maxW) last = last.slice(0, -1);
      out[maxLines - 1] = last + '…';
    }
    return out;
  }

  // 官方 CatalogModelTooltipFormatter.format()：卡片悬停提示 / 模型信息页。
  // 顺序 = 名称(金) → tips 逐行(灰) → 空行 → 作者 → 许可证 → 空行 → 统计。
  // 单机版没有 hash/导出时间/管理员诊断，只保留用户可感知的元数据。
  function modelInfoLines(meta, id, maxW) {
    const m = meta || {}, W = maxW || 220;
    const lines = [];
    const push = (t, color) => lines.push({ text: String(t == null ? '' : t), color: color || '#AAAAAA' });
    push(m.label || id || '', '#FFD24A');
    const tips = typeof m.tips === 'string' ? m.tips.replace(/\r/g, '').split('\n') : [];
    for (const t of tips) if (t.trim()) for (const ln of wrapCJK(t, W, 3)) push(ln, '#AAAAAA');
    let authors = m.authors;
    if (authors && !Array.isArray(authors)) authors = [authors];
    let lic = m.license;
    if (lic && typeof lic === 'object') lic = lic.type || lic.name || '';
    if ((authors && authors.length) || lic) push(' ', '#AAAAAA');
    if (authors && authors.length) {
      const parts = authors.map((a) => {
        if (typeof a === 'string') return a;
        const nm = (a && (a.name || a.label)) || '';
        const role = (a && a.role) || '';
        return role ? role + ': ' + nm : nm;
      }).filter(Boolean);
      for (const ln of wrapCJK(parts.join('丨'), W, 4)) push(ln, '#999999');
    }
    if (lic) push('许可: ' + lic, '#999999');
    push(' ', '#AAAAAA');
    const variants = Array.isArray(m.variants) ? m.variants.length : 0;
    push('骨骼 ' + (m.bones || 0) + ' / 盒 ' + (m.cubes || 0) + ' / 贴图 ' + variants, '#AAAAAA');
    return lines;
  }

    // ---- build() 的返回值：所有界面类 + 工具 ----
    return { DisclaimerScreen, ModelScreen, ModelInfoScreen, PlayerTextureScreen,
      AnimationRouletteScreen, ConfigScreen, KeybindsScreen, ExtraPlayerScreen,
      OpenModelFolderScreen, DownloadScreen,
      YSM_KEYS, keyName, wrapCJK, modelInfoLines };
  }

  root.YSMScreens = {
    /** 首次调用时才构建类（类要 extends 引擎的 MenuScreen，加载时还拿不到）。 */
    create(ctx) {
      ctxRef = ctx;
      if (!built) {
        if (!ctx || !ctx.MenuScreen) throw new Error('YSM 界面：拿不到 MenuScreen');
        built = build(ctx.MenuScreen);
      }
      return built;
    },
    /** 已构建的类（没构建时返回 null） */
    classes: () => built,
    ready: () => !!built,
  };
})();
