# Gestion Auto report metric dictionary v2026-11-02.1

All report amounts are MAD unless the response currency says otherwise. Date ranges are inclusive at the stored timestamp boundary, use `Africa/Casablanca`, and are rounded to two decimal places. Agency scope is always derived from the authenticated owner/staff membership; platform-admin requests require an explicit `supplier` filter.

| Metric | Source | Inclusion/formula | Exclusions |
|---|---|---|---|
| contracts | Booking | non-void/non-cancelled bookings overlapping the requested range | cancelled/void bookings |
| fleetVehicles | Car | count of vehicles owned by the agency | other agencies |
| revenueCollected | RentalPayment | posted rent-purpose credits less posted rent-purpose debits in the payment date range | deposits, pending/reversed entries |
| depositsCollected | RentalPayment | posted deposit-purpose credits less posted deposit-purpose debits in the payment date range | rent, pending/reversed entries |
| expenses | MaintenanceExpense | sum of expense amounts by expense date | other agencies; no cash double-count |
| receivable | Booking + RentalPayment | rental total (`financialSnapshot.rentalTotal`, otherwise legacy `price`) minus posted rent credits | refundable deposit is not rent receivable |
| bookedVehicleDays | Booking | overlap days between booking interval and report interval | void/cancelled bookings |
| fleetCapacityDays | Car + range | agency fleet count multiplied by calendar days in range | maintenance downtime is not yet subtracted |
| utilizationPercent | derived | bookedVehicleDays / fleetCapacityDays × 100 | bounded only by the selected date range |
| invoiceCount/invoicedTotal/invoicedPaid | Invoice | non-voided invoices created in range, totals and posted linked payments | voided invoices |
| estimatedMargin | derived | revenueCollected minus maintenance expenses | not a legal/accounting margin; tax and other costs excluded |

The report response includes `metricDictionaryVersion`, currency, timezone, selected dates, and metrics. CSV export repeats the metric metadata on every row so a downloaded result retains its definition context. This is an operational metric dictionary, not a tax/legal compliance statement.

## v2026-12-28.2 — reports truth (R3 B3/B4/B5) + partners (canonical union, R4)

Union of the two parallel v2026-12-28.1 definitions: true collection/
revenue/margin, legacy predicates and currency grouping (below) AND
bestClients + one-PDF summary. `collectionRatePct` is an alias of
`collectionRateTruePct`; avgPerContract/avgDailyRate ride
`revenueCollectedTrue`. One rate, one revenue, everywhere.

- `collected` = posted rent only (legacy name). `collectedCharges` =
  net posted Charge + ChargeCash (damage paid in cash or kept from
  the caution; Adjustment/client-credit credits included — the
  contract is settled). `collectedTrue = collected +
  collectedCharges`. `collectionRateTruePct = collectedTrue /
  contractAmount × 100` (null when contractAmount = 0, never
  capped): a book whose damage was paid reads 100%.
- `chargeIncome` = Charge/ChargeCash that is new money (Adjustment
  credits excluded, Adjustment refunds included).
  `revenueCollectedTrue = revenueCollected + chargeIncome`;
  `estimatedMarginTrue / accruedMarginTrue` use it. A client-credit
  apply settles the rate, never double-counts revenue.
- Legacy rows count everywhere: posted = Posted or missing/null
  status; purpose-less payments are rent.
- Headline money is base currency only. Foreign bookings are grouped
  in `foreignTotals` by currency (contractAmount / collected /
  collectedCharges / collectedTrue / remaining / bookingsCount),
  never summed 1:1 and never converted with invented FX. Client
  balances headline base currency with `byCurrency` groups.
- Premium caution > 5,000 (B6): honoured only under an
  Owner/Manager override with a recorded reason + warning on the
  booking (`depositOverride`); counter staff and public checkout
  stay capped at 5,000; derived defaults stay clamped
  [1,500–5,000], 0 stays 0.
