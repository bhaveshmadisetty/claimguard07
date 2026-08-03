import { describe, expect, it } from 'vitest'
import generatedSettlementData from './data/settlementData.json'
import {
  analyzeSettlement,
  PERMITTED_PROPORTIONATE_DEDUCTION_CATEGORIES,
  type SettlementInput,
  type SettlementDocument,
  type SettlementLineItem,
} from './rulesEngine'

const generatedSettlements = generatedSettlementData as SettlementDocument[]

const policy = {
  roomRentCapPerDay: 500,
  daysAdmitted: 2,
}

const room: SettlementLineItem = {
  id: 'room-1',
  itemName: 'Private room',
  category: 'room',
  billedAmount: 2_000,
  insurancePaid: 1_000,
  deductionReason: 'room-rent-cap',
}

const settlement = (
  extraLines: SettlementLineItem[],
  roomLine: SettlementLineItem | null = room,
): SettlementInput => ({
  policy,
  lineItems: [...(roomLine ? [roomLine] : []), ...extraLines],
})

describe('analyzeSettlement', () => {
  it('produces genuinely different finding shapes for the generated scenarios', () => {
    const [scopeCase, reclassifiedCase, arithmeticCase] =
      generatedSettlements.map(analyzeSettlement)

    expect(scopeCase.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: 'PD-01', verdict: 'not permitted' }),
        expect.objectContaining({ ruleId: 'PD-02', verdict: 'permitted' }),
      ]),
    )
    expect(
      reclassifiedCase.findings.every(({ ruleId }) => ruleId === 'NM-04'),
    ).toBe(true)
    expect(reclassifiedCase.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'NM-04',
          verdict: 'not permitted',
        }),
      ]),
    )
    expect(arithmeticCase.findings).toEqual([
      expect.objectContaining({ ruleId: 'PD-01', verdict: 'permitted' }),
      expect.objectContaining({ ruleId: 'PD-02', verdict: 'questionable' }),
    ])
  })


  it('keeps the proportionate scope explicit and narrow', () => {
    expect([...PERMITTED_PROPORTIONATE_DEDUCTION_CATEGORIES]).toEqual([
      'room',
      'nursing',
    ])
  })

  it('marks a correctly calculated nursing deduction as permitted', () => {
    const nursing: SettlementLineItem = {
      id: 'nursing-1',
      itemName: 'Ward nursing',
      category: 'nursing',
      billedAmount: 800,
      insurancePaid: 400,
      deductionReason: 'room-rent-proportionate',
    }

    const result = analyzeSettlement(settlement([nursing]))
    expect(result.totalOwedPaise).toBe(0)
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'PD-01',
          verdict: 'permitted',
          line: expect.objectContaining({ id: nursing.id }),
          amountPaise: 0,
        }),
        expect.objectContaining({
          ruleId: 'PD-02',
          verdict: 'permitted',
          line: expect.objectContaining({ id: nursing.id }),
          amountPaise: 0,
        }),
      ]),
    )
  })

  it('flags a declared proportionate deduction outside the permitted scope regardless of coincidental ratio', () => {
    const pharmacy: SettlementLineItem = {
      id: 'pharmacy-1',
      itemName: 'Prescription medicines',
      category: 'pharmacy',
      billedAmount: 1_000,
      insurancePaid: 600,
      deductionReason: 'room-rent-proportionate',
    }

    const result = analyzeSettlement(settlement([pharmacy]))
    expect(result.totalOwedPaise).toBe(40_000)
    expect(result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'PD-01',
          verdict: 'not permitted',
          line: expect.objectContaining({ id: pharmacy.id }),
          amountPaise: 40_000,
        }),
        expect.objectContaining({
          ruleId: 'PD-02',
          verdict: 'questionable',
          line: expect.objectContaining({ id: pharmacy.id }),
        }),
      ]),
    )
  })

  it('reports the insurer arithmetic mismatch independently', () => {
    const nursing: SettlementLineItem = {
      id: 'nursing-1',
      itemName: 'Ward nursing',
      category: 'nursing',
      billedAmount: 1_000,
      insurancePaid: 400,
      deductionReason: 'room-rent-proportionate',
    }

    const result = analyzeSettlement(settlement([nursing]))
    const arithmeticFinding = result.findings.find(
      (finding) => finding.ruleId === 'PD-02',
    )

    expect(arithmeticFinding).toMatchObject({
      verdict: 'questionable',
      amountPaise: 10_000,
      inputs: {
        expectedPaidPaise: 50_000,
        insurerPaidPaise: 40_000,
        arithmeticDifferencePaise: 10_000,
      },
    })
    expect(result.totalOwedPaise).toBe(10_000)
  })

  it('accepts a one-paise allocation when aggregate proportionate arithmetic is exact', () => {
    const aggregateRoundingSettlement: SettlementInput = {
      policy: { roomRentCapPerDay: 1, daysAdmitted: 1 },
      lineItems: [
        {
          id: 'room-rounding',
          itemName: 'Room',
          category: 'room',
          billedAmount: 3,
          insurancePaid: 1,
          deductionReason: 'room-rent-cap',
        },
        ...[0.01, 0, 0].map((insurancePaid, index) => ({
          id: `nursing-rounding-${index + 1}`,
          itemName: `Nursing ${index + 1}`,
          category: 'nursing' as const,
          billedAmount: 0.01,
          insurancePaid,
          deductionReason: 'room-rent-proportionate' as const,
        })),
      ],
    }

    const result = analyzeSettlement(aggregateRoundingSettlement)
    const arithmeticFindings = result.findings.filter(
      (finding) => finding.ruleId === 'PD-02',
    )

    expect(arithmeticFindings).toHaveLength(3)
    expect(
      arithmeticFindings.every((finding) => finding.verdict === 'permitted'),
    ).toBe(true)
    expect(result.totalOwedPaise).toBe(0)
  })

  it('returns questionable findings instead of crashing without valid room data', () => {
    const pharmacy: SettlementLineItem = {
      id: 'pharmacy-1',
      itemName: 'Prescription medicines',
      category: 'pharmacy',
      billedAmount: 1_000,
      insurancePaid: 500,
      deductionReason: 'room-rent-proportionate',
    }

    expect(() => analyzeSettlement(settlement([pharmacy], null))).not.toThrow()
    const result = analyzeSettlement(settlement([pharmacy], null))
    expect(result.totalOwedPaise).toBe(0)
    expect(result.findings.map(({ ruleId, verdict }) => ({ ruleId, verdict })))
      .toEqual([
        { ruleId: 'PD-01', verdict: 'questionable' },
        { ruleId: 'PD-02', verdict: 'questionable' },
      ])
  })

  it('does not divide by zero for a zero-billed room or charge', () => {
    const zeroRoom: SettlementLineItem = {
      ...room,
      billedAmount: 0,
      insurancePaid: 0,
    }
    const zeroCharge: SettlementLineItem = {
      id: 'pharmacy-zero',
      itemName: 'Zero-value adjustment',
      category: 'pharmacy',
      billedAmount: 0,
      insurancePaid: 0,
      deductionReason: 'room-rent-proportionate',
    }

    const result = analyzeSettlement(settlement([zeroCharge], zeroRoom))
    expect(result.totalOwedPaise).toBe(0)
    expect(JSON.stringify(result)).not.toMatch(/NaN|Infinity/)
  })

  it('uses policy evidence for non-payable findings instead of the category alone', () => {
    const listed: SettlementLineItem = {
      id: 'listed-1',
      itemName: 'Listed disposable',
      category: 'consumables',
      billedAmount: 50,
      insurancePaid: 0,
      deductionReason: 'non-payable',
      nonPayableListStatus: 'listed',
    }
    const notListed: SettlementLineItem = {
      id: 'reclassified-1',
      itemName: 'Reclassified payable disposable',
      category: 'consumables',
      billedAmount: 25.25,
      insurancePaid: 0,
      deductionReason: 'non-payable',
      nonPayableListStatus: 'reclassified-payable',
    }
    const unknown: SettlementLineItem = {
      id: 'unknown-1',
      itemName: 'Unverified disposable',
      category: 'consumables',
      billedAmount: 10,
      insurancePaid: 0,
      deductionReason: 'non-payable',
      nonPayableListStatus: 'unknown',
    }

    const result = analyzeSettlement(settlement([listed, notListed, unknown]))
    expect(result.findings.filter(({ ruleId }) => ruleId === 'NM-04')).toEqual([
      expect.objectContaining({ verdict: 'permitted', amountPaise: 0 }),
      expect.objectContaining({ verdict: 'not permitted', amountPaise: 2_525 }),
      expect.objectContaining({ verdict: 'questionable', amountPaise: 0 }),
    ])
    expect(result.totalOwedPaise).toBe(2_525)
  })

  it('adds structured per-line finding amounts to the total exactly', () => {
    const pharmacy: SettlementLineItem = {
      id: 'pharmacy-1',
      itemName: 'Prescription medicines',
      category: 'pharmacy',
      billedAmount: 33.34,
      insurancePaid: 10,
      deductionReason: 'room-rent-proportionate',
    }
    const consumable: SettlementLineItem = {
      id: 'consumable-1',
      itemName: 'Unsupported consumable',
      category: 'consumables',
      billedAmount: 7.01,
      insurancePaid: 0,
      deductionReason: 'non-payable',
      nonPayableListStatus: 'reclassified-payable',
    }

    const result = analyzeSettlement(settlement([pharmacy, consumable]))
    const findingTotal = result.findings.reduce(
      (sum, finding) => sum + finding.amountPaise,
      0,
    )

    expect(result.totalOwedPaise).toBe(3_035)
    expect(result.totalOwedPaise).toBe(findingTotal)
  })
})
