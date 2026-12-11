import axios from 'axios'
import env from '@/config/env.config'

// R15 (B3) — 30s timeout: a hung checkout/save must resolve with an
// honest error instead of spinning forever.
const axiosInstance = axios.create({ baseURL: env.API_HOST, timeout: 30000 })

export default axiosInstance
