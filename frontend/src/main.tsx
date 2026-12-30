import React from 'react'
import ReactDOM from 'react-dom/client'
import { ToastContainer } from 'react-toastify'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import { CacheProvider } from '@emotion/react'
import createCache from '@emotion/cache'
import { prefixer } from 'stylis'
import rtlPlugin from '@mui/stylis-plugin-rtl'
import CssBaseline from '@mui/material/CssBaseline'

import { disableDevTools } from ':disable-react-devtools'
import * as helper from '@/utils/helper'
import * as UserService from '@/services/UserService'
import * as IpInfoService from '@/services/IpInfoService'
import env from '@/config/env.config'
import App from '@/App'
import { initErrorReporting } from '@/utils/errorReporting'
import { languageFromPathname } from '@/config/seoCore'

import { strings as activateStrings } from '@/lang/activate'
import { strings as bookingStrings } from '@/lang/booking'
import { strings as bookingCarListStrings } from '@/lang/booking-car-list'
import { strings as bookingFilterStrings } from '@/lang/booking-filter'
import { strings as bookingListStrings } from '@/lang/booking-list'
import { strings as bookingsStrings } from '@/lang/bookings'
import { strings as carMultimediaFilterStrings } from '@/lang/car-multimedia-filter'
import { strings as carRangeFilterStrings } from '@/lang/car-range-filter'
import { strings as carRatingFilterStrings } from '@/lang/car-rating-filter'
import { strings as carsStrings } from '@/lang/cars'
import { strings as carSeatsFilterStrings } from '@/lang/car-seats-filter'
import { strings as carSpecsStrings } from '@/lang/car-specs'
import { strings as changePasswordStrings } from '@/lang/change-password'
import { strings as checkoutStrings } from '@/lang/checkout'
import { strings as commonStrings } from '@/lang/common'
import { strings as contactFormStrings } from '@/lang/contact-form'
import { strings as footerStrings } from '@/lang/footer'
import { strings as headerStrings } from '@/lang/header'
import { strings as homeStrings } from '@/lang/home'
import { strings as locationCarrouselStrings } from '@/lang/location-carrousel'
import { strings as mapStrings } from '@/lang/map'
import { strings as masterStrings } from '@/lang/master'
import { strings as noMatchStrings } from '@/lang/no-match'
import { strings as notificationsStrings } from '@/lang/notifications'
import { strings as resetPasswordStrings } from '@/lang/reset-password'
import { strings as searchSrings } from '@/lang/search'
import { strings as searchFormStrings } from '@/lang/search-form'
import { strings as settingsStrings } from '@/lang/settings'
import { strings as signInStrings } from '@/lang/sign-in'
import { strings as signUpStrings } from '@/lang/sign-up'
import { strings as tosStrings } from '@/lang/tos'
import { strings as newsletterFormStrings } from '@/lang/newsletter-form'
import { strings as privacyStrings } from '@/lang/privacy'
import { strings as faqListStrings } from '@/lang/faq-list'
import { strings as checkoutStatusStrings } from '@/lang/checkout-status'

import '@/assets/css/common.css'
import '@/assets/css/index.css'

if (env.isProduction) {
  disableDevTools()
}

// R33 (gap-hunt #5): browser error reporting, dark without a
// build-time DSN (no handlers, no network - see
// utils/errorReportingCore.ts). Installed before language boot
// so a boot crash is reported too.
initErrorReporting()

let language = env.DEFAULT_LANGUAGE
const user = JSON.parse(localStorage.getItem('bc-fe-user') ?? 'null')
// R33 (gap-hunt #6): a language-prefixed URL (/ar/search) is a
// shared/indexed link - its language wins over ?l=/stored/IP,
// so the page renders the language the URL promises.
let lang = languageFromPathname(window.location.pathname) || UserService.getQueryLanguage()

if (lang) {
  if (!env.LANGUAGES.includes(lang)) {
    lang = localStorage.getItem('bc-fe-language')

    if (lang && !env.LANGUAGES.includes(lang)) {
      lang = env.DEFAULT_LANGUAGE
    }
  }

  try {
    if (user) {
      language = user.language
      if (lang && lang.length === 2 && user.language !== lang) {
        const data = {
          // UIUX-roles 17 Dec: user.id is undefined (records carry _id);
          // the update 400'd and signed-in clients could not switch language.
          id: user._id,
          language: lang,
        }

        const status = await UserService.validateAccessToken()

        if (status === 200) {
          const _status = await UserService.updateLanguage(data)
          if (_status !== 200) {
            helper.error(null, commonStrings.CHANGE_LANGUAGE_ERROR)
          }
        }

        language = lang
      }
    } else if (lang) {
      language = lang
    }
    UserService.setLanguage(language)
    commonStrings.setLanguage(language)
    activateStrings.setLanguage(language)
    bookingStrings.setLanguage(language)
    bookingCarListStrings.setLanguage(language)
    bookingFilterStrings.setLanguage(language)
    bookingListStrings.setLanguage(language)
    bookingsStrings.setLanguage(language)
    carMultimediaFilterStrings.setLanguage(language)
    carRangeFilterStrings.setLanguage(language)
    carRatingFilterStrings.setLanguage(language)
    carsStrings.setLanguage(language)
    carSeatsFilterStrings.setLanguage(language)
    changePasswordStrings.setLanguage(language)
    checkoutStrings.setLanguage(language)
    contactFormStrings.setLanguage(language)
    footerStrings.setLanguage(language)
    headerStrings.setLanguage(language)
    homeStrings.setLanguage(language)
    locationCarrouselStrings.setLanguage(language)
    mapStrings.setLanguage(language)
    masterStrings.setLanguage(language)
    noMatchStrings.setLanguage(language)
    notificationsStrings.setLanguage(language)
    resetPasswordStrings.setLanguage(language)
    searchSrings.setLanguage(language)
    searchFormStrings.setLanguage(language)
    settingsStrings.setLanguage(language)
    signInStrings.setLanguage(language)
    signUpStrings.setLanguage(language)
    tosStrings.setLanguage(language)
    carSpecsStrings.setLanguage(language)
    newsletterFormStrings.setLanguage(language)
    privacyStrings.setLanguage(language)
    faqListStrings.setLanguage(language)
    checkoutStatusStrings.setLanguage(language)
    document.documentElement.lang = language
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr'
  } catch (err) {
    helper.error(err, commonStrings.CHANGE_LANGUAGE_ERROR)
  }
} else {
  //
  // If language not set, set language by IP
  //
  let storedLang

  if (user && user.language) {
    storedLang = user.language
  } else {
    const slang = localStorage.getItem('bc-fe-language')
    if (slang && slang.length === 2) {
      storedLang = slang
    }
  }

  const updateLang = (_lang: string) => {
    UserService.setLanguage(_lang)

    activateStrings.setLanguage(_lang)
    bookingStrings.setLanguage(_lang)
    bookingCarListStrings.setLanguage(_lang)
    bookingFilterStrings.setLanguage(_lang)
    bookingListStrings.setLanguage(_lang)
    bookingsStrings.setLanguage(_lang)
    carMultimediaFilterStrings.setLanguage(_lang)
    carRangeFilterStrings.setLanguage(_lang)
    carRatingFilterStrings.setLanguage(_lang)
    carsStrings.setLanguage(_lang)
    carSeatsFilterStrings.setLanguage(_lang)
    changePasswordStrings.setLanguage(_lang)
    checkoutStrings.setLanguage(_lang)
    commonStrings.setLanguage(_lang)
    contactFormStrings.setLanguage(_lang)
    footerStrings.setLanguage(_lang)
    headerStrings.setLanguage(_lang)
    homeStrings.setLanguage(_lang)
    locationCarrouselStrings.setLanguage(_lang)
    mapStrings.setLanguage(_lang)
    masterStrings.setLanguage(_lang)
    noMatchStrings.setLanguage(_lang)
    notificationsStrings.setLanguage(_lang)
    resetPasswordStrings.setLanguage(_lang)
    searchSrings.setLanguage(_lang)
    searchFormStrings.setLanguage(_lang)
    settingsStrings.setLanguage(_lang)
    signInStrings.setLanguage(_lang)
    signUpStrings.setLanguage(_lang)
    tosStrings.setLanguage(_lang)
    carSpecsStrings.setLanguage(_lang)
    newsletterFormStrings.setLanguage(_lang)
    privacyStrings.setLanguage(_lang)
    faqListStrings.setLanguage(_lang)
    checkoutStatusStrings.setLanguage(_lang)
  }

  if (env.SET_LANGUAGE_FROM_IP && !storedLang) {
    const country = await IpInfoService.getCountryCode()

    if (['FR', 'MA'].includes(country)) {
      updateLang('fr')
    } else if (['US', 'GB', 'AU'].includes(country)) {
      updateLang('en')
    } else {
      updateLang(env.DEFAULT_LANGUAGE)
    }
  }
}

language = UserService.getLanguage()
document.documentElement.lang = language
document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr'
const isFr = language === 'fr'
const isEs = language === 'es'
const isAr = language === 'ar'

// Load only the resolved language's MUI locale objects: the theme is built once at boot,
// so the other languages' locale data stays out of the entry chunk.
const coreLocale = isFr
  ? (await import('@mui/material/locale')).frFR
  : isEs
    ? (await import('@mui/material/locale')).esES
    : isAr
      ? (await import('@mui/material/locale')).arSD
      : (await import('@mui/material/locale')).enUS
// NOTE (GA hardening Wave 5): this @mui/x-date-pickers version ships no Arabic
// locale at all, so ar falls back to enUS for picker chrome only; the app's own
// date rendering uses Intl ar-MA and is fully Arabic.
// NOTE (GA hardening Wave 5): this @mui/x-date-pickers version ships no Arabic
// locale at all, so ar falls back to enUS for picker chrome only; the app's own
// date rendering uses Intl ar-MA and is fully Arabic.
const pickerLocale = isFr
  ? (await import('@mui/x-date-pickers/locales')).frFR
  : isEs
    ? (await import('@mui/x-date-pickers/locales')).esES
    : (await import('@mui/x-date-pickers/locales')).enUS
const dataGridLocale = isFr
  ? (await import('@mui/x-data-grid/locales')).frFR
  : isEs
    ? (await import('@mui/x-data-grid/locales')).esES
    : isAr
      ? (await import('@mui/x-data-grid/locales')).arSD
      : (await import('@mui/x-data-grid/locales')).enUS

const theme = createTheme(
  {
    // B-F-18: mirror MUI components (Drawer anchor, menus, popovers) in
    // Arabic. Theme direction alone only flips components that read it;
    // the emotion-generated physical CSS is flipped by the stylis RTL
    // plugin via the emotion cache below (B-F-18 RTL completion).
    direction: isAr ? 'rtl' : 'ltr',
    palette: {
      // R19 — same tokens as the admin system (ga_ui_ux_standards):
      // green primary, ink text, paper background. White on #0b6b4f
      // is 6.50:1; muted #4c5a54 on white is 7.25:1.
      // ZHO Luxury Car brand (26 Dec 2026): gold primary on black
      // text (white on #C9A227 fails contrast; #0A0A0A on gold is
      // ~7:1), ink text, warm paper background.
      primary: {
        main: '#C9A227',
        dark: '#8a6d14',
        contrastText: '#0A0A0A',
      },
      text: {
        primary: '#1A1A1A',
        secondary: '#4d4d4d',
      },
      background: {
        default: '#faf8f2',
        paper: '#ffffff',
      },
      divider: '#e5ddc8',
    },
    shape: {
      borderRadius: 10,
    },
    typography: {
      fontFamily: [
        '-apple-system',
        'BlinkMacSystemFont',
        '"Segoe UI"',
        'Roboto',
        '"Helvetica Neue"',
        'Arial',
        'sans-serif',
        '"Apple Color Emoji"',
        '"Segoe UI Emoji"',
        '"Segoe UI Symbol"',
      ].join(','),
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: '#f6f7f5',
          },
          // UI perfection 19 Dec: honour reduced-motion everywhere.
          '@media (prefers-reduced-motion: reduce)': {
            '*, *::before, *::after': {
              animationDuration: '0.01ms !important',
              animationIterationCount: '1 !important',
              transitionDuration: '0.01ms !important',
              scrollBehavior: 'auto !important',
            },
          },
        },
      },
      MuiButtonBase: {
        styleOverrides: {
          root: {
            '&.Mui-focusVisible': { outline: '2px solid #0b6b4f', outlineOffset: 2 },
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            // Sentence case, 44px target, no shouty ALL-CAPS labels.
            textTransform: 'none',
            minHeight: 44,
            borderRadius: 10,
            boxShadow: 'none',
            fontWeight: 600,
          },
          sizeSmall: {
            minHeight: 44,
          },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: {
            minWidth: 44,
            minHeight: 44,
          },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          root: {
            // 16px stops iOS zooming the page on focus.
            fontSize: 16,
          },
          input: {
            fontSize: 16,
          },
        },
      },
      MuiCheckbox: {
        styleOverrides: {
          root: {
            padding: 12,
          },
        },
      },
      MuiRadio: {
        styleOverrides: {
          root: {
            padding: 12,
          },
        },
      },
      // UI perfection 19 Dec: same 44px tap bar as admin for the
      // standard/native/small input variants and clickable chips.
      MuiInput: {
        styleOverrides: {
          root: { minHeight: 44 },
          input: { paddingBlock: 11 },
        },
      },
      MuiNativeSelect: {
        styleOverrides: {
          select: { minHeight: 44, paddingBlock: 11, boxSizing: 'border-box' },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            minHeight: 48,
            '&.MuiInputBase-sizeSmall': {
              minHeight: 44,
              '& .MuiOutlinedInput-input': { paddingBlock: 11 },
            },
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          clickable: { minHeight: 44 },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: { minHeight: 48, textTransform: 'none' },
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: { minHeight: 44 },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: { minHeight: 48 },
        },
      },
      MuiFormControl: {
        styleOverrides: {
          root: {
            '& .Mui-disabled': {
              color: '#333 !important',
            },
          },
        },
      },
      // MuiSwitch: {
      //   styleOverrides: {
      //     root: {
      //       '& .Mui-checked': {
      //         color: '#1976D2 !important',
      //       },
      //       '& .Mui-checked+.MuiSwitch-track': {
      //         opacity: 0.7,
      //         backgroundColor: '#1976D2 !important',
      //       },
      //     },
      //   },
      // },
      MuiAutocomplete: {
        styleOverrides: {
          root: {
            '& .MuiAutocomplete-inputRoot': {
              paddingRight: '20px !important',
            },
          },
          listbox: {
            '& .Mui-focused': {
              backgroundColor: '#eee !important',
            },
          },
          option: {
            // Hover
            // '&[data-focus="true"]': {
            //     backgroundColor: '#eee !important',
            //     borderColor: 'transparent',
            // },
            // Selected
            '&[aria-selected="true"]': {
              // backgroundColor: '#faad43 !important',
              backgroundColor: '#F7B644 !important',
            },
          },
        },
      },
    },
  },
  pickerLocale,
  dataGridLocale,
  coreLocale,
)

// B-F-18 (RTL completion): emotion cache with the stylis RTL plugin.
// Theme `direction` alone does not flip emotion-generated physical CSS
// (e.g. the MuiAutocomplete paddingRight override above); the plugin
// does. LTR keeps the default 'css' key and prefixer only, so
// non-Arabic rendering is unchanged. Language is fixed at boot
// (theme built once), so one cache per boot is correct.
const emotionCache = createCache({
  key: isAr ? 'muirtl' : 'css',
  stylisPlugins: isAr ? [prefixer, rtlPlugin] : [prefixer],
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <CacheProvider value={emotionCache}>
    <ThemeProvider theme={theme}>
      <CssBaseline>
        <App />
        <ToastContainer
          position={isAr ? 'bottom-left' : 'bottom-right'}
          autoClose={5000}
          hideProgressBar={false}
          newestOnTop={false}
          closeOnClick
          pauseOnFocusLoss={false}
          draggable={false}
          pauseOnHover
          theme="dark"
        />
      </CssBaseline>
    </ThemeProvider>
  </CacheProvider>,
)
