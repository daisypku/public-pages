function textOf(node) {
  return (node?.textContent || "").replace(/\s+/g, " ").trim();
}

function firstByHeading(doc, selector, pattern) {
  return Array.from(doc.querySelectorAll(selector)).find((node) => pattern.test(textOf(node)));
}

function tableRows(table, limit = 6) {
  if (!table) return [];
  return Array.from(table.querySelectorAll("tr"))
    .slice(1, limit + 1)
    .map((row) => Array.from(row.querySelectorAll("td")).map(textOf))
    .filter((cells) => cells.length >= 2);
}

function renderMiniTable(target, rows, columns) {
  if (!target || !rows.length) return;
  target.innerHTML = rows
    .map((cells) => {
      const name = cells[0] || "";
      const value = cells[1] || "";
      const change = cells[2] || "";
      const changeClass = change.includes("-") ? "down" : change.includes("+") ? "up" : "";
      return `<div class="mini-row"><span>${name}</span><span>${value}</span><span class="${changeClass}">${change}</span></div>`;
    })
    .join("");
}

function shortPreview(text, limit) {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const prefix = chars.slice(0, limit - 1).join("");
  const sentence = prefix.match(/^.*[。！？!?]/u);
  if (sentence) return sentence[0];
  const boundary = prefix.search(/[，；、,;\s][^，；、,;\s]*$/u);
  return (boundary >= prefix.length / 2 ? prefix.slice(0, boundary) : prefix).trimEnd() + "…";
}

function extractConclusion(doc) {
  const labels = ["市场状态", "最强方向", "最弱方向", "今日策略"];
  // Only read labeled siblings in the report's opening market snapshot.
  const heading = firstByHeading(doc, "div > b, div > strong", /^市场状态[：:]?$/);
  const box = heading?.parentElement?.parentElement;
  if (!box) return [];

  const fields = new Map();
  for (const row of box.children) {
    if (row.querySelector(":scope > div")) continue;
    const match = textOf(row).match(/^[^\p{L}\p{N}]*(市场状态|最强方向|最弱方向|今日策略)\s*[：:]\s*(.+)$/u);
    if (!match) continue;
    const [, label, body] = match;
    if (fields.has(label)) continue;
    // The report separates its verdict from the rationale with an em dash.
    const brief = label.endsWith("方向")
      ? body.replace(/（[^（）]{8,}）/g, "").trim()
      : body.split(/\s*—+\s*/, 1)[0].trim();
    fields.set(label, shortPreview(brief || body, 44));
  }
  return labels.filter(label => fields.has(label)).map(label => [label, fields.get(label)]);
}

function renderConclusionLine([label, body]) {
  return `<p><strong>${label}</strong><span>${escapeHtml(body)}</span></p>`;
}

function extractLiquidity(doc) {
  const heading = firstByHeading(doc, "h4", /市场流动性|Liquidity/);
  const box = heading?.parentElement;
  if (!box) return [];
  return Array.from(box.children)
    .filter((child) => child.tagName === "DIV")
    .map(textOf)
    .filter(Boolean)
    .slice(0, 4);
}

function stripUnsafeNodes(root) {
  root.querySelectorAll("script, iframe, object, embed").forEach((node) => node.remove());
  root.querySelectorAll("*").forEach((node) => {
    Array.from(node.attributes).forEach((attribute) => {
      if (/^on/i.test(attribute.name)) node.removeAttribute(attribute.name);
    });
  });
}

function extractLiquidityChart(doc) {
  const heading = firstByHeading(doc, "h4", /市场流动性|Liquidity/);
  const box = heading?.parentElement;
  if (!box) return "";

  const wrapper = document.createElement("div");
  wrapper.className = "liquidity-chart";
  const stopPattern = /A股成交 Top 10|港股成交 Top 10|ETF资金风向/;

  for (const child of Array.from(box.children)) {
    if (child === heading) continue;
    const text = textOf(child);
    if (stopPattern.test(text)) break;
    if (!text) continue;
    wrapper.appendChild(child.cloneNode(true));
  }

  stripUnsafeNodes(wrapper);
  return wrapper.children.length ? wrapper.innerHTML : "";
}

const PODCAST_READER_URL = "https://daisypku.github.io/public-pages/pod2wiki-reader/index.html";

function absoluteUrl(value, base) {
  return new URL(value, base).href;
}

function podcastPreview(doc) {
  // A run contains multiple episodes. Never borrow another episode's summary.
  for (const heading of doc.querySelectorAll(".run-block h3")) {
    const title = textOf(heading);
    if (!title) continue;
    for (let node = heading.nextElementSibling; node; node = node.nextElementSibling) {
      if (node.matches("h2, h3, ul, ol, hr")) break;
      if (!node.matches("p")) continue;
      const line = textOf(node);
      if (/^(材料不足|正文不足|暂无摘要|状态\s*[：:]\s*未读)/.test(line)) break;
      if (!line || /^(?:来源|原链接|链接|状态|转录状态|发布时间|发布日期)\s*[：:]|^https?:\/\//i.test(line)) continue;
      const summary = line.replace(/^(?:内容摘要|摘要|概述)\s*[：:]\s*/, "");
      if (summary) return { title: shortPreview(title, 96), summary: shortPreview(summary, 120) };
    }
  }
  return null;
}

async function hydratePodcastBrief() {
  const coverEl = document.querySelector("#podcastCover");
  const statusEl = document.querySelector("#podcastStatus");
  const titleEl = document.querySelector("#podcastFirstTitle");
  const summaryEl = document.querySelector("#podcastFirstSummary");
  const linkEl = document.querySelector("#podcastLink");
  if (!coverEl || !statusEl || !titleEl || !summaryEl || !linkEl) return;

  try {
    const indexResponse = await fetch(PODCAST_READER_URL, { cache: "no-store" });
    if (!indexResponse.ok) throw new Error("podcast index not found");
    const indexHtml = await indexResponse.text();
    const indexDoc = new DOMParser().parseFromString(indexHtml, "text/html");
    const latestLink = indexDoc.querySelector(".digest-card a[href]");
    if (!latestLink) throw new Error("latest podcast link not found");

    const articleUrl = absoluteUrl(latestLink.getAttribute("href"), PODCAST_READER_URL);
    const articleResponse = await fetch(articleUrl, { cache: "no-store" });
    if (!articleResponse.ok) throw new Error("podcast article not found");
    const articleHtml = await articleResponse.text();
    const articleDoc = new DOMParser().parseFromString(articleHtml, "text/html");

    const cover = articleDoc.querySelector(".article-postcard img") || indexDoc.querySelector(".hero-art img");
    if (cover?.getAttribute("src")) {
      coverEl.src = absoluteUrl(cover.getAttribute("src"), articleUrl);
      coverEl.alt = cover.getAttribute("alt") || "每日播客简报封面";
    }

    const dateText = textOf(articleDoc.querySelector(".page-date")) || textOf(latestLink.querySelector(".card-date"));
    statusEl.textContent = dateText ? `${dateText} 更新` : "已更新";

    const preview = podcastPreview(articleDoc);
    titleEl.textContent = preview?.title || "";
    summaryEl.textContent = preview?.summary || "本期暂无可预览的摘要。";
    linkEl.href = articleUrl;
    linkEl.textContent = "阅读今日简报";
  } catch (error) {
    statusEl.textContent = "等待更新";
    summaryEl.textContent = "暂时无法读取摘要，请打开播客简报查看。";
  }
}
async function hydrateInvestmentBrief() {
  const titleEl = document.querySelector("#investmentTitle");
  const summaryEl = document.querySelector("#investmentSummary");
  const linkEl = document.querySelector("#investmentLink");
  const statusEl = document.querySelector("#investmentStatus");
  const dashboardEl = document.querySelector("#investmentDashboard");
  const conclusionEl = document.querySelector("#investmentConclusion");
  const indicesEl = document.querySelector("#investmentIndices");
  const commoditiesEl = document.querySelector("#investmentCommodities");
  const liquidityEl = document.querySelector("#investmentLiquidity");

  if (!titleEl || !summaryEl || !linkEl || !statusEl) return;

  try {
    const response = await fetch("daily/latest.json", { cache: "no-store" });
    if (!response.ok) throw new Error("latest not found");

    const latest = await response.json();
    titleEl.textContent = latest.title || "投资简报";
    summaryEl.textContent = "自动同步每日早晚报中的公开市场摘要。";
    linkEl.href = latest.url || "daily/";
    linkEl.textContent = "阅读全文";
    statusEl.textContent = latest.date || "已更新";

    if (!latest.url) return;

    const reportResponse = await fetch(latest.url, { cache: "no-store" });
    if (!reportResponse.ok) return;

    const reportHtml = await reportResponse.text();
    const doc = new DOMParser().parseFromString(reportHtml, "text/html");

    const conclusionLines = extractConclusion(doc);
    if (conclusionLines.length && conclusionEl) {
      conclusionEl.innerHTML = conclusionLines.map(renderConclusionLine).join("");
      summaryEl.hidden = true;
    }

    const indicesHeading = firstByHeading(doc, "h3", /核心指数/);
    const indicesRows = tableRows(indicesHeading?.parentElement?.querySelector("table"), 6);
    renderMiniTable(indicesEl, indicesRows);

    const commoditiesHeading = firstByHeading(doc, "h3", /大宗商品/);
    const commoditiesRows = tableRows(commoditiesHeading?.parentElement?.querySelector("table"), 4);
    renderMiniTable(commoditiesEl, commoditiesRows);

    const liquidityChart = extractLiquidityChart(doc);
    const liquidityLines = liquidityChart ? [] : extractLiquidity(doc);
    if (liquidityEl && liquidityChart) {
      liquidityEl.innerHTML = liquidityChart;
      liquidityEl.classList.add("has-chart");
    } else if (liquidityLines.length && liquidityEl) {
      liquidityEl.classList.remove("has-chart");
      liquidityEl.innerHTML = liquidityLines.map((line) => `<p>${line}</p>`).join("");
    }

    if (dashboardEl && (conclusionLines.length || indicesRows.length || commoditiesRows.length || liquidityLines.length)) {
      dashboardEl.hidden = false;
    }
  } catch (error) {
    statusEl.textContent = "等待更新";
  }
}

const SEMI_HEATMAP_URL = "https://daisypku.github.io/supply-chain-data/supply_chain_heatmap.json";
const SEMI_SECTORS = {
  raw_mat: "源头原材料",
  ccl: "覆铜板 CCL",
  pcb: "PCB",
  ic_sub: "IC载板/ABF",
  cowos: "先进封装",
  optical_chip: "光芯片/光器件",
  optical_mod: "光模块",
  optical_infra: "光纤/设备",
  glass: "玻璃基板",
};
const SEMI_SECTOR_ORDER = Object.keys(SEMI_SECTORS);

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function heatmapColor(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "#f1eadf";
  if (value >= 5) return "#c62828";
  if (value >= 2) return "#e53935";
  if (value >= 0.5) return "#ef5350";
  if (value > 0) return "#ffcdd2";
  if (value > -0.5) return "#c8e6c9";
  if (value > -2) return "#66bb6a";
  if (value > -5) return "#43a047";
  return "#2e7d32";
}

function isNeutralHeatmapTile(value) {
  return value === null || value === undefined || Number.isNaN(value) || Math.abs(value) < 0.5;
}

function formatPct(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return "--";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function renderSemiHeatmap(data) {
  const body = document.querySelector("#semiHeatmapBody");
  const time = document.querySelector("#semiHeatmapTime");
  if (!body || !time) return;

  time.textContent = data.updated ? `更新时间：${data.updated}` : "已同步最新热力图数据";

  const grouped = new Map();
  (data.stocks || []).forEach((stock) => {
    if (!stock.sector) return;
    if (!grouped.has(stock.sector)) grouped.set(stock.sector, []);
    grouped.get(stock.sector).push(stock);
  });

  const groups = SEMI_SECTOR_ORDER
    .filter((sector) => grouped.has(sector))
    .map((sector) => {
      const stocks = grouped
        .get(sector)
        .slice()
        .sort((a, b) => Math.abs(b.change_pct || 0) - Math.abs(a.change_pct || 0))
        .slice(0, 4);
      const tiles = stocks
        .map((stock) => {
          const change = stock.change_pct;
          const neutral = isNeutralHeatmapTile(change) ? " neutral" : "";
          return `<div class="semi-tile${neutral}" style="background:${heatmapColor(change)}" title="${escapeHtml(stock.name)} ${formatPct(change)}">
            <div class="semi-tile-name">${escapeHtml(stock.name)}</div>
            <div class="semi-tile-value">${formatPct(change)}</div>
          </div>`;
        })
        .join("");
      return `<section class="semi-group"><h3 class="semi-group-title">${SEMI_SECTORS[sector]}</h3><div class="semi-tile-grid">${tiles}</div></section>`;
    });

  body.innerHTML = groups.length ? groups.join("") : "<p>热力图数据等待更新。</p>";
}

async function hydrateSemiHeatmap() {
  const body = document.querySelector("#semiHeatmapBody");
  const time = document.querySelector("#semiHeatmapTime");
  if (!body || !time) return;

  try {
    const response = await fetch(SEMI_HEATMAP_URL, { cache: "no-store" });
    if (!response.ok) throw new Error("heatmap not found");
    const data = await response.json();
    renderSemiHeatmap(data);
  } catch (error) {
    time.textContent = "等待更新";
    body.innerHTML = "<p>产业链交易热力图暂时读取失败，可以打开项目查看完整页面。</p>";
  }
}
hydratePodcastBrief();
hydrateInvestmentBrief();
hydrateSemiHeatmap();
