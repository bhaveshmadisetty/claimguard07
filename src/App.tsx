import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import settlementData from './data/settlementData.json'
import { analyzeSettlement, rupeesToPaise, type RuleFinding, type RuleVerdict, type SettlementAnalysis, type SettlementDocument, type SettlementLineItem, type SettlementPolicy } from './rulesEngine'

const sampleSettlements = settlementData as SettlementDocument[]
const initialSettlement = sampleSettlements[0]

type UploadedBill = {
  name: string
  kind: 'structured' | 'image' | 'pdf'
  url?: string
}
const RULE_BREAKDOWN = [
  { ruleId: 'PD-01', label: 'Proportionate deduction' },
  { ruleId: 'NM-04', label: 'Reclassified items' },
  { ruleId: 'PD-02', label: 'Arithmetic errors' },
] as const

const formatCurrency = (amountPaise: number) => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: 0,
}).format(amountPaise / 100)

function App() {
  const [analysis, setAnalysis] = useState<SettlementAnalysis | null>(null)
  const [visibleFindings, setVisibleFindings] = useState<RuleFinding[]>([])
  const [isAuditing, setIsAuditing] = useState(false)
  const [isBillOpen, setIsBillOpen] = useState(false)
  const timersRef = useRef<number[]>([])
  const [lineItems, setLineItems] = useState<SettlementLineItem[]>(initialSettlement.lineItems)
  const [policy, setPolicy] = useState<SettlementPolicy>(initialSettlement.policy)
  const [settlementMeta, setSettlementMeta] = useState({
    id: initialSettlement.id,
    name: initialSettlement.name,
    description: initialSettlement.description,
  })
  const [uploadedBill, setUploadedBill] = useState<UploadedBill | null>(null)
  const [uploadError, setUploadError] = useState('')
  const isPreviewOnlyBill =
    uploadedBill?.kind === 'image' || uploadedBill?.kind === 'pdf'
  const totals = useMemo(() => {
    const billed = lineItems.reduce((sum, item) => sum + rupeesToPaise(item.billedAmount), 0)
    const paid = lineItems.reduce((sum, item) => sum + rupeesToPaise(item.insurancePaid), 0)
    return { billed, paid, deducted: billed - paid }
  }, [lineItems])

  const recoveryBreakdown = RULE_BREAKDOWN.map(({ ruleId, label }) => ({
    ruleId,
    label,
    amountPaise:
      analysis?.findings
        .filter((finding) => finding.ruleId === ruleId)
        .reduce((sum, finding) => sum + finding.amountPaise, 0) ?? 0,
  }))

  const clearAuditTimers = () => {
    for (const timer of timersRef.current) window.clearTimeout(timer)
    timersRef.current = []
  }

  useEffect(() => () => clearAuditTimers(), [])

  useEffect(() => () => {
    if (uploadedBill?.url) URL.revokeObjectURL(uploadedBill.url)
  }, [uploadedBill])

  const handleSampleChange = (settlementId: string) => {
    const nextSettlement = sampleSettlements.find(
      (settlement) => settlement.id === settlementId,
    )
    if (!nextSettlement) return

    clearAuditTimers()
    setPolicy(nextSettlement.policy)
    setLineItems(nextSettlement.lineItems)
    setSettlementMeta({
      id: nextSettlement.id,
      name: nextSettlement.name,
      description: nextSettlement.description,
    })
    setAnalysis(null)
    setVisibleFindings([])
    setIsAuditing(false)
    setUploadedBill(null)
    setUploadError('')
  }

  const handleBillUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return

    setUploadError('')

    try {
      if (file.type === 'application/json' || file.name.toLowerCase().endsWith('.json')) {
        const parsed: unknown = JSON.parse(await file.text())
        const candidate = parsed as Partial<SettlementDocument>
        const hasValidMetadata =
          typeof candidate.id === 'string'
          && typeof candidate.name === 'string'
          && typeof candidate.description === 'string'
        const hasValidPolicy =
          candidate.policy !== null
          && typeof candidate.policy === 'object'
          && typeof candidate.policy.roomRentCapPerDay === 'number'
          && typeof candidate.policy.daysAdmitted === 'number'
        const hasValidLines =
          Array.isArray(candidate.lineItems)
          && candidate.lineItems.length > 0
          && candidate.lineItems.every((item) =>
            item
            && typeof item.id === 'string'
            && typeof item.itemName === 'string'
            && typeof item.category === 'string'
            && typeof item.billedAmount === 'number'
            && typeof item.insurancePaid === 'number'
            && typeof item.deductionReason === 'string',
          )

        if (!hasValidMetadata || !hasValidPolicy || !hasValidLines) {
          throw new Error('JSON must include id, name, description, policy roomRentCapPerDay, daysAdmitted, and valid lineItems with deductionReason.')
        }

        setPolicy(candidate.policy as SettlementPolicy)
        setLineItems(candidate.lineItems as SettlementLineItem[])
        setSettlementMeta({
          id: candidate.id as string,
          name: candidate.name as string,
          description: candidate.description as string,
        })
        setUploadedBill({ name: file.name, kind: 'structured' })
        setAnalysis(null)
        setVisibleFindings([])
      } else if (file.type === 'application/pdf' || file.type.startsWith('image/')) {
        clearAuditTimers()
        setAnalysis(null)
        setVisibleFindings([])
        setIsAuditing(false)
        setUploadedBill({
          name: file.name,
          kind: file.type.startsWith('image/') ? 'image' : 'pdf',
          url: URL.createObjectURL(file),
        })
      } else {
        throw new Error('Please upload a JSON, PDF, PNG, JPG, or WEBP hospital bill.')
      }

      setIsBillOpen(true)
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'The bill could not be opened.')
    } finally {
      input.value = ''
    }
  }

  const runAudit = () => {
    if (isPreviewOnlyBill) return

    clearAuditTimers()
    setAnalysis(null)
    setVisibleFindings([])
    setIsAuditing(true)

    const nextAnalysis = analyzeSettlement({ policy, lineItems })
    if (nextAnalysis.findings.length === 0) {
      setAnalysis(nextAnalysis)
      setIsAuditing(false)
      return
    }

    nextAnalysis.findings.forEach((finding, index) => {
      const timer = window.setTimeout(() => {
        setVisibleFindings((current) => [...current, finding])

        if (index === nextAnalysis.findings.length - 1) {
          setAnalysis(nextAnalysis)
          setIsAuditing(false)
        }
      }, (index + 1) * 500)

      timersRef.current.push(timer)
    })
  }

  return (
    <main className="min-h-screen bg-[#f5f6f2] text-slate-950">
      <div className="grid min-h-screen lg:grid-cols-[minmax(0,1.6fr)_minmax(340px,.8fr)]">
        <section className="px-5 py-6 sm:px-10 sm:py-9 lg:px-14 xl:px-20">
          <div className="mx-auto max-w-4xl">
            <header className="mb-16 flex items-center justify-between border-b border-slate-300/80 pb-5">
              <div className="flex items-center gap-3">
                <span className="grid size-9 place-items-center rounded-xl bg-[#193f36] text-sm font-bold text-white">CG</span>
                <div><p className="text-sm font-bold">ClaimGuard</p><p className="text-[10px] font-semibold uppercase tracking-[.18em] text-slate-500">Settlement review</p></div>
              </div>
              <span className="rounded-full border border-emerald-800/15 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900">Claim finalized</span>
            </header>

            <div className="mb-10 rounded-2xl border border-slate-200 bg-white/70 p-4 shadow-sm sm:flex sm:items-center sm:justify-between sm:gap-6">
              <div>
                <p className="text-xs font-bold uppercase tracking-[.16em] text-slate-500">Demo settlement</p>
                <p className="mt-1 text-sm text-slate-600">{settlementMeta.description}</p>
              </div>
              <select value={settlementMeta.id} onChange={(event) => handleSampleChange(event.target.value)}
                className="mt-3 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-800 outline-none transition focus:border-[#193f36] focus:ring-2 focus:ring-[#193f36]/15 sm:mt-0 sm:w-72"
                aria-label="Choose sample settlement">
                {sampleSettlements.map((settlement) => <option key={settlement.id} value={settlement.id}>{settlement.name}</option>)}
                {!sampleSettlements.some((settlement) => settlement.id === settlementMeta.id) && <option value={settlementMeta.id}>{settlementMeta.name}</option>}
              </select>
            </div>

            <div className="max-w-3xl">
              <p className="mb-5 text-xs font-bold uppercase tracking-[.2em] text-[#b3472f]">Possible unfair deductions detected</p>
              <h1 className="text-balance text-4xl font-semibold leading-[1.08] tracking-[-.045em] sm:text-5xl lg:text-[3.55rem]">
                Your insurer deducted <span className="text-[#b3472f]">{formatCurrency(totals.deducted)}</span> from your hospital claim. Let&apos;s review what your policy wording may support.
              </h1>
              <p className="mt-6 max-w-2xl text-base leading-7 text-slate-600 sm:text-lg">We&apos;ll check your finalized settlement for denied consumables and proportionate deductions linked to room-rent limits.</p>
              <button type="button" onClick={runAudit} disabled={isAuditing || isPreviewOnlyBill}
                className="group mt-9 inline-flex min-h-14 disabled:cursor-not-allowed disabled:opacity-75 items-center gap-3 rounded-2xl bg-[#193f36] px-7 py-4 font-bold text-white shadow-[0_12px_30px_rgba(25,63,54,.2)] transition hover:-translate-y-0.5 hover:bg-[#12342d] focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-[#d29a3e]">
                {isPreviewOnlyBill ? 'Structured JSON required to audit' : isAuditing ? 'Auditing settlement...' : analysis ? 'Run audit again' : 'Audit this settlement'} <span aria-hidden="true" className="text-xl transition group-hover:translate-x-1">&rarr;</span>
              </button>
              {isPreviewOnlyBill && (
                <p role="status" className="mt-3 max-w-xl rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">
                  PDF and image files can be previewed, but this static app cannot extract structured bill lines from them. Upload a structured JSON settlement or choose a demo settlement to enable the audit.
                </p>
              )}
            </div>

            {analysis && <div className="mt-14 animate-[reveal_.45s_ease-out] space-y-6" aria-live="polite">
              <section className="overflow-hidden rounded-3xl border border-red-200 bg-white shadow-[0_18px_50px_rgba(39,45,42,.08)]">
                <div className="border-b border-red-100 bg-red-50/70 px-6 py-4 sm:px-8">
                  <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[.18em] text-red-800"><span className="size-2 rounded-full bg-red-600" /> Audit verdict</p>
                </div>
                <div className="px-6 py-8 sm:px-8 sm:py-10">
                  <p className="text-xl font-semibold text-slate-950">Appears improperly withheld, verify against your policy wording.</p>
                  <div className="mt-6 grid gap-3 sm:grid-cols-3">
                    {recoveryBreakdown.map((entry) => (
                      <div key={entry.ruleId} className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                        <p className="text-[10px] font-bold uppercase tracking-[.14em] text-slate-500">{entry.ruleId}</p>
                        <p className="mt-3 text-2xl font-semibold tracking-tight text-red-700">{formatCurrency(entry.amountPaise)}</p>
                        <p className="mt-1 text-xs font-semibold text-slate-600">{entry.label}</p>
                      </div>
                    ))}
                  </div>
                  <div className="mt-5 flex items-center justify-between border-t border-slate-200 pt-5">
                    <span className="text-sm font-semibold text-slate-600">Total for policy verification</span>
                    <span className="text-2xl font-semibold text-red-700">{formatCurrency(analysis.totalOwedPaise)}</span>
                  </div>
                </div>
              </section>

              <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-[0_18px_50px_rgba(39,45,42,.06)] sm:p-9">
                <div className="mb-8 flex flex-col gap-3 border-b border-slate-200 pb-6 sm:flex-row sm:items-end sm:justify-between">
                  <div><p className="text-xs font-bold uppercase tracking-[.18em] text-[#b3472f]">Ready-to-use draft</p><h2 className="mt-2 text-2xl font-semibold">Grievance Letter</h2></div>
                  <span className="w-fit rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">Review before sending</span>
                </div>
                <div className="space-y-5 text-[15px] leading-7 text-slate-700">
                  <div><p>To,</p><p className="font-semibold text-slate-900">The Insurance Grievance Officer</p><p>[Insurance Company Name]</p></div>
                  <div className="grid gap-1 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-2"><p><b>Policy No:</b> [Policy Number]</p><p><b>Claim No:</b> [Claim Number]</p></div>
                  <p className="font-semibold text-slate-900">Subject: Request for review of potentially unsupported claim deductions</p>
                  <p>Dear Sir/Madam,</p>
                  <p>I am writing to formally dispute deductions made in the settlement of my hospitalization claim. A review indicates that <strong className="text-red-700">{formatCurrency(analysis.totalOwedPaise)}</strong> appears improperly withheld. I request that this amount be verified against my policy wording and the item-level settlement basis.</p>
                  <p>I request that the claim be reassessed and that the potentially unsupported amount of <strong className="text-slate-950">{formatCurrency(analysis.totalOwedPaise)}</strong> be reimbursed if the policy review confirms it is payable. Please provide a written, clause-by-clause explanation for any deduction you decide to retain.</p>
                  <p>Kindly acknowledge this grievance and resolve it within the applicable grievance-redressal timeline. I have retained the hospital bill, settlement statement, and supporting records for reference.</p>
                  <div className="pt-3"><p>Sincerely,</p><p className="mt-5 font-semibold text-slate-900">[Policyholder Name]</p><p>[Phone Number] &middot; [Email Address]</p></div>
                </div>
              </article>
            </div>}
          </div>
        </section>

        <aside className="relative overflow-hidden bg-[#0b1010] px-5 py-7 text-white sm:px-8 lg:min-h-screen lg:px-7">
          <div className="mx-auto max-w-xl lg:sticky lg:top-7">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-[.2em] text-emerald-400/70">ClaimGuard agent</p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight">Audit Trail</h2>
              </div>
              <div className="flex items-center gap-2">
                <input id="hospital-bill-upload" type="file" accept=".json,application/json,application/pdf,image/png,image/jpeg,image/webp" onChange={handleBillUpload} className="sr-only" />
                <label htmlFor="hospital-bill-upload"
                  className="cursor-pointer rounded-xl bg-emerald-400 px-3.5 py-2.5 text-xs font-bold text-[#07110e] transition hover:bg-emerald-300 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-emerald-400">
                  Upload bill
                </label>
                <button type="button" onClick={() => setIsBillOpen(true)}
                  className="rounded-xl border border-white/15 bg-white/[.06] px-3.5 py-2.5 text-xs font-semibold text-slate-100 transition hover:border-emerald-400/50 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">
                  View bill
                </button>
              </div>
            </div>
            {uploadError && <p role="alert" className="mb-4 rounded-lg border border-red-400/20 bg-red-400/10 px-3 py-2 font-mono text-xs text-red-300">{uploadError}</p>}
            {uploadedBill && <p className="mb-4 truncate font-mono text-[11px] text-slate-500">loaded: <span className="text-emerald-400/80">{uploadedBill.name}</span>{uploadedBill.kind !== 'structured' && ' (preview only)'}</p>}

            <section className="overflow-hidden rounded-2xl border border-white/10 bg-[#070a0a] shadow-[0_24px_70px_rgba(0,0,0,.35)]">
              <div className="flex items-center justify-between border-b border-white/10 bg-white/[.035] px-4 py-3">
                <div className="flex gap-2" aria-hidden="true">
                  <span className="size-2.5 rounded-full bg-[#ff605c]" />
                  <span className="size-2.5 rounded-full bg-[#ffbd44]" />
                  <span className="size-2.5 rounded-full bg-[#00ca4e]" />
                </div>
                <p className="font-mono text-[10px] text-slate-500">rules-engine / settlement.log</p>
                <span className="size-5" />
              </div>

              <div className="min-h-[500px] p-5 font-mono text-[13px] leading-6 sm:p-6" aria-live="polite" aria-label="Live settlement audit log">
                <p className="text-slate-500"><span className="text-emerald-400">$</span> analyze-settlement --claim finalized</p>
                <p className="mt-2 text-slate-600">Loaded {lineItems.length} hospital bill line items.</p>

                {visibleFindings.length === 0 && !isAuditing && (
                  <div className="mt-10 rounded-xl border border-dashed border-white/10 p-5 text-center text-slate-600">
                    Waiting for audit command...
                  </div>
                )}

                <div className="mt-6 space-y-4">
                  {visibleFindings.map((finding, index) => (
                    <details key={`${finding.ruleId}-${finding.line.id}-${index}`} className="group animate-[reveal_.25s_ease-out] rounded-xl border border-white/10 bg-white/[.025] open:bg-white/[.045]">
                      <summary className="cursor-pointer list-none p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-[10px] uppercase tracking-[.14em] text-slate-600">step {String(index + 1).padStart(2, '0')} / {finding.ruleId}</p>
                            <p className="mt-1 font-semibold text-slate-200"><span className="mr-2 text-emerald-500">&gt;</span>{finding.line.itemName}</p>
                            {finding.amountPaise > 0 && <p className="mt-1 text-xs font-semibold text-red-300">Review amount: {formatCurrency(finding.amountPaise)}</p>}
                          </div>
                          <div className="flex items-center gap-2">
                            <VerdictChip verdict={finding.verdict} compact />
                            <span aria-hidden="true" className="text-slate-600 transition group-open:rotate-180">⌄</span>
                          </div>
                        </div>
                      </summary>
                      <div className="border-t border-white/10 px-4 pb-4 pt-3">
                        <dl className="grid gap-2 sm:grid-cols-2">
                          {Object.entries(finding.inputs).map(([key, value]) => (
                            <div key={key} className="rounded-lg bg-black/20 p-2.5">
                              <dt className="text-[9px] uppercase tracking-[.12em] text-slate-600">{key}</dt>
                              <dd className="mt-1 break-words text-xs text-slate-300">{formatFindingInput(key, value)}</dd>
                            </div>
                          ))}
                        </dl>
                        <div className="mt-3">
                          <p className="text-[9px] uppercase tracking-[.12em] text-slate-600">Arithmetic</p>
                          <p className="mt-1 text-xs leading-5 text-slate-300">{finding.arithmetic}</p>
                        </div>
                        <div className="mt-3">
                          <p className="text-[9px] uppercase tracking-[.12em] text-slate-600">Citation / basis</p>
                          <p className="mt-1 text-[10px] leading-4 text-slate-500">{finding.citation}</p>
                        </div>
                      </div>
                    </details>
                  ))}
                </div>

                {isAuditing && (
                  <p className="mt-5 text-emerald-400">
                    <span className="mr-2 inline-block size-2 animate-pulse rounded-full bg-emerald-400" />
                    Processing next rule<span className="animate-pulse">_</span>
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-white/10 bg-white/[.025] px-5 py-3 font-mono text-[10px] text-slate-600">
                <span>{isAuditing ? 'RUNNING' : analysis ? 'COMPLETE' : 'IDLE'}</span>
                <span>500ms / event</span>
              </div>
            </section>

            <div className="mt-5 grid grid-cols-3 gap-2 font-mono">
              <TerminalStat label="BILLED" value={formatCurrency(totals.billed)} />
              <TerminalStat label="PAID" value={formatCurrency(totals.paid)} />
              <TerminalStat label="DEDUCTED" value={formatCurrency(totals.deducted)} accent />
            </div>
          </div>
        </aside>
      </div>

      <footer className="border-t border-slate-200 bg-[#eef0ea] px-5 py-4 text-center text-xs leading-5 text-slate-500">
        Synthetic, format-accurate demonstration data. Any flagged amount appears improperly withheld, verify against your policy wording.
      </footer>

      {isBillOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/70 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setIsBillOpen(false)
        }}>
          <section role="dialog" aria-modal="true" aria-labelledby="bill-title" className="max-h-[88vh] w-full max-w-5xl overflow-hidden rounded-3xl bg-white shadow-2xl">
            <header className="flex items-start justify-between border-b border-slate-200 px-6 py-5 sm:px-8">
              <div>
                <p className="text-xs font-bold uppercase tracking-[.18em] text-[#b3472f]">Uploaded document</p>
                <h2 id="bill-title" className="mt-1 text-2xl font-semibold tracking-tight">Final Hospital Bill</h2>
                <p className="mt-1 text-sm text-slate-500">{uploadedBill?.name ?? settlementMeta.name} &middot; {uploadedBill?.kind === 'image' || uploadedBill?.kind === 'pdf' ? 'Visual preview only' : `${lineItems.length} structured line items · ${formatCurrency(rupeesToPaise(policy.roomRentCapPerDay))}/day room cap · ${policy.daysAdmitted} days`}</p>
              </div>
              <button type="button" onClick={() => setIsBillOpen(false)} aria-label="Close bill"
                className="grid size-10 place-items-center rounded-full bg-slate-100 text-xl text-slate-600 transition hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#193f36]">&times;</button>
            </header>
            {uploadedBill?.kind === 'image' && uploadedBill.url ? (
              <div className="grid max-h-[65vh] place-items-center overflow-auto bg-slate-100 p-5">
                <img src={uploadedBill.url} alt={`Uploaded hospital bill: ${uploadedBill.name}`} className="max-h-[58vh] max-w-full rounded-xl bg-white object-contain shadow" />
              </div>
            ) : uploadedBill?.kind === 'pdf' && uploadedBill.url ? (
              <div>
                <div className="border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900">PDF preview only. Upload the structured JSON version to run this bill through the rules engine.</div>
                <iframe src={uploadedBill.url} title={`Uploaded hospital bill: ${uploadedBill.name}`} className="h-[65vh] w-full bg-slate-100" />
              </div>
            ) : (
              <div className="max-h-[60vh] overflow-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wider text-slate-500">
                  <tr><th className="px-6 py-4 sm:px-8">Item</th><th className="px-4 py-4">Category</th><th className="px-4 py-4 text-right">Billed</th><th className="px-4 py-4 text-right">Insurance paid</th><th className="px-6 py-4 text-right sm:px-8">Verdict</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lineItems.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/80">
                      <td className="px-6 py-4 sm:px-8"><p className="font-semibold text-slate-900">{item.itemName}</p><p className="mt-1 text-xs text-slate-400">{item.id}</p></td>
                      <td className="px-4 py-4"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold capitalize text-slate-600">{item.category}</span></td>
                      <td className="px-4 py-4 text-right font-medium">{formatCurrency(rupeesToPaise(item.billedAmount))}</td>
                      <td className={`px-4 py-4 text-right font-semibold ${item.insurancePaid === 0 ? 'text-red-600' : 'text-emerald-700'}`}>{formatCurrency(rupeesToPaise(item.insurancePaid))}</td>
                      <td className="px-6 py-4 text-right sm:px-8"><VerdictChip verdict={getLineVerdict(item, analysis)} /></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                  <tr><td colSpan={2} className="px-6 py-4 sm:px-8">Settlement total</td><td className="px-4 py-4 text-right">{formatCurrency(totals.billed)}</td><td className="px-4 py-4 text-right text-emerald-700">{formatCurrency(totals.paid)}</td><td className="px-6 py-4 text-right text-xs text-slate-500 sm:px-8">Verify policy</td></tr>
                </tfoot>
              </table>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  )
}

type DisplayVerdict = RuleVerdict | 'pending'

function getLineVerdict(
  item: SettlementLineItem,
  analysis: SettlementAnalysis | null,
): DisplayVerdict {
  if (!analysis) return 'pending'

  const lineFindings = analysis.findings.filter(
    (finding) => finding.line.id === item.id,
  )
  if (lineFindings.some(({ verdict }) => verdict === 'not permitted')) {
    return 'not permitted'
  }
  if (lineFindings.some(({ verdict }) => verdict === 'questionable')) {
    return 'questionable'
  }
  if (lineFindings.some(({ verdict }) => verdict === 'permitted')) {
    return 'permitted'
  }

  if (
    item.insurancePaid >= item.billedAmount ||
    item.deductionReason === 'room-rent-cap'
  ) {
    return 'permitted'
  }
  return 'questionable'
}

function VerdictChip({
  verdict,
  compact = false,
}: {
  verdict: DisplayVerdict
  compact?: boolean
}) {
  const styles = {
    permitted: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    questionable: 'border-amber-200 bg-amber-50 text-amber-800',
    'not permitted': 'border-red-200 bg-red-50 text-red-700',
    pending: 'border-slate-200 bg-slate-100 text-slate-500',
  }
  const labels = {
    permitted: 'Correctly deducted',
    questionable: 'Questionable',
    'not permitted': 'Not permitted',
    pending: 'Pending audit',
  }

  return <span title={verdict === 'not permitted' ? 'Appears improperly withheld, verify against your policy wording.' : undefined} className={`inline-flex rounded-full border font-bold ${compact ? 'px-2 py-0.5 text-[9px]' : 'px-2.5 py-1 text-[10px]'} ${styles[verdict]}`}>{labels[verdict]}</span>
}

function formatFindingInput(
  key: string,
  value: string | number | boolean,
): string {
  if (typeof value === 'number' && key.toLowerCase().includes('paise')) {
    return formatCurrency(value)
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

function TerminalStat({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return <div className="rounded-xl border border-white/10 bg-white/[.035] p-3"><p className="text-[9px] text-slate-600">{label}</p><p className={`mt-1 text-xs font-semibold ${accent ? 'text-amber-300' : 'text-slate-300'}`}>{value}</p></div>
}

export default App
