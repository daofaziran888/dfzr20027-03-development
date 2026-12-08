/**
 * 绕行卡本地存储层测试：领卡、观察记录适配、逐站状态落盘。
 * 每个用例使用独立的 localStorage 桩，互不污染。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  STORE_KEY,
  claimCard,
  getStopState,
  loadState,
  markStop,
  resetState,
  stopStateLabel,
  toVisit,
  toVisits,
} from '../public/desk/route-store.js'
import { KIND, STOP } from '../public/desk/route.js'

function installMemoryStorage() {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  return map
}

beforeEach(() => {
  installMemoryStorage()
})

describe('首次加载播种与持久化', () => {
  it('loadState 播种两张卡（停用原路线 + 可领绕行卡）且无已领卡', () => {
    const state = loadState()
    expect(state.cards).toHaveLength(2)
    expect(state.cards[0].status).toBe('closed')
    expect(state.cards[1].status).toBe('active')
    expect(state.claimedCardId).toBeNull()
    expect(localStorage.getItem(STORE_KEY)).toBeTruthy()
  })

  it('落盘后重新加载，领卡与逐站状态都还在', () => {
    const state = loadState()
    const result = claimCard(state, 'CARD-DETOUR-07', '绕行二班')
    expect(result.ok).toBe(true)
    markStop(result.state, 'CARD-DETOUR-07', 'P03', {
      state: STOP.CHECKED,
      visitId: 'V1',
      at: '2026-12-08T01:00:00.000Z',
      classifiedAs: KIND.VISIT,
    })

    const reloaded = loadState()
    expect(reloaded.claimedCardId).toBe('CARD-DETOUR-07')
    expect(reloaded.cards[1].crewId).toBe('绕行二班')
    expect(getStopState(reloaded, 'CARD-DETOUR-07', 'P03').state).toBe(
      STOP.CHECKED,
    )
    expect(getStopState(reloaded, 'CARD-DETOUR-07', 'P01').state).toBe(
      STOP.PENDING,
    )
  })

  it('resetState 回到可领卡的初始状态', () => {
    const state = loadState()
    claimCard(state, 'CARD-DETOUR-07', '绕行二班')
    const reset = resetState()
    expect(reset.claimedCardId).toBeNull()
    expect(reset.stopStates).toEqual({})
  })
})

describe('领卡规则', () => {
  it('停用的原路线卡不能领取', () => {
    const state = loadState()
    const result = claimCard(state, 'CARD-ORIG-07', '谁都行')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('停用')
  })

  it('班次名留空时给默认名，不留空名卡', () => {
    const state = loadState()
    const result = claimCard(state, 'CARD-DETOUR-07', '   ')
    expect(result.ok).toBe(true)
    expect(result.card.crewId).toBe('绕行班')
  })

  it('不存在的卡返回失败', () => {
    const state = loadState()
    expect(claimCard(state, 'CARD-NOPE', 'x').ok).toBe(false)
  })
})

describe('观察日志行到到访对象的适配', () => {
  it('本机新日志默认签收未回、未归属', () => {
    const visit = toVisit({
      id: 'abc',
      siteCode: 'P01',
      created: '2026-12-08T02:00:00.000Z',
      point: { lat: 1, lon: 2, accuracy: 5 },
    })
    expect(visit).toMatchObject({
      visitId: 'abc',
      siteCode: 'P01',
      happenedAt: '2026-12-08T02:00:00.000Z',
      ackState: 'pending',
      sourceCardId: null,
      location: { lat: 1, lon: 2, accuracy: 5 },
    })
  })

  it('显式 visitId 与 confirmed 签收状态被保留', () => {
    const visit = toVisit({
      id: 'row-id',
      visitId: 'real-visit',
      siteCode: 'P02',
      happenedAt: '2026-12-05T21:05:00.000Z',
      ackState: 'confirmed',
      sourceCardId: 'CARD-ORIG-07',
    })
    expect(visit.visitId).toBe('real-visit')
    expect(visit.ackState).toBe('confirmed')
    expect(visit.sourceCardId).toBe('CARD-ORIG-07')
  })

  it('批量转换保持行数与顺序', () => {
    const visits = toVisits([
      { id: 'a', siteCode: 'P01', created: 't1' },
      { id: 'b', siteCode: 'P02', created: 't2' },
    ])
    expect(visits.map((v) => v.visitId)).toEqual(['a', 'b'])
  })
})

describe('逐站状态标签', () => {
  it('三种状态都有中文标签', () => {
    expect(stopStateLabel(STOP.PENDING)).toBe('未走到')
    expect(stopStateLabel(STOP.CHECKED)).toBe('已到站')
    expect(stopStateLabel(STOP.HANDED_BACK)).toBe('已交回')
  })
})
