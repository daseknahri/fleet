const routes = {
  list: '/api/rental-payments',
  create: '/api/rental-payments',
  reverse: '/api/rental-payments/:id/reverse',
  confirm: '/api/rental-payments/:id/confirm',
  // GA-PAR-17 — collections summary + payments CSV export; both gated
  // ReadPayments exactly like the list route above.
  collectionsSummary: '/api/rental-payments/collections-summary',
  // R6-13 — per-purpose remaining cap for the payment dialog
  // (ReadPayments, like the list).
  purposeRemaining: '/api/rental-payments/bookings/:bookingId/purpose-remaining',
  exportCsv: '/api/rental-payments/export.csv',
  // F6 / W3 P-3 — shared outstanding/receivable table (ReadPayments).
  overdue: '/api/rental-payments/overdue',
  // Car-Pro R2 28 Dec 2026 — cautions ledger + per-contract costs
  // (ReadPayments, like overdue; deposit/cost money is never shown
  // to roles without payment reading).
  cautions: '/api/rental-payments/cautions',
  contractCosts: '/api/rental-payments/bookings/:bookingId/contract-costs',
  // GH-11 — pending wire/manual refunds list (ReadPayments).
  pendingRefunds: '/api/rental-payments/pending-refunds',
  // WhatsApp payment flow: staff queue of declared transfers awaiting
  // confirmation (ReadPayments) + reject-not-received (RecordPayments;
  // confirm reuses the existing confirm route above).
  whatsappQueue: '/api/rental-payments/whatsapp-queue',
  rejectWhatsApp: '/api/rental-payments/:id/reject-whatsapp',
  // F6 / W3 C-7 — manually link a posted cash payment into a chosen
  // open cash session (RecordPayments, like create/confirm).
  linkCashSession: '/api/rental-payments/:id/link-cash-session',
  // Wave 2.6 — the bank mirror of link-cash-session.
  linkBankSession: '/api/rental-payments/:id/link-bank-session',
  // F6 / W3 P-8 — edit / delete a stuck Pending entry (RecordPayments,
  // like create/confirm).
  update: '/api/rental-payments/:id',
  remove: '/api/rental-payments/:id',
}

export default routes