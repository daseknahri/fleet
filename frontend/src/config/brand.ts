import { resolveBrand } from './brandCore'

// Env-driven storefront identity: see brandCore.ts. The current
// client (ZHO) values are the explicit example in
// frontend/.env.example; production builds fail loud without them.
const brand = resolveBrand(import.meta.env as Record<string, string | undefined>)

export default brand
