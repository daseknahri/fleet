import axios from 'axios'

/**
 * R13-ROB-03 — one place for outbound HTTP timeouts. axios has no
 * default timeout (0 = wait forever), so a hung provider/lookup used
 * to stall the request — or a sweeper tick — indefinitely.
 *
 * `http` (10 s) is for the fast lookups (ipinfo, Facebook Graph);
 * `providerHttp` (30 s) is for PayPal, whose calls can legitimately
 * take seconds (the 5 s reCAPTCHA precedent is too tight for them).
 * Timeout option only — no retry wrapper (axios has none built in;
 * do not invent one). reCAPTCHA keeps its own 5 s timeout
 * (recaptchaHelper.ts) and is untouched.
 */
export const http = axios.create({ timeout: 10000 })

export const providerHttp = axios.create({ timeout: 30000 })
