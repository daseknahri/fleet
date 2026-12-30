import * as Sentry from '@sentry/node'
import express from 'express'
import compression from 'compression'
import helmet from 'helmet'
import nocache from 'nocache'
import cookieParser from 'cookie-parser'
import { tForRequest } from './utils/apiError'
import { publicCdnStatic } from './utils/publicCdn'
import * as env from './config/env.config'
import cors from './middlewares/cors'
import { errorLocalization } from './utils/errorLocalization'
import { classifyHttpError } from './utils/httpError'
import allowedMethods from './middlewares/allowedMethods'
import supplierRoutes from './routes/supplierRoutes'
import bookingRoutes from './routes/bookingRoutes'
import locationRoutes from './routes/locationRoutes'
import notificationRoutes from './routes/notificationRoutes'
import carRoutes from './routes/carRoutes'
import userRoutes from './routes/userRoutes'
import stripeRoutes from './routes/stripeRoutes'
import * as stripeController from './controllers/stripeController'
import stripeRoutesConfig from './config/stripeRoutes.config'
import countryRoutes from './routes/countryRoutes'
import paypalRoutes from './routes/paypalRoutes'
import ipinfoRoutes from './routes/ipinfoRoutes'
import bankDetailsRoutes from './routes/bankDetailsRoutes'
import settingRoutes from './routes/settingRoutes'
import maintenanceExpenseRoutes from './routes/maintenanceExpenseRoutes'
import maintenanceWorkOrderRoutes from './routes/maintenanceWorkOrderRoutes'
import maintenanceScheduleRoutes from './routes/maintenanceScheduleRoutes'
import maintenanceCategoryRoutes from './routes/maintenanceCategoryRoutes'
import recurringObligationRoutes from './routes/recurringObligationRoutes'
import rentalPaymentRoutes from './routes/rentalPaymentRoutes'
import documentRoutes from './routes/documentRoutes'
import agencyMembershipRoutes from './routes/agencyMembershipRoutes'
import cashRoutes from './routes/cashRoutes'
import invoiceRoutes from './routes/invoiceRoutes'
import customerInvoiceRoutes from './routes/customerInvoiceRoutes'
import quoteRoutes from './routes/quoteRoutes'
import fineRoutes from './routes/fineRoutes'
import agentRoutes from './routes/agentRoutes'
import reminderRoutes from './routes/reminderRoutes'
import notificationDeliveryRoutes from './routes/notificationDeliveryRoutes'
import adminAccessLogRoutes from './routes/adminAccessLogRoutes'
import agencyReturnSettingsRoutes from './routes/agencyReturnSettingsRoutes'
import approvalRoutes from './routes/approvalRoutes'
import contractOperationRoutes from './routes/contractOperationRoutes'
import signingRoutes from './routes/signingRoutes'
import inspectionUploadRoutes from './routes/inspectionUploadRoutes'
import reportRoutes from './routes/reportRoutes'
import importRoutes from './routes/importRoutes'
import dataRightsRoutes from './routes/dataRightsRoutes'
import globalSearchRoutes from './routes/globalSearchRoutes'
import clientCreditRoutes from './routes/clientCreditRoutes'
import healthRoutes from './routes/healthRoutes'
import commercialRoutes from './routes/commercialRoutes'
import availabilityRoutes from './routes/availabilityRoutes'
import pricingCatalogRoutes from './routes/pricingCatalogRoutes'
import outboundApiRoutes from './routes/outboundApiRoutes'
import * as helper from './utils/helper'
import * as logger from './utils/logger'

const app = express()

app.set('trust proxy' , 1)

app.use(helmet.contentSecurityPolicy())
app.use(helmet.dnsPrefetchControl())
app.use(helmet.crossOriginEmbedderPolicy())
app.use(helmet.frameguard())
app.use(helmet.hidePoweredBy())
app.use(helmet.hsts())
app.use(helmet.ieNoOpen())
app.use(helmet.noSniff())
app.use(helmet.permittedCrossDomainPolicies())
app.use(helmet.referrerPolicy())
app.use(helmet.xssFilter())
app.use(helmet.originAgentCluster())
app.use(helmet.crossOriginResourcePolicy({ policy: 'cross-origin' }))
app.use(helmet.crossOriginOpenerPolicy())

app.use(nocache())
app.use(compression({ threshold: 0 }))
// F-10 — CORS headers must be set before the body parsers run, so a
// malformed body rejected by the parser still carries them.
app.use(cors())
// R23 — localize /api error bodies for fr/ar/es (en unchanged).
app.use(errorLocalization)
app.use(express.urlencoded({ limit: '1mb', extended: true }))
// F2 / W4 GAP-04: Stripe webhook signature verification needs the raw
// request body — mount it BEFORE the global JSON parser consumes the
// stream, with its own raw parser. stripeRoutes keeps the JSON-parsed
// check endpoints; only the webhook lives here.
app.use(stripeRoutesConfig.webhook, express.raw({ type: 'application/json', limit: '1mb' }), stripeController.handleStripeWebhook)
// Wave D (R14 #22) — JSON bodies cap at 1 MB (uploads are multipart).
// The one legitimate larger JSON body is the signing PNG (1 MB
// decoded = ~1.37 MB base64), which gets its own 2 MB parser first;
// body-parser skips re-parsing once req._body is set.
app.use('/api/sign', express.json({ limit: '2mb' }))
app.use(express.json({ limit: '1mb' }))

// app.options('*', cors())
app.use(cookieParser(env.COOKIE_SECRET))
app.use(allowedMethods)

// Only public media is served statically. Contracts, licenses and temporary files
// are private and are delivered by authenticated document routes.
// R33 (gap-hunt #2): public media filenames are unique per upload
// and never overwritten, so they cache immutably for a year
// (publicCdnStatic). Car-photo ORIGINALS live in the private
// CDN_CARS_PRIVATE store and are not mounted at all; only their
// bounded WebP derivatives are public. R34 (gap-hunt #1): avatar
// and location originals likewise live in the private
// CDN_USERS_PRIVATE / CDN_LOCATIONS_PRIVATE stores, unmounted;
// only their bounded WebP derivatives are public.
app.use('/cdn/bookcars/users', publicCdnStatic(env.CDN_USERS))
app.use('/cdn/bookcars/cars', publicCdnStatic(env.CDN_CARS))
app.use('/cdn/bookcars/locations', publicCdnStatic(env.CDN_LOCATIONS))

// A CDN miss must not fall through to the HTML error page: with
// X-Content-Type-Options: nosniff, browsers block HTML responses loaded as
// images (ERR_BLOCKED_BY_ORB), so answer media misses with a plain-text 404.
app.use('/cdn', (req, res) => {
  // The fixed body cannot be sniffed into another type, and keeping the
  // global nosniff header here would still make browsers ORB-block the 404.
  res.removeHeader('X-Content-Type-Options')
  res.status(404).type('text/plain').send('Not found')
})

// GA-Q4-5: unauthenticated health probe for monitoring (GET /health).
// Mounted first so it stays reachable even if an API router misbehaves;
// it performs no auth, no writes, and exposes no secrets.
app.use('/', healthRoutes)
app.use('/', supplierRoutes)
// GA-PAR-12: signing routes register BEFORE bookingRoutes — its
// POST /api/bookings/:page/:size/:language pattern would otherwise
// swallow /api/bookings/:id/signing-link/revoke (3 segments).
app.use('/', signingRoutes)
app.use('/', inspectionUploadRoutes)
app.use('/', bookingRoutes)
app.use('/', locationRoutes)
app.use('/', notificationRoutes)
app.use('/', carRoutes)
app.use('/', userRoutes)
app.use('/', stripeRoutes)
app.use('/', countryRoutes)
app.use('/', paypalRoutes)
app.use('/', ipinfoRoutes)
app.use('/', bankDetailsRoutes)
app.use('/', settingRoutes)
app.use('/', maintenanceExpenseRoutes)
app.use('/', maintenanceWorkOrderRoutes)
app.use('/', maintenanceScheduleRoutes)
app.use('/', maintenanceCategoryRoutes)
app.use('/', recurringObligationRoutes)
app.use('/', rentalPaymentRoutes)
app.use('/', documentRoutes)
app.use('/', agencyMembershipRoutes)
app.use('/', cashRoutes)
app.use('/', invoiceRoutes)
app.use('/', customerInvoiceRoutes)
app.use('/', quoteRoutes)
app.use('/', fineRoutes)
app.use('/', agentRoutes)
app.use('/', reminderRoutes)
app.use('/', notificationDeliveryRoutes)
app.use('/', adminAccessLogRoutes)
app.use('/', agencyReturnSettingsRoutes)
app.use('/', approvalRoutes)
app.use('/', contractOperationRoutes)
app.use('/', reportRoutes)
app.use('/', importRoutes)
app.use('/', dataRightsRoutes)
app.use('/', globalSearchRoutes)
app.use('/', clientCreditRoutes)
app.use('/', commercialRoutes)
app.use('/', availabilityRoutes)
app.use('/', pricingCatalogRoutes)
app.use('/', outboundApiRoutes)

if (env.ENABLE_SENTRY) {
  Sentry.setupExpressErrorHandler(app)
}

// Unmatched API routes answer JSON instead of the Express HTML error page.
app.use('/api', (req, res) => {
  res.status(404).send({ message: 'Not found' })
})

// Final error handler: upload (multer) and body-parser failures are client
// errors (400); anything else is a generic 500. Internals are logged
// server-side and never sent to clients.
app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err)
    return
  }
  // R15 — route pattern only: originalUrl carries confirm-email /
  // check-token credentials and emails in the path.
  const routePattern = (req as { route?: { path?: string } }).route?.path || 'unmatched-route'
  logger.error(`[app] Unhandled error on ${req.method} ${routePattern}`, err)
  // R26/E2E-B — classify once (utils/httpError): validation/cast
  // 400, duplicate-key race 409, multer 413/400, too-large 413,
  // malformed body 400, unsupported charset/encoding 415, other
  // framework 4xx passthrough; only a true fault is a 500.
  const { status, kind } = classifyHttpError(err)
  if (kind === 'too-large') {
    res.status(413).json({ message: 'Request body too large' })
    return
  }
  if (kind === 'parse-failed') {
    // F-10 — a malformed body is a client error with a usable JSON
    // message (not the generic "Internal Error" text).
    res.status(400).json({ message: 'Invalid request body' })
    return
  }
  if (kind === 'duplicate') {
    res.status(409).send('Conflict: this record already exists')
    return
  }
  if (kind === 'unsupported') {
    res.status(415).json({ message: 'Unsupported request encoding' })
    return
  }
  res.status(status).send(tForRequest(req, 'ERROR'))
})

await helper.mkdir(env.CDN_USERS)
await helper.mkdir(env.CDN_USERS_PRIVATE)
await helper.mkdir(env.CDN_TEMP_USERS)
await helper.mkdir(env.CDN_CARS)
await helper.mkdir(env.CDN_CARS_PRIVATE)
await helper.mkdir(env.CDN_TEMP_CARS)
await helper.mkdir(env.CDN_LOCATIONS)
await helper.mkdir(env.CDN_LOCATIONS_PRIVATE)
await helper.mkdir(env.CDN_TEMP_LOCATIONS)
await helper.mkdir(env.CDN_CONTRACTS)
await helper.mkdir(env.CDN_TEMP_CONTRACTS)
await helper.mkdir(env.CDN_LICENSES)
await helper.mkdir(env.CDN_TEMP_LICENSES)
await helper.mkdir(env.CDN_MAINTENANCE)
await helper.mkdir(env.CDN_TEMP_MAINTENANCE)

export default app
