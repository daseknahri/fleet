const routes = {
  // Owner-managed integration credentials (session auth, Owner only)
  apiKeys: '/api/integrations/api-keys',
  apiKey: '/api/integrations/api-keys/:id',
  revokeApiKey: '/api/integrations/api-keys/:id/revoke',
  webhookEndpoints: '/api/integrations/webhook-endpoints',
  webhookEndpoint: '/api/integrations/webhook-endpoints/:id',
  webhookDeliveries: '/api/integrations/webhook-deliveries',
  // Read-only summary API (API-key auth, scoped)
  apiCars: '/api/v1/cars',
  apiBookings: '/api/v1/bookings',
  apiClients: '/api/v1/clients',
}

export default routes
