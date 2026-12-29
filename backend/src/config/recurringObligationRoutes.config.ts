const routes = {
  list: '/api/recurring-obligations',
  create: '/api/recurring-obligations',
  update: '/api/recurring-obligations/:id',
  delete: '/api/recurring-obligations/:id',
  // 25 Dec 2026 (Track B) — due/upcoming list (derived loan +
  // stored obligations + assurance hints), one-tap period payment,
  // and the monthly cash-flow summary.
  due: '/api/recurring-obligations/due',
  recordPayment: '/api/recurring-obligations/record-payment',
  cashflow: '/api/recurring-obligations/cashflow',
  loanImportPreview: '/api/recurring-obligations/loan-import/preview',
}

export default routes
