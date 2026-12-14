import Stripe from 'stripe'
import * as env from '../config/env.config'

// R13-ROB-03 — the SDK default is ~80 s with 0 retries; a hung
// Stripe call stalled the request indefinitely.
const stripeAPI = new Stripe(env.STRIPE_SECRET_KEY, { timeout: 30000, maxNetworkRetries: 2 })

export default stripeAPI
