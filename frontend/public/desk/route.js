// 绕行卡领域逻辑（纯函数）：站别分类、到访归属、交回清单。
// 不接触 DOM 与存储，输入均为普通对象，便于单元测试与离线复用。
//
// 到访（visit）形状：
//   { visitId, siteCode, crewId, deviceId, happenedAt,
//     location: {lat, lon, accuracy}|null,
//     ackState: 'confirmed'|'pending',   // 签收响应是否回来
//     sourceCardId: string|null }        // 已归属于哪张路线卡
// 路线卡（card）形状：
//   { cardId, routeId, status: 'active'|'closed', issuedAt,
//     crewId, deviceId, stops: [{ seq, code, name, note? }] }
// 站状态（stopStates）：{ [cardId]: { [siteCode]: { state, visitId, at } } }

export const STOP = Object.freeze({
  PENDING: "pending", // 还没走到
  CHECKED: "checked", // 本班实地到站并记录
  HANDED_BACK: "handed-back", // 老班已完成，记录已交回
});

export const KIND = Object.freeze({
  VISIT: "visit", // 本次要走的站，无任何旧记录
  RECHECK: "recheck", // 有旧到访但签收未回，必须实地补查
  HANDBACK: "handback", // 老班已签收完成，只需交回记录
});

export const RouteError = Object.freeze({
  CARD_CLOSED: "CARD_CLOSED",
  SITE_NOT_ON_CARD: "SITE_NOT_ON_CARD",
  STOP_CLOSED: "STOP_CLOSED",
  VISIT_SITE_MISMATCH: "VISIT_SITE_MISMATCH",
  VISIT_ALREADY_ATTRIBUTED: "VISIT_ALREADY_ATTRIBUTED",
  STOP_REQUIRES_HANDBACK: "STOP_REQUIRES_HANDBACK",
  STOP_REQUIRES_INSPECTION: "STOP_REQUIRES_INSPECTION",
  NO_CONFIRMED_RECORD: "NO_CONFIRMED_RECORD",
});

export const ERROR_MESSAGES = Object.freeze({
  [RouteError.CARD_CLOSED]: "该路线卡已封路停用，请领取绕行卡后再记录",
  [RouteError.SITE_NOT_ON_CARD]: "这个站不在当前路线卡上，不能计入本班次",
  [RouteError.STOP_CLOSED]: "该站已关闭，不能重复记录",
  [RouteError.VISIT_SITE_MISMATCH]: "到访记录与所选站不一致",
  [RouteError.VISIT_ALREADY_ATTRIBUTED]:
    "同一次到访已计入班次记录，不能重复归属",
  [RouteError.STOP_REQUIRES_HANDBACK]:
    "该站老班已完成签收，请走「交回记录」，不要重复到访",
  [RouteError.STOP_REQUIRES_INSPECTION]:
    "旧记录尚未签收，必须实地补查后才能关闭本站",
  [RouteError.NO_CONFIRMED_RECORD]: "没有可交回的已签收记录",
});

function fail(code) {
  return { ok: false, code, message: ERROR_MESSAGES[code] };
}

export function findStop(card, siteCode) {
  return card.stops.find((stop) => stop.code === siteCode) || null;
}

// 只认领卡之前的记录为「旧记录」，本班领卡后产生的到访不改变分类。
export function priorVisitsFor(card, siteCode, visits) {
  return visits
    .filter(
      (visit) =>
        visit.siteCode === siteCode && visit.happenedAt < card.issuedAt,
    )
    .sort((a, b) => a.happenedAt.localeCompare(b.happenedAt));
}

// 三分类：已签收 -> 交回记录；有未签收旧到访 -> 需补查；什么都没有 -> 本班要走。
export function classifyStop(card, siteCode, visits) {
  const stop = findStop(card, siteCode);
  if (!stop) {
    return {
      kind: null,
      stop: null,
      priorVisits: [],
      confirmedVisit: null,
    };
  }
  const priorVisits = priorVisitsFor(card, siteCode, visits);
  const confirmedVisit =
    priorVisits.find((visit) => visit.ackState === "confirmed") || null;
  if (confirmedVisit) {
    return { kind: KIND.HANDBACK, stop, priorVisits, confirmedVisit };
  }
  if (priorVisits.length > 0) {
    return {
      kind: KIND.RECHECK,
      stop,
      priorVisits,
      confirmedVisit: null,
    };
  }
  return { kind: KIND.VISIT, stop, priorVisits: [], confirmedVisit: null };
}

function closedStopState(card, siteCode, stopStates) {
  const current = stopStates[card.cardId]?.[siteCode];
  return current && current.state !== STOP.PENDING ? current : null;
}

// 到站扫描：把一次新到访记到卡上。任何一条防线不过都拒绝，保证不重算、不漏站。
export function scanStop({ card, siteCode, visit, visits, stopStates, now }) {
  if (card.status === "closed") return fail(RouteError.CARD_CLOSED);
  if (!findStop(card, siteCode)) return fail(RouteError.SITE_NOT_ON_CARD);
  if (closedStopState(card, siteCode, stopStates))
    return fail(RouteError.STOP_CLOSED);
  if (!visit || visit.siteCode !== siteCode)
    return fail(RouteError.VISIT_SITE_MISMATCH);

  // 同一次到访只能归属一次：只要已经挂在任何一张卡上（含本卡），重扫一律拦下，
  // 重发原路线再扫同一个到访也走不通。
  const reused = visits.find(
    (row) => row.visitId === visit.visitId && row.sourceCardId,
  );
  if (reused) return fail(RouteError.VISIT_ALREADY_ATTRIBUTED);

  const classification = classifyStop(card, siteCode, visits);
  if (classification.kind === KIND.HANDBACK)
    return fail(RouteError.STOP_REQUIRES_HANDBACK);

  const stopState = {
    state: STOP.CHECKED,
    visitId: visit.visitId,
    at: now,
    classifiedAs: classification.kind,
  };
  return {
    ok: true,
    stopState,
    visit: { ...visit, sourceCardId: card.cardId },
    kind: classification.kind,
    // 未签收的旧到访不丢弃，随交回清单一并还给领班追查。
    pendingPriorVisits: classification.priorVisits.filter(
      (row) => row.ackState !== "confirmed",
    ),
  };
}

// 交回记录：只允许用于「老班已签收」的站；需补查/空白站不能凭屏幕旧记录交差。
export function handBack({ card, siteCode, visits, stopStates, now }) {
  if (card.status === "closed") return fail(RouteError.CARD_CLOSED);
  if (!findStop(card, siteCode)) return fail(RouteError.SITE_NOT_ON_CARD);
  if (closedStopState(card, siteCode, stopStates))
    return fail(RouteError.STOP_CLOSED);

  const classification = classifyStop(card, siteCode, visits);
  if (classification.kind !== KIND.HANDBACK)
    return fail(RouteError.STOP_REQUIRES_INSPECTION);

  return {
    ok: true,
    stopState: {
      state: STOP.HANDED_BACK,
      visitId: classification.confirmedVisit.visitId,
      at: now,
      classifiedAs: KIND.HANDBACK,
    },
  };
}

export function cardProgress(card, stopStates) {
  const states = stopStates[card.cardId] || {};
  let checked = 0;
  let handedBack = 0;
  for (const stop of card.stops) {
    const state = states[stop.code]?.state;
    if (state === STOP.CHECKED) checked += 1;
    else if (state === STOP.HANDED_BACK) handedBack += 1;
  }
  const done = checked + handedBack;
  return {
    total: card.stops.length,
    checked,
    handedBack,
    done,
    pending: card.stops.length - done,
  };
}

// 交回领班的清单：实际走到的站、交回的记录、遗漏站，全部可追溯。
export function buildHandover({ card, stopStates, visits, now }) {
  const states = stopStates[card.cardId] || {};
  const lines = card.stops.map((stop) => {
    const state = states[stop.code];
    return {
      seq: stop.seq,
      code: stop.code,
      name: stop.name,
      note: stop.note || "",
      state: state?.state || STOP.PENDING,
      visitId: state?.visitId || null,
      at: state?.at || null,
    };
  });

  const onCard = new Set(card.stops.map((stop) => stop.code));
  // 老班留在本机的旧记录（含签收未回的）原样交回，标明来源设备与签收状态。
  const returnedRecords = visits
    .filter(
      (visit) =>
        onCard.has(visit.siteCode) &&
        visit.happenedAt < card.issuedAt &&
        visit.sourceCardId !== card.cardId,
    )
    .map((visit) => ({
      visitId: visit.visitId,
      siteCode: visit.siteCode,
      crewId: visit.crewId || null,
      deviceId: visit.deviceId || null,
      happenedAt: visit.happenedAt,
      ackState: visit.ackState,
      location: visit.location || null,
      sourceCardId: visit.sourceCardId || null,
    }));

  const checkedStops = lines.filter((line) => line.state === STOP.CHECKED);
  const handedBackStops = lines.filter(
    (line) => line.state === STOP.HANDED_BACK,
  );
  const missedStops = lines.filter((line) => line.state === STOP.PENDING);

  return {
    cardId: card.cardId,
    routeId: card.routeId,
    replacesRouteId: card.replacesRouteId || null,
    crewId: card.crewId || null,
    deviceId: card.deviceId || null,
    generatedAt: now,
    lines,
    checkedStops,
    handedBackStops,
    missedStops,
    returnedRecords,
    summary: {
      total: lines.length,
      checked: checkedStops.length,
      handedBack: handedBackStops.length,
      missed: missedStops.length,
      pendingAckRecords: returnedRecords.filter(
        (record) => record.ackState !== "confirmed",
      ).length,
    },
  };
}
