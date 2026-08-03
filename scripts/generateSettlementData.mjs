import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEED = 0x5e771e
const outputPath = fileURLToPath(
  new URL('../src/data/settlementData.json', import.meta.url),
)

function createPrng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const random = createPrng(SEED)

function integer(min, max) {
  return Math.floor(random() * (max - min + 1)) + min
}

function lumpy(min, max) {
  let amount = integer(min, max)
  if (amount % 10 === 0) amount += amount < max ? 3 : -3
  return amount
}

const templates = [
  ['room', 'Private Room Charges', 'room', 76_000, 82_000],
  ['nursing', 'Ward Nursing and Monitoring', 'nursing', 25_000, 29_000],
  ['critical-care', 'Critical Care Step-Down Monitoring', 'nursing', 18_000, 22_000],
  ['surgeon', 'Lead Surgeon Professional Fee', 'surgeon_fee', 72_000, 78_000],
  ['assistant-surgeon', 'Assistant Surgeon Fee', 'surgeon_fee', 15_000, 19_000],
  ['ot', 'Modular Operating Theatre Charges', 'operating_theatre', 42_000, 48_000],
  ['ot-equipment', 'Specialized OT Equipment Usage', 'operating_theatre', 20_000, 25_000],
  ['anaesthesia', 'Anaesthetist and Monitoring Fee', 'anaesthesia', 22_000, 26_000],
  ['mri', 'Contrast MRI Study', 'investigations', 15_000, 18_000],
  ['ct', 'CT Angiography', 'investigations', 11_000, 14_000],
  ['pathology', 'Histopathology and Culture Panel', 'investigations', 7_000, 9_500],
  ['lab', 'Serial Blood and Metabolic Panels', 'investigations', 4_500, 6_500],
  ['antibiotics', 'IV Antibiotic Course', 'pharmacy', 10_000, 13_500],
  ['analgesics', 'Post-Operative Analgesics', 'pharmacy', 6_000, 8_500],
  ['infusions', 'Infusions and Supportive Medicines', 'pharmacy', 4_500, 6_500],
  ['gloves', 'Sterile Gloves and Procedure Masks', 'consumables', 2_500, 3_800],
  ['syringes', 'Syringes, Needles and IV Cannulas', 'consumables', 3_500, 4_800],
  ['dressings', 'Advanced Wound Dressing Material', 'consumables', 2_000, 3_200],
  ['catheter', 'Central Line and Catheter Kit', 'consumables', 3_500, 5_000],
  ['implant', 'Orthopaedic Fixation Implant', 'implants', 26_000, 31_000],
  ['admin', 'Admission and Administrative Charges', 'non_medical', 1_800, 2_900],
  ['attendant', 'Attendant Convenience Charges', 'non_medical', 1_200, 2_100],
  ['records', 'Medical Records and Documentation', 'non_medical', 650, 1_150],
]

function buildBaseBill(scenarioNumber) {
  return templates.map(([key, itemName, category, min, max], index) => ({
    key,
    id: `S${scenarioNumber}-ITEM-${String(index + 1).padStart(3, '0')}`,
    itemName,
    category,
    billedAmount: lumpy(min, max),
    insurancePaid: 0,
    deductionReason: 'none',
  }))
}

function itemMap(lineItems) {
  return new Map(lineItems.map((item) => [item.key, item]))
}

function applyRoomTerms(lineItems, policy) {
  const byKey = itemMap(lineItems)
  const room = byKey.get('room')
  const eligibleRoom = Math.min(
    room.billedAmount,
    policy.roomRentCapPerDay * policy.daysAdmitted,
  )
  room.insurancePaid = eligibleRoom
  room.deductionReason = 'room-rent-cap'
  return { byKey, room, eligibleRoom }
}

function proportionalPayment(billedAmount, eligibleRoom, roomCharged) {
  const paidPaise = Math.round(
    (billedAmount * 100 * eligibleRoom) / roomCharged,
  )
  return paidPaise / 100
}

function applyExactRoomRatio(item, eligibleRoom, roomCharged) {
  item.insurancePaid = proportionalPayment(
    item.billedAmount,
    eligibleRoom,
    roomCharged,
  )
  item.deductionReason = 'room-rent-proportionate'
}

function currentDeduction(lineItems) {
  return lineItems.reduce(
    (sum, item) => sum + item.billedAmount - item.insurancePaid,
    0,
  )
}

function addOtherDeductionsToTarget(lineItems, targetDeduction) {
  let remaining = targetDeduction - currentDeduction(lineItems)
  if (remaining < 0) {
    throw new Error(
      `Scenario deductions exceeded target by ${Math.abs(remaining)} rupees.`,
    )
  }

  const candidates = lineItems
    .filter((item) => item.deductionReason === 'none')
    .sort((a, b) => b.insurancePaid - a.insurancePaid)

  for (const item of candidates) {
    if (remaining === 0) break
    const available = Math.max(0, item.insurancePaid - 101)
    const deduction = Math.min(remaining, available)
    if (deduction === 0) continue

    item.insurancePaid -= deduction
    item.deductionReason = 'other'
    remaining -= deduction
  }

  if (remaining !== 0) {
    throw new Error(`Could not allocate ${remaining} rupees of deductions.`)
  }
}

function finishLineItems(lineItems) {
  return lineItems.map(({ key: _key, ...item }) => item)
}

function createSettlement(kind, scenarioNumber) {
  const lineItems = buildBaseBill(scenarioNumber)
  for (const item of lineItems) item.insurancePaid = item.billedAmount

  const policy = {
    roomRentCapPerDay: lumpy(5_700, 6_400),
    daysAdmitted: integer(7, 8),
  }
  const { byKey, room, eligibleRoom } = applyRoomTerms(lineItems, policy)

  let metadata

  if (kind === 'scope') {
    for (const key of [
      'nursing',
      'surgeon',
      'ot',
      'mri',
      'antibiotics',
      'implant',
    ]) {
      applyExactRoomRatio(byKey.get(key), eligibleRoom, room.billedAmount)
    }
    metadata = {
      id: 'misapplied-proportionate-deduction',
      name: 'Misapplied proportionate deduction',
      description:
        'The room ratio is arithmetically consistent but was extended to independent treatment charges.',
    }
  } else if (kind === 'reclassified') {
    for (const key of ['gloves', 'syringes', 'admin', 'records']) {
      const item = byKey.get(key)
      item.insurancePaid = 0
      item.deductionReason = 'non-payable'
      item.nonPayableListStatus = 'reclassified-payable'
    }
    metadata = {
      id: 'reclassified-items-deducted',
      name: 'Reclassified items still deducted',
      description:
        'Items documented as reclassified-payable were still denied under the non-payable list.',
    }
  } else {
    const nursing = byKey.get('nursing')
    const expectedNursingPayment = proportionalPayment(
      nursing.billedAmount,
      eligibleRoom,
      room.billedAmount,
    )
    nursing.insurancePaid = Math.max(
      0,
      expectedNursingPayment - lumpy(4_100, 6_900),
    )
    nursing.deductionReason = 'room-rent-proportionate'
    metadata = {
      id: 'room-ratio-arithmetic-error',
      name: 'Room-ratio arithmetic error',
      description:
        'The deduction is applied to a room-linked charge, but the insurer used the wrong arithmetic.',
    }
  }

  const targetDeduction = lumpy(156_000, 164_000)
  addOtherDeductionsToTarget(lineItems, targetDeduction)

  const settlement = {
    ...metadata,
    policy,
    lineItems: finishLineItems(lineItems),
  }

  const totalBilled = settlement.lineItems.reduce(
    (sum, item) => sum + item.billedAmount,
    0,
  )
  const totalDeducted = settlement.lineItems.reduce(
    (sum, item) => sum + item.billedAmount - item.insurancePaid,
    0,
  )

  if (totalBilled < 400_000 || totalBilled > 440_000) {
    throw new Error(
      `${metadata.id}: billed total ${totalBilled} is outside the target range.`,
    )
  }
  if (totalDeducted < 150_000 || totalDeducted > 170_000) {
    throw new Error(
      `${metadata.id}: deduction ${totalDeducted} is outside the target range.`,
    )
  }

  return settlement
}

const settlements = [
  createSettlement('scope', 1),
  createSettlement('reclassified', 2),
  createSettlement('arithmetic', 3),
]

mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, `${JSON.stringify(settlements, null, 2)}\n`, 'utf8')

for (const settlement of settlements) {
  const billed = settlement.lineItems.reduce(
    (sum, item) => sum + item.billedAmount,
    0,
  )
  const deducted = settlement.lineItems.reduce(
    (sum, item) => sum + item.billedAmount - item.insurancePaid,
    0,
  )
  console.log(
    `${settlement.id}: billed INR ${billed.toLocaleString('en-IN')}; deducted INR ${deducted.toLocaleString('en-IN')}`,
  )
}
