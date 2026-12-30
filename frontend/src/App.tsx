import React, { lazy, Suspense, useEffect, useState } from 'react'
import { createBrowserRouter, RouterProvider, Outlet, Navigate, useLocation } from 'react-router-dom'
import type { RouteObject } from 'react-router-dom'
import env from '@/config/env.config'
import { NotificationProvider } from '@/context/NotificationContext'
import { UserProvider } from '@/context/UserContext'
import { RecaptchaProvider } from '@/context/RecaptchaContext'
import { PayPalProvider } from '@/context/PayPalContext'
import { SettingProvider } from '@/context/SettingContext'
import { init as initGA } from '@/utils/ga4'
import { initHistats } from '@/utils/histats'
import ScrollToTop from '@/components/ScrollToTop'
import NProgressIndicator from '@/components/NProgressIndicator'
import ErrorBoundary from '@/components/ErrorBoundary'
import brand from '@/config/brand'
import {
  DEFAULT_STOREFRONT_LANGUAGE,
  STOREFRONT_LANGUAGES,
  hreflangAlternates,
  isSitemapPath,
  isStorefrontLanguage,
  localizedPath,
  stripLanguagePrefix,
} from '@/config/seoCore'
import OfflineBanner from '@/components/OfflineBanner'
import SkipLink from '@/components/SkipLink'
import { buildRouteMeta } from '@/utils/routeMetaCore'
import { applyRouteMeta } from '@/utils/applyRouteMeta'

if (env.GOOGLE_ANALYTICS_ENABLED) {
  initGA()
}

// Histats audience measurement: public storefront only, gated to the
// production hostname inside initHistats (admin is never tracked).
initHistats()

const Header = lazy(() => import('@/components/Header'))
const SignIn = lazy(() => import('@/pages/SignIn'))
const SignUp = lazy(() => import('@/pages/SignUp'))
const Activate = lazy(() => import('@/pages/Activate'))
const ForgotPassword = lazy(() => import('@/pages/ForgotPassword'))
const ResetPassword = lazy(() => import('@/pages/ResetPassword'))
const Home = lazy(() => import('@/pages/Home'))
const Search = lazy(() => import('@/pages/Search'))
const Checkout = lazy(() => import('@/pages/Checkout'))
const CheckoutSession = lazy(() => import('@/pages/CheckoutSession'))
const Bookings = lazy(() => import('@/pages/Bookings'))
const Booking = lazy(() => import('@/pages/Booking'))
const BookingLookup = lazy(() => import('@/pages/BookingLookup'))
const Settings = lazy(() => import('@/pages/Settings'))
const Notifications = lazy(() => import('@/pages/Notifications'))
const ToS = lazy(() => import('@/pages/ToS'))
const Privacy = lazy(() => import('@/pages/Privacy'))
const About = lazy(() => import('@/pages/About'))
const ChangePassword = lazy(() => import('@/pages/ChangePassword'))
const Contact = lazy(() => import('@/pages/Contact'))
const NoMatch = lazy(() => import('@/pages/NoMatch'))
const Locations = lazy(() => import('@/pages/Locations'))
const Suppliers = lazy(() => import('@/pages/Suppliers'))
const Faq = lazy(() => import('@/pages/Faq'))
const CookiePolicy = lazy(() => import('@/pages/CookiePolicy'))
const SignContract = lazy(() => import('@/pages/SignContract'))
const InspectUpload = lazy(() => import('@/pages/InspectUpload'))
const Pricing = lazy(() => import('@/pages/Pricing'))
const CarPage = lazy(() => import('@/pages/CarPage'))
const SaasTerms = lazy(() => import('@/pages/SaasTerms'))

/**
 * R33 (gap-hunt #6): keep canonical + hreflang truthful per
 * route. The static shell carries the home set (vite.config.ts);
 * on navigation the canonical moves to this page's
 * language-prefixed URL and the alternate set follows. Non-public
 * routes (auth/checkout/account) get neither - robots already
 * disallows them and a canonical to home would be a lie.
 */
const syncSeoLinks = (pathname: string) => {
  const head = document.head
  const alternates = [...head.querySelectorAll('link[rel="alternate"][hreflang]')]
  let canonical = head.querySelector('link[rel="canonical"]')
  // R35 (gap-hunt #4): the per-car page is public/shareable too,
  // so it keeps canonical + hreflang (it is not in the static
  // sitemap - the fleet is dynamic, no build-time car list).
  const isCarPath = /^\/(fr|en|ar|es)\/car\/[^/]+$/.test(pathname) || /^\/car\/[^/]+$/.test(pathname)
  if (!isSitemapPath(pathname) && !isCarPath) {
    alternates.forEach((link) => link.remove())
    canonical?.remove()
    return
  }
  const origin = (brand.siteUrl || window.location.origin).replace(/\/+$/, '')
  const { language, path } = stripLanguagePrefix(pathname)
  const current = language
    || (isStorefrontLanguage(document.documentElement.lang)
      ? document.documentElement.lang
      : DEFAULT_STOREFRONT_LANGUAGE)
  if (!canonical) {
    canonical = document.createElement('link')
    canonical.setAttribute('rel', 'canonical')
    head.appendChild(canonical)
  }
  canonical.setAttribute('href', `${origin}${localizedPath(path, current)}`)
  const wanted = hreflangAlternates(origin, path)
  const wantedLangs = new Set(wanted.map((alternate) => alternate.hreflang))
  alternates.forEach((link) => {
    if (!wantedLangs.has(link.getAttribute('hreflang') || '')) {
      link.remove()
    }
  })
  for (const alternate of wanted) {
    let link = head.querySelector(`link[rel="alternate"][hreflang="${alternate.hreflang}"]`)
    if (!link) {
      link = document.createElement('link')
      link.setAttribute('rel', 'alternate')
      link.setAttribute('hreflang', alternate.hreflang)
      head.appendChild(link)
    }
    link.setAttribute('href', alternate.href)
  }
}

const AppLayout = () => {
  const location = useLocation()
  const [refreshKey, setRefreshKey] = useState(0) // refreshKey to check user and notifications when navigating between routes

  useEffect(() => {
    setRefreshKey((prev) => prev + 1)
    syncSeoLinks(location.pathname)
    // R35 (gap-hunt #4): per-route title/meta/OG (client-side
    // only). The car page overwrites this with car name/price/
    // photo once its fetch resolves; navigating away restores
    // the route meta here.
    applyRouteMeta(buildRouteMeta(location.pathname, brand, document.documentElement.lang))
  }, [location.pathname])

  return (
    <ErrorBoundary>
      <SettingProvider>
        <UserProvider refreshKey={refreshKey}>
          <NotificationProvider refreshKey={refreshKey}>
            <RecaptchaProvider>
              <PayPalProvider>
                <OfflineBanner />
                <ScrollToTop />
                <div className="app">
                  <SkipLink />
                  <Suspense fallback={<NProgressIndicator />}>
                    <Header />
                    <div id="main-content" tabIndex={-1} className="skip-target">
                      <Outlet />
                    </div>
                  </Suspense>
                </div>
              </PayPalProvider>
            </RecaptchaProvider>
          </NotificationProvider>
        </UserProvider>
      </SettingProvider>
    </ErrorBoundary>
  )
}

// R33 (gap-hunt #6): the same children mount unprefixed (legacy
// links, stored-language negotiation) and under every language
// prefix (/fr/search, /ar/search, ...) so each language version
// is a real, shareable, indexable URL. Token routes stay
// unprefixed on purpose.
const appChildren: RouteObject[] = [
  { index: true, element: <Home /> },
  { path: 'sign-in', element: <SignIn /> },
  { path: 'sign-up', element: <SignUp /> },
  { path: 'activate', element: <Activate /> },
  { path: 'forgot-password', element: <ForgotPassword /> },
  { path: 'reset-password', element: <ResetPassword /> },
  { path: 'search', element: <Search /> },
  // R35 (gap-hunt #4): shareable per-car page (/<lang>/car/<id>).
  { path: 'car/:carId', element: <CarPage /> },
  // R13-FE-10: /fleet is a legacy/typed alias for the search page -
  // redirect instead of 404ing (NoMatch).
  { path: 'fleet', element: <Navigate to="/search" replace /> },
  { path: 'checkout', element: <Checkout /> },
  { path: 'checkout-session/:sessionId', element: <CheckoutSession /> },
  { path: 'bookings', element: <Bookings /> },
  { path: 'booking', element: <Booking /> },
  { path: 'booking-lookup', element: <BookingLookup /> },
  { path: 'settings', element: <Settings /> },
  { path: 'notifications', element: <Notifications /> },
  { path: 'change-password', element: <ChangePassword /> },
  { path: 'about', element: <About /> },
  { path: 'tos', element: <ToS /> },
  { path: 'privacy', element: <Privacy /> },
  { path: 'contact', element: <Contact /> },
  { path: 'locations', element: <Locations /> },
  { path: 'faq', element: <Faq /> },
  { path: 'cookie-policy', element: <CookiePolicy /> },
  { path: 'for-agencies', element: <Pricing /> },
  { path: 'pricing', element: <Pricing /> },
  { path: 'saas-terms', element: <SaasTerms /> },
  ...(env.HIDE_SUPPLIERS ? [] : [{ path: 'suppliers', element: <Suppliers /> }]),
  { path: '*', element: <NoMatch /> }
]

const router = createBrowserRouter([
  // GA-PAR-12: the public signing page stands alone, outside the app
  // layout - no header/footer, no outbound links, no external
  // resources - so the capability token in its URL cannot leak.
  { path: '/sign/:token', element: <Suspense fallback={<NProgressIndicator />}><OfflineBanner /><SignContract /></Suspense> },
  { path: '/inspect/:token', element: <Suspense fallback={<NProgressIndicator />}><OfflineBanner /><InspectUpload /></Suspense> },
  { path: '/', element: <AppLayout />, children: appChildren },
  ...STOREFRONT_LANGUAGES.map((language) => ({
    path: `/${language}`,
    element: <AppLayout />,
    children: appChildren,
  })),
])

const App = () => <RouterProvider router={router} />

export default App
