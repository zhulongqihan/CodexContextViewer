(function () {
  "use strict";

  const modules = [
    ["overview", "会话总览"],
    ["tokens", "Token 与费用"],
    ["timing", "耗时与流式效率"],
    ["trend", "上下文趋势"],
    ["anatomy", "上下文解剖"],
    ["trace", "执行轨迹"],
    ["events", "上下文异动日志"],
    ["files", "文件雷达"],
    ["commands", "终端命令审计"],
    ["agents", "多代理协作"],
    ["technical", "技术参数与附件审计"],
    ["request-cost", "单次请求费用与缓存节省"]
  ];
  const moduleTitles = Object.fromEntries(modules);
  const overviewOrder = modules.map(([id]) => id);
  const presets = [
    { key: "overview", title: "会话总览", cards: overviewOrder.slice(0, -1), wide: ["overview", "trend"] },
    { key: "minimal", title: "极简遥测", cards: ["overview", "tokens", "timing", "events"], wide: ["overview"] },
    { key: "debug", title: "深度排障", cards: ["events", "trend", "trace", "anatomy", "files", "commands", "technical", "overview"], wide: ["trend", "trace"] },
    { key: "cost", title: "速度与成本", cards: ["timing", "tokens", "request-cost", "trend", "overview"], wide: ["request-cost", "trend"] },
    { key: "agents", title: "多代理协作", cards: ["agents", "trace", "files", "commands", "events", "overview"], wide: ["agents", "trace"] }
  ];
  const layouts = new Map();
  const renderControllers = new WeakMap();
  const mountIds = new WeakMap();
  let nextMountId = 1;
  const integer = new Intl.NumberFormat("zh-CN");
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4 });
  const esc = (value) => String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const n = (value) => integer.format(value);
  const usd = (value) => amount.format(value);

  const fixture = {
    A: {
      cap: 200000,
      trend: [57100, 73000, 102600, 56400, 71800, 84200],
      turn: 18,
      userCount: 18,
      toolCount: 14,
      timing: [0.74, 3.2, 4.6, 82],
      requests: [
        [18, "模型 A", 10000, 6000, 1000, true],
        [17, "模型 A", 12000, 8000, 1500, true],
        [16, "模型 B", 7800, 3600, 940, false]
      ],
      agents: [["版面检查", "A · #18", "已完成"], ["文件索引", "A · #17", "已完成"]]
    },
    B: {
      cap: 160000,
      trend: [9200, 14600, 18300, 21700, 25300, 29600],
      turn: 8,
      userCount: 8,
      toolCount: 4,
      timing: [0.51, 2.4, 3.1, 103],
      requests: [
        [8, "模型 A", 4800, 2100, 540, true],
        [7, "模型 A", 5300, 2400, 480, true],
        [6, "模型 B", 2600, 900, 360, false]
      ],
      agents: []
    }
  };
  const files = [
    { kind: "读", name: "design/brief.md", turn: 18, time: "16:40:12" },
    { kind: "写", name: "design/demo.html", turn: 18, time: "16:40:34" },
    { kind: "搜", name: "fixtures/summary.json", turn: 17, time: "16:37:42" },
    { kind: "图", name: "fixtures/layout.png", turn: 16, time: "16:35:06" }
  ];
  const commands = [
    { run: "#18", text: "node --check demo.js", seconds: "0.31 s", kind: "完成" },
    { run: "#18", text: "pnpm preview", seconds: "12.0 s", kind: "后台" },
    { run: "#17", text: "git diff --check", seconds: "0.19 s", kind: "失败" }
  ];
  const events = {
    A: [["#16", "上下文压缩", "−46,200", "同口径前后采样"], ["#17", "模型切换", "—", "模型 B → 模型 A"], ["#18", "占用下降", "未知", "没有独立原因事件"]],
    B: [["#7", "模型切换", "—", "模型 B → 模型 A"], ["#8", "额度刷新", "—", "已保留账户快照"]]
  };

  function chosenLayout(preset) {
    return [
      ...preset.cards.map((id) => ({ id, visible: true, wide: preset.wide.includes(id) })),
      ...overviewOrder.filter((id) => !preset.cards.includes(id)).map((id) => ({ id, visible: false, wide: false }))
    ];
  }

  function getLayout(windowId) {
    if (!layouts.has(windowId)) {
      layouts.set(windowId, {
        selected: "overview",
        modules: chosenLayout(presets[0]),
        personal: [],
        managerOpen: false,
        presetName: "",
        view: "context",
        budgetScope: "统一",
        budgetMode: "默认",
        budgetValue: "",
        budgetSaved: false,
        filters: { anatomy: "全部", anatomyView: "分类树", anatomyQuery: "", trace: "全部", files: "全部", fileQuery: "", commands: "全部", trend: "总量", trendUnit: "轮", costs: 0 },
        historyOpen: false
      });
    }
    return layouts.get(windowId);
  }

  function lifecycle(element) {
    renderControllers.get(element)?.abort();
    const controller = new AbortController();
    renderControllers.set(element, controller);
    return { signal: controller.signal };
  }

  function mountId(element) {
    if (!mountIds.has(element)) mountIds.set(element, `ccv-content-${nextMountId++}`);
    return mountIds.get(element);
  }

  function attr(value) {
    return esc(value);
  }

  function action(label, name, options = {}) {
    const { value = "", focus = name, disabled = false, extra = "" } = options;
    return `<button type="button" class="action-button ${extra}" data-content-action="${attr(name)}" data-value="${attr(value)}"
      data-focus="${attr(focus)}"${disabled ? " disabled" : ""}>${esc(label)}</button>`;
  }

  function metric(label, value, detail = "") {
    return `<div class="content-metric"><span class="muted">${esc(label)}</span><strong>${esc(value)}</strong>
      ${detail ? `<small>${esc(detail)}</small>` : ""}</div>`;
  }

  function table(label, headers, rows) {
    if (!rows.length) return `<p class="muted">没有符合当前筛选的记录。</p>`;
    return `<div class="table-scroll" tabindex="0" role="region" aria-label="${attr(label)}">
      <table class="small-table"><thead><tr>${headers.map((head) => `<th scope="col">${esc(head)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function segmented(group, values, current, label) {
    return `<div class="preset-list module-controls" role="group" aria-label="${attr(label)}">${values.map((value) =>
      `<button type="button" class="seg-button" aria-pressed="${value === current}" data-filter="${attr(group)}"
        data-value="${attr(value)}" data-focus="${attr(group + value)}">${esc(value)}</button>`).join("")}</div>`;
  }

  function search(group, value, label) {
    return `<label class="module-search"><span>${esc(label)}</span>
      <input type="search" data-query="${attr(group)}" data-focus="${attr(group)}" value="${attr(value)}"></label>`;
  }

  function ledger(data) {
    const rows = data.requests.map(([turn, model, input, cached, output, priced]) => {
      const price = priced ? ((input - cached) + cached * 0.25 + output * 4) / 1000000 : null;
      const saved = priced ? cached * 0.75 / 1000000 : null;
      return { turn, model, input, cached, output, price, saved };
    });
    return {
      rows,
      input: rows.reduce((sum, row) => sum + row.input, 0),
      cached: rows.reduce((sum, row) => sum + row.cached, 0),
      output: rows.reduce((sum, row) => sum + row.output, 0),
      total: rows.reduce((sum, row) => sum + (row.price ?? 0), 0),
      saved: rows.reduce((sum, row) => sum + (row.saved ?? 0), 0),
      unpriced: rows.filter((row) => row.price === null).length
    };
  }

  function overview(data, alias) {
    const used = data.trend.at(-1);
    const percent = (100 * used / data.cap).toFixed(1);
    const targets = [
      ["用户输入", data.userCount, "anatomy:用户"],
      ["文件操作", alias === "A" ? 4 : 2, "files"],
      ["工具调用", data.toolCount, "anatomy:工具"],
      ["终端命令", alias === "A" ? 3 : 1, "commands"],
      ["异动事件", events[alias].length, "events"],
      ["子代理", data.agents.length, "agents"]
    ];
    return `<div class="metric-row">${metric("最近占用", n(used), `${percent}%`)}
      ${metric("模型窗口", n(data.cap), "Token")}${metric("剩余空间", n(data.cap - used), "Token")}</div>
      <progress class="context-meter" max="${data.cap}" value="${used}" aria-label="最近上下文占用"></progress>
      <div class="module-controls context-links">${targets.map(([label, value, target]) =>
        action(`${label} ${value}`, "jump", { value: target, focus: `jump-${target}` })).join("")}</div>
      <div class="module-controls">${action("刷新样本", "refresh")}${action("模型设置", "view", { value: "models", focus: "go-models" })}</div>`;
  }

  function trend(data, filters, state) {
    const values = data.trend.map((value, index) =>
      filters.trend === "增量" && index > 0 ? value - data.trend[index - 1] : value);
    if (filters.trend === "增量") values[0] = 0;
    const maximum = Math.max(...values.map(Math.abs));
    const label = (index) => filters.trendUnit === "轮" ? `#${data.turn - values.length + 1 + index}` : `步 ${index + 1}`;
    return `${segmented("trend", ["总量", "增量"], filters.trend, "趋势口径")}
      ${segmented("trendUnit", ["轮", "步"], filters.trendUnit, "趋势粒度")}
      <div class="trend-bars" role="img" aria-label="${attr(values.map((value, index) => `${label(index)} ${n(value)} Token`).join("，"))}">
        ${values.map((value, index) => `<div class="trend-column">
          <span>${n(value)}</span><div class="trend-track"><i class="${value < 0 ? "down" : ""}" style="--bar-height:${Math.max(2, 100 * Math.abs(value) / maximum)}%"></i></div>
          <small>${label(index)}</small></div>`).join("")}
      </div>
      <details data-history${state.historyOpen ? " open" : ""}><summary>历史抽屉</summary>
        ${table("近期历史", ["位置", "占用 Token", "较前项变化"], data.trend.map((value, index) =>
          [label(index), n(value), index ? n(value - data.trend[index - 1]) : "—"]).reverse())}</details>`;
  }

  function anatomy(data, filters) {
    const total = data.trend.at(-1);
    const rows = [
      ["用户", "已观察到的用户输入", Math.round(total * 0.18)],
      ["工具", "文件与命令结果", Math.round(total * 0.29)],
      ["助手", "回复与摘要", Math.round(total * 0.17)],
      ["未知", "未归因的上下文", total - Math.round(total * 0.18) - Math.round(total * 0.29) - Math.round(total * 0.17)]
    ];
    let visible = rows.filter(([kind, label]) =>
      (filters.anatomy === "全部" || kind === filters.anatomy) && label.includes(filters.anatomyQuery));
    if (filters.anatomyView === "顺序切片") visible = [...visible].reverse();
    return `${segmented("anatomyView", ["分类树", "顺序切片"], filters.anatomyView, "解剖视图")}
      ${segmented("anatomy", ["全部", "用户", "工具", "助手", "未知"], filters.anatomy, "上下文分类")}
      ${search("anatomyQuery", filters.anatomyQuery, "搜索组成")}
      ${table("上下文组成估算", ["分类", "观测范围", "估算 Token"], visible.map(([kind, label, value]) => [kind, label, n(value)]))}
      <p class="muted">组成按可见条目估算。服务端未上报的部分计入未归因。</p>`;
  }

  function cardBody(id, data, alias, state) {
    const filters = state.filters;
    switch (id) {
      case "overview": return overview(data, alias);
      case "tokens": {
        const usage = ledger(data);
        return `<div class="metric-row">${metric("输入", n(usage.input))}${metric("其中缓存", n(usage.cached))}
          ${metric("输出", n(usage.output))}</div>
          <p>API 参考估价 <strong>${usd(usage.total)}</strong> · ${usage.unpriced} 笔未计价</p>
          ${action("查看单次请求费用", "jump", { value: "request-cost", focus: "go-request-cost" })}`;
      }
      case "timing": return `<div class="metric-row">
        ${metric("首段输出", `${data.timing[0]} s`)}${metric("流式阶段", `${data.timing[1]} s`)}${metric("回合总耗时", `${data.timing[2]} s`)}
        ${metric("输出速度", `${data.timing[3]} Token/s`)}</div>
        <p class="muted">客户端观测值。独立服务端排队时间未知。</p>
        ${action("打开速度对比", "navigate", { value: "speed", focus: "go-speed" })}`;
      case "trend": return trend(data, filters, state);
      case "anatomy": return anatomy(data, filters);
      case "trace": {
        const rows = [[`#${data.turn}`, "用户", "提交核对要求", "—"], [`#${data.turn}`, "工具", "检查工作副本", "0.31 s"],
          [`#${data.turn}`, "助手", "返回检查结果", `${data.timing[1]} s`]];
        return `${segmented("trace", ["全部", "用户", "工具", "助手"], filters.trace, "轨迹类型")}
          ${table("执行轨迹", ["回合", "来源", "可见条目", "耗时"], rows.filter((row) => filters.trace === "全部" || row[1] === filters.trace))}`;
      }
      case "events": return table("上下文异动", ["回合", "事件", "Δ Token", "说明"], events[alias]);
      case "files": {
        const rows = (alias === "A" ? files : files.slice(0, 2)).filter((entry) =>
          (filters.files === "全部" || entry.kind === filters.files) && entry.name.includes(filters.fileQuery));
        return `${segmented("files", ["全部", "读", "写", "搜", "图"], filters.files, "文件操作类型")}
          ${search("fileQuery", filters.fileQuery, "搜索示例文件")}
          ${table("文件雷达", ["操作", "示例路径", "回合", "记录时间"], rows.map((entry) =>
            [entry.kind, entry.name, `#${entry.turn - (alias === "B" ? 10 : 0)}`, entry.time]))}`;
      }
      case "commands": {
        const rough = (entry) => filters.commands === "全部" || filters.commands === entry.kind ||
          (filters.commands === "耗时长" && Number.parseFloat(entry.seconds) > 3);
        const rows = (alias === "A" ? commands : commands.slice(0, 1)).filter(rough);
        return `${segmented("commands", ["全部", "失败", "耗时长", "后台"], filters.commands, "命令筛选")}
          ${table("命令审计", ["回合", "模拟命令", "耗时", "状态"], rows.map((entry) =>
            [alias === "B" ? "#8" : entry.run, entry.text, entry.seconds, entry.kind]))}`;
      }
      case "agents": return data.agents.length
        ? table("已观察到的子代理", ["任务", "父会话 · 回合", "状态"], data.agents)
        : '<p class="muted">当前会话已完成采样，尚未观察到子代理。</p>';
      case "technical": return `<dl class="module-definition"><div><dt>模型窗口来源</dt><dd>样本事件 · ${n(data.cap)} Token</dd></div>
        <div><dt>上下文口径</dt><dd>最近一次观测，累计用量单列</dd></div><div><dt>服务端分项</dt><dd>未上报</dd></div></dl>
        <details><summary>附件覆盖</summary><p class="muted">${alias === "A" ? "1 项附件有可读样本，图像计量未知。" : "当前样本没有附件。"} </p>
        ${action("重新检查样本", "recheck")}</details>`;
      case "request-cost": {
        const usage = ledger(data);
        const share = 100 * usage.saved / (usage.total + usage.saved);
        const page = Math.min(Math.floor((usage.rows.length - 1) / 2), filters.costs);
        const rows = usage.rows.slice(page * 2, page * 2 + 2);
        return `<div class="metric-row">${metric("会话预估费用", usd(usage.total))}
          ${metric("缓存节省", usd(usage.saved), `已计价样本节省 ${share.toFixed(1)}%`)}${metric("未计价", `${usage.unpriced} 笔`)}</div>
          ${table("逐次请求费用", ["回合", "模型", "输入", "缓存", "输出", "估价"], rows.map((row) =>
            [`#${row.turn}`, row.model, n(row.input), n(row.cached), n(row.output), row.price === null ? "缺价" : usd(row.price)]))}
          <div class="module-controls cost-pages">
            ${action("上一页", "cost-page", { value: -1, focus: "cost-previous", disabled: page === 0 })}
            <span class="muted">${page + 1} / ${Math.ceil(usage.rows.length / 2)}</span>
            ${action("下一页", "cost-page", { value: 1, focus: "cost-next", disabled: (page + 1) * 2 >= usage.rows.length })}
          </div>
          <p class="muted">按示例 API 价表估算。金额为美元，订阅实付在费用设置单列。</p>`;
      }
      default: return "";
    }
  }

  const missing = {
    unknown: ["会话身份未知", "确认会话后显示该会话的读数。"],
    empty: ["还没有可用记录", "开始采集后，符合范围的记录会出现在这里。"],
    error: ["读取样本失败", "重试采集或查看本地诊断。"]
  };

  function renderCards(state, data, alias, scenario, prefix) {
    const visible = state.modules.filter((module) => module.visible);
    if (!visible.length) {
      return '<div class="workbench-empty"><strong>布局没有可见模块</strong><p class="muted">在「管理模块」开启一项，或选择一个布局。</p></div>';
    }
    const status = missing[scenario];
    if (status) {
      return `<div class="module-empty workbench-empty"><strong>${status[0]}</strong><p class="muted">${status[1]}</p>
        ${scenario === "error" ? action("查看诊断", "navigate", { value: "settings", focus: "go-diagnostics" }) : ""}</div>`;
    }
    return visible.map(({ id, wide }) => {
      const className = `module-card${wide ? " wide" : ""}${id === "overview" ? " lead" : ""}`;
      return `<article id="${prefix}-module-${id}" class="${className}" aria-labelledby="${prefix}-title-${id}" tabindex="-1" data-card="${id}">
        <header class="module-head"><h2 id="${prefix}-title-${id}">${moduleTitles[id]}</h2>${scenario === "stale" ? '<span class="badge">旧快照</span>' : ""}</header>
        <div class="module-body">${cardBody(id, data, alias, state)}</div></article>`;
    }).join("");
  }

  function renderManager(state) {
    const personal = state.personal.find((preset) => preset.key === state.selected);
    const position = personal ? state.personal.indexOf(personal) : -1;
    return `<details class="layout-manager"${state.managerOpen ? " open" : ""}>
      <summary data-focus="manager">管理模块 <span class="muted">${state.modules.filter((card) => card.visible).length} / ${modules.length}</span></summary>
      <div class="module-control-list">${state.modules.map((card, index) => `
        <div class="module-control-row" data-drop-module="${card.id}">
          <button type="button" draggable="true" class="action-button module-grip" data-drag-module="${card.id}"
            title="拖动调整顺序" aria-label="拖动${moduleTitles[card.id]}，或使用上移和下移">拖动</button>
          <label><input type="checkbox" data-module-visible="${card.id}" data-focus="visible-${card.id}"${card.visible ? " checked" : ""}> ${moduleTitles[card.id]}</label>
          <div class="module-controls">
            <label class="module-width"><span>宽度</span><select data-module-width="${card.id}" data-focus="width-${card.id}" aria-label="${moduleTitles[card.id]}宽度">
              <option value="1">单列</option><option value="2"${card.wide ? " selected" : ""}>跨两列</option></select></label>
            <button type="button" class="action-button" data-content-action="move" data-value="${card.id}:-1" data-focus="up-${card.id}"
              aria-label="上移${moduleTitles[card.id]}"${index === 0 ? " disabled" : ""}>上移</button>
            <button type="button" class="action-button" data-content-action="move" data-value="${card.id}:1" data-focus="down-${card.id}"
              aria-label="下移${moduleTitles[card.id]}"${index === state.modules.length - 1 ? " disabled" : ""}>下移</button>
          </div>
        </div>`).join("")}</div>
      <div class="preset-editor">
        <label>个人预设名称 <input type="text" maxlength="24" value="${attr(state.presetName)}" data-preset-name data-focus="preset-name"></label>
        <div class="module-controls">
          ${action("另存预设", "save-preset")}
          ${action("覆盖当前预设", "overwrite-preset", { disabled: !personal })}
          ${action("重命名", "rename-preset", { disabled: !personal })}
          ${action("删除", "delete-preset", { disabled: !personal })}
          ${action("前移预设", "move-preset", { value: -1, focus: "preset-up", disabled: position < 1 })}
          ${action("后移预设", "move-preset", { value: 1, focus: "preset-down", disabled: position < 0 || position === state.personal.length - 1 })}
          ${action("恢复会话总览", "reset-layout")}
        </div>
        <p class="muted" data-preset-feedback role="status"></p>
      </div>
    </details>`;
  }

  function focusAfterRender(element, active, selection) {
    if (!active) return;
    const candidates = Array.from(element.querySelectorAll("[data-focus]"));
    let node = candidates.find((item) => item.dataset.focus === active && !item.disabled);
    if (!node && /^(up|down)-/.test(active)) {
      const backup = active.replace(/^(up|down)-/, "visible-");
      node = candidates.find((item) => item.dataset.focus === backup);
    }
    if (!node && /^cost-(previous|next)$/.test(active)) {
      node = candidates.find((item) => /^cost-(previous|next)$/.test(item.dataset.focus) && !item.disabled);
    }
    if (!node) return;
    node.focus({ preventScroll: true });
    if (selection && typeof node.setSelectionRange === "function") node.setSelectionRange(...selection);
  }

  function copyModules(items) {
    return items.map((item) => ({ ...item }));
  }

  function workbenchTabs(view) {
    const tabs = [["context", "当前会话"], ["speed", "速度对比"], ["models", "模型设置"], ["accounts", "账号与共享池"]];
    return `<div class="preset-list workbench-tabs" role="group" aria-label="会话面板视图">${tabs.map(([id, label]) =>
      `<button type="button" class="seg-button" data-content-action="view" data-value="${id}" data-focus="view-${id}"
        aria-pressed="${view === id}">${esc(label)}</button>`).join("")}</div>`;
  }

  function workbenchSubview(state, data, alias, scenario) {
    if (state.view === "models") {
      const modes = ["默认", "固定预算", "动态跟随"].map((mode) =>
        `<option value="${mode}"${state.budgetMode === mode ? " selected" : ""}>${mode}</option>`).join("");
      return `<section class="module-card workbench-subview" aria-label="模型设置">
        <div class="module-body"><div class="metric-row">
          ${metric("已观察模型", missing[scenario] ? "未知" : "模型 A", `合成会话 ${alias}`)}
          ${metric("已上报窗口", missing[scenario] ? "未知" : `${n(data.cap)} Token`)}
          ${metric("模型硬上限", "未知")}</div>
          ${segmented("budgetScope", ["统一", "按模型"], state.budgetScope, "预算范围")}
          <div class="module-controls">
            <label class="module-search"><span>预算偏好</span><select data-budget-mode data-focus="budget-mode">${modes}</select></label>
            ${state.budgetMode === "固定预算" ? `<label class="module-search"><span>偏好 Token</span>
              <input type="number" min="1024" max="2000000" step="1" value="${attr(state.budgetValue)}"
              data-budget-value data-focus="budget-value" required></label>` : ""}
            ${action("保存偏好示例", "save-budget")}
          </div>
          <p class="muted" role="status">${state.budgetSaved || scenario === "restart" ? "已保存偏好 · 生效待核验" : "偏好独立于宿主已上报窗口。"}</p>
        </div></section>`;
    }
    return `<section class="module-card workbench-subview" aria-label="账号与共享池">
      <div class="module-body">${table("样本账号与额度池", ["账号", "额度池", "与当前模型关联"],
        [["示例账号", "默认池", "已关联（合成）"], ["示例账号", "扩展池", "未知"]])}
        <p class="muted">额度属于账号与池。仅有明确映射的模型显示共享池余额。</p>
        ${action("打开额度看板", "navigate", { value: "quota", focus: "go-quota" })}
      </div></section>`;
  }

  function renderWorkbench(element, options = {}) {
    const scope = lifecycle(element);
    const prefix = mountId(element);
    const state = getLayout(options.windowId ?? "A");
    const alias = (options.threadId ?? options.windowId) === "B" ? "B" : "A";
    const data = fixture[alias];
    const scenario = options.scenario ?? "ready";
    const initialTarget = options.focusModule === "CTX-25" ? "request-cost" : options.focusModule;
    const targetModule = state.modules.find((module) => module.id === initialTarget);
    if (targetModule) state.view = "context";
    let pulledModule = null;
    let notice = "";
    if (targetModule && !targetModule.visible) {
      notice = `${moduleTitles[initialTarget]}当前隐藏，可在「管理模块」开启。`;
      state.managerOpen = true;
    }

    function update() {
      const focused = document.activeElement;
      const active = element.contains(focused) ? focused.dataset.focus : null;
      const selection = active && focused.matches('input[type="search"], input[type="text"]')
        ? [focused.selectionStart, focused.selectionEnd] : null;
      const list = [...presets, ...state.personal];
      const workspace = `<div class="layout-bar">
        <div class="preset-list" role="group" aria-label="工作台布局">${list.map((preset) =>
          `<button type="button" class="seg-button" aria-pressed="${state.selected === preset.key}" data-content-action="preset"
            data-value="${attr(preset.key)}" data-focus="preset-${attr(preset.key)}">${esc(preset.title)}</button>`).join("")}</div>
        ${renderManager(state)}</div>
        ${notice ? `<p class="workbench-state" role="status">${esc(notice)}</p>` : ""}
        ${scenario === "stale" ? '<p class="workbench-state">显示上次成功采样的合成读数，采样时间 16:42:00。</p>' : ""}
        ${scenario === "restart" ? '<p class="workbench-state">设置变更待重启，自当前采样口径继续显示。</p>' : ""}
        <div class="card-grid">${renderCards(state, data, alias, scenario, prefix)}</div>`;
      element.innerHTML = workbenchTabs(state.view) + (state.view === "context" ? workspace : workbenchSubview(state, data, alias, scenario));
      focusAfterRender(element, active, selection);
    }

    function feedback(message) {
      const area = element.querySelector("[data-preset-feedback]");
      if (area) area.textContent = message;
      options.announce?.(message);
    }

    function choose(value) {
      const preset = [...presets, ...state.personal].find((item) => item.key === value);
      if (!preset) return;
      state.modules = preset.modules ? copyModules(preset.modules) : chosenLayout(preset);
      state.selected = value;
      state.presetName = preset.modules ? preset.title : "";
      notice = "";
      update();
      options.announce?.(`已应用${preset.title}`);
    }

    function move(source, target, absolute = false) {
      const from = state.modules.findIndex((module) => module.id === source);
      const to = absolute ? state.modules.findIndex((module) => module.id === target) : from + Number(target);
      if (from < 0 || to < 0 || to >= state.modules.length || from === to) return;
      const [module] = state.modules.splice(from, 1);
      state.modules.splice(to, 0, module);
      update();
      options.announce?.(`${moduleTitles[source]}已移至第 ${to + 1} 项`);
    }

    function jump(value) {
      const [id, highlighted] = value.split(":");
      const target = state.modules.find((module) => module.id === id);
      if (!target) return;
      if (!target.visible) {
        state.managerOpen = true;
        notice = moduleTitles[id] + "当前隐藏，可在「管理模块」开启。";
        update();
        element.querySelector('[data-drop-module="' + id + '"] input[type=checkbox]')?.focus();
        return;
      }
      if (highlighted && id === "anatomy") state.filters.anatomy = highlighted;
      update();
      const card = element.querySelector(`[data-card="${id}"]`);
      card?.focus();
      card?.scrollIntoView({ block: "nearest" });
      options.announce?.(`已定位${moduleTitles[id]}`);
    }

    function changePersonal(name, delta) {
      const current = state.personal.find((preset) => preset.key === state.selected);
      const proposed = state.presetName.trim();
      if ((name === "save-preset" || name === "rename-preset") && (!proposed ||
          [...presets, ...state.personal].some((preset) => preset.title === proposed && preset !== (name === "rename-preset" ? current : null)))) {
        feedback(proposed ? "这个名称已在使用。" : "先填写个人预设名称。");
        element.querySelector("[data-preset-name]")?.focus();
        return;
      }
      if (name === "save-preset") {
        const key = `personal-${crypto.randomUUID?.() ?? Date.now()}`;
        state.personal.push({ key, title: proposed, modules: copyModules(state.modules) });
        state.selected = key;
      } else if (current && name === "overwrite-preset") {
        current.modules = copyModules(state.modules);
      } else if (current && name === "rename-preset") {
        current.title = proposed;
      } else if (current && name === "delete-preset") {
        state.personal.splice(state.personal.indexOf(current), 1);
        choose("overview");
        return;
      } else if (current && name === "move-preset") {
        const from = state.personal.indexOf(current);
        const to = from + Number(delta);
        if (to < 0 || to >= state.personal.length) return;
        state.personal.splice(from, 1);
        state.personal.splice(to, 0, current);
      }
      update();
      feedback("已更新个人预设。");
    }

    element.addEventListener("click", (event) => {
      const filter = event.target.closest("[data-filter]");
      if (filter) {
        if (filter.dataset.filter === "budgetScope") {
          state.budgetScope = filter.dataset.value;
          state.budgetSaved = false;
        } else {
          state.filters[filter.dataset.filter] = filter.dataset.value;
        }
        update();
        return;
      }
      const button = event.target.closest("[data-content-action]");
      if (!button) return;
      const { contentAction: name, value } = button.dataset;
      switch (name) {
        case "view":
          if (value === "speed") { options.navigate?.("speed"); break; }
          state.view = value;
          update();
          focusAfterRender(element, `view-${value}`);
          break;
        case "save-budget": {
          const field = element.querySelector("[data-budget-value]");
          if (field && !field.reportValidity()) break;
          state.budgetSaved = true;
          update();
          options.announce?.("预算偏好示例已保存，生效待核验。");
          break;
        }
        case "preset": choose(value); break;
        case "move": { const [id, offset] = value.split(":"); move(id, offset); break; }
        case "reset-layout": choose("overview"); break;
        case "jump": jump(value); break;
        case "navigate": options.navigate?.(value); break;
        case "refresh": options.announce?.("合成样本已刷新。"); break;
        case "recheck": options.announce?.("已重新检查附件样本。"); break;
        case "cost-page": state.filters.costs += Number(value); update(); break;
        default: changePersonal(name, value);
      }
    }, scope);

    element.addEventListener("change", (event) => {
      const control = event.target;
      if (control.dataset.moduleVisible) {
        state.modules.find((module) => module.id === control.dataset.moduleVisible).visible = control.checked;
        if (control.dataset.moduleVisible === initialTarget && control.checked) notice = "";
        update();
      }
      if (control.dataset.moduleWidth) {
        state.modules.find((module) => module.id === control.dataset.moduleWidth).wide = control.value === "2";
        update();
      }
      if (control.dataset.budgetMode !== undefined) {
        state.budgetMode = control.value;
        state.budgetSaved = false;
        update();
      }
    }, scope);
    element.addEventListener("input", (event) => {
      const { dataset, value } = event.target;
      if (dataset.presetName !== undefined) state.presetName = value;
      if (dataset.budgetValue !== undefined) {
        state.budgetValue = value;
        state.budgetSaved = false;
      }
      if (dataset.query && !event.isComposing) { state.filters[dataset.query] = value; update(); }
    }, scope);
    element.addEventListener("compositionend", (event) => {
      const { dataset, value } = event.target;
      if (dataset.query) { state.filters[dataset.query] = value; update(); }
    }, scope);
    element.addEventListener("toggle", (event) => {
      if (!element.contains(event.target)) return;
      if (event.target.matches(".layout-manager")) state.managerOpen = event.target.open;
      if (event.target.matches("[data-history]")) state.historyOpen = event.target.open;
    }, { ...scope, capture: true });
    element.addEventListener("dragstart", (event) => {
      pulledModule = event.target.closest("[data-drag-module]")?.dataset.dragModule ?? null;
      if (pulledModule) event.dataTransfer.setData("text/plain", pulledModule);
    }, scope);
    element.addEventListener("dragover", (event) => {
      if (pulledModule && event.target.closest("[data-drop-module]")) event.preventDefault();
    }, scope);
    element.addEventListener("drop", (event) => {
      const target = event.target.closest("[data-drop-module]")?.dataset.dropModule;
      if (pulledModule && target) { event.preventDefault(); move(pulledModule, target, true); }
      pulledModule = null;
    }, scope);
    element.addEventListener("dragend", () => { pulledModule = null; }, scope);
    update();
    if (targetModule && !targetModule.visible) {
      element.querySelector("[data-focus=manager]")?.focus();
      options.announce?.(notice);
    } else if (targetModule) {
      element.querySelector(`[data-card="${targetModule.id}"]`)?.focus();
    }
  }

  const choice = (value, label) => [value, label];
  const settings = [
    { key: "appearance", title: "外观与停靠", fields: [
      ["theme", "主题", "跟随 Windows 或指定 Viewer 配色。", "select", [choice("system", "跟随系统"), choice("light", "浅色"), choice("dark", "深色")]],
      ["dock", "打开位置", "路线 B 的右侧辅助栏是 Viewer 自有浮层。", "select", [choice("popover", "顶栏浮层"), choice("side", "右侧辅助栏"), choice("page", "独立全页")]],
      ["openPage", "打开独立全页", "可以从全页返回聊天。", "button", "打开全页"],
      ["language", "Viewer 语言", "语言选择示例。宿主语言在「宿主语言与品牌」。", "select", [choice("zh-CN", "简体中文"), choice("zh-TW", "繁體中文"), choice("en", "English")]]
    ] },
    { key: "interaction", title: "交互", fields: [
      ["toolbar", "顶栏显示", "隐藏后可通过 Viewer 的恢复入口重新显示。", "select", [choice("auto", "随宽度"), choice("full", "完整"), choice("compact", "精简"), choice("hidden", "隐藏")]],
      ["ball", "显示悬浮圆球", "关闭后可在这里或顶栏菜单恢复。", "check"],
      ["outside", "点到外部时收起", "已固定的面板保留。", "check"],
      ["shortcut", "关闭面板", "按 Esc，焦点回到打开它的入口。", "read", "Esc"]
    ] },
    { key: "accounts", title: "账号与阈值", fields: [
      ["pool", "当前观测池", "样本只显示已有归属的额度池。", "read", "示例账号 · 默认池"],
      ["threshold", "低额度提示", "剩余额度到达阈值时提示。", "number", [5, 50, 5, "%"]],
      ["accountNotify", "显示提醒", "同一个额度周期内的重复提醒合并。", "check"],
      ["newAccount", "账号操作", "账号切换沿用 Codex 官方入口。", "read", "由 Codex 管理"]
    ] },
    { key: "host", title: "宿主语言与品牌", fields: [
      ["hostBrand", "识别到的宿主", "独立 Store 包样本。", "read", "OpenAI.Codex"],
      ["hostLanguage", "宿主界面语言", "以宿主实际界面为准。", "read", "系统默认"],
      ["hostName", "浮层标注", "只影响 Viewer 内部的宿主标签。", "select", [choice("full", "Codex"), choice("short", "缩短标签"), choice("hidden", "隐藏标签")]]
    ] },
    { key: "compact", title: "压缩与指令", fields: [
      ["restorePreview", "压缩后恢复预览", "预览合成上下文是否可恢复。", "check"],
      ["direction", "规则预览", "Viewer 只显示模拟配置效果。", "select", [choice("default", "宿主默认"), choice("concise", "简洁示例"), choice("detailed", "详细示例")]],
      ["pending", "生效状态", "已保存偏好与宿主实际状态分别显示。", "status"]
    ] },
    { key: "proxy", title: "代理", fields: [
      ["proxy", "代理地址示例", "填写协议与端口。输入仅留在当前原型。", "text", "http://127.0.0.1:8080"],
      ["bypass", "绕过列表", "使用逗号分隔主机名。", "text", "localhost, 127.0.0.1"],
      ["proxyCheck", "检查地址格式", "只校验输入形式。", "button", "检查格式"]
    ] },
    { key: "cost", title: "费用", fields: [
      ["estimate", "API 参考费率", "仅用于样本使用量的参考估价。", "read", "示例价表 · 美元"],
      ["plan", "订阅档位", "供本地记录订阅实付。", "select", [choice("unknown", "未填写"), choice("plus", "Plus 示例"), choice("pro", "Pro 示例")]],
      ["subscription", "实付金额", "示例美元金额，按账单周期填写。", "number", [0, 999, 0.01, "USD"]],
      ["missingPrice", "缺价处理", "缺少费率的请求保留明细。", "read", "列为未计价"]
    ] },
    { key: "updates", title: "更新", fields: [
      ["version", "当前界面版本", "此页用于 M0 交互审阅。", "read", "原型 · M0"],
      ["updateNotify", "启动时查看更新", "正式版仅提示，由用户确认安装。", "check"],
      ["updateChannel", "更新通道", "选择后可预览相应的状态。", "select", [choice("stable", "稳定"), choice("preview", "预览")]],
      ["updateCheck", "手动检查", "查看一次合成的更新检查结果。", "button", "检查更新"]
    ] },
    { key: "diagnostics", title: "本地数据与诊断", fields: [
      ["storage", "采样范围", "演示数据随页面关闭而释放。", "read", "仅内存"],
      ["connection", "当前连接", "连接状态与数据覆盖分开显示。", "status"],
      ["diagnosticPreview", "诊断信息", "查看版本、状态和来源摘要。", "button", "预览诊断"],
      ["clearFixture", "本地统计样本", "恢复本页的诊断预览状态。", "button", "重置预览"]
    ] }
  ];

  const preferences = {
    theme: "system", dock: "popover", language: "zh-CN", toolbar: "auto", ball: true, outside: true,
    threshold: 20, accountNotify: true, hostName: "full", restorePreview: false, direction: "default",
    proxy: "", bypass: "localhost, 127.0.0.1", plan: "unknown", subscription: "", updateNotify: false, updateChannel: "stable"
  };
  let settingPage = "appearance";
  const settingsFeedback = new Map();
  const connection = { ready: "样本已就绪", unknown: "未确认会话", empty: "已连接，无记录", stale: "上次快照已过期",
    error: "读取失败", restart: "待重启", pinned: "已固定会话" };

  function settingRow(field, scenario, prefix) {
    const [key, label, detail, type, meta] = field;
    const id = `${prefix}-setting-${key}`;
    let control;
    switch (type) {
      case "select":
        control = `<select id="${id}" data-setting="${key}">${meta.map(([value, name]) =>
          `<option value="${attr(value)}"${preferences[key] === value ? " selected" : ""}>${esc(name)}</option>`).join("")}</select>`;
        break;
      case "check":
        control = `<input id="${id}" type="checkbox" data-setting="${key}"${preferences[key] ? " checked" : ""}>`;
        break;
      case "text":
        control = `<input id="${id}" type="text" data-setting="${key}" value="${attr(preferences[key])}"
          placeholder="${attr(meta)}" spellcheck="false" autocomplete="off">`;
        break;
      case "number":
        control = `<div class="settings-input-unit"><input id="${id}" type="number" data-setting="${key}" min="${meta[0]}"
          max="${meta[1]}" step="${meta[2]}" value="${attr(preferences[key])}"><span>${esc(meta[3])}</span></div>`;
        break;
      case "button":
        control = `<button id="${id}" type="button" class="action-button" data-settings-action="${key}">${esc(meta)}</button>`;
        break;
      case "status":
        control = `<output id="${id}" class="badge">${key === "pending" && scenario !== "restart" ? "未变更" : (connection[scenario] ?? connection.ready)}</output>`;
        break;
      default:
        control = `<output id="${id}">${esc(meta)}</output>`;
    }
    return `<div class="settings-row"><div><label for="${id}">${esc(label)}</label><p class="muted">${esc(detail)}</p></div>${control}</div>`;
  }

  function renderSettings(element, options = {}) {
    const scope = lifecycle(element);
    const prefix = mountId(element);
    const scenario = options.scenario ?? "ready";
    if (options.theme) preferences.theme = options.theme;
    if (options.toolbar) preferences.toolbar = options.toolbar;
    if (typeof options.ballVisible === "boolean") preferences.ball = options.ballVisible;
    function update(focus = false) {
      const section = settings.find((section) => section.key === settingPage) ?? settings[0];
      element.innerHTML = `<div class="settings-shell"><nav class="settings-nav" aria-label="设置分类">${settings.map((item) =>
        `<button type="button" class="seg-button" data-settings-page="${item.key}" aria-pressed="${section.key === item.key}"
          ${section.key === item.key ? 'aria-current="true"' : ""}>${item.title}</button>`).join("")}</nav>
        <section class="settings-body" aria-labelledby="${prefix}-settings-section-title">
          <h2 id="${prefix}-settings-section-title">${section.title}</h2>
          ${section.fields.map((field) => settingRow(field, scenario, prefix)).join("")}
          <p class="settings-feedback" role="status">${esc(settingsFeedback.get(section.key) ?? "")}</p>
        </section></div>`;
      if (focus) element.querySelector(`[data-settings-page="${section.key}"]`)?.focus();
    }

    function message(text) {
      settingsFeedback.set(settingPage, text);
      element.querySelector(".settings-feedback").textContent = text;
      options.announce?.(text);
    }

    element.addEventListener("click", (event) => {
      const tab = event.target.closest("[data-settings-page]");
      if (tab) { settingPage = tab.dataset.settingsPage; update(true); return; }
      const action = event.target.closest("[data-settings-action]")?.dataset.settingsAction;
      if (!action) return;
      if (action === "openPage") {
        if (typeof options.allowOpenPage === "function") options.allowOpenPage();
        else message("当前通过顶栏浮层继续查看。");
      } else if (action === "proxyCheck") {
        let valid = false;
        try {
          const uri = new URL(preferences.proxy);
          valid = ["http:", "https:", "socks5:"].includes(uri.protocol) && Boolean(uri.hostname);
        } catch {}
        message(valid ? "地址格式有效。连接状态未测。" : "输入可以包含 http://、https:// 或 socks5:// 的完整地址。");
      } else if (action === "updateCheck") {
        message(scenario === "restart" ? "示例更新已准备，等待用户确认重启。" : "检查完成，当前原型没有待安装更新。");
      } else if (action === "diagnosticPreview") {
        message(`合成诊断 · M0 · ${connection[scenario] ?? connection.ready} · 来源为内存样本。`);
      } else if (action === "clearFixture") {
        message("已重置诊断预览。");
      }
    }, scope);
    element.addEventListener("input", (event) => {
      const control = event.target;
      const key = control.dataset.setting;
      if (key && control.type === "text") preferences[key] = control.value;
    }, scope);
    element.addEventListener("change", (event) => {
      const control = event.target;
      const key = control.dataset.setting;
      if (!key) return;
      if (!control.checkValidity()) { control.reportValidity(); return; }
      const value = control.type === "checkbox" ? control.checked : control.value;
      preferences[key] = value;
      if (key === "theme") options.setTheme?.(value);
      if (key === "toolbar") options.setToolbar?.(value);
      if (key === "ball") options.setBallVisible?.(value);
      if (key === "dock" && value === "page" && options.allowOpenPage === false) {
        message("已记住打开位置。当前窄窗可继续使用顶栏浮层。");
      } else {
        message("已更新当前原型的偏好。");
      }
    }, scope);
    update();
  }

  window.CCVContent = Object.freeze({ renderWorkbench, renderSettings });
})();
