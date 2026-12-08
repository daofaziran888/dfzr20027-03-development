// 封堤场景的示例数据：原路线被封、绕行卡可领，老班留下一条签收未回的 P01 到访
// 和一条已完成的 P02 到访。首次打开且本机没有观察记录时播种，之后不再覆盖。

export const SEED_VERSION_KEY = "field-notebook:seed:v1";

// 封路前的原路线：已停用，重发也不允许再往这张卡上记站。
const ORIGINAL_CARD = {
  cardId: "CARD-ORIG-07",
  routeId: "ROUTE-ORIG-07",
  replacesRouteId: null,
  title: "堤岸原路线（封路停用）",
  status: "closed",
  issuedAt: "2026-12-01T07:30:00.000Z",
  crewId: null,
  deviceId: null,
  closedAt: "2026-12-05T22:10:00.000Z",
  closureReason: "封堤施工，P01 路口封闭，车辆与巡查员无法通行",
  stops: [
    { seq: 1, code: "P01", name: "南坡一号点", note: "封路口内侧" },
    { seq: 2, code: "P02", name: "南坡二号点", note: "" },
    { seq: 3, code: "P03", name: "旧路三号点", note: "" },
    { seq: 4, code: "P04", name: "旧路四号点", note: "" },
  ],
};

// 领班把 P01、P02 从原路线调到这张可通行的绕行卡，其余站绕行可达。
const DETOUR_CARD = {
  cardId: "CARD-DETOUR-07",
  routeId: "ROUTE-DETOUR-07",
  replacesRouteId: "ROUTE-ORIG-07",
  title: "封堤绕行卡 · 南坡段",
  status: "active",
  issuedAt: "2026-12-06T00:20:00.000Z",
  crewId: null,
  deviceId: null,
  closureNotice:
    "原路线 P01 路口封堤，按本卡逐站绕行；旧路进不去，不要走到旧路才折返。",
  stops: [
    { seq: 1, code: "P03", name: "旧路三号点", note: "绕行第一站，从便道进入" },
    { seq: 2, code: "P01", name: "南坡一号点", note: "封路口改由堤顶便道抵达" },
    { seq: 3, code: "P02", name: "南坡二号点", note: "" },
    { seq: 4, code: "P04", name: "旧路四号点", note: "绕行末站" },
  ],
};

export const SEED_CARDS = [ORIGINAL_CARD, DETOUR_CARD];

// 老班封路前存在本机的两条到访（IndexedDB observations 行）。
export const SEED_OBSERVATIONS = [
  {
    id: "seed-visit-p01",
    visitId: "VISIT-P01-OLD",
    siteCode: "P01",
    site: "P01 南坡一号点",
    note: "封路前到场初查，堤顶暂未发现渗漏；提交后未等到签收响应。",
    point: { lat: 23.12901, lon: 113.26418, accuracy: 12 },
    created: "2026-12-05T20:42:00.000Z",
    happenedAt: "2026-12-05T20:42:00.000Z",
    ackState: "pending", // 签收响应没有回来
    sourceCardId: null, // 尚未归属任何班次
    fromRouteId: "ROUTE-ORIG-07",
    crewId: "crew-old",
    deviceId: "device-old-01",
  },
  {
    id: "seed-visit-p02",
    visitId: "VISIT-P02-DONE",
    siteCode: "P02",
    site: "P02 南坡二号点",
    note: "封路前检查完成，沙袋与照明均正常，签收已确认。",
    point: { lat: 23.12477, lon: 113.27055, accuracy: 9 },
    created: "2026-12-05T21:05:00.000Z",
    happenedAt: "2026-12-05T21:05:00.000Z",
    ackState: "confirmed",
    sourceCardId: "CARD-ORIG-07",
    fromRouteId: "ROUTE-ORIG-07",
    crewId: "crew-old",
    deviceId: "device-old-01",
  },
];

export function seedCards() {
  return JSON.parse(JSON.stringify(SEED_CARDS));
}

export function seedObservations() {
  return JSON.parse(JSON.stringify(SEED_OBSERVATIONS));
}
