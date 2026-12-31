import React, { useCallback, useMemo, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, InputLabel, MenuItem, Select, Switch, Tab, Tabs, TextField, Typography,
} from '@mui/material'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import PictureAsPdfRoundedIcon from '@mui/icons-material/PictureAsPdfRounded'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import Layout from '@/components/Layout'
import AccessDenied from '@/components/AccessDenied'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import * as InvoiceService from '@/services/InvoiceService'
import * as QuoteService from '@/services/QuoteService'
import * as CarService from '@/services/CarService'
import * as BookingService from '@/services/BookingService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import * as ApprovalService from '@/services/ApprovalService'
import * as SupplierService from '@/services/SupplierService'
import * as UserService from '@/services/UserService'
import { useSearchParams } from 'react-router-dom'
import { formatAmount as formatSharedAmount, formatAmountValueForLanguage, formatDate as formatAgencyDate, uiLocale, AGENCY_TIME_ZONE, MAX_MONEY_AMOUNT } from '@/utils/format'
import env from '@/config/env.config'
import { quoteNumbersValid, isPlausiblePhone } from '@/utils/formValidation'
import { strings as commonStrings } from '@/lang/common'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import * as helper from '@/utils/helper'
import { strings } from '@/lang/invoices'
import { clientTemplate, invoiceWhatsAppUrl } from '@/utils/whatsapp'
import { fetchAllPages } from '@/utils/fetchAllPages'
import { strings as dashboardStrings } from '@/lang/dashboard'
import BookingPickerAutocomplete from '@/components/BookingPickerAutocomplete'
import { mergePickerRows } from '@/components/bookingPickerSearch'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { strings as blStrings } from '@/lang/booking-list'
import SupplierSelectList from '@/components/SupplierSelectList'
import FinesPanel from '@/components/FinesPanel'

import '@/assets/css/invoices.css'

type Invoice = InvoiceService.InvoiceWithApproval

const bookingOf = (invoice: Invoice): bookcarsTypes.Booking | undefined => (
  typeof invoice.booking === 'string' ? undefined : invoice.booking
)
const bookingIdOf = (invoice: Invoice): string => (
  typeof invoice.booking === 'string' ? invoice.booking : invoice.booking?._id || ''
)
const clientName = (invoice: Invoice): string => {
  const driver = bookingOf(invoice)?.driver
  return driver && typeof driver !== 'string' ? driver.fullName || driver.email || '—' : '—'
}
const carLabel = (invoice: Invoice): string => {
  const car = bookingOf(invoice)?.car
  if (!car || typeof car === 'string') return '—'
  return `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`
}
const contractLabel = (invoice: Invoice): string => {
  const booking = bookingOf(invoice)
  return booking?.reference || bookingIdOf(invoice).slice(-8).toUpperCase() || '—'
}
// GA-PAR-23: the client's stored phone comes from the invoice payload
// (backend populates booking.driver with fullName/email/phone). No number
// is ever fabricated: undefined here disables the WhatsApp action.
const clientPhone = (invoice: Invoice): string | undefined => {
  const driver = bookingOf(invoice)?.driver
  return driver && typeof driver !== 'string' ? driver.phone || undefined : undefined
}
// R32 (gap-hunt #6): the WhatsApp prefill follows the client's stored
// language (backend populates booking.driver.language), not the UI's.
const clientLanguage = (invoice: Invoice): string | undefined => {
  const driver = bookingOf(invoice)?.driver
  return driver && typeof driver !== 'string' ? driver.language || undefined : undefined
}
const agencyNameOf = (invoice: Invoice, fallback: string): string => {
  const supplier = invoice.supplier
  if (supplier && typeof supplier !== 'string') {
    return supplier.fullName || fallback
  }
  return fallback
}

const formatAmount = (amount: number | undefined, currency?: string) => formatSharedAmount(amount, currency)
// GA-PAR-23: number only (the WhatsApp template carries {currency} itself).
// R32: formatted in the client's language, like the template around it.
const formatAmountValue = (amount: number | undefined, language?: string) => (
  formatAmountValueForLanguage(amount, language)
)

// B NEW-B02 (W4b) — the tooltip behind the 'Rent held' line: one row
// per unlinked posted rent payment, with the reason it is not linked.
const heldRentTitle = (invoice: bookcarsTypes.Invoice): string => {
  const payments = invoice.heldRentPayments || []
  if (payments.length === 0) {
    return ''
  }
  return payments.map((payment) => {
    const reason = payment.reason === 'linkedElsewhere' && payment.linkedInvoice
      ? strings.HELD_REASON_LINKED_ELSEWHERE.replace('{invoice}', payment.linkedInvoice)
      : payment.reason === 'aboveThreshold'
        ? strings.HELD_REASON_ABOVE_THRESHOLD
        : payment.reason === 'noIssuedInvoice'
          ? strings.HELD_REASON_NO_ISSUED_INVOICE
          : strings.HELD_REASON_UNLINKED
    return `${formatAmount(payment.amount, invoice.currency)} · ${payment.method} · ${payment.date ? formatAgencyDate(payment.date) : ''} · ${reason}`
  }).join('\n')
}

const statusLabel = (status: bookcarsTypes.InvoiceStatus) => (
  status === bookcarsTypes.InvoiceStatus.Issued ? strings.ISSUED
    : status === bookcarsTypes.InvoiceStatus.Voided ? strings.VOIDED : strings.DRAFT
)
const statusColor = (status: bookcarsTypes.InvoiceStatus) => (
  status === bookcarsTypes.InvoiceStatus.Issued ? 'success'
    : status === bookcarsTypes.InvoiceStatus.Voided ? 'error' : 'default'
) as 'success' | 'error' | 'default'
const paymentLabel = (paymentStatus?: string) => (
  paymentStatus === 'paid' ? strings.PAID_STATUS : paymentStatus === 'partial' ? strings.PARTIAL : strings.UNPAID
)
const paymentColor = (paymentStatus?: string) => (
  paymentStatus === 'paid' ? 'success' : paymentStatus === 'partial' ? 'warning' : 'default'
) as 'success' | 'warning' | 'default'
// OpFix25 A gap 2 — the chip reads the derived received truth, not
// the stored linked-only paymentStatus: money received on the
// booking but not yet linked to this invoice is labelled as such,
// never "Unpaid".
const derivedPaymentStatusOf = (invoice: Invoice): string => (
  invoice.derivedPaymentStatus || invoice.paymentStatus || 'unpaid'
)
const paymentChipLabel = (invoice: Invoice): string => (
  invoice.receivedNotLinked && !(invoice.linkedReceivedAmount || invoice.paidAmount)
    ? strings.RECEIVED_NOT_LINKED
    : paymentLabel(derivedPaymentStatusOf(invoice))
)

type Quote = bookcarsTypes.Quote

const quoteClientName = (quote: Quote): string => {
  const client = quote.client
  if (client && typeof client !== 'string') return client.fullName || client.email || '—'
  const booking = quote.booking && typeof quote.booking !== 'string' ? quote.booking : undefined
  const driver = booking?.driver
  if (driver && typeof driver !== 'string') return driver.fullName || driver.email || '—'
  return quote.clientSnapshot?.name || '—'
}
const quoteCarLabel = (quote: Quote): string => {
  const car = quote.car
  if (car && typeof car !== 'string') return `${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`
  const booking = quote.booking && typeof quote.booking !== 'string' ? quote.booking : undefined
  const bCar = booking?.car
  if (bCar && typeof bCar !== 'string') return `${bCar.name}${bCar.licensePlate ? ` · ${bCar.licensePlate}` : ''}`
  return quote.carLabel || '—'
}
const quoteContractLabel = (quote: Quote): string => {
  const booking = quote.booking && typeof quote.booking !== 'string' ? quote.booking : undefined
  if (booking) return booking.reference || (booking._id || '').slice(-8).toUpperCase()
  return typeof quote.booking === 'string' ? quote.booking.slice(-8).toUpperCase() : '—'
}
const quoteStatusLabel = (status: bookcarsTypes.QuoteStatus) => (
  status === bookcarsTypes.QuoteStatus.Sent ? strings.Q_SENT
    : status === bookcarsTypes.QuoteStatus.Accepted ? strings.Q_ACCEPTED
      : status === bookcarsTypes.QuoteStatus.Expired ? strings.Q_EXPIRED
        : status === bookcarsTypes.QuoteStatus.Converted ? strings.Q_CONVERTED : strings.Q_DRAFT
)
const quoteStatusColor = (status: bookcarsTypes.QuoteStatus) => (
  status === bookcarsTypes.QuoteStatus.Accepted ? 'success'
    : status === bookcarsTypes.QuoteStatus.Converted ? 'primary'
      : status === bookcarsTypes.QuoteStatus.Expired ? 'error'
        : status === bookcarsTypes.QuoteStatus.Sent ? 'warning' : 'default'
) as 'success' | 'primary' | 'error' | 'warning' | 'default'

const Invoices = () => {
  const { user: currentUser } = useUserContext() as UserContextType
  const agencyPermissions = useAgencyPermissions()
  const invoicesDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadInvoices)
  const canManage = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageInvoices)
  // R5 roles: counter records/attaches fines (RecordFines); money
  // actions on a fine stay canManage (ManageInvoices).
  const canRecordFines = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.RecordFines)
  // R5 roles: ReadOnly reads invoices/fines without the payment
  // ledger; only fetch payments for roles that may read them.
  const canReadPayments = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ReadPayments)

  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [bookings, setBookings] = useState<bookcarsTypes.Booking[]>([])
  const [payments, setPayments] = useState<bookcarsTypes.RentalPayment[]>([])
  const [approvals, setApprovals] = useState<ApprovalService.Approval[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  // Wave D — search/filters/tab in the URL query (shareable, back
  // button restores); defaults stay param-less.
  const [searchParams, setSearchParams] = useSearchParams()
  const updateParams = (updates: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(searchParams)
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === '') {
        next.delete(key)
      } else {
        next.set(key, value)
      }
    })
    setSearchParams(next, { replace })
  }
  const keyword = searchParams.get('q') || ''
  const setKeyword = (value: string) => updateParams({ q: value || null }, true)
  const statusFilter = searchParams.get('status') || ''
  const setStatusFilter = (value: string) => updateParams({ status: value || null })
  const paymentFilter = searchParams.get('payment') || ''
  const setPaymentFilter = (value: string) => updateParams({ payment: value || null })
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createBooking, setCreateBooking] = useState('')
  const [voidTarget, setVoidTarget] = useState<Invoice | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [payTarget, setPayTarget] = useState<Invoice | null>(null)
  const [payPayment, setPayPayment] = useState('')
  // F7 / W3 B-5 — unlink dialog (payment + recorded reason).
  const [unlinkTarget, setUnlinkTarget] = useState<{ invoice: Invoice, payment: string } | null>(null)
  const [unlinkReason, setUnlinkReason] = useState('')
  // GA-PAR-05: Quotes tab (same page, no new route)
  const tab: 'invoices' | 'quotes' | 'fines' = searchParams.get('tab') === 'quotes' ? 'quotes'
    : searchParams.get('tab') === 'fines' ? 'fines' : 'invoices'
  const setTab = (value: 'invoices' | 'quotes' | 'fines') => updateParams({ tab: value === 'invoices' ? null : value })
  const [quotes, setQuotes] = useState<Quote[]>([])
  const [cars, setCars] = useState<bookcarsTypes.Car[]>([])
  // R23 picker: one recent page up front, typed search server-side;
  // pickerPartial means the loud fallback walk (or car/driver walk
  // ceiling) answered, not merely that a first page exists.
  const [pickerPartial, setPickerPartial] = useState(false)
  const [pickerSuppliers, setPickerSuppliers] = useState<string[]>([])
  const [drivers, setDrivers] = useState<bookcarsTypes.User[]>([])
  const [quoteKeyword, setQuoteKeyword] = useState('')
  const [quoteStatusFilter, setQuoteStatusFilter] = useState('')
  // R29 (gap-hunt #5): quotes are one bounded server page; the
  // keyword/status filters run server-side across every page.
  // Refs mirror page/filter so the main load() (after quote
  // actions) reloads the page the operator is looking at.
  const [quotePage, setQuotePage] = useState(1)
  const [quoteTotal, setQuoteTotal] = useState(0)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const quotePageRef = React.useRef(1)
  const quoteKeywordRef = React.useRef('')
  const quoteStatusRef = React.useRef('')
  const [quoteDialogOpen, setQuoteDialogOpen] = useState(false)
  const [quoteEditId, setQuoteEditId] = useState<string | null>(null)
  const [qClientMode, setQClientMode] = useState<'registered' | 'free'>('free')
  const [qClientId, setQClientId] = useState('')
  const [qClientName, setQClientName] = useState('')
  const [qClientPhone, setQClientPhone] = useState('')
  const [qClientCin, setQClientCin] = useState('')
  const [qClientCompany, setQClientCompany] = useState('')
  const [qClientIce, setQClientIce] = useState('')
  const [qCarMode, setQCarMode] = useState<'registered' | 'free'>('free')
  const [qCarId, setQCarId] = useState('')
  const [qCarLabel, setQCarLabel] = useState('')
  const [qBookingId, setQBookingId] = useState('')
  const [qDays, setQDays] = useState('')
  const [qDailyRate, setQDailyRate] = useState('')
  const [qSubtotal, setQSubtotal] = useState('')
  const [qTaxAmount, setQTaxAmount] = useState('')
  const [qTaxRate, setQTaxRate] = useState('')
  const [qTaxIncluded, setQTaxIncluded] = useState(false)
  const [qSupplier, setQSupplier] = useState<bookcarsTypes.Option | undefined>(undefined)
  const isAdmin = helper.admin(currentUser)

  const userRef = React.useRef<bookcarsTypes.User | undefined>(undefined)
  // Synchronous lock for every runAction (create/issue/void/link/
  // unlink/quotes): state-only busy lets a same-tick double tap
  // fire twice (form-error sweep 23 Dec).
  const busyRef = React.useRef(false)
  const load = useCallback(async (user?: bookcarsTypes.User) => {
    if (!user) {
      setLoading(false)
      return
    }
    userRef.current = user
    // QA 12 Dec — staff loads wait for permissions; denied roles get the
    // AccessDenied state without firing 403 requests.
    if (user.type === bookcarsTypes.UserType.Staff && !agencyPermissions?.loaded) {
      return
    }
    if (invoicesDenied) {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(false)
    try {
      const supplierIds = helper.admin(user)
        ? bookcarsHelper.flattenSuppliers(await SupplierService.getAllSuppliers())
        : [agencyPermissions?.supplier || user._id || '']
      const [invoiceRows, bookingResult, paymentRows, approvalRows, quoteRows, carResult, driverResult] = await Promise.all([
        InvoiceService.listAll(),
        // R23: ONE recent slim page (was: walk the whole slim book);
        // typing in the dialogs searches server-side. Loud fallback
        // walk inside the service if the slim endpoint fails.
        BookingService.searchBookingPicker(supplierIds, Object.values(bookcarsTypes.BookingStatus), ''),
        canReadPayments ? RentalPaymentService.listAll() : Promise.resolve([] as bookcarsTypes.RentalPayment[]),
        // R27 (residual #4) - bounded page, pending first: the
        // blocking (pending) invoice approvals are the ones this
        // surface must never miss; decided state also rides on
        // invoice.approvalDecision itself, so history past this
        // page cannot hide a live block.
        ApprovalService.list({ subjectType: 'invoice', page: 1, size: 100 })
          .then((page) => page.rows)
          .catch(() => [] as ApprovalService.Approval[]),
        QuoteService.list({ page: quotePageRef.current, size: 50, keyword: quoteKeywordRef.current || undefined, status: (quoteStatusRef.current || undefined) as bookcarsTypes.QuoteStatus | undefined }).catch(() => null),
        // R19: walk every page - a car/driver past row 1,000 used
        // to vanish from the quote pickers silently.
        fetchAllPages((page, size) => CarService.getCars('', { suppliers: supplierIds }, page, size)).catch(() => null),
        fetchAllPages((page, size) => UserService.getDrivers('', page, size)).catch(() => null),
      ])
      setInvoices(invoiceRows || [])
      setPickerSuppliers(supplierIds)
      setBookings(bookingResult?.rows || [])
      setPickerPartial(Boolean(bookingResult?.fallback || carResult?.partial || driverResult?.partial))
      setPayments(paymentRows || [])
      setApprovals(approvalRows || [])
      setQuotes(quoteRows?.rows || [])
      setQuoteTotal(quoteRows?.total || 0)
      if (quoteRows) {
        quotePageRef.current = quoteRows.page
        setQuotePage(quoteRows.page)
      }
      setCars(carResult?.rows || [])
      setDrivers(driverResult?.rows || [])
    } catch (error) {
      setLoadError(true)
      helper.error(error)
    } finally {
      setLoading(false)
    }
  }, [agencyPermissions?.supplier, agencyPermissions?.loaded, invoicesDenied, canReadPayments])

  React.useEffect(() => {
    if (agencyPermissions?.loaded && userRef.current) {
      void load(userRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyPermissions?.loaded])

  // N1 surface: the invoice's approval state (record field first, then the
  // approvals queue entry for this invoice) is shown as a visible status.
  const approvalStateOf = (invoice: Invoice): bookcarsTypes.ApprovalDecision | undefined => {
    if (invoice.approvalDecision) return invoice.approvalDecision
    const entry = approvals.find((a) => a.subjectType === 'invoice' && a.subject === invoice._id)
    return entry?.status
  }
  const approvalLabel = (state: bookcarsTypes.ApprovalDecision) => (
    state === bookcarsTypes.ApprovalDecision.Approved ? strings.APPROVAL_APPROVED
      : state === bookcarsTypes.ApprovalDecision.Rejected ? strings.APPROVAL_REJECTED : strings.APPROVAL_PENDING
  )
  const approvalBlocksPayment = (invoice: Invoice) => {
    const state = approvalStateOf(invoice)
    return state === bookcarsTypes.ApprovalDecision.Pending || state === bookcarsTypes.ApprovalDecision.Rejected
  }

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase()
    return invoices.filter((invoice) => {
      if (statusFilter && invoice.status !== statusFilter) return false
      if (paymentFilter && derivedPaymentStatusOf(invoice) !== paymentFilter) return false
      if (!needle) return true
      return [invoice.number || '', clientName(invoice), carLabel(invoice), contractLabel(invoice)]
        .some((value) => value.toLowerCase().includes(needle))
    })
  }, [invoices, keyword, statusFilter, paymentFilter])

  const isBookableBooking = (booking: bookcarsTypes.Booking) => {
    const activeBookingIds = new Set(
      invoices.filter((i) => i.status !== bookcarsTypes.InvoiceStatus.Voided).map((i) => bookingIdOf(i)),
    )
    return Boolean(booking._id
      && !activeBookingIds.has(booking._id)
      && booking.status !== bookcarsTypes.BookingStatus.Void
      && booking.status !== bookcarsTypes.BookingStatus.Cancelled)
  }
  const bookableBookings = bookings.filter(isBookableBooking)

  // R23: debounced typed search from the dialog pickers. Searched
  // rows merge into the known book; the create-invoice picker keeps
  // the bookable rule (already-chosen / exact-id row stays visible),
  // the quote link picker offers every contract.
  const searchPickerBookings = async (query: string, bookableOnly: boolean) => {
    const result = await BookingService.searchBookingPicker(
      pickerSuppliers, Object.values(bookcarsTypes.BookingStatus), query,
    )
    setBookings((prev) => mergePickerRows(prev, result.rows))
    if (result.fallback) {
      setPickerPartial(true)
    }
    return bookableOnly
      ? {
        ...result,
        rows: result.rows.filter((booking) => isBookableBooking(booking)
          || booking._id === createBooking || booking._id === query),
      }
      : result
  }

  const linkablePayments = (invoice: Invoice) => {
    const linkedIds = new Set<string>()
    invoices.forEach((i) => {
      if (i.status !== bookcarsTypes.InvoiceStatus.Voided) {
        ;(i.payments || []).forEach((p) => linkedIds.add(String(p)))
      }
    })
    const bookingId = bookingIdOf(invoice)
    return payments.filter((payment) => {
      const paymentBookingId = typeof payment.booking === 'string' ? payment.booking : payment.booking?._id
      if (paymentBookingId !== bookingId) return false
      // Only posted rent payments may be linked; deposit-purpose payments
      // are never offered (the API also refuses them with 400).
      if (payment.purpose && payment.purpose !== bookcarsTypes.RentalPaymentPurpose.Rent) return false
      if (payment.status && payment.status !== bookcarsTypes.RentalPaymentStatus.Posted) return false
      if (payment._id && linkedIds.has(payment._id)) return false
      return true
    })
  }

  const runAction = async (action: () => Promise<void>, success: string) => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setActionError('')
    setNotice('')
    try {
      await action()
      setNotice(success)
    } catch (err) {
      const message = helper.getErrorMessage(err, strings.ACTION_ERROR)
      setActionError(message.includes('rental payments') || message.includes('Only rent') ? strings.DEPOSIT_NOT_ALLOWED : message)
      // Refusal = stale list (already issued/linked/voided elsewhere):
      // reload so the dead action disappears instead of repeating.
      await load(currentUser || undefined).catch(() => undefined)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const handleCreate = () => runAction(async () => {
    await InvoiceService.create({ booking: createBooking })
    setCreateOpen(false)
    setCreateBooking('')
    await load(currentUser || undefined)
  }, strings.CREATED)

  const handleIssue = (invoice: Invoice) => runAction(async () => {
    await InvoiceService.issue(invoice._id as string)
    await load(currentUser || undefined)
  }, strings.ISSUED_OK)

  const handleVoid = () => {
    if (!voidTarget?._id) return
    runAction(async () => {
      await InvoiceService.voidInvoice(voidTarget._id as string, { reason: voidReason.trim() })
      setVoidTarget(null)
      setVoidReason('')
      await load(currentUser || undefined)
    }, strings.VOIDED_OK)
  }

  const handleRecordPayment = () => {
    if (!payTarget?._id) return
    runAction(async () => {
      await InvoiceService.recordPayment(payTarget._id as string, payPayment)
      setPayTarget(null)
      setPayPayment('')
      await load(currentUser || undefined)
    }, strings.PAYMENT_OK)
  }

  const handleUnlink = () => {
    if (!unlinkTarget?.invoice._id) return
    runAction(async () => {
      await InvoiceService.unlinkPayment(unlinkTarget.invoice._id as string, unlinkTarget.payment, unlinkReason.trim())
      setUnlinkTarget(null)
      setUnlinkReason('')
      setPayTarget(null)
      await load(currentUser || undefined)
    }, strings.UNLINKED)
  }

  // F7 / W3 B-4 — delivery log (status tracking only): the PDF
  // download is recorded as a print delivery, the wa.me open as a
  // whatsapp delivery. Nothing is sent by either call.
  const deliveryLine = (invoice: Invoice): string => {
    const deliveries = invoice.deliveries || []
    if (deliveries.length === 0) return ''
    return deliveries.map((d) => `${d.channel} ${new Date(d.at).toLocaleDateString(uiLocale(), { timeZone: AGENCY_TIME_ZONE, day: 'numeric', month: 'short' })}`).join(' · ')
  }

  // GA-PAR-23: opens the wa.me deep link in a new tab (no backend call).
  const openWhatsApp = (invoice: Invoice, url: string | null) => {
    if (!url) return
    window.open(url, '_blank', 'noopener')
    runAction(async () => {
      await InvoiceService.recordDelivery(invoice._id as string, bookcarsTypes.InvoiceDeliveryChannel.Whatsapp)
      await load(currentUser || undefined)
    }, '')
  }

  const handleDownloadPdf = (invoice: Invoice) => runAction(async () => {
    const blob = await InvoiceService.downloadPdf(invoice._id as string)
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `invoice-${invoice.number || invoice._id}.pdf`
    anchor.click()
    URL.revokeObjectURL(url)
    await InvoiceService.recordDelivery(invoice._id as string, bookcarsTypes.InvoiceDeliveryChannel.Print)
    await load(currentUser || undefined)
  }, '')

  // R29 #5: rows already arrive filtered + bounded from the
  // server; searching/filtering refetches page 1, the pager walks
  // the truthful total. A page emptied by an action steps back.
  const loadQuotes = useCallback(async (targetPage: number): Promise<void> => {
    setQuoteLoading(true)
    try {
      const result = await QuoteService.list({
        page: targetPage,
        size: 50,
        keyword: quoteKeywordRef.current || undefined,
        status: (quoteStatusRef.current || undefined) as bookcarsTypes.QuoteStatus | undefined,
      })
      if (result.rows.length === 0 && result.total > 0 && targetPage > 1) {
        await loadQuotes(Math.ceil(result.total / 50))
        return
      }
      quotePageRef.current = result.page
      setQuotePage(result.page)
      setQuoteTotal(result.total)
      setQuotes(result.rows)
    } catch (error) {
      helper.error(error)
    } finally {
      setQuoteLoading(false)
    }
  }, [])
  const quoteFilterMountedRef = React.useRef(false)
  React.useEffect(() => {
    if (!quoteFilterMountedRef.current) {
      quoteFilterMountedRef.current = true
      return
    }
    quoteKeywordRef.current = quoteKeyword.trim()
    quoteStatusRef.current = quoteStatusFilter
    const timer = globalThis.setTimeout(() => {
      void loadQuotes(1)
    }, 300)
    return () => globalThis.clearTimeout(timer)
  }, [quoteKeyword, quoteStatusFilter, loadQuotes])

  const openQuoteCreate = () => {
    setQuoteEditId(null)
    setQClientMode('free'); setQClientId(''); setQClientName(''); setQClientPhone(''); setQClientCin(''); setQClientCompany(''); setQClientIce('')
    setQCarMode('free'); setQCarId(''); setQCarLabel('')
    setQBookingId(''); setQDays(''); setQDailyRate(''); setQSubtotal(''); setQTaxAmount(''); setQTaxRate(''); setQTaxIncluded(false)
    setQSupplier(undefined)
    setQuoteDialogOpen(true)
  }

  const openQuoteEdit = (quote: Quote) => {
    setQuoteEditId(quote._id || null)
    if (quote.client) {
      setQClientMode('registered')
      setQClientId(typeof quote.client === 'string' ? quote.client : quote.client._id || '')
    } else {
      setQClientMode('free'); setQClientId('')
      setQClientName(quote.clientSnapshot?.name || ''); setQClientPhone(quote.clientSnapshot?.phone || ''); setQClientCin(quote.clientSnapshot?.cinNumber || '')
      setQClientCompany(quote.clientSnapshot?.companyName || ''); setQClientIce(quote.clientSnapshot?.companyIce || '')
    }
    if (quote.car) {
      setQCarMode('registered')
      setQCarId(typeof quote.car === 'string' ? quote.car : quote.car._id || '')
    } else {
      setQCarMode('free'); setQCarId(''); setQCarLabel(quote.carLabel || '')
    }
    setQBookingId(quote.booking ? (typeof quote.booking === 'string' ? quote.booking : quote.booking._id || '') : '')
    setQDays(quote.days !== undefined && quote.days !== null ? String(quote.days) : '')
    setQDailyRate(quote.dailyRate !== undefined && quote.dailyRate !== null ? String(quote.dailyRate) : '')
    // TVA incluse quotes reopen on the entered TTC price, not the
    // derived HT, so saving unchanged never re-derives HT from HT.
    setQTaxIncluded(!!quote.taxIncluded)
    setQSubtotal(String(quote.taxIncluded ? quote.total : quote.subtotal))
    if (quote.taxRate !== undefined && quote.taxRate !== null) {
      setQTaxRate(String(quote.taxRate)); setQTaxAmount('')
    } else {
      setQTaxRate(''); setQTaxAmount(quote.taxAmount ? String(quote.taxAmount) : '')
    }
    setQuoteDialogOpen(true)
  }

  const quotePayload = (): bookcarsTypes.CreateQuotePayload => ({
    supplier: isAdmin && !quoteEditId ? qSupplier?._id : undefined,
    client: qClientMode === 'registered' && qClientId ? qClientId : undefined,
    clientSnapshot: qClientMode === 'free' ? { name: qClientName.trim() || undefined, phone: qClientPhone.trim() || undefined, cinNumber: qClientCin.trim() || undefined, companyName: qClientCompany.trim() || undefined, companyIce: qClientIce.replace(/[\s-]+/g, '') || undefined } : undefined,
    car: qCarMode === 'registered' && qCarId ? qCarId : undefined,
    carLabel: qCarMode === 'free' && qCarLabel.trim() ? qCarLabel.trim() : undefined,
    booking: qBookingId || undefined,
    days: qDays.trim() !== '' ? Number(qDays) : undefined,
    dailyRate: qDailyRate.trim() !== '' ? Number(qDailyRate) : undefined,
    subtotal: qSubtotal.trim() !== '' ? Number(qSubtotal) : undefined,
    // Manual VAT amount is an override and wins; otherwise the rate
    // (explicit or agency) + incluse/excluse basis go to the server,
    // which derives HT/TVA/TTC in minor units.
    taxAmount: qTaxAmount.trim() !== '' ? Number(qTaxAmount) : undefined,
    taxRate: qTaxAmount.trim() === '' && qTaxRate.trim() !== '' ? Number(qTaxRate) : undefined,
    taxIncluded: qTaxAmount.trim() === '' ? qTaxIncluded : undefined,
  })

  const handleQuoteSave = () => {
    // E2E-A: an all-empty / negative / huge quote, a registered
    // client/car mode with nothing selected, or an implausible free
    // phone must refuse here - not save a 0 quote or fail generic.
    if (!quoteNumbersValid({ days: qDays, dailyRate: qDailyRate, subtotal: qSubtotal, taxAmount: qTaxAmount })
      || (qTaxRate.trim() !== '' && (!Number.isFinite(Number(qTaxRate)) || Number(qTaxRate) < 0 || Number(qTaxRate) > 100))
      || (qClientMode === 'registered' && !qClientId)
      || (qCarMode === 'registered' && !qCarId)
      || (qClientMode === 'free' && qClientPhone.trim() !== '' && !isPlausiblePhone(qClientPhone))
      || (qClientMode === 'free' && qClientIce.trim() !== '' && !/^\d{15}$/.test(qClientIce.replace(/[\s-]+/g, '')))) {
      setActionError(commonStrings.FIELD_NOT_VALID)
      helper.error(undefined, commonStrings.FIELD_NOT_VALID)
      return
    }
    return runAction(async () => {
    if (quoteEditId) {
      await QuoteService.update(quoteEditId, quotePayload())
    } else {
      await QuoteService.create(quotePayload())
    }
    setQuoteDialogOpen(false)
    await load(currentUser || undefined)
    }, quoteEditId ? strings.Q_UPDATED : strings.Q_CREATED)
  }

  const handleQuoteTransition = (quote: Quote, status: bookcarsTypes.QuoteStatus, success: string) => runAction(async () => {
    await QuoteService.transition(quote._id as string, status)
    await load(currentUser || undefined)
  }, success)

  const handleQuoteConvert = (quote: Quote) => runAction(async () => {
    await QuoteService.convert(quote._id as string)
    await load(currentUser || undefined)
    setTab('invoices')
  }, strings.Q_CONVERTED_OK)

  const handleQuotePdf = (quote: Quote) => runAction(async () => {
    const blob = await QuoteService.downloadPdf(quote._id as string)
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `quote-${quote.number || quote._id}.pdf`
    anchor.click()
    URL.revokeObjectURL(url)
  }, '')


  return (
    <Layout strict onLoad={load}>
      {invoicesDenied ? <AccessDenied /> : (
        <div className="agency-invoices">
          <Box className="agency-invoices__heading">
            <div>
              <Typography component="h1" className="agency-invoices__title">{strings.TITLE}<HelpIcon text={`${helpStrings.HELP_INVOICE_TOTALS} ${helpStrings.HELP_INVOICE_HELD}`} /></Typography>
              <Typography className="agency-invoices__subtitle">{strings.SUBTITLE}</Typography>
            </div>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              <Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={() => load(currentUser || undefined)}>{strings.REFRESH}</Button>
              {canManage && tab === 'invoices' && (
                <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => setCreateOpen(true)}>{strings.CREATE}</Button>
              )}
              {canManage && tab === 'quotes' && (
                <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={openQuoteCreate}>{strings.Q_CREATE}</Button>
              )}
            </Box>
          </Box>

          <Tabs className="agency-invoices__tabs" value={tab} onChange={(_, value) => setTab(value)}>
            <Tab value="invoices" label={strings.TAB_INVOICES} />
            <Tab value="quotes" label={strings.TAB_QUOTES} />
            <Tab value="fines" label={strings.TAB_FINES} />
          </Tabs>

          {loadError && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void load(currentUser || undefined)}>{feedbackStrings.RETRY}</Button>}>{strings.ERROR}</Alert>}
          {pickerPartial && <Alert severity="warning" sx={{ mb: 2 }}>{dashboardStrings.PARTIAL_DATA}</Alert>}
          {actionError && <Alert severity="error" sx={{ mb: 2 }}>{actionError}</Alert>}
          {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}

          {tab === 'invoices' && (<>
          <Box className="agency-invoices__toolbar">
            <TextField size="small" label={strings.SEARCH} value={keyword} onChange={(e) => setKeyword(e.target.value)} sx={{ flex: '1 1 260px' }} />
            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel>{strings.STATUS}</InputLabel>
              <Select label={strings.STATUS} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <MenuItem value="">{strings.ALL_STATUSES}</MenuItem>
                <MenuItem value={bookcarsTypes.InvoiceStatus.Draft}>{strings.DRAFT}</MenuItem>
                <MenuItem value={bookcarsTypes.InvoiceStatus.Issued}>{strings.ISSUED}</MenuItem>
                <MenuItem value={bookcarsTypes.InvoiceStatus.Voided}>{strings.VOIDED}</MenuItem>
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel>{strings.PAYMENT_STATUS}</InputLabel>
              <Select label={strings.PAYMENT_STATUS} value={paymentFilter} onChange={(e) => setPaymentFilter(e.target.value)}>
                <MenuItem value="">{strings.ALL_PAYMENTS}</MenuItem>
                <MenuItem value="unpaid">{strings.UNPAID}</MenuItem>
                <MenuItem value="partial">{strings.PARTIAL}</MenuItem>
                <MenuItem value="paid">{strings.PAID_STATUS}</MenuItem>
              </Select>
            </FormControl>
          </Box>

          {loading ? (
            <Box sx={{ p: 5, textAlign: 'center' }}><CircularProgress /><Typography>{strings.LOADING}</Typography></Box>
          ) : filtered.length === 0 ? (
            <Typography sx={{ p: 3 }}>{strings.EMPTY}</Typography>
          ) : (
            <div className="agency-invoices__panel">
              <div className="agency-invoices__head agency-invoices__grid">
                <span>{strings.NUMBER}</span><span>{strings.CLIENT}</span><span>{strings.CAR}</span>
                <span>{strings.STATUS}</span><span>{strings.PAYMENT_STATUS}</span><span>{strings.TOTAL}</span>
                <span>{strings.PAID}</span><span>{strings.APPROVAL}</span><span />
              </div>
              {filtered.map((invoice) => {
                const approvalState = approvalStateOf(invoice)
                const blocked = approvalBlocksPayment(invoice)
                // R9-19 — an orphan Draft (booking deleted) has no
                // contract to issue against: the backend 409s it, so
                // the UI must not offer a live ISSUE button either.
                // R9-27 — a Draft created with a total but no line
                // breakdown carries subtotal 0: with no breakdown and
                // no VAT, the HT leg is the total itself (as the
                // older rows already render).
                const orphan = !bookingOf(invoice)
                const displaySubtotal = !invoice.subtotal && !invoice.taxAmount && invoice.total ? invoice.total : invoice.subtotal
                // GA-PAR-23: wa.me deep link (Issued only, rendered below).
                // Null when the client has no usable stored phone.
                const waUrl = invoiceWhatsAppUrl({
                  phone: clientPhone(invoice),
                  template: clientTemplate(strings, 'WA_INVOICE_MESSAGE', clientLanguage(invoice)),
                  clientName: clientName(invoice),
                  agencyName: agencyNameOf(invoice, currentUser?.fullName || ''),
                  invoiceNumber: invoice.number || '',
                  amountText: formatAmountValue(invoice.total, clientLanguage(invoice)),
                  currency: invoice.currency || env.CURRENCY,
                })
                return (
                  <div key={invoice._id} className="agency-invoices__row agency-invoices__grid">
                    <span data-label={strings.NUMBER}><strong>{invoice.number || strings.DRAFT_NUMBER}</strong><br /><small>{orphan ? strings.ORPHAN : contractLabel(invoice)}</small>{deliveryLine(invoice) && <><br /><small>{`${strings.DELIVERY}: ${deliveryLine(invoice)}`}</small></>}</span>
                    <span data-label={strings.CLIENT}>{clientName(invoice)}</span>
                    <span data-label={strings.CAR}>{carLabel(invoice)}</span>
                    <span data-label={strings.STATUS}><Chip size="small" color={statusColor(invoice.status)} label={statusLabel(invoice.status)} /></span>
                    <span data-label={strings.PAYMENT_STATUS}><Chip size="small" color={paymentColor(derivedPaymentStatusOf(invoice))} label={paymentChipLabel(invoice)} /></span>
                    <span data-label={strings.TOTAL}>{formatAmount(invoice.total, invoice.currency)}<br /><small>{`${strings.SUBTOTAL} ${formatAmount(displaySubtotal, invoice.currency)} · ${strings.TAX} ${formatAmount(invoice.taxAmount, invoice.currency)}`}</small></span>
                    <span data-label={strings.PAID}>{formatAmount(invoice.totalReceivedOnBooking ?? invoice.paidAmount, invoice.currency)}{invoice.receivedNotLinked && invoice.status !== bookcarsTypes.InvoiceStatus.Voided && <><br /><small><span title={heldRentTitle(invoice)}>{`${strings.LINKED_RECEIVED.replace('{amount}', formatAmount(invoice.linkedReceivedAmount ?? invoice.paidAmount, invoice.currency))} · ${strings.UNLINKED_RECEIVED.replace('{amount}', formatAmount(invoice.unlinkedReceivedAmount ?? invoice.heldRentAmount, invoice.currency))}`}</span></small></>}{invoice.status === bookcarsTypes.InvoiceStatus.Voided && invoice.voidedPaidAmount !== undefined && invoice.voidedPaidAmount > 0 && <><br /><small>{`${strings.VOIDED_PAID}: ${formatAmount(invoice.voidedPaidAmount, invoice.currency)}`}</small></>}</span>
                    <span data-label={strings.APPROVAL}>
                      {approvalState ? <Chip size="small" color={approvalState === bookcarsTypes.ApprovalDecision.Approved ? 'success' : approvalState === bookcarsTypes.ApprovalDecision.Rejected ? 'error' : 'warning'} label={approvalLabel(approvalState)} /> : '—'}
                      {blocked && <><br /><small>{strings.APPROVAL_BLOCKED}</small></>}
                      {invoice.status === bookcarsTypes.InvoiceStatus.Voided && invoice.voidReason && <><br /><small>{`${strings.VOID_REASON_VALUE}: ${invoice.voidReason}`}</small></>}
                    </span>
                    <span className="agency-invoices__actions">
                      {canManage && invoice.status === bookcarsTypes.InvoiceStatus.Draft && !orphan && (
                        <Button size="small" variant="contained" disabled={busy} onClick={() => handleIssue(invoice)}>{strings.ISSUE}</Button>
                      )}
                      {canManage && invoice.status === bookcarsTypes.InvoiceStatus.Draft && orphan && (
                        <span title={strings.ORPHAN_NO_ISSUE}><Button size="small" variant="contained" disabled>{strings.ISSUE}</Button></span>
                      )}
                      {canManage && invoice.status === bookcarsTypes.InvoiceStatus.Issued && (
                        <>
                          <Button size="small" variant="outlined" disabled={busy || blocked} onClick={() => { setPayTarget(invoice); setPayPayment('') }}>{strings.RECORD_PAYMENT}</Button>
                          <Button size="small" variant="outlined" color="error" disabled={busy} onClick={() => { setVoidTarget(invoice); setVoidReason('') }}>{strings.VOID}</Button>
                        </>
                      )}
                      {invoice.status === bookcarsTypes.InvoiceStatus.Issued && (
                        <Button size="small" startIcon={<PictureAsPdfRoundedIcon />} disabled={busy} onClick={() => handleDownloadPdf(invoice)}>{strings.DOWNLOAD_PDF}</Button>
                      )}
                      {invoice.status === bookcarsTypes.InvoiceStatus.Issued && (
                        <Button size="small" startIcon={<WhatsAppIcon />} disabled={busy || !waUrl} title={waUrl ? undefined : strings.WA_NO_PHONE} onClick={() => openWhatsApp(invoice, waUrl)}>{strings.WA_SEND}</Button>
                      )}
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          </>)}

          <Dialog open={createOpen} onClose={() => setCreateOpen(false)} fullWidth maxWidth="sm">
            <DialogTitle>{strings.CREATE_TITLE}</DialogTitle>
            <DialogContent className="agency-invoices__form">
              {/* R23: always render the picker - an empty first page
                  no longer means no bookable contract exists, typed
                  search reaches the whole book server-side. */}
              <BookingPickerAutocomplete
                label={strings.BOOKING}
                size="small"
                bookings={bookableBookings}
                value={createBooking}
                onChange={setCreateBooking}
                onSearch={(query) => searchPickerBookings(query, true)}
              />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setCreateOpen(false)}>{strings.CANCEL}</Button>
              <Button variant="contained" disabled={busy || !createBooking} onClick={handleCreate}>{strings.CREATE}</Button>
            </DialogActions>
          </Dialog>

          <Dialog open={!!voidTarget} onClose={() => setVoidTarget(null)} fullWidth maxWidth="sm">
            <DialogTitle>{strings.VOID_TITLE}</DialogTitle>
            <DialogContent className="agency-invoices__form">
              <TextField fullWidth size="small" label={strings.VOID_REASON} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setVoidTarget(null)}>{strings.CANCEL}</Button>
              <Button variant="contained" color="error" disabled={busy || voidReason.trim().length < 3} onClick={handleVoid}>{strings.VOID}</Button>
            </DialogActions>
          </Dialog>

          <Dialog open={!!payTarget} onClose={() => setPayTarget(null)} fullWidth maxWidth="sm">
            <DialogTitle>{strings.PAYMENT_TITLE}</DialogTitle>
            <DialogContent className="agency-invoices__form">
              {payTarget && linkablePayments(payTarget).length === 0 ? <Typography>{strings.NO_PAYMENT}</Typography> : (
                <FormControl fullWidth size="small">
                  <InputLabel>{strings.PAYMENT}</InputLabel>
                  <Select label={strings.PAYMENT} value={payPayment} onChange={(e) => setPayPayment(e.target.value)}>
                    {payTarget && linkablePayments(payTarget).map((payment) => (
                      <MenuItem key={payment._id} value={payment._id}>
                        {`${formatAmount(payment.amount, payment.currency)} · ${payment.method}${payment.reference ? ` · ${payment.reference}` : ''}`}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              )}
              {payTarget && (payTarget.payments || []).length > 0 && (
                <Box sx={{ mt: 2 }}>
                  <Typography variant="subtitle2">{strings.LINKED_PAYMENTS}</Typography>
                  {(payTarget.payments || []).map((paymentId) => {
                    const payment = payments.find((p) => p._id === String(paymentId))
                    return (
                      <Box key={String(paymentId)} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 1 }}>
                        <Typography variant="body2">{payment ? `${formatAmount(payment.amount, payment.currency)} · ${payment.method}${payment.reference ? ` · ${payment.reference}` : ''}` : String(paymentId)}</Typography>
                        <Button size="small" color="error" disabled={busy} onClick={() => { setUnlinkTarget({ invoice: payTarget, payment: String(paymentId) }); setUnlinkReason('') }}>{strings.UNLINK}</Button>
                      </Box>
                    )
                  })}
                </Box>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setPayTarget(null)}>{strings.CANCEL}</Button>
              <Button variant="contained" disabled={busy || !payPayment} onClick={handleRecordPayment}>{strings.LINK}</Button>
            </DialogActions>
          </Dialog>

          <Dialog open={!!unlinkTarget} onClose={() => setUnlinkTarget(null)} fullWidth maxWidth="sm">
            <DialogTitle>{strings.UNLINK_TITLE}</DialogTitle>
            <DialogContent className="agency-invoices__form">
              <TextField fullWidth size="small" label={strings.UNLINK_REASON} value={unlinkReason} onChange={(e) => setUnlinkReason(e.target.value)} />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setUnlinkTarget(null)}>{strings.CANCEL}</Button>
              <Button variant="contained" color="error" disabled={busy || unlinkReason.trim().length < 3} onClick={handleUnlink}>{strings.UNLINK}</Button>
            </DialogActions>
          </Dialog>

          {tab === 'quotes' && (<>
            <Typography className="agency-invoices__subtitle" sx={{ mb: 2 }}>{strings.Q_SUBTITLE}</Typography>
            <Box className="agency-invoices__toolbar">
              <TextField size="small" label={strings.Q_SEARCH} value={quoteKeyword} onChange={(e) => setQuoteKeyword(e.target.value)} sx={{ flex: '1 1 260px' }} />
              <FormControl size="small" sx={{ minWidth: 180 }}>
                <InputLabel>{strings.STATUS}</InputLabel>
                <Select label={strings.STATUS} value={quoteStatusFilter} onChange={(e) => setQuoteStatusFilter(e.target.value)}>
                  <MenuItem value="">{strings.ALL_STATUSES}</MenuItem>
                  <MenuItem value={bookcarsTypes.QuoteStatus.Draft}>{strings.Q_DRAFT}</MenuItem>
                  <MenuItem value={bookcarsTypes.QuoteStatus.Sent}>{strings.Q_SENT}</MenuItem>
                  <MenuItem value={bookcarsTypes.QuoteStatus.Accepted}>{strings.Q_ACCEPTED}</MenuItem>
                  <MenuItem value={bookcarsTypes.QuoteStatus.Expired}>{strings.Q_EXPIRED}</MenuItem>
                  <MenuItem value={bookcarsTypes.QuoteStatus.Converted}>{strings.Q_CONVERTED}</MenuItem>
                </Select>
              </FormControl>
            </Box>

            {loading || quoteLoading ? (
              <Box sx={{ p: 5, textAlign: 'center' }}><CircularProgress /><Typography>{strings.Q_LOADING}</Typography></Box>
            ) : quotes.length === 0 ? (
              <Typography sx={{ p: 3 }}>{strings.Q_EMPTY}</Typography>
            ) : (
              <div className="agency-invoices__panel">
                <div className="agency-invoices__head agency-invoices__grid agency-invoices__grid--quotes">
                  <span>{strings.Q_NUMBER}</span><span>{strings.CLIENT}</span><span>{strings.CAR}</span>
                  <span>{strings.STATUS}</span><span>{strings.TOTAL}</span><span />
                </div>
                {quotes.map((quote) => (
                  <div key={quote._id} className="agency-invoices__row agency-invoices__grid agency-invoices__grid--quotes">
                    <span data-label={strings.Q_NUMBER}><strong>{quote.number || '—'}</strong><br /><small>{quoteContractLabel(quote)}</small></span>
                    <span data-label={strings.CLIENT}>{quoteClientName(quote)}</span>
                    <span data-label={strings.CAR}>{quoteCarLabel(quote)}</span>
                    <span data-label={strings.STATUS}><Chip size="small" color={quoteStatusColor(quote.status)} label={quoteStatusLabel(quote.status)} /></span>
                    <span data-label={strings.TOTAL}>{formatAmount(quote.total, quote.currency)}<br /><small>{`${strings.SUBTOTAL} ${formatAmount(quote.subtotal, quote.currency)} · ${strings.TAX} ${formatAmount(quote.taxAmount, quote.currency)}`}</small></span>
                    <span className="agency-invoices__actions">
                      {canManage && quote.status === bookcarsTypes.QuoteStatus.Draft && (
                        <>
                          <Button size="small" variant="outlined" disabled={busy} onClick={() => openQuoteEdit(quote)}>{strings.Q_EDIT}</Button>
                          <Button size="small" variant="contained" disabled={busy} onClick={() => handleQuoteTransition(quote, bookcarsTypes.QuoteStatus.Sent, strings.Q_SENT_OK)}>{strings.Q_SEND}</Button>
                          <Button size="small" variant="outlined" color="error" disabled={busy} onClick={() => handleQuoteTransition(quote, bookcarsTypes.QuoteStatus.Expired, strings.Q_EXPIRED_OK)}>{strings.Q_EXPIRE}</Button>
                        </>
                      )}
                      {canManage && quote.status === bookcarsTypes.QuoteStatus.Sent && (
                        <>
                          <Button size="small" variant="contained" disabled={busy} onClick={() => handleQuoteTransition(quote, bookcarsTypes.QuoteStatus.Accepted, strings.Q_ACCEPTED_OK)}>{strings.Q_ACCEPT}</Button>
                          <Button size="small" variant="outlined" color="error" disabled={busy} onClick={() => handleQuoteTransition(quote, bookcarsTypes.QuoteStatus.Expired, strings.Q_EXPIRED_OK)}>{strings.Q_EXPIRE}</Button>
                        </>
                      )}
                      {canManage && quote.status === bookcarsTypes.QuoteStatus.Accepted && (
                        <>
                          <Button size="small" variant="contained" disabled={busy || !quote.booking} onClick={() => handleQuoteConvert(quote)}>{strings.Q_CONVERT}</Button>
                          <Button size="small" variant="outlined" color="error" disabled={busy} onClick={() => handleQuoteTransition(quote, bookcarsTypes.QuoteStatus.Expired, strings.Q_EXPIRED_OK)}>{strings.Q_EXPIRE}</Button>
                        </>
                      )}
                      {quote.status === bookcarsTypes.QuoteStatus.Converted && (
                        <Button size="small" variant="outlined" disabled={busy} onClick={() => setTab('invoices')}>{strings.Q_OPEN_INVOICE}</Button>
                      )}
                      <Button size="small" startIcon={<PictureAsPdfRoundedIcon />} disabled={busy} onClick={() => handleQuotePdf(quote)}>{strings.Q_PDF}</Button>
                    </span>
                  </div>
                ))}
              </div>
            )}
            {quoteTotal > 0 && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, justifyContent: 'flex-end', mt: 2 }}>
                <Typography variant="body2">{`${(quotePage - 1) * 50 + 1}-${Math.min(quotePage * 50, quoteTotal)} / ${quoteTotal}`}</Typography>
                <Button variant="outlined" size="small" disabled={loading || quoteLoading || busy || quotePage <= 1} onClick={() => void loadQuotes(quotePage - 1)}>{commonStrings.PREVIOUS_PAGE}</Button>
                <Button variant="outlined" size="small" disabled={loading || quoteLoading || busy || quotePage * 50 >= quoteTotal} onClick={() => void loadQuotes(quotePage + 1)}>{commonStrings.NEXT_PAGE}</Button>
              </Box>
            )}
          </>)}

          {tab === 'fines' && <FinesPanel cars={cars} canManage={canManage} canRecord={canRecordFines} />}

          <Dialog open={quoteDialogOpen} onClose={() => setQuoteDialogOpen(false)} fullWidth maxWidth="md">
            <DialogTitle>{quoteEditId ? strings.Q_EDIT_TITLE : strings.Q_CREATE_TITLE}</DialogTitle>
            <DialogContent>
              <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <Box className="agency-invoices__form" sx={{ flex: '1 1 320px', minWidth: 0 }}>
              {isAdmin && !quoteEditId && (
                <FormControl fullWidth margin="dense">
                  <SupplierSelectList label={blStrings.SUPPLIER} required variant="standard" onChange={(values) => { setQSupplier(values.length > 0 ? values[0] as bookcarsTypes.Option : undefined); setQBookingId(''); setQCarId('') }} />
                </FormControl>
              )}
              <FormControl fullWidth size="small">
                <InputLabel>{strings.CLIENT}</InputLabel>
                <Select label={strings.CLIENT} value={qClientMode} onChange={(e) => setQClientMode(e.target.value as 'registered' | 'free')}>
                  <MenuItem value="registered">{strings.Q_REGISTERED_CLIENT}</MenuItem>
                  <MenuItem value="free">{strings.Q_FREE_CLIENT}</MenuItem>
                </Select>
              </FormControl>
              {qClientMode === 'registered' ? (
                <FormControl fullWidth size="small">
                  <InputLabel>{strings.Q_REGISTERED_CLIENT}</InputLabel>
                  <Select label={strings.Q_REGISTERED_CLIENT} value={qClientId} onChange={(e) => setQClientId(e.target.value)}>
                    {drivers.map((driver) => (
                      <MenuItem key={driver._id} value={driver._id}>{driver.fullName || driver.email}</MenuItem>
                    ))}
                  </Select>
                </FormControl>
              ) : (
                <>
                  <TextField fullWidth size="small" label={strings.Q_CLIENT_NAME} value={qClientName} onChange={(e) => setQClientName(e.target.value)} />
                  <TextField fullWidth size="small" label={strings.Q_CLIENT_PHONE} value={qClientPhone} onChange={(e) => setQClientPhone(e.target.value)} />
                  <TextField fullWidth size="small" label={strings.Q_CLIENT_CIN} value={qClientCin} onChange={(e) => setQClientCin(e.target.value)} />
                  <TextField fullWidth size="small" label={strings.Q_CLIENT_COMPANY} value={qClientCompany} onChange={(e) => setQClientCompany(e.target.value)} />
                  <TextField fullWidth size="small" label={strings.Q_CLIENT_ICE} value={qClientIce} onChange={(e) => setQClientIce(e.target.value)} inputProps={{ inputMode: 'numeric' }} />
                </>
              )}
              <FormControl fullWidth size="small">
                <InputLabel>{strings.CAR}</InputLabel>
                <Select label={strings.CAR} value={qCarMode} onChange={(e) => setQCarMode(e.target.value as 'registered' | 'free')}>
                  <MenuItem value="registered">{strings.Q_REGISTERED_CAR}</MenuItem>
                  <MenuItem value="free">{strings.Q_FREE_CLIENT}</MenuItem>
                </Select>
              </FormControl>
              {qCarMode === 'registered' ? (
                <FormControl fullWidth size="small">
                  <InputLabel>{strings.Q_REGISTERED_CAR}</InputLabel>
                  <Select label={strings.Q_REGISTERED_CAR} value={qCarId} onChange={(e) => setQCarId(e.target.value)}>
                    {cars.map((car) => (
                      <MenuItem key={car._id} value={car._id}>{`${car.name}${car.licensePlate ? ` · ${car.licensePlate}` : ''}`}</MenuItem>
                    ))}
                  </Select>
                </FormControl>
              ) : (
                <TextField fullWidth size="small" label={strings.Q_CAR_LABEL} value={qCarLabel} onChange={(e) => setQCarLabel(e.target.value)} />
              )}
              <BookingPickerAutocomplete
                label={strings.Q_BOOKING_OPTIONAL}
                size="small"
                clearable
                bookings={bookings}
                value={qBookingId}
                onChange={setQBookingId}
                onSearch={(query) => searchPickerBookings(query, false)}
              />
              <TextField fullWidth size="small" type="number" label={strings.Q_DAYS} value={qDays} onChange={(e) => setQDays(e.target.value)} />
              <TextField fullWidth size="small" type="number" label={strings.Q_DAILY_RATE} value={qDailyRate} onChange={(e) => setQDailyRate(e.target.value)} inputProps={{ min: 0, max: MAX_MONEY_AMOUNT }} />
              <Typography variant="body2">{strings.Q_DAYS_RATE_HINT}</Typography>
              <TextField fullWidth size="small" type="number" label={qTaxIncluded && qTaxAmount.trim() === '' ? strings.Q_SUBTOTAL_TTC_FIELD : strings.Q_SUBTOTAL_FIELD} value={qSubtotal} onChange={(e) => setQSubtotal(e.target.value)} inputProps={{ min: 0, max: MAX_MONEY_AMOUNT }} />
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
                {[0, 10, 20].map((rate) => (
                  <Chip
                    key={rate}
                    label={`${rate}%`}
                    color={qTaxRate === String(rate) ? 'primary' : 'default'}
                    variant={qTaxRate === String(rate) ? 'filled' : 'outlined'}
                    onClick={() => {
                      setQTaxRate(qTaxRate === String(rate) ? '' : String(rate))
                      setQTaxAmount('')
                    }}
                    sx={{ minHeight: 44 }}
                  />
                ))}
                <TextField
                  size="small"
                  type="number"
                  label={strings.Q_TVA_RATE}
                  value={qTaxRate}
                  onChange={(e) => {
                    setQTaxRate(e.target.value)
                    if (e.target.value.trim() !== '') {
                      setQTaxAmount('')
                    }
                  }}
                  inputProps={{ min: 0, max: 100, step: 'any' }}
                  sx={{ flex: '1 1 160px' }}
                />
              </Box>
              <FormControlLabel
                control={<Switch checked={qTaxIncluded} disabled={qTaxAmount.trim() !== ''} onChange={(e) => setQTaxIncluded(e.target.checked)} />}
                label={strings.Q_TVA_INCLUDED}
              />
              {qTaxIncluded && qTaxAmount.trim() === '' && <Typography variant="body2">{strings.Q_TVA_INCLUDED_HINT}</Typography>}
              <TextField fullWidth size="small" type="number" label={strings.Q_TAX_FIELD} value={qTaxAmount} onChange={(e) => setQTaxAmount(e.target.value)} inputProps={{ min: 0, max: MAX_MONEY_AMOUNT }} helperText={strings.Q_TVA_MANUAL_HINT} />
              </Box>
              {/* Car-Pro R2 (P1.13): devis side recap. HT is the base;
                  TVA blank means the agency VAT setting applies on
                  save, so TTC is only shown once TVA is known. */}
              <Box
                aria-label={strings.Q_RECAP}
                sx={{
                  flex: '0 1 240px', minWidth: 200, position: 'sticky', top: 0,
                  border: '1px solid', borderColor: 'divider', borderRadius: 2, p: 2,
                }}
              >
                <Typography variant="subtitle2" sx={{ mb: 1 }}>{strings.Q_RECAP}</Typography>
                {(() => {
                  const days = Number(qDays); const rate = Number(qDailyRate)
                  const entered = qSubtotal.trim() !== '' ? Number(qSubtotal)
                    : (Number.isFinite(days) && Number.isFinite(rate) && qDays.trim() !== '' && qDailyRate.trim() !== '' ? days * rate : NaN)
                  const manualTva = qTaxAmount.trim() !== '' ? Number(qTaxAmount) : NaN
                  const rateValue = qTaxRate.trim() !== '' ? Number(qTaxRate) : NaN
                  const round2 = (value: number) => Math.round(value * 100) / 100
                  let ht = entered; let tva = NaN; let ttc = NaN
                  if (Number.isFinite(manualTva)) {
                    tva = manualTva
                    ttc = Number.isFinite(entered) ? round2(entered + manualTva) : NaN
                  } else if (Number.isFinite(rateValue) && Number.isFinite(entered)) {
                    if (qTaxIncluded) {
                      ttc = entered
                      ht = rateValue > 0 ? round2((entered * 100) / (100 + rateValue)) : entered
                      tva = round2(ttc - ht)
                    } else {
                      tva = round2(entered * (rateValue / 100))
                      ttc = round2(entered + tva)
                    }
                  }
                  const tvaKnown = Number.isFinite(tva)
                  const row = (label: string, value: string, strong = false) => (
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, py: 0.5 }}>
                      <Typography variant="body2" sx={{ fontWeight: strong ? 700 : 400 }}>{label}</Typography>
                      <Typography variant="body2" sx={{ fontWeight: strong ? 700 : 400, direction: 'ltr' }}>{value}</Typography>
                    </Box>
                  )
                  return (
                    <>
                      {row(strings.Q_RECAP_HT, Number.isFinite(ht) ? formatAmount(ht) : '—')}
                      {row(strings.Q_RECAP_TVA, tvaKnown && Number.isFinite(tva) ? formatAmount(tva) : '—')}
                      {row(strings.Q_RECAP_TTC, Number.isFinite(ttc) ? formatAmount(ttc) : '—', true)}
                      <Typography variant="caption" sx={{ display: 'block', mt: 1 }}>
                        {!tvaKnown ? strings.Q_TVA_AGENCY : (tva > 0 ? (qTaxIncluded && !Number.isFinite(manualTva) ? strings.Q_TVA_INCLUDED_HINT : strings.Q_TVA_ADDED) : strings.Q_TVA_NONE)}
                      </Typography>
                    </>
                  )
                })()}
              </Box>
              </Box>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setQuoteDialogOpen(false)}>{strings.CANCEL}</Button>
              <Button variant="contained" disabled={busy || (isAdmin && !quoteEditId && !qSupplier)} onClick={handleQuoteSave}>{quoteEditId ? strings.Q_EDIT : strings.Q_CREATE}</Button>
            </DialogActions>
          </Dialog>
        </div>
      )}
    </Layout>
  )
}

export default Invoices
