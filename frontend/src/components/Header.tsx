import React, { useState, useEffect, memo } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import {
  AppBar,
  Toolbar,
  Typography,
  IconButton,
  Badge,
  MenuItem,
  Menu,
  Button,
  Drawer,
  List,
  ListItemIcon,
  ListItemText,
  ListItemButton
} from '@mui/material'
import {
  Menu as MenuIcon,
  Mail as MailIcon,
  Notifications as NotificationsIcon,
  More as MoreIcon,
  Settings as SettingsIcon,
  Home as HomeIcon,
  InfoOutlined as AboutIcon,
  Feed as TosIcon,
  ExitToApp as SignoutIcon,
  Login as LoginIcon,
  EventSeat as BookingsIcon,
  CarRental as SupplierIcon,
  LocationOn as LocationIcon,
  PrivacyTip as PrivacyIcon,
  QuestionAnswer as FaqIcon,
  PersonOutline as SignUpIcon,
  Cookie as CookiePolicyIcon,
  Search as FindBookingIcon,
} from '@mui/icons-material'
import { toast } from 'react-toastify'
import { CircleFlag } from 'react-circle-flags'
import * as bookcarsTypes from ':bookcars-types'
import env from '@/config/env.config'
import brand from '@/config/brand'
import { strings as commonStrings } from '@/lang/common'
import { strings as suStrings } from '@/lang/sign-up'
import { strings } from '@/lang/header'
import * as UserService from '@/services/UserService'
import * as PaymentService from '@/services/PaymentService'
import Avatar from './Avatar'
import * as langHelper from '@/utils/langHelper'
import { isStorefrontLanguage, localizedPath, stripLanguagePrefix } from '@/config/seoCore'
import * as helper from '@/utils/helper'
import { useNotificationContext, NotificationContextType } from '@/context/NotificationContext'
import { useUserContext, UserContextType } from '@/context/UserContext'

import '@/assets/css/header.css'

const flagHeight = 28

interface HeaderProps {
  hidden?: boolean
  hideSignin?: boolean
  headerTitle?: string
}

const Header = ({
  hidden,
  hideSignin,
  headerTitle,
}: HeaderProps) => {
  const navigate = useNavigate()
  const location = useLocation()

  const { user } = useUserContext() as UserContextType
  const { notificationCount } = useNotificationContext() as NotificationContextType

  const [currentUser, setCurrentUser] = useState<bookcarsTypes.User>()

  const [lang, setLang] = useState(helper.getLanguage(env.DEFAULT_LANGUAGE))
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [langAnchorEl, setLangAnchorEl] = useState<HTMLElement | null>(null)
  const [currencyAnchorEl, setCurrencyAnchorEl] = useState<HTMLElement | null>(null)
  const [mobileMoreAnchorEl, setMobileMoreAnchorEl] = useState<HTMLElement | null>(null)
  const [sideAnchorEl, setSideAnchorEl] = useState<HTMLElement | null>(null)
  const [isSignedIn, setIsSignedIn] = useState(false)
  const [isLoaded, setIsLoaded] = useState(false)
  // B-F-15: live viewport flag — re-render the header when the window
  // crosses the 960px breakpoint (resize/rotate), instead of trusting
  // the load-time env.isMobile value.
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(width <= 960px)').matches)

  useEffect(() => {
    const mq = window.matchMedia('(width <= 960px)')
    const onChange = () => setIsMobile(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const isMenuOpen = Boolean(anchorEl)
  const isMobileMenuOpen = Boolean(mobileMoreAnchorEl)
  const isLangMenuOpen = Boolean(langAnchorEl)
  const isCurrencyMenuOpen = Boolean(currencyAnchorEl)
  const isSideMenuOpen = Boolean(sideAnchorEl)

  const classes = {
    list: {
      width: 250,
    },
    formControl: {
      margin: 1,
      minWidth: 120,
    },
    selectEmpty: {
      marginTop: 2,
    },
    grow: {
      flexGrow: 1,
    },
    menuButton: {
      marginRight: 2,
      color: '#121212',
    },
  }

  useEffect(() => {
    const language = langHelper.getLanguage()
    setLang(helper.getLanguage(language))
    langHelper.setLanguage(strings, language)
  }, [])

  useEffect(() => {
    if (user) {
      setCurrentUser(user)
      setIsSignedIn(true)
    } else {
      setCurrentUser(undefined)
      setIsSignedIn(false)
    }
    setIsLoaded(true)
  }, [user])

  const handleAccountMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget)
  }

  const handleMobileMenuClose = () => {
    setMobileMoreAnchorEl(null)
  }

  const handleLangMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setLangAnchorEl(event.currentTarget)
  }

  const handleCurrencyMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setCurrencyAnchorEl(event.currentTarget)
  }

  const refreshPage = (languageCode?: string) => {
    // R33 (gap-hunt #6): switching language rewrites the URL
    // prefix to the new language (adding one on unprefixed
    // pages) before reloading - otherwise the old /fr/ prefix
    // would win at boot and undo the switch. Search/hash are
    // preserved except the legacy ?l= override.
    if (languageCode && isStorefrontLanguage(languageCode)) {
      const { path } = stripLanguagePrefix(window.location.pathname)
      const params = new URLSearchParams(window.location.search)
      params.delete('l')
      const query = params.toString()
      window.location.assign(
        `${localizedPath(path, languageCode)}${query ? `?${query}` : ''}${window.location.hash}`,
      )
      return
    }
    // const params = new URLSearchParams(window.location.search)

    // if (params.has('l')) {
    //   params.delete('l')
    //   // window.location.href = window.location.href.split('?')[0] + ([...params].length > 0 ? `?${params}` : '')
    //   window.location.replace(window.location.href.split('?')[0] + ([...params].length > 0 ? `?${params}` : ''))
    // } else {
    //   // window.location.reload()
    //   window.location.replace(window.location.href)
    // }
    navigate(0)
  }

  const handleLangMenuClose = async (event: React.MouseEvent<HTMLElement>) => {
    setLangAnchorEl(null)

    const { code } = event.currentTarget.dataset
    if (code) {
      setLang(helper.getLanguage(code))
      const currentLang = UserService.getLanguage()
      if (isSignedIn && user) {
        // Update user language
        const data: bookcarsTypes.UpdateLanguagePayload = {
          id: user._id as string,
          language: code,
        }
        const status = await UserService.updateLanguage(data)
        if (status === 200) {
          UserService.setLanguage(code)
          if (code && code !== currentLang) {
            // Refresh page in the new language URL
            refreshPage(code)
          }
        } else {
          toast(commonStrings.CHANGE_LANGUAGE_ERROR, { type: 'error' })
        }
      } else {
        UserService.setLanguage(code)
        if (code && code !== currentLang) {
          // Refresh page in the new language URL
          refreshPage(code)
        }
      }
    }
  }

  const handleCurrencyMenuClose = async (event: React.MouseEvent<HTMLElement>) => {
    setCurrencyAnchorEl(null)

    const { code } = event.currentTarget.dataset
    if (code) {
      const currentCurrency = PaymentService.getCurrency()

      if (code && code !== currentCurrency) {
        PaymentService.setCurrency(code)
        // Refresh page
        refreshPage()
      }
    }
  }

  const handleMenuClose = () => {
    setAnchorEl(null)
    handleMobileMenuClose()
  }

  const handleSettingsClick = () => {
    handleMenuClose()
    navigate('/settings')
  }

  const handleSignout = async () => {
    await UserService.signout(true, false)
    handleMenuClose()
  }

  const handleMobileMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setMobileMoreAnchorEl(event.currentTarget)
  }

  const handleSideMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setSideAnchorEl(event.currentTarget)
  }

  const handleSideMenuClose = () => {
    setSideAnchorEl(null)
  }

  const handleNotificationsClick = () => {
    navigate('/notifications')
  }

  const menuId = 'primary-account-menu'
  const renderMenu = (
    <Menu
      anchorEl={anchorEl}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      id={menuId}
      keepMounted
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      open={isMenuOpen}
      onClose={handleMenuClose}
      className="menu"
    >
      <MenuItem onClick={handleSettingsClick}>
        <SettingsIcon className="header-action" />
        {strings.SETTINGS}
      </MenuItem>
      <MenuItem onClick={handleSignout}>
        <SignoutIcon className="header-action" />
        <Typography>{strings.SIGN_OUT}</Typography>
      </MenuItem>
    </Menu>
  )

  const mobileMenuId = 'mobile-menu'
  const renderMobileMenu = (
    <Menu
      anchorEl={mobileMoreAnchorEl}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      id={mobileMenuId}
      keepMounted
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      open={isMobileMenuOpen}
      onClose={handleMobileMenuClose}
      className="menu"
    >
      <MenuItem onClick={handleSettingsClick}>
        <SettingsIcon className="header-action" />
        <p>{strings.SETTINGS}</p>
      </MenuItem>
      {/* <MenuItem onClick={handleLangMenuOpen}>
        <IconButton aria-label="language of current user" aria-controls="primary-search-account-menu" aria-haspopup="true" color="inherit">
          <LanguageIcon />
        </IconButton>
        <p>{strings.LANGUAGE}</p>
      </MenuItem> */}
      <MenuItem onClick={handleSignout}>
        <IconButton color="inherit">
          <SignoutIcon />
        </IconButton>
        <Typography>{strings.SIGN_OUT}</Typography>
      </MenuItem>
    </Menu>
  )

  const languageMenuId = 'language-menu'
  const renderLanguageMenu = (
    <Menu
      anchorEl={langAnchorEl}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      id={languageMenuId}
      keepMounted
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      open={isLangMenuOpen}
      onClose={handleLangMenuClose}
      className="menu"
    >
      {
        env._LANGUAGES.map((language) => (
          <MenuItem onClick={handleLangMenuClose} data-code={language.code} key={language.code}>
            <div className="language">
              <CircleFlag countryCode={language.countryCode as string} height={flagHeight} className="flag" title={language.label} alt="" />
              <span>{language.label}</span>
            </div>
          </MenuItem>
        ))
      }
    </Menu>
  )

  const currencyMenuId = 'currency-menu'
  const renderCurrencyMenu = (
    <Menu
      anchorEl={currencyAnchorEl}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      id={currencyMenuId}
      keepMounted
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      open={isCurrencyMenuOpen}
      onClose={handleCurrencyMenuClose}
      className="menu"
    >
      {
        env.CURRENCIES.map((_currency) => (
          <MenuItem onClick={handleCurrencyMenuClose} data-code={_currency.code} key={_currency.code}>
            {_currency.code}
          </MenuItem>
        ))
      }
    </Menu>
  )

  return (
    (!hidden && (
      <div style={classes.grow} className="header">
        <AppBar position="relative" sx={{ bgcolor: '#0A0A0A', color: '#fff', boxShadow: 'none', borderBottom: '2px solid #C9A227' }}>
          <Toolbar className="toolbar">
            {isLoaded && (
              <>
                <IconButton edge="start" sx={classes.menuButton} aria-label={strings.OPEN_MENU} onClick={handleSideMenuOpen}>
                  <MenuIcon />
                </IconButton>

                <Button onClick={() => navigate('/')} className="logo" aria-label={brand.name}>{brand.logoSrc && <img className="zho-logo" src={brand.logoSrc} alt="" width={40} height={40} />}<span>{env.WEBSITE_NAME}</span></Button>

                {!isMobile && headerTitle && <div className="header-title" style={{ fontSize: 18, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{headerTitle}</div>}
              </>
            )}

            <Drawer open={isSideMenuOpen} onClose={handleSideMenuClose} className="menu side-menu">
              <List sx={classes.list}>
                <ListItemButton
                  selected={location.pathname === '/'}
                  aria-current={location.pathname === '/' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><HomeIcon /></ListItemIcon>
                  <ListItemText primary={strings.HOME} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/booking-lookup'}
                  aria-current={location.pathname === '/booking-lookup' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/booking-lookup')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon>
                    <FindBookingIcon />
                  </ListItemIcon>
                  <ListItemText primary={strings.FIND_BOOKING} />
                </ListItemButton>
                {isSignedIn && (
                  <ListItemButton
                    selected={location.pathname === '/bookings'}
                    aria-current={location.pathname === '/bookings' ? 'page' : undefined}
                    onClick={() => {
                      navigate('/bookings')
                      handleSideMenuClose()
                    }}
                  >
                    <ListItemIcon><BookingsIcon /></ListItemIcon>
                    <ListItemText primary={strings.BOOKINGS} />
                  </ListItemButton>
                )}
                {!env.HIDE_SUPPLIERS && (
                  <ListItemButton
                    selected={location.pathname === '/suppliers'}
                    aria-current={location.pathname === '/suppliers' ? 'page' : undefined}
                    onClick={() => {
                      navigate('/suppliers')
                      handleSideMenuClose()
                    }}
                  >
                    <ListItemIcon><SupplierIcon /></ListItemIcon>
                    <ListItemText primary={strings.SUPPLIERS} />
                  </ListItemButton>
                )}
                <ListItemButton
                  selected={location.pathname === '/locations'}
                  aria-current={location.pathname === '/locations' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/locations')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><LocationIcon /></ListItemIcon>
                  <ListItemText primary={strings.LOCATIONS} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/about'}
                  aria-current={location.pathname === '/about' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/about')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><AboutIcon /></ListItemIcon>
                  <ListItemText primary={strings.ABOUT} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/cookie-policy'}
                  aria-current={location.pathname === '/cookie-policy' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/cookie-policy')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><CookiePolicyIcon /></ListItemIcon>
                  <ListItemText primary={strings.COOKIE_POLICY} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/privacy'}
                  aria-current={location.pathname === '/privacy' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/privacy')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><PrivacyIcon /></ListItemIcon>
                  <ListItemText primary={strings.PRIVACY_POLICY} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/tos'}
                  aria-current={location.pathname === '/tos' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/tos')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><TosIcon /></ListItemIcon>
                  <ListItemText primary={strings.TOS} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/faq'}
                  aria-current={location.pathname === '/faq' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/faq')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><FaqIcon /></ListItemIcon>
                  <ListItemText primary={strings.FAQ} />
                </ListItemButton>
                <ListItemButton
                  selected={location.pathname === '/contact'}
                  aria-current={location.pathname === '/contact' ? 'page' : undefined}
                  onClick={() => {
                    navigate('/contact')
                    handleSideMenuClose()
                  }}
                >
                  <ListItemIcon><MailIcon /></ListItemIcon>
                  <ListItemText primary={strings.CONTACT} />
                </ListItemButton>
                {isMobile && !hideSignin && !isSignedIn && isLoaded && (
                  <>
                    <ListItemButton
                      selected={location.pathname === '/sign-in'}
                      aria-current={location.pathname === '/sign-in' ? 'page' : undefined}
                      onClick={() => {
                        navigate('/sign-in')
                        handleSideMenuClose()
                      }}
                    >
                      <ListItemIcon><LoginIcon /></ListItemIcon>
                      <ListItemText primary={strings.SIGN_IN} />
                    </ListItemButton>
                    <ListItemButton
                      selected={location.pathname === '/sign-up'}
                      aria-current={location.pathname === '/sign-up' ? 'page' : undefined}
                      onClick={() => {
                        navigate(`/sign-up?d=${Date.now()}`)
                        handleSideMenuClose()
                      }}
                    >
                      <ListItemIcon><SignUpIcon /></ListItemIcon>
                      <ListItemText primary={suStrings.SIGN_UP} />
                    </ListItemButton>
                  </>
                )}
              </List>
            </Drawer>

            {(isMobile || !headerTitle) && <div style={classes.grow} />}
            <div className="header-desktop">
              {isLoaded && (
                <Button variant="contained" onClick={() => navigate('/booking-lookup')} disableElevation className="btn">
                  {strings.FIND_BOOKING}
                </Button>
              )}
              {isLoaded && (
                <Button variant="contained" onClick={handleCurrencyMenuOpen} disableElevation className="btn bold">
                  {PaymentService.getCurrency()}
                </Button>
              )}
              {isLoaded && (
                <Button variant="contained" onClick={handleLangMenuOpen} disableElevation className="btn">
                  <div className="language">
                    <CircleFlag countryCode={lang?.countryCode as string} height={flagHeight} className="flag" title={lang?.label} alt={lang?.label} />
                  </div>
                </Button>
              )}
              {!hideSignin && !isSignedIn && isLoaded && (
                <Button
                  variant="contained"
                  size="medium"
                  startIcon={<SignUpIcon />}
                  onClick={() => navigate(`/sign-up?d=${Date.now()}`)}
                  disableElevation
                  className="btn btn-auth"
                  aria-label={suStrings.SIGN_UP}
                >
                  <span className="btn-auth-txt">{suStrings.SIGN_UP}</span>
                </Button>
              )}
              {!hideSignin && !isSignedIn && isLoaded && (
                <Button
                  variant="contained"
                  size="medium"
                  startIcon={<LoginIcon />}
                  onClick={() => navigate('/sign-in')}
                  disableElevation
                  className="btn btn-auth"
                  aria-label={strings.SIGN_IN}
                >
                  <span className="btn-auth-txt">{strings.SIGN_IN}</span>
                </Button>
              )}
              {isSignedIn && (
                <IconButton aria-label={notificationCount > 0 ? `${strings.NOTIFICATIONS} ${notificationCount}` : strings.NOTIFICATIONS} onClick={handleNotificationsClick} className="btn">
                  <Badge badgeContent={notificationCount > 0 ? notificationCount : null} color="error">
                    <NotificationsIcon />
                  </Badge>
                </IconButton>
              )}
              {isSignedIn && (
                <IconButton edge="end" aria-label={strings.ACCOUNT} aria-controls={menuId} aria-haspopup="true" onClick={handleAccountMenuOpen} className="btn">
                  <Avatar loggedUser={currentUser} user={currentUser} size="small" readonly />
                </IconButton>
              )}
            </div>
            <div className="header-mobile">
              <Button variant="contained" onClick={handleCurrencyMenuOpen} disableElevation fullWidth className="btn bold">
                {PaymentService.getCurrency()}
              </Button>
              <Button variant="contained" onClick={handleLangMenuOpen} disableElevation fullWidth className="btn">
                <div className="language">
                  <CircleFlag countryCode={lang?.countryCode as string} height={flagHeight} className="flag" title={lang?.label} alt={lang?.label} />
                  {/* <span>{lang?.label}</span> */}
                </div>
              </Button>
              {isSignedIn && (
                <IconButton aria-label={notificationCount > 0 ? `${strings.NOTIFICATIONS} ${notificationCount}` : strings.NOTIFICATIONS} onClick={handleNotificationsClick} className="btn">
                  <Badge badgeContent={notificationCount > 0 ? notificationCount : null} color="error">
                    <NotificationsIcon />
                  </Badge>
                </IconButton>
              )}
              {isSignedIn && (
                <IconButton aria-label={strings.SHOW_MORE} aria-controls={mobileMenuId} aria-haspopup="true" onClick={handleMobileMenuOpen} className="btn">
                  <MoreIcon />
                </IconButton>
              )}
            </div>
          </Toolbar>
        </AppBar>

        {renderMobileMenu}
        {renderMenu}
        {renderLanguageMenu}
        {renderCurrencyMenu}
      </div>
    )) || <></>
  )
}

export default memo(Header)
