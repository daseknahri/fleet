import React, { useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  FormControl,
  FormControlLabel,
  Input,
  InputLabel,
  MenuItem,
  Select,
  TextField,
} from '@mui/material'
import { strings } from '@/lang/paper-scan'
import {
  PaperKind,
  PaperProposal,
  isPreTicked,
  parsePaperText,
} from '@/utils/paperScan'

interface PaperScanReviewProps {
  /**
   * Called ONLY when the operator presses "Fill the form" with ticked
   * proposals. The host copies values into its open form state; this
   * component never calls an API and never saves anything.
   */
  onApply: (values: Record<string, string>) => void
  /** When set, only these fields are offered (host form's own fields). */
  allowedFields?: string[]
}

interface Row {
  proposal: PaperProposal
  ticked: boolean
  value: string
}

const confidenceChip = (proposal: PaperProposal) => {
  if (proposal.confidence >= 0.85 && !proposal.warning) {
    return <Chip size="small" color="success" label={`${strings.CONFIDENCE_HIGH} ${Math.round(proposal.confidence * 100)}%`} />
  }
  if (proposal.confidence >= 0.6) {
    return <Chip size="small" color="warning" label={`${strings.CONFIDENCE_CHECK} ${Math.round(proposal.confidence * 100)}%`} />
  }
  return <Chip size="small" color="error" label={`${strings.CONFIDENCE_LOW} ${Math.round(proposal.confidence * 100)}%`} />
}

/**
 * Paper scan review gate (28 Dec 2026, phase 1).
 *
 * The operator pastes OCR text (phase 2 feeds it from a self-hosted
 * in-browser OCR engine - docs/paper-scan.md). Proposals are shown
 * with per-field confidence; only high-confidence, warning-free
 * proposals start ticked, every value stays editable, and nothing
 * reaches the host form until the operator presses Fill. The pasted
 * text lives only in this component's state and Clear wipes it.
 */
const PaperScanReview = ({ onApply, allowedFields }: PaperScanReviewProps) => {
  const [kind, setKind] = useState<PaperKind | 'auto'>('auto')
  const [text, setText] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [read, setRead] = useState(false)
  const [applied, setApplied] = useState(false)

  const fieldLabel = (field: string): string => {
    const key = `FIELD_${field}` as keyof typeof strings
    const label = strings[key]
    return typeof label === 'string' ? label : field
  }

  const onRead = () => {
    const result = parsePaperText({ text, kind: kind === 'auto' ? undefined : kind })
    const proposals = allowedFields
      ? result.proposals.filter((proposal) => allowedFields.includes(proposal.field))
      : result.proposals
    setRows(proposals.map((proposal) => ({
      proposal,
      ticked: isPreTicked(proposal),
      value: proposal.value,
    })))
    setWarnings(result.warnings)
    setRead(true)
    setApplied(false)
  }

  const onClear = () => {
    // Privacy: the paper text (identity numbers) leaves memory here.
    setText('')
    setRows([])
    setWarnings([])
    setRead(false)
    setApplied(false)
  }

  const onFill = () => {
    const values: Record<string, string> = {}
    for (const row of rows) {
      if (row.ticked && row.value.trim()) {
        values[row.proposal.field] = row.value.trim()
      }
    }
    if (Object.keys(values).length) {
      onApply(values)
      setApplied(true)
    }
  }

  return (
    <div className="paper-scan-review">
      <p className="form-help">{strings.HELP}</p>

      <FormControl fullWidth margin="dense">
        <InputLabel>{strings.KIND}</InputLabel>
        <Select
          label={strings.KIND}
          value={kind}
          onChange={(e) => setKind(e.target.value as PaperKind | 'auto')}
          variant="standard"
          fullWidth
        >
          <MenuItem value="auto">{strings.KIND_AUTO}</MenuItem>
          <MenuItem value="cin">{strings.KIND_CIN}</MenuItem>
          <MenuItem value="permis">{strings.KIND_PERMIS}</MenuItem>
          <MenuItem value="carte-grise">{strings.KIND_CARTE_GRISE}</MenuItem>
          <MenuItem value="rc">{strings.KIND_RC}</MenuItem>
          <MenuItem value="facture">{strings.KIND_FACTURE}</MenuItem>
        </Select>
      </FormControl>

      <TextField
        label={strings.PASTE_LABEL}
        value={text}
        onChange={(e) => setText(e.target.value)}
        multiline
        minRows={4}
        fullWidth
        margin="dense"
        variant="standard"
        autoComplete="off"
      />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <Button variant="outlined" onClick={onRead} disabled={!text.trim()}>
          {strings.READ_BUTTON}
        </Button>
        <Button variant="text" onClick={onClear} disabled={!text && !rows.length}>
          {strings.CLEAR_BUTTON}
        </Button>
      </div>

      {warnings.map((warning) => (
        <Alert key={warning} severity="warning" style={{ marginTop: 8 }}>
          {warning}
        </Alert>
      ))}

      {read && !rows.length && (
        <Alert severity="info" style={{ marginTop: 8 }}>
          {strings.NO_PROPOSALS}
        </Alert>
      )}

      {rows.map((row, index) => (
        <div key={row.proposal.field} style={{ marginTop: 8 }}>
          <FormControlLabel
            control={(
              <Checkbox
                checked={row.ticked}
                onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, ticked: e.target.checked } : r)))}
                color="primary"
              />
            )}
            label={fieldLabel(row.proposal.field)}
          />
          {confidenceChip(row.proposal)}
          <FormControl fullWidth margin="dense">
            <Input
              value={row.value}
              onChange={(e) => setRows(rows.map((r, i) => (i === index ? { ...r, value: e.target.value } : r)))}
              type="text"
              autoComplete="off"
              dir="auto"
            />
          </FormControl>
          {row.proposal.warning && (
            <Alert severity="warning" style={{ marginTop: 4 }}>
              {row.proposal.warning}
            </Alert>
          )}
        </div>
      ))}

      {!!rows.length && (
        <Button
          variant="contained"
          color="primary"
          onClick={onFill}
          disabled={!rows.some((row) => row.ticked && row.value.trim())}
          style={{ marginTop: 12 }}
        >
          {strings.APPLY_BUTTON}
        </Button>
      )}

      {applied && (
        <Alert severity="success" style={{ marginTop: 8 }}>
          {strings.APPLIED}
        </Alert>
      )}
    </div>
  )
}

export default PaperScanReview
