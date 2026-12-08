// 绕行卡本地持久化（localStorage）与观察记录适配器。
// 观察日志仍存 IndexedDB；卡、领卡状态、逐站状态存 localStorage，离线可重开。

import { STOP } from "./route.js";
import { seedCards } from "./seed-data.js";

export const STORE_KEY = "field-notebook:route-store:v1";
export const DEVICE_KEY = "field-notebook:device-id";

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id =
      "device-" +
      crypto.randomUUID().slice(0, 8) +
      "-" +
      new Date().toISOString().slice(0, 10);
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

function blankState() {
  return {
    cards: seedCards(),
    claimedCardId: null,
    crewId: "",
    deviceId: getDeviceId(),
    stopStates: {},
  };
}

export function loadState() {
  let state;
  try {
    state = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
  } catch {
    state = null;
  }
  if (!state || !Array.isArray(state.cards)) {
    state = blankState();
    saveState(state);
  }
  if (!state.deviceId) {
    state.deviceId = getDeviceId();
    saveState(state);
  }
  return state;
}

export function saveState(state) {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}

export function resetState() {
  const state = blankState();
  saveState(state);
  return state;
}

export function claimCard(state, cardId, crewId) {
  const card = state.cards.find((item) => item.cardId === cardId);
  if (!card) return { ok: false, message: "路线卡不存在" };
  if (card.status !== "active")
    return { ok: false, message: "该路线卡已停用，不能领取" };
  card.crewId = (crewId || "").trim() || "绕行班";
  card.deviceId = state.deviceId;
  state.claimedCardId = cardId;
  saveState(state);
  return { ok: true, card, state };
}

// 观察日志行 -> 领域到访对象，供 route.js 的纯函数使用。
export function toVisit(row) {
  return {
    visitId: row.visitId || row.id,
    siteCode: row.siteCode || null,
    crewId: row.crewId || null,
    deviceId: row.deviceId || null,
    happenedAt: row.happenedAt || row.created,
    location: row.point || null,
    // 本机保存即视为「签收响应未回」，除非数据里另有已确认标记。
    ackState: row.ackState === "confirmed" ? "confirmed" : "pending",
    sourceCardId: row.sourceCardId || null,
  };
}

export function toVisits(rows) {
  return rows.map(toVisit);
}

export function markStop(state, cardId, siteCode, stopState) {
  if (!state.stopStates[cardId]) state.stopStates[cardId] = {};
  state.stopStates[cardId][siteCode] = stopState;
  saveState(state);
}

export function getStopState(state, cardId, siteCode) {
  return state.stopStates[cardId]?.[siteCode] || { state: STOP.PENDING };
}

export function stopStateLabel(stateValue) {
  switch (stateValue) {
    case STOP.CHECKED:
      return "已到站";
    case STOP.HANDED_BACK:
      return "已交回";
    default:
      return "未走到";
  }
}
