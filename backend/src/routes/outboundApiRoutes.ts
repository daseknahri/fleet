import express from 'express'
import routeNames from '../config/outboundApiRoutes.config'
import authJwt from '../middlewares/authJwt'
import { requireApiKey } from '../middlewares/apiKeyAuth'
import * as outboundApiController from '../controllers/outboundApiController'

const routes = express.Router()

/**
 * R36 (gap-hunt #7) - outbound integrations.
 * Credential management is session-authenticated and Owner-only
 * (enforced in the controller: Supplier account itself, never
 * staff, never platform Admin). The /api/v1 summary reads are
 * API-key authenticated and scope-gated per route.
 */
routes.post(routeNames.apiKeys, authJwt.verifyToken, outboundApiController.createApiKey)
routes.get(routeNames.apiKeys, authJwt.verifyToken, outboundApiController.listApiKeys)
routes.post(routeNames.revokeApiKey, authJwt.verifyToken, outboundApiController.revokeApiKey)
routes.delete(routeNames.apiKey, authJwt.verifyToken, outboundApiController.revokeApiKey)

routes.post(routeNames.webhookEndpoints, authJwt.verifyToken, outboundApiController.createWebhookEndpoint)
routes.get(routeNames.webhookEndpoints, authJwt.verifyToken, outboundApiController.listWebhookEndpoints)
routes.patch(routeNames.webhookEndpoint, authJwt.verifyToken, outboundApiController.updateWebhookEndpoint)
routes.delete(routeNames.webhookEndpoint, authJwt.verifyToken, outboundApiController.deleteWebhookEndpoint)
routes.get(routeNames.webhookDeliveries, authJwt.verifyToken, outboundApiController.listWebhookDeliveries)

routes.get(routeNames.apiCars, requireApiKey('cars:read'), outboundApiController.apiCars)
routes.get(routeNames.apiBookings, requireApiKey('bookings:read'), outboundApiController.apiBookings)
routes.get(routeNames.apiClients, requireApiKey('clients:read'), outboundApiController.apiClients)

export default routes
