// Undo only the four explicitly reviewed optional RelatedContext fields.
// No normalization, regenerated fixture, broad regex, or whole-file omission.
const BEFORE = `export type RelatedContext = {
  source: string
  token: string
  meaning: string
  sentence: string
  paragraph_index: number
  start: number
  end: number
  source_url: string | null
  relation: 'SAME_SENSE' | 'OTHER_SENSE'
}
`
const AFTER = BEFORE.replace("  relation: 'SAME_SENSE' | 'OTHER_SENSE'\n", "  relation: 'SAME_SENSE' | 'OTHER_SENSE'\n  status?: 'DRAFT' | 'APPROVED'\n  version?: number\n  reviewer?: string | null\n  citation?: string\n")

export function restoreBeforeBetaReadinessTypes(source) {
  const addition = `  reason_review_status: 'UNREVIEWED' | 'NOT_PROVIDED'
  reason_provided?: boolean
  basis_kind?: 'CONTEXT' | 'ANNOTATION'
  annotation?: {
    id: string; version: number; document_id: string; source: string; token: string
    paragraph_index: number; start: number; end: number; meaning: string
    status: 'DRAFT' | 'APPROVED'; source_url: string | null; citation: string
  }
  rule_evidence?: ContextSelection & { source_kind: 'ANNOTATION_SENTENCE' }
`
  if (source.split(addition).length !== 2) throw Error('Guided exact type allowlist changed')
  source = source.replace(addition, "  reason_review_status: 'UNREVIEWED'\n")
  if (typeof source !== 'string' || source.split(AFTER).length !== 2) throw Error('Beta readiness exact type allowlist changed')
  return source.replace(AFTER, BEFORE)
}
