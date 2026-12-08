/**
 * 封堤绕行卡 — 站别分类、到访归属与交回清单测试
 * 对应场景：P01 旧到访签收未回（需补查）、P02 已完成（交回记录）、
 * 重发原路线不得重复计算同一次到访、遗漏站交回领班。
 */
import { describe, expect, it } from 'vitest'
import {
  KIND,
  STOP,
  RouteError,
  buildHandover,
  cardProgress,
  classifyStop,
  handBack,
  scanStop,
} from '../public/desk/route.js'
import { SEED_CARDS, SEED_OBSERVATIONS } from '../public/desk/seed-data.js'

const [originalCard, detourCard] = SEED_CARDS
const [oldP01, oldP02] = SEED_OBSERVATIONS

const visits = SEED_OBSERVATIONS.map((row) => ({
  visitId: row.visitId,
  siteCode: row.siteCode,
  crewId: row.crewId,
  deviceId: row.deviceId,
  happenedAt: row.happenedAt,
  location: row.point,
  ackState: row.ackState,
  sourceCardId: row.sourceCardId,
}))

const freshStopStates = () => ({})
const newVisit = (siteCode, at, overrides = {}) => ({
  visitId: `VISIT-${siteCode}-${at}`,
  siteCode,
  crewId: 'crew-detour',
  deviceId: 'device-detour-02',
  happenedAt: at,
  location: { lat: 23.1, lon: 113.2, accuracy: 10 },
  ackState: 'pending',
  sourceCardId: null,
  ...overrides,
})

describe('绕行班出发前的站别三分类', () => {
  it('P01 有封路前的旧到访但签收未回 -> 需补查，不能漏掉', () => {
    const result = classifyStop(detourCard, 'P01', visits)
    expect(result.kind).toBe(KIND.RECHECK)
    expect(result.priorVisits.map((v) => v.visitId)).toContain(
      'VISIT-P01-OLD',
    )
    expect(result.confirmedVisit).toBeNull()
  })

  it('P02 老班已签收完成 -> 只需交回记录', () => {
    const result = classifyStop(detourCard, 'P02', visits)
    expect(result.kind).toBe(KIND.HANDBACK)
    expect(result.confirmedVisit?.visitId).toBe('VISIT-P02-DONE')
  })

  it('P03 没有任何旧记录 -> 本班要走的站', () => {
    const result = classifyStop(detourCard, 'P03', visits)
    expect(result.kind).toBe(KIND.VISIT)
    expect(result.priorVisits).toHaveLength(0)
  })

  it('领卡之后产生的到访不会把站重新分类', () => {
    const later = [
      ...visits,
      newVisit('P03', '2026-12-06T03:00:00.000Z'),
    ]
    const result = classifyStop(detourCard, 'P03', later)
    expect(result.kind).toBe(KIND.VISIT)
  })
})

describe('逐站记录实际走到哪儿', () => {
  it('空白站到站：标记已到站并把新到访归给绕行卡', () => {
    const stopStates = freshStopStates()
    const visit = newVisit('P03', '2026-12-06T02:00:00.000Z')
    const result = scanStop({
      card: detourCard,
      siteCode: 'P03',
      visit,
      visits,
      stopStates,
      now: '2026-12-06T02:00:00.000Z',
    })
    expect(result.ok).toBe(true)
    expect(result.kind).toBe(KIND.VISIT)
    expect(result.stopState.state).toBe(STOP.CHECKED)
    expect(result.visit.sourceCardId).toBe(detourCard.cardId)
  })

  it('P01 需补查：必须实地再走一次，旧的未签收到访随结果保留追查', () => {
    const stopStates = freshStopStates()
    const recheck = newVisit('P01', '2026-12-06T04:00:00.000Z')
    const result = scanStop({
      card: detourCard,
      siteCode: 'P01',
      visit: recheck,
      visits,
      stopStates,
      now: '2026-12-06T04:00:00.000Z',
    })
    expect(result.ok).toBe(true)
    expect(result.kind).toBe(KIND.RECHECK)
    expect(result.stopState.state).toBe(STOP.CHECKED)
    expect(result.pendingPriorVisits.map((v) => v.visitId)).toEqual([
      'VISIT-P01-OLD',
    ])
  })

  it('P02 已完成：扫码记录新到访会被拒绝，要求走交回', () => {
    const stopStates = freshStopStates()
    const duplicate = newVisit('P02', '2026-12-06T04:30:00.000Z')
    const result = scanStop({
      card: detourCard,
      siteCode: 'P02',
      visit: duplicate,
      visits,
      stopStates,
      now: '2026-12-06T04:30:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.STOP_REQUIRES_HANDBACK)
  })

  it('P02 交回记录：凭已签收的旧到访关闭本站，不产生新到访', () => {
    const stopStates = freshStopStates()
    const result = handBack({
      card: detourCard,
      siteCode: 'P02',
      visits,
      stopStates,
      now: '2026-12-06T05:00:00.000Z',
    })
    expect(result.ok).toBe(true)
    expect(result.stopState.state).toBe(STOP.HANDED_BACK)
    expect(result.stopState.visitId).toBe('VISIT-P02-DONE')
  })

  it('P01 不能凭屏幕上的旧记录直接交回：缺实地补查必须拒绝', () => {
    const stopStates = freshStopStates()
    const result = handBack({
      card: detourCard,
      siteCode: 'P01',
      visits,
      stopStates,
      now: '2026-12-06T05:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.STOP_REQUIRES_INSPECTION)
  })

  it('空白站没有任何已签收记录，交回同样被拒绝', () => {
    const result = handBack({
      card: detourCard,
      siteCode: 'P03',
      visits,
      stopStates: freshStopStates(),
      now: '2026-12-06T05:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.STOP_REQUIRES_INSPECTION)
  })
})

describe('同一次到访不得算给两班', () => {
  it('重发已封的原路线再扫 P01：停用卡直接拒绝', () => {
    const visit = newVisit('P01', '2026-12-06T06:00:00.000Z')
    const result = scanStop({
      card: originalCard,
      siteCode: 'P01',
      visit,
      visits,
      stopStates: freshStopStates(),
      now: '2026-12-06T06:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.CARD_CLOSED)
  })

  it('同一条到访已归绕行卡，再拿去记任何卡都被拦截', () => {
    const stopStates = freshStopStates()
    const visit = newVisit('P03', '2026-12-06T02:00:00.000Z', {
      sourceCardId: detourCard.cardId,
    })
    const reusedVisits = [...visits, visit]
    const result = scanStop({
      card: detourCard,
      siteCode: 'P03',
      visit,
      visits: reusedVisits,
      stopStates,
      now: '2026-12-06T02:05:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.VISIT_ALREADY_ATTRIBUTED)
  })

  it('同一条到访不能同时算给原路线班和绕行班（跨卡拦截）', () => {
    const reopenedOriginal = { ...originalCard, status: 'active' as const }
    const visit = newVisit('P01', '2026-12-06T06:00:00.000Z', {
      sourceCardId: detourCard.cardId,
    })
    const result = scanStop({
      card: reopenedOriginal,
      siteCode: 'P01',
      visit,
      visits: [...visits, visit],
      stopStates: freshStopStates(),
      now: '2026-12-06T06:05:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.VISIT_ALREADY_ATTRIBUTED)
  })

  it('到访的站和所选站不一致时拒绝', () => {
    const result = scanStop({
      card: detourCard,
      siteCode: 'P04',
      visit: newVisit('P03', '2026-12-06T02:00:00.000Z'),
      visits,
      stopStates: freshStopStates(),
      now: '2026-12-06T02:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.VISIT_SITE_MISMATCH)
  })

  it('不在卡上的站不能计入本班次', () => {
    const result = scanStop({
      card: detourCard,
      siteCode: 'P99',
      visit: newVisit('P99', '2026-12-06T02:00:00.000Z'),
      visits,
      stopStates: freshStopStates(),
      now: '2026-12-06T02:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.SITE_NOT_ON_CARD)
  })

  it('已关闭的站不能重复记录', () => {
    const stopStates = {
      [detourCard.cardId]: {
        P03: {
          state: STOP.CHECKED,
          visitId: 'VISIT-P03-x',
          at: '2026-12-06T02:00:00.000Z',
        },
      },
    }
    const result = scanStop({
      card: detourCard,
      siteCode: 'P03',
      visit: newVisit('P03', '2026-12-06T03:00:00.000Z'),
      visits,
      stopStates,
      now: '2026-12-06T03:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.STOP_CLOSED)
  })
})

describe('交回领班：遗漏站与记录清单', () => {
  it('走完 P03/P01、交回 P02、漏掉 P04：清单正确归类', () => {
    const stopStates = {
      [detourCard.cardId]: {
        P03: {
          state: STOP.CHECKED,
          visitId: 'VISIT-P03-2026',
          at: '2026-12-06T02:00:00.000Z',
          classifiedAs: KIND.VISIT,
        },
        P01: {
          state: STOP.CHECKED,
          visitId: 'VISIT-P01-NEW',
          at: '2026-12-06T04:00:00.000Z',
          classifiedAs: KIND.RECHECK,
        },
        P02: {
          state: STOP.HANDED_BACK,
          visitId: 'VISIT-P02-DONE',
          at: '2026-12-06T05:00:00.000Z',
          classifiedAs: KIND.HANDBACK,
        },
      },
    }
    const handover = buildHandover({
      card: detourCard,
      stopStates,
      visits,
      now: '2026-12-06T08:00:00.000Z',
    })

    expect(handover.summary).toEqual({
      total: 4,
      checked: 2,
      handedBack: 1,
      missed: 1,
      pendingAckRecords: 1,
    })
    expect(handover.missedStops.map((line) => line.code)).toEqual(['P04'])
    expect(handover.checkedStops.map((line) => line.code)).toEqual([
      'P03',
      'P01',
    ])
    expect(handover.handedBackStops.map((line) => line.code)).toEqual(['P02'])
  })

  it('老班两条旧记录都随清单交回，并标明 P01 仍在等签收', () => {
    const handover = buildHandover({
      card: detourCard,
      stopStates: {},
      visits,
      now: '2026-12-06T08:00:00.000Z',
    })
    const codes = handover.returnedRecords.map((record) => record.siteCode)
    expect(codes).toContain('P01')
    expect(codes).toContain('P02')
    const p01 = handover.returnedRecords.find((r) => r.siteCode === 'P01')
    expect(p01.ackState).toBe('pending')
    expect(p01.location).toEqual(oldP01.point)
  })

  it('进度统计随逐站状态变化', () => {
    const empty = cardProgress(detourCard, {})
    expect(empty).toEqual({
      total: 4,
      checked: 0,
      handedBack: 0,
      done: 0,
      pending: 4,
    })
    const partial = cardProgress(detourCard, {
      [detourCard.cardId]: {
        P03: { state: STOP.CHECKED },
        P02: { state: STOP.HANDED_BACK },
      },
    })
    expect(partial.done).toBe(2)
    expect(partial.pending).toBe(2)
  })
})

describe('种子数据与封堤场景一致', () => {
  it('原路线停用，绕行卡承接同一批站且处于可领状态', () => {
    expect(originalCard.status).toBe('closed')
    expect(detourCard.status).toBe('active')
    expect(detourCard.replacesRouteId).toBe(originalCard.routeId)
    const detourCodes = detourCard.stops.map((stop) => stop.code).sort()
    const originCodes = originalCard.stops.map((stop) => stop.code).sort()
    expect(detourCodes).toEqual(originCodes)
  })

  it('P01 旧到访未签收且未归属，P02 已签收且归属原路线', () => {
    expect(oldP01.ackState).toBe('pending')
    expect(oldP01.sourceCardId).toBeNull()
    expect(oldP02.ackState).toBe('confirmed')
    expect(oldP02.sourceCardId).toBe('CARD-ORIG-07')
  })
})
