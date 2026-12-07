import { providerHttp } from '../utils/httpClient'
import * as env from '../config/env.config'
import { formatProviderAmount } from '../utils/paymentAmount'

const PAYPAL_API = env.PAYPAL_SANDBOX
  ? 'https://api-m.sandbox.paypal.com' // PayPal sandbox host (for testing)
  : 'https://api-m.paypal.com' // PayPal production host (for production) https://developer.paypal.com/api/rest/production/

export const getToken = async () => {
  const res = await providerHttp.post(
    `${PAYPAL_API}/v1/oauth2/token`,
    { grant_type: 'client_credentials' },
    {
      auth: {
        username: env.PAYPAL_CLIENT_ID,
        password: env.PAYPAL_CLIENT_SECRET,
      },
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    },
  )

  return res.data.access_token
}

export const createOrder = async (
  bookingId: string,
  amount: number,
  currency: string,
  name: string,
  description: string,
  countryCode: string,
) => {
  const price = formatProviderAmount(amount, currency)
  const token = await getToken()
  const res = await providerHttp.post(
    `${PAYPAL_API}/v2/checkout/orders`,
    {
      intent: 'CAPTURE',
      payer: {
        address: {
          country_code: countryCode, // Only the country is required, prevents full address collection
        },
      },
      application_context: {
        brand_name: env.WEBSITE_NAME,
        shipping_preference: 'NO_SHIPPING', // Removes shipping address
        user_action: 'PAY_NOW', // Skips review page
        payment_method_preference: 'IMMEDIATE_PAYMENT_REQUIRED', // Ensures instant payment
      },
      payment_source: {
        card: {
          billing_address: null, // Explicitly disable billing address
        },
      },
      purchase_units: [
        {
          invoice_id: bookingId,
          amount: {
            currency_code: currency,
            value: price,
            breakdown: {
              item_total: {
                currency_code: currency,
                value: price,
              },
            },
          },
          items: [
            {
              name,
              description,
              unit_amount: {
                currency_code: currency,
                value: price,
              },
              quantity: '1',
            },
          ],
        },
      ],
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'PayPal-Request-Id': `bc-order-${bookingId}`,
      },
    },
  )

  return res.data.id
}

export const getOrder = async (orderId: string) => {
  const token = await getToken()
  const res = await providerHttp.get(
    `${PAYPAL_API}/v2/checkout/orders/${orderId}`,
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    },
  )

  return res.data
}

// R11-N01 — `amount` refunds only that much of the capture (D2
// partial reversal); omitted refunds the remaining balance, as before.
export const refundCapture = async (captureId: string, requestId: string, amount?: { value: string, currency_code: string }) => {
  const token = await getToken()
  await providerHttp.post(
    `${PAYPAL_API}/v2/payments/captures/${encodeURIComponent(captureId)}/refund`,
    amount ? { amount } : {},
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'PayPal-Request-Id': requestId,
      },
    },
  )
}
