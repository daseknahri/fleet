import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Typography } from '@mui/material'
import strings from '@/lang/contract-operations'
import { strings as commonStrings } from '@/lang/common'
import { signatureInkMetrics, SignaturePoint } from ':bookcars-helper'

interface Props {
  disabled?: boolean
  /** Receives the drawn signature as a PNG file (white background). */
  onSave: (file: File) => void | Promise<void>
  onCancel: () => void
}

type Point = SignaturePoint

// Wave D — handover signature pad (D6: handover signature allowed).
// Pointer events cover touch + mouse + pen; the canvas bitmap is
// sized to its displayed box x devicePixelRatio so it stays sharp
// and usable at 390px. Strokes are kept as point lists, which makes
// undo/clear exact redraws instead of bitmap snapshots. Save is
// disabled while the pad is empty (empty-signature guard); the
// parent uploads the PNG through the existing contract-file route,
// so the signature is stored on the booking's inspection record.
//
// R16 P3-8 hardening:
//  - minimum ink: a single accidental tap (one dot) is not a savable
//    signature (signatureInkMetrics: stroke length + bounding box);
//  - pointerId tracking: only the pointer that started a stroke may
//    extend/end it — a second finger/palm cannot overwrite or append
//    to the current stroke;
//  - incremental redraw: pointermove draws only the new segment
//    (full redraws happen on resize/undo/clear/end), so long
//    scribbles are O(n), not O(n^2);
//  - a null canvas.toBlob result surfaces an error instead of
//    silently doing nothing.
const SignaturePad = ({ disabled, onSave, onCancel }: Props) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const strokesRef = useRef<Point[][]>([])
  const currentStrokeRef = useRef<Point[] | null>(null)
  const activePointerIdRef = useRef<number | null>(null)
  const [strokeCount, setStrokeCount] = useState(0)
  const [sufficientInk, setSufficientInk] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)

  const prepareContext = useCallback((): { canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D } | null => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) {
      return null
    }
    ctx.strokeStyle = '#111'
    ctx.lineWidth = Math.max(2, canvas.width / 220)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    return { canvas, ctx }
  }, [])

  const drawSegment = useCallback((from: Point, to: Point) => {
    const prepared = prepareContext()
    if (!prepared) {
      return
    }
    const { canvas, ctx } = prepared
    ctx.beginPath()
    ctx.moveTo(from.x * canvas.width, from.y * canvas.height)
    // A zero-length segment still paints a dot (round cap).
    ctx.lineTo(to.x * canvas.width + (from === to ? 0.1 : 0), to.y * canvas.height + (from === to ? 0.1 : 0))
    ctx.stroke()
  }, [prepareContext])

  const redraw = useCallback(() => {
    const prepared = prepareContext()
    if (!prepared) {
      return
    }
    const { canvas, ctx } = prepared
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const drawStroke = (stroke: Point[]) => {
      if (stroke.length === 0) {
        return
      }
      ctx.beginPath()
      ctx.moveTo(stroke[0].x * canvas.width, stroke[0].y * canvas.height)
      if (stroke.length === 1) {
        ctx.lineTo(stroke[0].x * canvas.width + 0.1, stroke[0].y * canvas.height + 0.1)
      } else {
        stroke.slice(1).forEach((point) => ctx.lineTo(point.x * canvas.width, point.y * canvas.height))
      }
      ctx.stroke()
    }
    strokesRef.current.forEach(drawStroke)
    if (currentStrokeRef.current) {
      drawStroke(currentStrokeRef.current)
    }
  }, [prepareContext])

  const refreshInk = useCallback(() => {
    setStrokeCount(strokesRef.current.length)
    setSufficientInk(signatureInkMetrics(strokesRef.current).sufficient)
  }, [])

  // Size the bitmap once on mount (and on resize, preserving strokes
  // because points are stored normalised 0..1).
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      return undefined
    }
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.max(1, Math.round(rect.width * ratio))
      canvas.height = Math.max(1, Math.round(rect.height * ratio))
      redraw()
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [redraw])

  const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = canvasRef.current!.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    }
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || saving || activePointerIdRef.current !== null) {
      // A second finger/palm while a stroke is active is ignored.
      return
    }
    event.preventDefault()
    canvasRef.current?.setPointerCapture(event.pointerId)
    activePointerIdRef.current = event.pointerId
    const point = pointFromEvent(event)
    currentStrokeRef.current = [point]
    setSaveError(false)
    drawSegment(point, point)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!currentStrokeRef.current || event.pointerId !== activePointerIdRef.current) {
      return
    }
    event.preventDefault()
    const point = pointFromEvent(event)
    const previous = currentStrokeRef.current[currentStrokeRef.current.length - 1]
    currentStrokeRef.current.push(point)
    // Incremental: only the new segment paints.
    drawSegment(previous, point)
  }

  const endStroke = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerId !== activePointerIdRef.current) {
      return
    }
    activePointerIdRef.current = null
    if (currentStrokeRef.current && currentStrokeRef.current.length > 0) {
      strokesRef.current = [...strokesRef.current, currentStrokeRef.current]
    }
    currentStrokeRef.current = null
    refreshInk()
    redraw()
  }

  const clear = () => {
    strokesRef.current = []
    currentStrokeRef.current = null
    activePointerIdRef.current = null
    setSaveError(false)
    refreshInk()
    redraw()
  }

  const undo = () => {
    strokesRef.current = strokesRef.current.slice(0, -1)
    refreshInk()
    redraw()
  }

  const save = async () => {
    const canvas = canvasRef.current
    if (!canvas || !signatureInkMetrics(strokesRef.current).sufficient) {
      return
    }
    setSaving(true)
    setSaveError(false)
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) {
        // R16 P3-8 — surface the failure; never a silent no-op.
        setSaveError(true)
        return
      }
      await onSave(new File([blob], 'handover-signature.png', { type: 'image/png' }))
    } catch {
      setSaveError(true)
    } finally {
      setSaving(false)
    }
  }

  const busy = disabled || saving

  return (
    <div data-testid="signature-pad" style={{ marginTop: 8 }}>
      <Typography variant="subtitle2" component="h4">{strings.SIGN_HERE}</Typography>
      <canvas
        ref={canvasRef}
        aria-label={strings.SIGN_HERE}
        style={{
          display: 'block',
          width: '100%',
          maxWidth: 560,
          height: 180,
          border: '1px solid #999',
          borderRadius: 4,
          background: '#fff',
          touchAction: 'none',
          cursor: 'crosshair',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endStroke}
        onPointerCancel={endStroke}
      />
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <Button variant="contained" disabled={busy || !sufficientInk} onClick={save} sx={{ minHeight: 44 }}>
          {strings.SAVE_SIGNATURE}
        </Button>
        <Button variant="outlined" disabled={busy || strokeCount === 0} onClick={undo} sx={{ minHeight: 44 }}>
          {strings.UNDO_SIGNATURE}
        </Button>
        <Button variant="outlined" disabled={busy || strokeCount === 0} onClick={clear} sx={{ minHeight: 44 }}>
          {commonStrings.CLEAR}
        </Button>
        <Button variant="text" disabled={busy} onClick={onCancel} sx={{ minHeight: 44 }}>
          {commonStrings.CANCEL}
        </Button>
      </div>
      {strokeCount === 0 && (
        <Typography variant="caption" color="text.secondary">{strings.SIGNATURE_EMPTY_HINT}</Typography>
      )}
      {strokeCount > 0 && !sufficientInk && (
        <Typography variant="caption" color="text.secondary">{strings.SIGNATURE_TOO_SMALL}</Typography>
      )}
      {saveError && (
        <Typography variant="caption" color="error" role="alert">{strings.SIGNATURE_SAVE_FAILED}</Typography>
      )}
    </div>
  )
}

export default SignaturePad
