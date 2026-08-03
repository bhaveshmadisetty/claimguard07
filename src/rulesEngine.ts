export type ChargeCategory =
  | 'room'
  | 'nursing'
  | 'surgeon_fee'
  | 'operating_theatre'
  | 'anaesthesia'
  | 'pharmacy'
  | 'consumables'
  | 'implants'
  | 'investigations'
  | 'non_medical'

export type DeductionReason =
  | 'none'
  | 'room-rent-cap'
  | 'room-rent-proportionate'
  | 'non-payable'
  | 'other'

export type NonPayableListStatus =
  | 'listed'
  | 'not-listed'
  | 'reclassified-payable'
  | 'unknown'
export type RuleVerdict = 'permitted' | 'questionable' | 'not permitted'
export type RuleId = 'PD-01' | 'PD-02' | 'NM-04'

export interface SettlementLineItem {
  id: string
  itemName: string
  category: ChargeCategory
  billedAmount: number
  insurancePaid: number
  deductionReason: DeductionReason
  nonPayableListStatus?: NonPayableListStatus
}

export interface SettlementPolicy {
  roomRentCapPerDay: number
  daysAdmitted: number
}

export interface SettlementInput {
  policy: SettlementPolicy
  lineItems: SettlementLineItem[]
}

export interface SettlementDocument extends SettlementInput {
  id: string
  name: string
  description: string
}

export interface RuleFinding {
  ruleId: RuleId
  citation: string
  verdict: RuleVerdict
  line: Pick<SettlementLineItem, 'id' | 'itemName' | 'category'>
  inputs: Record<string, string | number | boolean>
  arithmetic: string
  amountPaise: number
}

export interface SettlementAnalysis {
  totalOwedPaise: number
  findings: RuleFinding[]
}

/**
 * Room-rent proportionate deductions are limited to charges explicitly linked
 * to the room category. Medicines, consumables, implants, and investigations
 * are independent treatment costs and are deliberately excluded from scope.
 */
export const PERMITTED_PROPORTIONATE_DEDUCTION_CATEGORIES: ReadonlySet<ChargeCategory> =
  new Set(['room', 'nursing'])

const RULE_BASIS = {
  PD_01:
    'Basis: apply the policy-derived room eligibility only to charges expressly linked to room accommodation; verify the exact scope against the policy wording and settlement sheet.',
  PD_02:
    "Basis: the insurer's applied proportion should equal eligible room rent divided by actual room rent, using the insurer's own room figures.",
  NM_04:
    "Basis: a non-payable deduction must be supported by the policy's applicable item-level non-payable list or bundling treatment; category labels alone are not enough.",
} as const

export const rupeesToPaise = (rupees: number): number =>
  Math.round(rupees * 100)

const formatPaise = (paise: number): string =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(paise / 100)

const lineReference = (
  item: SettlementLineItem,
): RuleFinding['line'] => ({
  id: item.id,
  itemName: item.itemName,
  category: item.category,
})

const multiplyByRatio = (
  amountPaise: number,
  numerator: number,
  denominator: number,
): number => Math.round((amountPaise * numerator) / denominator)

export function analyzeSettlement(
  settlement: SettlementInput,
): SettlementAnalysis {
  const { policy, lineItems } = settlement
  const findings: RuleFinding[] = []
  const recoverableByLine = new Map<string, number>()

  const recordRecoverable = (lineId: string, amountPaise: number) => {
    recoverableByLine.set(
      lineId,
      Math.max(recoverableByLine.get(lineId) ?? 0, amountPaise),
    )
  }

  const roomItem = lineItems.find(
    (item) => item.category === 'room' && item.billedAmount > 0,
  )
  const capPerDayPaise = rupeesToPaise(policy.roomRentCapPerDay)
  const roomChargedPaise = roomItem
    ? rupeesToPaise(roomItem.billedAmount)
    : 0
  const eligibleRoomPaise = Math.min(
    roomChargedPaise,
    capPerDayPaise * Math.max(0, policy.daysAdmitted),
  )
  const hasValidRoomBasis =
    Boolean(roomItem) &&
    roomChargedPaise > 0 &&
    capPerDayPaise >= 0 &&
    policy.daysAdmitted > 0
  const permittedProportionateItems = lineItems.filter(
    (item) =>
      item.deductionReason === 'room-rent-proportionate' &&
      PERMITTED_PROPORTIONATE_DEDUCTION_CATEGORIES.has(item.category),
  )
  const aggregateBilledPaise = permittedProportionateItems.reduce(
    (sum, item) => sum + rupeesToPaise(item.billedAmount),
    0,
  )
  const aggregatePaidPaise = permittedProportionateItems.reduce(
    (sum, item) => sum + rupeesToPaise(item.insurancePaid),
    0,
  )
  const aggregateExpectedPaidPaise = hasValidRoomBasis
    ? multiplyByRatio(
        aggregateBilledPaise,
        eligibleRoomPaise,
        roomChargedPaise,
      )
    : 0
  const aggregateArithmeticMatches =
    aggregatePaidPaise === aggregateExpectedPaidPaise

  for (const item of lineItems) {
    if (item.deductionReason !== 'room-rent-proportionate') continue

    const billedPaise = rupeesToPaise(item.billedAmount)
    const paidPaise = rupeesToPaise(item.insurancePaid)
    const deductedPaise = Math.max(0, billedPaise - paidPaise)
    const isPermittedCategory =
      PERMITTED_PROPORTIONATE_DEDUCTION_CATEGORIES.has(item.category)

    if (!hasValidRoomBasis) {
      findings.push({
        ruleId: 'PD-01',
        citation: RULE_BASIS.PD_01,
        verdict: 'questionable',
        line: lineReference(item),
        inputs: {
          roomLineFound: Boolean(roomItem),
          roomRentCapPerDayPaise: capPerDayPaise,
          daysAdmitted: policy.daysAdmitted,
          categoryWithinPermittedScope: isPermittedCategory,
        },
        arithmetic:
          'Scope cannot be decided because the room line, daily cap, or admission days are missing or invalid.',
        amountPaise: 0,
      })
      findings.push({
        ruleId: 'PD-02',
        citation: RULE_BASIS.PD_02,
        verdict: 'questionable',
        line: lineReference(item),
        inputs: {
          roomLineFound: Boolean(roomItem),
          roomRentCapPerDayPaise: capPerDayPaise,
          daysAdmitted: policy.daysAdmitted,
        },
        arithmetic:
          'The insurer arithmetic cannot be checked without a valid room charge, daily cap, and admission-day count.',
        amountPaise: 0,
      })
      continue
    }

    const expectedPaidPaise = multiplyByRatio(
      billedPaise,
      eligibleRoomPaise,
      roomChargedPaise,
    )

    const scopeAmountPaise = isPermittedCategory ? 0 : deductedPaise
    findings.push({
      ruleId: 'PD-01',
      citation: RULE_BASIS.PD_01,
      verdict: isPermittedCategory ? 'permitted' : 'not permitted',
      line: lineReference(item),
      inputs: {
        category: item.category,
        categoryWithinPermittedScope: isPermittedCategory,
        billedPaise,
        paidPaise,
        deductedPaise,
      },
      arithmetic: isPermittedCategory
        ? `${item.category} is room-linked, so the room ratio may apply; no scope over-deduction is added.`
        : `${formatPaise(billedPaise)} billed - ${formatPaise(paidPaise)} paid = ${formatPaise(scopeAmountPaise)} deducted outside the permitted room-linked scope.`,
      amountPaise: scopeAmountPaise,
    })
    if (!isPermittedCategory) recordRecoverable(item.id, scopeAmountPaise)

    const signedArithmeticDifferencePaise = expectedPaidPaise - paidPaise
    const arithmeticDifferencePaise = Math.max(
      0,
      signedArithmeticDifferencePaise,
    )
    const arithmeticMatches = expectedPaidPaise === paidPaise
    // A ratio may produce fractional paise on individual lines. Accept only a
    // one-paise allocation difference when the permitted lines reconcile exactly
    // in aggregate; larger offsetting errors remain visible for review.
    const usesAggregateRoundingAllocation =
      isPermittedCategory &&
      billedPaise > 0 &&
      paidPaise <= billedPaise &&
      !arithmeticMatches &&
      Math.abs(signedArithmeticDifferencePaise) === 1 &&
      aggregateArithmeticMatches
    const arithmeticIsPermitted =
      arithmeticMatches || usesAggregateRoundingAllocation
    const additionalArithmeticAmountPaise =
      isPermittedCategory && !arithmeticIsPermitted
        ? arithmeticDifferencePaise
        : 0
    findings.push({
      ruleId: 'PD-02',
      citation: RULE_BASIS.PD_02,
      verdict: arithmeticIsPermitted ? 'permitted' : 'questionable',
      line: lineReference(item),
      inputs: {
        roomChargedPaise,
        roomRentCapPerDayPaise: capPerDayPaise,
        daysAdmitted: policy.daysAdmitted,
        eligibleRoomPaise,
        billedPaise,
        insurerPaidPaise: paidPaise,
        expectedPaidPaise,
        arithmeticDifferencePaise,
        aggregateBilledPaise,
        aggregateExpectedPaidPaise,
        aggregatePaidPaise,
        usesAggregateRoundingAllocation,
      },
      arithmetic: usesAggregateRoundingAllocation
        ? `${formatPaise(expectedPaidPaise)} independently rounded for this line versus ${formatPaise(paidPaise)} paid; the one-paise allocation is accepted because ${formatPaise(aggregateExpectedPaidPaise)} expected equals ${formatPaise(aggregatePaidPaise)} paid across permitted room-linked lines.`
        : `${formatPaise(capPerDayPaise)} cap/day x ${policy.daysAdmitted} days = ${formatPaise(eligibleRoomPaise)} eligible room rent; ${formatPaise(eligibleRoomPaise)} / ${formatPaise(roomChargedPaise)} x ${formatPaise(billedPaise)} = ${formatPaise(expectedPaidPaise)} expected payment; insurer paid ${formatPaise(paidPaise)}.`,
      amountPaise: additionalArithmeticAmountPaise,
    })
    if (additionalArithmeticAmountPaise > 0) {
      recordRecoverable(item.id, additionalArithmeticAmountPaise)
    }
  }

  for (const item of lineItems) {
    if (item.deductionReason !== 'non-payable') continue

    const billedPaise = rupeesToPaise(item.billedAmount)
    const paidPaise = rupeesToPaise(item.insurancePaid)
    const deductedPaise = Math.max(0, billedPaise - paidPaise)
    const listStatus = item.nonPayableListStatus ?? 'unknown'
    const verdict: RuleVerdict =
      listStatus === 'listed'
        ? 'permitted'
        : listStatus === 'not-listed' || listStatus === 'reclassified-payable'
          ? 'not permitted'
          : 'questionable'
    const amountPaise = verdict === 'not permitted' ? deductedPaise : 0

    findings.push({
      ruleId: 'NM-04',
      citation: RULE_BASIS.NM_04,
      verdict,
      line: lineReference(item),
      inputs: {
        billedPaise,
        paidPaise,
        deductedPaise,
        nonPayableListStatus: listStatus,
      },
      arithmetic:
        listStatus === 'listed'
          ? `${formatPaise(deductedPaise)} was denied and the item is marked as listed in the applicable non-payable evidence.`
          : listStatus === 'not-listed'
            ? `${formatPaise(billedPaise)} billed - ${formatPaise(paidPaise)} paid = ${formatPaise(deductedPaise)} unsupported by the supplied non-payable evidence.`
            : listStatus === 'reclassified-payable'
              ? `${formatPaise(billedPaise)} billed - ${formatPaise(paidPaise)} paid = ${formatPaise(deductedPaise)} still denied after the item was documented as reclassified-payable.`
              : `${formatPaise(deductedPaise)} was denied, but the applicable item-level non-payable evidence has not been supplied.`,
      amountPaise,
    })
    if (verdict === 'not permitted') recordRecoverable(item.id, amountPaise)
  }

  const totalOwedPaise = [...recoverableByLine.values()].reduce(
    (sum, amountPaise) => sum + amountPaise,
    0,
  )

  return { totalOwedPaise, findings }
}
