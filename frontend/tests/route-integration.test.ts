/**
 * 跨层集成：模拟 main.js 的保存链路（领域规则 -> 观察行形态 -> 存储读回 -> 交回），
 * 用最小内存桩替代浏览器存储，不依赖 DOM。
 */
import { describe, expect, it } from 'vitest'
import {
  KIND,
  buildHandover,
  handBack,
  scanStop,
} from '../public/desk/route.js'
import {
  claimCard,
  loadState,
  markStop,
  toVisit,
  toVisits,
} from '../public/desk/route-store.js'
import { SEED_OBSERVATIONS, seedObservations } from '../public/desk/seed-data.js'

function installMemoryStorage() {
  const map = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
    },
    configurable: true,
    writable: true,
  })
}

// 模拟 IndexedDB observations 表（main.js 中观察行的实际落盘形态）。
function memoryTable() {
  const rows = new Map<string, any>()
  return {
    put: (row: any) => rows.set(row.id, row),
    all: () => [...rows.values()],
  }
}

describe('保存链路集成：领域规则与观察行形态一致', () => {
  it('补查 P01 与交回 P02 后重读，分类与归属保持正确', () => {
    installMemoryStorage()
    const table = memoryTable()
    for (const seed of seedObservations()) table.put(seed)

    let state = loadState()
    const claim = claimCard(state, 'CARD-DETOUR-07', '绕行二班')
    expect(claim.ok).toBe(true)
    state = claim.state
    const card = claim.card

    // 模拟队员在 P01 现场保存观察（main.js 提交处理器里的行构造）。
    const now = '2026-12-08T02:00:00.000Z'
    const draftRow = {
      id: crypto.randomUUID(),
      point: { lat: 23.13, lon: 113.26, accuracy: 8 },
      site: 'P01 南坡一号点',
      note: '堤顶便道抵达，复测无渗漏',
      siteCode: 'P01',
      created: now,
      happenedAt: now,
      crewId: card.crewId,
      deviceId: state.deviceId,
      ackState: 'pending',
      sourceCardId: null,
    }

    const result = scanStop({
      card,
      siteCode: 'P01',
      visit: toVisits([draftRow])[0],
      visits: toVisits(table.all()),
      stopStates: state.stopStates,
      now,
    })
    expect(result.ok).toBe(true)
    expect(result.kind).toBe(KIND.RECHECK)

    draftRow.visitId = draftRow.id
    draftRow.sourceCardId = result.visit.sourceCardId
    table.put(draftRow)
    markStop(state, card.cardId, 'P01', result.stopState)

    // P02 交回：使用读回后的全部观察行重新计算，状态不依赖内存残留。
    const reloaded = loadState()
    const reloadedVisits = toVisits(table.all())
    const handback = handBack({
      card,
      siteCode: 'P02',
      visits: reloadedVisits,
      stopStates: reloaded.stopStates,
      now: '2026-12-08T03:00:00.000Z',
    })
    expect(handback.ok).toBe(true)
    markStop(reloaded, card.cardId, 'P02', handback.stopState)

    const handover = buildHandover({
      card,
      stopStates: reloaded.stopStates,
      visits: reloadedVisits,
      now: '2026-12-08T04:00:00.000Z',
    })

    // 新到访与老班到访在同一张表里共存，但 P01 只有一条归属于绕行卡的新记录。
    const p01Rows = table.all().filter((r) => r.siteCode === 'P01')
    expect(p01Rows).toHaveLength(2)
    const attributed = p01Rows.filter((r) => r.sourceCardId === card.cardId)
    expect(attributed).toHaveLength(1)
    expect(attributed[0].visitId).toBe(draftRow.id)
    // 老班那条未签收记录保持未归属，随清单交回。
    const old = p01Rows.find((r) => r.id === 'seed-visit-p01')
    expect(old.sourceCardId).toBeNull()
    expect(old.ackState).toBe('pending')

    expect(handover.checkedStops.map((s) => s.code)).toEqual(['P01'])
    expect(handover.handedBackStops.map((s) => s.code)).toEqual(['P02'])
    expect(handover.missedStops.map((s) => s.code).sort()).toEqual([
      'P03',
      'P04',
    ])
    expect(handover.summary.pendingAckRecords).toBe(1)
  })

  it('种子观察行经 toVisit 后保留现场位置与签收状态', () => {
    const [p01, p02] = SEED_OBSERVATIONS
    const v1 = toVisit(p01)
    expect(v1.location).toEqual(p01.point)
    expect(v1.ackState).toBe('pending')
    const v2 = toVisit(p02)
    expect(v2.ackState).toBe('confirmed')
    expect(v2.sourceCardId).toBe('CARD-ORIG-07')
  })
})
