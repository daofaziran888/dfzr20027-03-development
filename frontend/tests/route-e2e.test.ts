/**
 * 封堤场景端到端业务流：按队员真实操作顺序驱动领域函数，
 * 覆盖题目全部硬规则，不依赖 DOM。
 */
import { describe, expect, it } from 'vitest'
import {
  KIND,
  RouteError,
  STOP,
  buildHandover,
  cardProgress,
  classifyStop,
  handBack,
  scanStop,
} from '../public/desk/route.js'
import { SEED_CARDS, SEED_OBSERVATIONS } from '../public/desk/seed-data.js'
import { toVisit } from '../public/desk/route-store.js'

const [originalCard, detourCardTemplate] = SEED_CARDS

function newVisit(siteCode: string, at: string) {
  return {
    visitId: `VISIT-${siteCode}-NEW-${at}`,
    siteCode,
    crewId: 'crew-detour',
    deviceId: 'device-detour-02',
    happenedAt: at,
    location: { lat: 23.1, lon: 113.2, accuracy: 10 },
    ackState: 'pending',
    sourceCardId: null,
  }
}

describe('封堤绕行端到端：从领卡到交回领班', () => {
  it('完整流程：三分类逐站处理，同一次到访不重复入账，遗漏站进入清单', () => {
    // 领班已把原路线停用、绕行卡发出；老班两条旧到访在本机。
    const card = {
      ...detourCardTemplate,
      crewId: '绕行二班',
      deviceId: 'device-detour-02',
    }
    const visits = SEED_OBSERVATIONS.map(toVisit)
    const stopStates: Record<
      string,
      Record<string, { state: string; visitId?: string; at: string }>
    > = {}

    // 出发前：绕行班必须能分清三种站。
    expect(classifyStop(card, 'P01', visits).kind).toBe(KIND.RECHECK)
    expect(classifyStop(card, 'P02', visits).kind).toBe(KIND.HANDBACK)
    expect(classifyStop(card, 'P03', visits).kind).toBe(KIND.VISIT)
    expect(classifyStop(card, 'P04', visits).kind).toBe(KIND.VISIT)

    // 第 1 站 P03：空白站实地到访。
    const p03 = newVisit('P03', '2026-12-08T01:00:00.000Z')
    const r1 = scanStop({
      card,
      siteCode: 'P03',
      visit: p03,
      visits,
      stopStates,
      now: p03.happenedAt,
    })
    expect(r1.ok).toBe(true)
    visits.push(r1.visit)
    stopStates[card.cardId] ??= {}
    stopStates[card.cardId].P03 = r1.stopState

    // 第 2 站 P01：老班未签收，屏幕有旧记录也不能跳过，必须实地补查。
    const p01 = newVisit('P01', '2026-12-08T02:00:00.000Z')
    const r2 = scanStop({
      card,
      siteCode: 'P01',
      visit: p01,
      visits,
      stopStates,
      now: p01.happenedAt,
    })
    expect(r2.ok).toBe(true)
    expect(r2.kind).toBe(KIND.RECHECK)
    expect(r2.pendingPriorVisits[0].visitId).toBe('VISIT-P01-OLD')
    visits.push(r2.visit)
    stopStates[card.cardId].P01 = r2.stopState

    // 重发原路线再扫 P01：原卡已停用，扫不进去。
    const replayOriginal = scanStop({
      card: originalCard,
      siteCode: 'P01',
      visit: p01,
      visits,
      stopStates,
      now: '2026-12-08T02:05:00.000Z',
    })
    expect(replayOriginal.ok).toBe(false)
    expect(replayOriginal.code).toBe(RouteError.CARD_CLOSED)

    // 即使原路线被重新启用，同一次到访也不能算给第二班。
    const reopened = { ...originalCard, status: 'active' as const }
    const replayVisit = scanStop({
      card: reopened,
      siteCode: 'P01',
      visit: p01,
      visits,
      stopStates,
      now: '2026-12-08T02:06:00.000Z',
    })
    expect(replayVisit.ok).toBe(false)
    expect(replayVisit.code).toBe(RouteError.VISIT_ALREADY_ATTRIBUTED)

    // 第 3 站 P02：已签收完成，再扫新到访被拒绝，只能交回记录。
    const p02Duplicate = newVisit('P02', '2026-12-08T03:00:00.000Z')
    const r3 = scanStop({
      card,
      siteCode: 'P02',
      visit: p02Duplicate,
      visits,
      stopStates,
      now: p02Duplicate.happenedAt,
    })
    expect(r3.ok).toBe(false)
    expect(r3.code).toBe(RouteError.STOP_REQUIRES_HANDBACK)

    const r3b = handBack({
      card,
      siteCode: 'P02',
      visits,
      stopStates,
      now: '2026-12-08T03:05:00.000Z',
    })
    expect(r3b.ok).toBe(true)
    expect(r3b.stopState.state).toBe(STOP.HANDED_BACK)
    stopStates[card.cardId].P02 = r3b.stopState

    // P04 没走到（模拟队员收队），交回清单必须把它列为遗漏站。
    const progress = cardProgress(card, stopStates)
    expect(progress).toEqual({
      total: 4,
      checked: 2,
      handedBack: 1,
      done: 3,
      pending: 1,
    })

    const handover = buildHandover({
      card,
      stopStates,
      visits,
      now: '2026-12-08T04:00:00.000Z',
    })
    expect(handover.missedStops.map((s) => s.code)).toEqual(['P04'])
    expect(handover.checkedStops.map((s) => s.code)).toEqual(['P03', 'P01'])
    expect(handover.handedBackStops.map((s) => s.code)).toEqual(['P02'])

    // 同一次到访没有被两班重复计算：P01 新到访只挂在绕行卡上。
    const p01New = visits.find((v) => v.visitId === p01.visitId)!
    expect(p01New.sourceCardId).toBe(card.cardId)
    const p01Attributions = visits.filter(
      (v) => v.visitId === p01.visitId && v.sourceCardId,
    )
    expect(p01Attributions).toHaveLength(1)

    // 老班两条旧记录随清单交回，P01 标明签收未回，供领班追查。
    const returned = handover.returnedRecords
    expect(returned.map((r) => r.visitId).sort()).toEqual([
      'VISIT-P01-OLD',
      'VISIT-P02-DONE',
    ])
    expect(returned.find((r) => r.visitId === 'VISIT-P01-OLD')!.ackState).toBe(
      'pending',
    )
    expect(handover.summary).toMatchObject({
      total: 4,
      checked: 2,
      handedBack: 1,
      missed: 1,
      pendingAckRecords: 1,
    })
  })

  it('老班确未抵达的站不会因屏幕旧记录被漏掉：无确认记录就交回失败', () => {
    const card = { ...detourCardTemplate }
    // 只有 P01 那条未签收到访，P02 完成记录不在本机。
    const visits = [toVisit(SEED_OBSERVATIONS[0])]
    const stopStates = {}

    // P02 在没有已签收记录时退回为「本班要走」，而不是静默交回。
    expect(classifyStop(card, 'P02', visits).kind).toBe(KIND.VISIT)
    const result = handBack({
      card,
      siteCode: 'P02',
      visits,
      stopStates,
      now: '2026-12-08T04:00:00.000Z',
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe(RouteError.STOP_REQUIRES_INSPECTION)

    // P01 的未签收旧记录同样不允许直接交回。
    const p01 = handBack({
      card,
      siteCode: 'P01',
      visits,
      stopStates,
      now: '2026-12-08T04:00:00.000Z',
    })
    expect(p01.code).toBe(RouteError.STOP_REQUIRES_INSPECTION)
  })
})
