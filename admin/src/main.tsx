import React from 'react'
import ReactDOM from 'react-dom/client'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import type {} from '@mui/x-data-grid/themeAugmentation'
import { CacheProvider } from '@emotion/react'
import createCache from '@emotion/cache'
import { prefixer } from 'stylis'
import rtlPlugin from '@mui/stylis-plugin-rtl'
import CssBaseline from '@mui/material/CssBaseline'
import { ToastContainer } from 'react-toastify'

import { disableDevTools } from ':disable-react-devtools'
import * as helper from '@/utils/helper'
import * as UserService from '@/services/UserService'
import { strings as commonStrings } from '@/lang/common'
import env from '@/config/env.config'
import App from '@/App'
import { initErrorReporting } from '@/utils/errorReporting'

import '@/assets/css/common.css'
import '@/assets/css/index.css'

if (import.meta.env.VITE_NODE_ENV === 'production') {
  disableDevTools()
}

// R33 (gap-hunt #5): browser error reporting, dark without a
// build-time DSN (no handlers, no network - see
// utils/errorReportingCore.ts).
initErrorReporting()

// GA-Q4-4 (#54): register the admin service worker in production builds
// only — never in dev, where the worker would cache the dev server's
// responses. Registration failure (e.g. non-secure context) is non-fatal:
// the admin works exactly as before, without offline support.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Non-fatal by design (see above).
    })
  })
}

let language = env.DEFAULT_LANGUAGE
const user = JSON.parse(localStorage.getItem('bc-be-user') ?? 'null')
let lang = UserService.getQueryLanguage()

if (lang) {
  if (!env.LANGUAGES.includes(lang)) {
    lang = localStorage.getItem('bc-be-language')

    if (lang && !env.LANGUAGES.includes(lang)) {
      lang = env.DEFAULT_LANGUAGE
    }
  }

  try {
    if (user) {
      language = user.language
      if (lang && lang.length === 2 && user.language !== lang) {
        const data = {
          id: user._id as string,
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
  } catch (err) {
    helper.error(err, commonStrings.CHANGE_LANGUAGE_ERROR)
  }
}

language = UserService.getLanguage()
const isFr = language === 'fr'
const isEs = language === 'es'
const isAr = language === 'ar'
document.documentElement.dir = isAr ? 'rtl' : 'ltr'
document.documentElement.lang = language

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

// R17 UI rebuild — one design system in code (GA Operate surface).
// Tokens mirror the CSS custom properties in assets/css/common.css;
// keep the two in step. Contrast (computed, WCAG AA): ink on bg
// 15.4:1, muted on white 7.3:1, white on primary 6.5:1, danger /
// warning / info / success text on their tints 6.5-6.9:1.
const theme = createTheme(
  {
    // B-A-33: without a theme direction the Drawer stays left-anchored
    // and menus don't mirror in Arabic (document.dir alone is not enough).
    // Theme direction alone only flips components that read it; the
    // emotion-generated physical CSS is flipped by the stylis RTL plugin
    // via the emotion cache below (B-A-33 RTL completion).
    direction: isAr ? 'rtl' : 'ltr',
    palette: {
      mode: 'light',
      primary: { main: '#0b6b4f', dark: '#084f3a', light: '#e3f2ec', contrastText: '#ffffff' },
      secondary: { main: '#44524c', dark: '#2c3833', light: '#ecefee', contrastText: '#ffffff' },
      error: { main: '#b3261e', dark: '#8c1d18', light: '#fdecea', contrastText: '#ffffff' },
      warning: { main: '#9a6206', dark: '#7a4a00', light: '#fef3d8', contrastText: '#ffffff' },
      info: { main: '#175cd3', dark: '#144f9e', light: '#e3edfb', contrastText: '#ffffff' },
      success: { main: '#137a44', dark: '#0e5c38', light: '#dcf2e4', contrastText: '#ffffff' },
      text: { primary: '#16211d', secondary: '#4c5a54', disabled: '#7d8b84' },
      divider: '#dde4df',
      background: { default: '#f6f7f5', paper: '#ffffff' },
      action: { hover: 'rgba(11, 107, 79, 0.06)', selected: 'rgba(11, 107, 79, 0.12)', focus: 'rgba(11, 107, 79, 0.16)' },
    },
    shape: { borderRadius: 10 },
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
      fontSize: 15,
      h1: { fontSize: '1.75rem', fontWeight: 750, lineHeight: 1.2, letterSpacing: '-0.02em' },
      h2: { fontSize: '1.25rem', fontWeight: 700, lineHeight: 1.3, letterSpacing: '-0.01em' },
      h3: { fontSize: '1.05rem', fontWeight: 700, lineHeight: 1.35 },
      h4: { fontSize: '1.5rem', fontWeight: 750, lineHeight: 1.25, letterSpacing: '-0.02em' },
      h5: { fontSize: '1.2rem', fontWeight: 700, lineHeight: 1.35 },
      h6: { fontSize: '1rem', fontWeight: 700, lineHeight: 1.4 },
      body1: { fontSize: '0.95rem', lineHeight: 1.5 },
      body2: { fontSize: '0.875rem', lineHeight: 1.45 },
      caption: { fontSize: '0.8rem', lineHeight: 1.4 },
      button: { fontSize: '0.95rem', fontWeight: 650, textTransform: 'none', letterSpacing: 0 },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: { backgroundColor: '#f6f7f5', color: '#16211d' },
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
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: {
            minHeight: 44,
            borderRadius: 10,
            paddingInline: 16,
            boxShadow: 'none',
            '&:hover': { boxShadow: 'none' },
          },
          sizeSmall: { minHeight: 44, paddingInline: 12, fontSize: '0.9rem' },
          outlined: { borderColor: '#b9c6bf', color: '#16211d', backgroundColor: '#ffffff' },
          text: { color: '#0b6b4f' },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: { minWidth: 44, minHeight: 44, borderRadius: 10 },
          sizeSmall: { minWidth: 44, minHeight: 44 },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { fontWeight: 650, borderRadius: 999 },
          sizeSmall: { height: 26, fontSize: '0.8rem' },
          // A chip you can tap is a button: 44px bar. Status chips
          // (not clickable) keep their compact height.
          clickable: { minHeight: 44 },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
          outlined: { borderColor: '#dde4df' },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: { border: '1px solid #dde4df', borderRadius: 14, boxShadow: '0 1px 2px rgba(22, 33, 29, 0.05)' },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            backgroundColor: '#ffffff',
            minHeight: 48,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: '#a7b5ad' },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: '#5d6d66' },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: '#0b6b4f', borderWidth: 2 },
            // size=small outlined fields measured 40px (search bars,
            // cash/invoice filters) - below the 44px tap bar.
            '&.MuiInputBase-sizeSmall': {
              minHeight: 44,
              '& .MuiOutlinedInput-input': { paddingBlock: 11 },
            },
          },
          input: { fontSize: '1rem' },
        },
      },
      MuiInputBase: {
        styleOverrides: {
          root: { fontSize: '1rem', minHeight: 44 },
          input: { fontSize: '1rem' },
        },
      },
      MuiInput: {
        styleOverrides: {
          // Standard-variant fields measured 31-32px tall (Settings
          // profile, create-booking) and native selects 24px (Team
          // role pickers, payment filters): both under the tap bar.
          root: { minHeight: 44 },
          input: { paddingBlock: 11 },
        },
      },
      MuiNativeSelect: {
        styleOverrides: {
          select: { minHeight: 44, paddingBlock: 11, boxSizing: 'border-box' },
        },
      },
      MuiInputLabel: {
        styleOverrides: { root: { color: '#4c5a54', fontWeight: 550 } },
      },
      MuiFormHelperText: {
        styleOverrides: { root: { fontSize: '0.82rem' } },
      },
      MuiTabs: {
        styleOverrides: {
          indicator: { height: 3, borderRadius: 3, backgroundColor: '#0b6b4f' },
        },
      },
      MuiTab: {
        styleOverrides: {
          root: { minHeight: 48, textTransform: 'none', fontWeight: 650, fontSize: '0.95rem' },
        },
      },
      MuiMenu: {
        styleOverrides: {
          paper: { borderRadius: 12, border: '1px solid #dde4df', boxShadow: '0 12px 32px rgba(22, 33, 29, 0.16)' },
        },
      },
      MuiMenuItem: {
        styleOverrides: { root: { minHeight: 44, fontSize: '0.95rem' } },
      },
      MuiDialog: {
        styleOverrides: {
          paper: { borderRadius: 16, margin: 16 },
        },
      },
      MuiDialogTitle: {
        styleOverrides: { root: { fontSize: '1.2rem', fontWeight: 750, textAlign: 'start', paddingBottom: 4 } },
      },
      MuiDialogActions: {
        styleOverrides: { root: { padding: '12px 20px 20px', gap: 8, flexWrap: 'wrap' } },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            minHeight: 48,
            borderRadius: 10,
            '&.Mui-selected': { backgroundColor: '#e3f2ec', color: '#084f3a' },
            '&.Mui-selected:hover': { backgroundColor: '#d3eadf' },
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { borderBottomColor: '#e6ebe8', fontSize: '0.92rem', padding: '12px 14px' },
          head: { color: '#4c5a54', fontWeight: 700, fontSize: '0.8rem', backgroundColor: '#f2f5f3' },
        },
      },
      MuiAlert: {
        styleOverrides: { root: { borderRadius: 12, fontSize: '0.92rem' } },
      },
      MuiCheckbox: {
        styleOverrides: { root: { padding: 12 } },
      },
      MuiRadio: {
        styleOverrides: { root: { padding: 12 } },
      },
      MuiAccordionSummary: {
        styleOverrides: { root: { minHeight: 48 } },
      },
      MuiSwitch: {
        styleOverrides: {
          root: { width: 58, height: 44, padding: 12 },
          switchBase: { padding: 11 },
          thumb: { width: 20, height: 20 },
          track: { borderRadius: 999 },
        },
      },
      MuiTooltip: {
        styleOverrides: { tooltip: { fontSize: '0.82rem', backgroundColor: '#16211d' } },
      },
      MuiDataGrid: {
        styleOverrides: {
          root: {
            border: '1px solid #dde4df',
            borderRadius: 14,
            backgroundColor: '#ffffff',
            fontSize: '0.92rem',
            fontVariantNumeric: 'tabular-nums',
            '--DataGrid-rowBorderColor': '#e6ebe8',
            '& .MuiDataGrid-columnHeaders': { backgroundColor: '#f2f5f3' },
            '& .MuiDataGrid-columnHeaderTitle': { color: '#4c5a54', fontWeight: 700, fontSize: '0.8rem' },
            '& .MuiDataGrid-cell': { paddingInline: 14 },
            '& .MuiDataGrid-row:hover': { backgroundColor: '#f4f8f6' },
            '& .MuiDataGrid-cell:focus, & .MuiDataGrid-columnHeader:focus': {
              outline: '2px solid #0b6b4f',
              outlineOffset: -2,
            },
            '& .MuiDataGrid-footerContainer': { minHeight: 52 },
            '& .MuiTablePagination-root': { fontSize: '0.88rem' },
          },
        },
      },
    },
  },
  pickerLocale,
  dataGridLocale,
  coreLocale,
)

// B-A-33 (RTL completion): emotion cache with the stylis RTL plugin.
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
