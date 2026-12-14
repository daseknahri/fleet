import React, { useState } from 'react'
import { Button } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as BookingService from '@/services/BookingService'
import { strings } from '@/lang/whatsapp-payment'

interface WhatsAppPaymentPanelProps {
  booking: bookcarsTypes.Booking
  sessionId?: string
}

/**
 * WhatsApp payment flow (user decision 10 Dec 2026) — customer panel:
 * pay by bank transfer to the agency RIB, send the proof over WhatsApp
 * (wa.me deep link, reference + amount prefilled), then declare it so
 * staff see it in their confirmation queue. Hidden entirely when the
 * agency has no WhatsApp number set or nothing is outstanding. The
 * deposit stays due at pickup, as the checkout already shows.
 */
const WhatsAppPaymentPanel = ({ booking, sessionId }: WhatsAppPaymentPanelProps) => {
  const info = booking.whatsappPayment
  const [declared, setDeclared] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  // R16 P2-1 — amountDue is the Rent remaining; approved charges are
  // counter-only and shown as a note (also when no rent is due).
  if (!info?.enabled || !info.whatsappNumber || (info.amountDue <= 0 && !(info.chargeAmountDue && info.chargeAmountDue > 0))) {
    return null
  }

  const amountLabel = `${info.amountDue} ${info.currency}`
  const digits = info.whatsappNumber.replace(/[^0-9]/g, '')
  const message = strings.MESSAGE
    .replace('{reference}', booking.reference || String(booking._id || ''))
    .replace('{amount}', amountLabel)
  const waLink = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`
  const pending = declared || !!info.pendingClaim
  // R16 P3-3 — a stale (long-undecided) claim may be redeclared when
  // the amount changed; the old claim goes to staff review, it is not
  // silently dropped.
  const stalePending = !declared && !!info.pendingClaim?.stale

  const handleDeclare = async () => {
    if (!booking._id || busy) {
      return
    }
    setBusy(true)
    setError(false)
    try {
      await BookingService.declareWhatsAppPayment(String(booking._id), {
        amount: info.amountDue,
        reference: booking.reference,
        sessionId,
      })
      setDeclared(true)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="whatsapp-payment">
      <h2>{strings.TITLE}</h2>
      <p>{strings.INTRO}</p>
      {info.amountDue > 0 && (
        <p>
          <strong>{strings.AMOUNT}: </strong>
          {amountLabel}
        </p>
      )}
      {info.chargeAmountDue !== undefined && info.chargeAmountDue > 0 && (
        <p>{strings.CHARGES_AT_COUNTER.replace('{amount}', `${info.chargeAmountDue} ${info.currency}`)}</p>
      )}
      {(info.bankDetails || info.rib) && (
        <div className="whatsapp-payment-bank">
          <strong>{strings.BANK_DETAILS}</strong>
          {info.bankDetails?.accountHolder && (
            <div>{strings.ACCOUNT_HOLDER}: {info.bankDetails.accountHolder}</div>
          )}
          {info.bankDetails?.bankName && (
            <div>{strings.BANK}: {info.bankDetails.bankName}</div>
          )}
          {(info.bankDetails?.iban || info.rib) && (
            <div>{strings.IBAN}: {info.bankDetails?.iban || info.rib}</div>
          )}
          {info.bankDetails?.swiftBic && (
            <div>{strings.SWIFT}: {info.bankDetails.swiftBic}</div>
          )}
        </div>
      )}
      <p>{strings.REFERENCE_NOTE}</p>
      {info.lastRejection && !pending && (
        <p className="whatsapp-payment-rejected">
          {strings.REJECTED.replace('{reason}', info.lastRejection.reason)}
        </p>
      )}
      {info.amountDue <= 0 ? null : pending && !stalePending ? (
        <p className="whatsapp-payment-pending">{strings.PENDING}</p>
      ) : (
        <>
          {stalePending && <p className="whatsapp-payment-pending">{strings.STALE_PENDING}</p>}
        <div className="whatsapp-payment-actions">
          <Button
            variant="contained"
            className="btn-primary btn-margin-bottom"
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
          >
            {strings.OPEN_WHATSAPP}
          </Button>
          <Button
            variant="outlined"
            className="btn-margin-bottom"
            onClick={handleDeclare}
            disabled={busy}
          >
            {busy ? strings.DECLARING : strings.DECLARE}
          </Button>
          {error && <p className="whatsapp-payment-error">{strings.DECLARE_ERROR}</p>}
        </div>
        </>
      )}
    </div>
  )
}

export default WhatsAppPaymentPanel
