import { $, list, action, notify } from "./client.js";
import {
  KIND,
  STOP,
  buildHandover,
  cardProgress,
  classifyStop,
  handBack,
  scanStop,
} from "./route.js";
import {
  STORE_KEY,
  claimCard,
  getDeviceId,
  getStopState,
  loadState,
  markStop,
  saveState,
  stopStateLabel,
  toVisits,
} from "./route-store.js";
import { SEED_VERSION_KEY, seedObservations } from "./seed-data.js";

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("field-notebook-v1", 1);
  request.onupgradeneeded = () =>
    request.result.createObjectStore("observations", { keyPath: "id" });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function records() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db
      .transaction("observations")
      .objectStore("observations")
      .getAll();
    request.onsuccess = () =>
      resolve(
        request.result.sort((a, b) => b.created.localeCompare(a.created)),
      );
    request.onerror = () => reject(request.error);
  });
}
async function store(row) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction("observations", "readwrite");
    tx.objectStore("observations").put(row);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("本机存储不可用"));
  });
}
async function clearRecords() {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction("observations", "readwrite");
    tx.objectStore("observations").clear();
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}
// 首次打开且本机无日志时播种封堤场景：P01 未签收到访 + P02 已完成到访。
async function ensureSeeded() {
  const existing = await records();
  if (existing.length > 0 || localStorage.getItem(SEED_VERSION_KEY)) return;
  for (const row of seedObservations()) await store(row);
  localStorage.setItem(SEED_VERSION_KEY, "1");
}

const draftKey = "field-notebook-draft";
let draft = { id: crypto.randomUUID(), point: null, siteCode: null };
try {
  Object.assign(draft, JSON.parse(localStorage.getItem(draftKey) || "{}"));
} catch {
  notify("未能恢复上次草稿", true);
}

let routeState = loadState();
let allRows = [];
let lastHandover = null;
const visits = () => toVisits(allRows);
const claimedCard = () =>
  routeState.cards.find((card) => card.cardId === routeState.claimedCardId) ||
  null;

function coordinates(point) {
  return point
    ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}（±${Math.round(point.accuracy)} 米）`
    : "尚未定位";
}
function formatTime(value) {
  return value ? new Date(value).toLocaleString() : "";
}
const KIND_LABEL = {
  [KIND.VISIT]: "本班要走",
  [KIND.RECHECK]: "需补查",
  [KIND.HANDBACK]: "交回记录",
};
const ACK_LABEL = { confirmed: "签收已回", pending: "签收未回" };

$("site").value = draft.site || "";
$("note").value = draft.note || "";
$("location").textContent = coordinates(draft.point);
function saveDraft() {
  draft.site = $("site").value;
  draft.note = $("note").value;
  try {
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}
$("form").addEventListener("input", saveDraft);
window.addEventListener("pagehide", saveDraft);
action($("locate"), "click", async () => {
  if (!navigator.geolocation)
    throw new Error("此设备无法定位，可以手工填写点位");
  const activeDraft = draft;
  const pos = await new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 10000,
      enableHighAccuracy: true,
    }),
  );
  if (activeDraft !== draft) return;
  draft.point = {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
  };
  $("location").textContent = coordinates(draft.point);
  saveDraft();
  notify("定位已加入草稿");
});

// ---------- 绕行卡 UI ----------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderUnclaimed(container) {
  const active = routeState.cards.filter((card) => card.status === "active");
  const closed = routeState.cards.filter((card) => card.status === "closed");
  for (const card of active) {
    const article = el("article", "route-card");
    article.append(
      el("h3", null, card.title),
      el("p", "muted", `替代原路线 ${card.replacesRouteId} · 共 ${card.stops.length} 站`),
      el("p", null, card.closureNotice || ""),
    );
    const stopList = el("ol", "stop-list compact");
    for (const stop of card.stops)
      stopList.append(
        el("li", null, `${stop.seq}. ${stop.code} ${stop.name}${stop.note ? `（${stop.note}）` : ""}`),
      );
    article.append(stopList);

    const crewInput = document.createElement("input");
    crewInput.type = "text";
    crewInput.maxLength = 40;
    crewInput.placeholder = "班次/队员名，例如：绕行二班";
    crewInput.setAttribute("aria-label", "班次或队员名称");
    const claim = el("button", null, "领取这张绕行卡");
    action(claim, "click", async () => {
      const result = claimCard(routeState, card.cardId, crewInput.value);
      if (!result.ok) throw new Error(result.message);
      routeState = result.state;
      draft.siteCode = null;
      saveDraft();
      renderAll();
      notify(`已领取「${card.title}」，从第 1 站开始逐站记录`);
    });
    const row = el("div", "controls");
    row.append(crewInput, claim);
    article.append(row);
    container.append(article);
  }
  for (const card of closed) {
    const article = el("article", "route-card closed");
    article.append(
      el("h3", null, card.title),
      el("p", "muted", `${card.closureReason || "已封路停用"} · 停用时间 ${formatTime(card.closedAt)}`),
    );
    container.append(article);
  }
}

function renderStop(card, stop) {
  const state = getStopState(routeState, card.cardId, stop.code);
  const classification = classifyStop(card, stop.code, visits());
  const article = el("article", `stop kind-${classification.kind}`);

  const head = el("div", "stop-head");
  const title = el("strong", null, `${stop.seq}. ${stop.code} ${stop.name}`);
  const badge = el("span", `badge kind-${classification.kind}`, KIND_LABEL[classification.kind]);
  const stateBadge = el(
    "span",
    `state state-${state.state}`,
    stopStateLabel(state.state),
  );
  head.append(title, badge, stateBadge);
  article.append(head);

  if (stop.note) article.append(el("p", "muted", stop.note));

  // 需补查的站：把老班那条未签收旧到访摆出来，提示不能凭屏幕记录跳过。
  if (classification.kind === KIND.RECHECK) {
    for (const old of classification.priorVisits) {
      article.append(
        el(
          "p",
          "warn",
          `旧到访 ${formatTime(old.happenedAt)} · ${ACK_LABEL[old.ackState]}（设备 ${old.deviceId || "未知"}）：必须实地补查，旧记录随清单交回领班`,
        ),
      );
    }
  }
  if (classification.kind === KIND.HANDBACK && state.state === STOP.PENDING) {
    article.append(
      el(
        "p",
        "muted",
        `老班已于 ${formatTime(classification.confirmedVisit.happenedAt)} 完成并签收，无需再走，交回记录即可`,
      ),
    );
  }

  if (state.state !== STOP.PENDING) {
    article.append(
      el("small", null, `${stopStateLabel(state.state)} · ${formatTime(state.at)} · 到访 ${state.visitId || "—"}`),
    );
    return article;
  }

  const actions = el("div", "controls");
  if (classification.kind === KIND.HANDBACK) {
    const button = el("button", null, `交回 ${stop.code} 记录`);
    action(button, "click", async () => {
      const result = handBack({
        card,
        siteCode: stop.code,
        visits: visits(),
        stopStates: routeState.stopStates,
        now: new Date().toISOString(),
      });
      if (!result.ok) throw new Error(result.message);
      markStop(routeState, card.cardId, stop.code, result.stopState);
      lastHandover = null;
      renderAll();
      notify(`${stop.code} 已按老班已签收记录交回，未重复计到访`);
    });
    actions.append(button);
  } else {
    const button = el("button", "secondary", `去 ${stop.code} 现场记录`);
    action(button, "click", () => {
      draft.siteCode = stop.code;
      saveDraft();
      renderStopSelect();
      if (!$("site").value.trim())
        $("site").value = `${stop.code} ${stop.name}`;
      saveDraft();
      $("form").scrollIntoView({ behavior: "smooth", block: "start" });
      $("note").focus();
      notify(
        classification.kind === KIND.RECHECK
          ? `${stop.code} 需补查：保存时须是本次实地到访`
          : `已选中 ${stop.code}，填写观察笔记后保存`,
      );
    });
    actions.append(button);
  }
  article.append(actions);
  return article;
}

function renderClaimed(container, card) {
  const progress = cardProgress(card, routeState.stopStates);
  const head = el("div", "route-head");
  head.append(
    el("h3", null, card.title),
    el(
      "p",
      "muted",
      `${card.crewId} · 本机 ${card.deviceId} · 替代 ${card.replacesRouteId}（已封路停用）`,
    ),
    el(
      "p",
      null,
      `进度 ${progress.done}/${progress.total}（实地到站 ${progress.checked} · 交回记录 ${progress.handedBack} · 未走到 ${progress.pending}）`,
    ),
  );
  const bar = el("div", "progress");
  const fill = el("span");
  fill.style.width = `${progress.total ? (progress.done / progress.total) * 100 : 0}%`;
  bar.append(fill);
  head.append(bar);
  container.append(head);

  const list2 = el("div");
  for (const stop of card.stops) list2.append(renderStop(card, stop));
  container.append(list2);

  const handoverButton = el("button", "secondary", "生成交回清单（含遗漏站）");
  action(handoverButton, "click", () => {
    lastHandover = buildHandover({
      card,
      stopStates: routeState.stopStates,
      visits: visits(),
      now: new Date().toISOString(),
    });
    renderHandover();
    downloadJson(
      `handover-${card.cardId}-${lastHandover.generatedAt.slice(0, 10)}.json`,
      lastHandover,
    );
    notify(
      lastHandover.summary.missed > 0
        ? `清单已生成：${lastHandover.summary.missed} 个遗漏站需交回领班`
        : "清单已生成，本站全部走完",
    );
  });
  container.append(handoverButton);
}

function renderHandover() {
  const box = $("handover-view");
  box.replaceChildren();
  if (!lastHandover) return;
  const h = lastHandover;
  const article = el("article", "handover");
  article.append(el("h3", null, "交回领班清单"));
  article.append(
    el(
      "p",
      null,
      `共 ${h.summary.total} 站：实地到站 ${h.summary.checked} · 交回记录 ${h.summary.handedBack} · 遗漏 ${h.summary.missed}；随附旧记录 ${h.returnedRecords.length} 条，其中 ${h.summary.pendingAckRecords} 条签收未回`,
    ),
  );
  if (h.missedStops.length) {
    const miss = el("p", "warn", "遗漏站：");
    article.append(miss);
    const ul = el("ul");
    for (const line of h.missedStops)
      ul.append(el("li", null, `${line.code} ${line.name}（第 ${line.seq} 站，未走到）`));
    article.append(ul);
  } else {
    article.append(el("p", "ok", "无遗漏站。"));
  }
  const pending = h.returnedRecords.filter((r) => r.ackState !== "confirmed");
  if (pending.length) {
    const ul = el("ul");
    for (const record of pending)
      ul.append(
        el(
          "li",
          "warn",
          `${record.siteCode} 旧到访 ${record.visitId}（${formatTime(record.happenedAt)}）签收未回，请领班追查`,
        ),
      );
    article.append(ul);
  }
  box.append(article);
}

function renderRoute() {
  const container = $("route-view");
  container.replaceChildren();
  const card = claimedCard();
  if (!card) renderUnclaimed(container);
  else renderClaimed(container, card);
}

function renderStopSelect() {
  const select = $("stop-select");
  const card = claimedCard();
  select.innerHTML = "";
  select.append(new Option("不关联路线（自由记录）", ""));
  if (!card) {
    select.disabled = true;
    select.value = "";
    return;
  }
  select.disabled = false;
  for (const stop of card.stops) {
    const state = getStopState(routeState, card.cardId, stop.code);
    const option = new Option(
      `${stop.code} ${stop.name}（${stopStateLabel(state.state)}）`,
      stop.code,
    );
    if (state.state !== STOP.PENDING) option.disabled = true;
    select.append(option);
  }
  select.value = draft.siteCode || "";
}
$("stop-select").addEventListener("change", (event) => {
  const card = claimedCard();
  const code = event.target.value;
  draft.siteCode = code || null;
  if (card && code) {
    const stop = card.stops.find((item) => item.code === code);
    if (stop && !$("site").value.trim()) $("site").value = `${stop.code} ${stop.name}`;
  }
  saveDraft();
});

function renderAll() {
  renderRoute();
  renderStopSelect();
  renderHandover();
}

function downloadJson(filename, data) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- 本机日志 ----------
async function refresh() {
  allRows = await records();
  list(
    allRows,
    (node, row) => {
      const title = document.createElement("strong"),
        text = document.createElement("p"),
        meta = document.createElement("small");
      if (row.siteCode) {
        const chip = el("span", `chip ack-${row.ackState || "pending"}`, row.siteCode);
        node.append(chip);
      }
      title.textContent = row.site;
      text.textContent = row.note;
      const ack = row.ackState ? ` · ${ACK_LABEL[row.ackState] || row.ackState}` : "";
      const cardRef = row.sourceCardId ? ` · 归属 ${row.sourceCardId}` : "";
      meta.textContent = `${formatTime(row.created)} · ${coordinates(row.point)}${ack}${cardRef}`;
      node.append(title, text, meta);
    },
    "本机尚无观察记录。",
  );
}

action($("form"), "submit", async () => {
  saveDraft();
  if (!draft.site.trim() || !draft.note.trim())
    throw new Error("请填写点位和笔记");
  const card = claimedCard();
  const siteCode = draft.siteCode || null;
  const now = new Date().toISOString();

  const row = {
    ...draft,
    siteCode,
    created: now,
    happenedAt: now,
    crewId: card?.crewId || null,
    deviceId: getDeviceId(),
    ackState: "pending",
    sourceCardId: null,
  };

  if (card && siteCode) {
    // 先走领域规则：停用卡、重复到访、漏补查等情况在这里被拦下，不会写进本机日志。
    const result = scanStop({
      card,
      siteCode,
      visit: toVisits([row])[0],
      visits: visits(),
      stopStates: routeState.stopStates,
      now,
    });
    if (!result.ok) throw new Error(result.message);
    row.visitId = row.id;
    row.sourceCardId = result.visit.sourceCardId;
    await store(row);
    markStop(routeState, card.cardId, siteCode, result.stopState);
    lastHandover = null;
    notify(
      result.kind === KIND.RECHECK
        ? `${siteCode} 补查到站已记录，旧的未签收到访随清单交回`
        : `${siteCode} 到站已记录并归属本绕行卡`,
    );
  } else {
    await store(row);
    notify("已保存在这台设备（未关联路线卡）");
  }

  draft = { id: crypto.randomUUID(), point: null, siteCode: null };
  $("form").reset();
  $("location").textContent = coordinates(null);
  saveDraft();
  await refresh();
  renderAll();
});

action($("export"), "click", async () => {
  downloadJson("field-notebook.json", await records());
});

action($("reset-demo"), "click", async () => {
  if (!window.confirm("清空本机日志、草稿和绕行卡状态，恢复封堤演示数据？"))
    return;
  await clearRecords();
  localStorage.removeItem(draftKey);
  localStorage.removeItem(STORE_KEY);
  localStorage.removeItem(SEED_VERSION_KEY);
  location.reload();
});

ensureSeeded()
  .then(async () => {
    await refresh();
    routeState = loadState();
    if (draft.siteCode && !claimedCard()) draft.siteCode = null;
    renderAll();
  })
  .catch((error) => notify(error.message, true));

if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .catch(() => notify("离线启动未就绪，请联网重开一次", true));
