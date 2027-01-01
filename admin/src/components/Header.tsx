import React, { useState, useEffect, useRef } from 'react'
import { toast } from 'react-toastify'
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
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Divider,
  Collapse,
  TextField,
  InputAdornment,
} from '@mui/material'
import {
  Delete as TrashIcon,
  Menu as MenuIcon,
  Notifications as NotificationsIcon,
  More as MoreIcon,
  Language as LanguageIcon,
  Settings as SettingsIcon,
  CorporateFare as SuppliersIcon,
  LocationOn as LocationsIcon,
  DirectionsCar as CarsIcon,
  Build as MaintenanceIcon,
  People as UsersIcon,
  Contacts as ClientsIcon,
  InfoTwoTone as AboutIcon,
  ExitToApp as SignoutIcon,
  Flag as CountriesIcon,
  CalendarMonth as SchedulerIcon,
  AccountBalance as BankDetailsIcon,
  MonetizationOn as PricingIcon,
  Payments as PaymentsIcon,
  FactCheck as ApprovalsIcon,
  Receipt as InvoicesIcon,
  NotificationsActive as RemindersIcon,
  UploadFile as ImportsIcon,
  History as AuditLogIcon,
  Groups as TeamIcon,
  RateReview as ReviewsIcon,
  Assessment as ReportsIcon,
  Close as CloseIcon,
  Search as SearchIcon,
  Clear as ClearIcon,
  ExpandLess as ExpandLessIcon,
  ExpandMore as ExpandMoreIcon,
  Checklist as SetupIcon,
  Home as HomeIcon,
  FolderOpen as ManagementIcon,
  Handshake as PartnersIcon,
  Description as ContractsIcon,
  ReceiptLong as ExpensesIcon,
  TrendingUp as RevenuesIcon,
  Shield as DepositsIcon,
  AccountBalanceWallet as ChequesIcon,
  CarRental as VehiclePaymentsIcon,
  RequestQuote as RecoveryIcon,
} from '@mui/icons-material'
import { useNavigate, useLocation } from 'react-router-dom'
import * as bookcarsTypes from ':bookcars-types'
import env from '@/config/env.config'
import { strings } from '@/lang/header'
import { strings as commonStrings } from '@/lang/common'
import { strings as globalSearchStrings } from '@/lang/global-search'
import * as UserService from '@/services/UserService'
import * as BankDetailsService from '@/services/BankDetailsService'
import * as RentalPaymentService from '@/services/RentalPaymentService'
import Avatar from './Avatar'
import GlobalSearch from './GlobalSearch'
import QuickCreate from './QuickCreate'
import * as langHelper from '@/utils/langHelper'
import * as helper from '@/utils/helper'
import { useNotificationContext, NotificationContextType } from '@/context/NotificationContext'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'

import '@/assets/css/header.css'

interface HeaderProps {
  hidden?: boolean
}

// B-C1 (B-A-04): session key for the collapsed drawer sections.
const DRAWER_COLLAPSED_KEY = 'ga:drawer-collapsed-v2'

// B-C1 (B-A-08): accent-insensitive match so typing "parametres" finds
// "Paramètres" (and Arabic / case variants match as-is).
const normalizeText = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

interface DrawerNavItem {
  path: string
  label: string
  icon: React.ReactNode
  visible: boolean
  badge?: number
  // Exact shell (29 Dec): Logout is an action, not a route.
  action?: () => void
}

interface DrawerNavSection {
  key: string
  label: string
  items: DrawerNavItem[]
}

const Header = ({
  hidden,
}: HeaderProps) => {
  const navigate = useNavigate()
  const location = useLocation()

  const { user } = useUserContext() as UserContextType
  const { notificationCount } = useNotificationContext() as NotificationContextType
  const agencyPermissions = useAgencyPermissions()
  // B-C1 (B-A-06): gated items render only once permissions are loaded.
  // The old `!loaded || can(...)` showed every gated item on first open
  // and then made it vanish once the permissions resolved (layout shift).
  // The permission model itself is unchanged.
  const showInvoices = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadInvoices)
  const showAgents = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadAgents)
  const showPricingCatalog = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadFleet)
  const showReminders = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadReminders)
  const showImports = !!agencyPermissions?.loaded && (agencyPermissions.can(AgencyPermission.ManageFleet) || agencyPermissions.can(AgencyPermission.ManageClients) || agencyPermissions.can(AgencyPermission.ManageBookings))
  // GA-PAR-22: the trash tab needs a Manage* capability (Read* alone
  // must not see deleted records' reasons/actors — §6).
  const showTrash = !!agencyPermissions?.loaded && (agencyPermissions.can(AgencyPermission.ManageFleet) || agencyPermissions.can(AgencyPermission.ManageClients) || agencyPermissions.can(AgencyPermission.ManageBookings))
  // GH-07 — the admin-access audit page is platform-admin only (its
  // endpoint is authAdmin-only); hidden for everyone else.
  const showAuditLog = helper.admin(user)
  // QA 12 Dec — nav must not lead a role to a page whose APIs it cannot
  // read (403 console errors + "unhandled error" dead ends for staff).
  const showReports = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadReports)
  const showPayments = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadPayments)
  const showCash = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadCash)
  // 27 Dec 2026 - Expenses door only for expense readers: Counter
  // (ReadFleet only) must not be promised an expense surface.
  const showMaintenance = helper.admin(user)
    || (!!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadExpenses))
  const showTeam = helper.admin(user) || user?.type === bookcarsTypes.UserType.Supplier || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
  // UIUX-roles 17 Dec: mirror the backend commercial-reader gate and the
  // approvals/clients read permissions so nav never leads to a 403 page.
  const showCommercial = helper.admin(user) || user?.type === bookcarsTypes.UserType.Supplier
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Accountant
  const showApprovals = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadApprovals)
  const showClients = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.ReadClients)
  const showPlatformOnly = helper.admin(user)

  const [currentUser, setCurrentUser] = useState<bookcarsTypes.User>()
  const [lang, setLang] = useState(helper.getLanguage(env.DEFAULT_LANGUAGE))
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null)
  const [langAnchorEl, setLangAnchorEl] = useState<HTMLElement | null>(null)
  const [mobileMoreAnchorEl, setMobileMoreAnchorEl] = useState<HTMLElement | null>(null)
  const [sideAnchorEl, setSideAnchorEl] = useState<HTMLElement | null>(null)
  const [isSignedIn, setIsSignedIn] = useState(false)
  const [isLoaded, setIsLoaded] = useState(false)
  const [bankDetails, setBankDetails] = useState<bookcarsTypes.BankDetails | null>(null)
  // B-C1 (B-A-13): mobile search row toggle.
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  // Exact shell: floating Search panel (desktop + mobile).
  const [floatingSearchOpen, setFloatingSearchOpen] = useState(false)
  // B-C1 (B-A-08): in-drawer filter over the nav items.
  const [drawerFilter, setDrawerFilter] = useState('')
  const [moneyBadge, setMoneyBadge] = useState(0)
  // B-C1 (B-A-04): collapsed sections, remembered for the session.
  const [collapsedSections, setCollapsedSections] = useState<string[]>(() => {
    try {
      const saved = window.sessionStorage.getItem(DRAWER_COLLAPSED_KEY)
      return saved ? (JSON.parse(saved) as string[]) : ['more-tools']
    } catch {
      // Session storage unavailable — rare sections start collapsed.
      return ['more-tools']
    }
  })

  const isMenuOpen = Boolean(anchorEl)
  const isMobileMenuOpen = Boolean(mobileMoreAnchorEl)
  const isLangMenuOpen = Boolean(langAnchorEl)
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
      // B-C1 (B-A-34): logical margin so the gap stays on the correct
      // side of the hamburger in RTL.
      marginInlineEnd: 2,
    },
  }

  const handleAccountMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget)
  }

  const handleMobileMenuClose = () => {
    setMobileMoreAnchorEl(null)
  }

  const handleLangMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setLangAnchorEl(event.currentTarget)
  }

  const refreshPage = () => {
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
            // Refresh page
            refreshPage()
          }
        } else {
          toast(commonStrings.CHANGE_LANGUAGE_ERROR, { type: 'error' })
        }
      } else {
        UserService.setLanguage(code)
        if (code && code !== currentLang) {
          // Refresh page
          refreshPage()
        }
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
    handleMenuClose()
    await UserService.signout()
  }

  const handleMobileMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setMobileMoreAnchorEl(event.currentTarget)
  }

  const handleSideMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setSideAnchorEl(event.currentTarget)
  }

  const handleSideMenuClose = () => {
    setSideAnchorEl(null)
    setDrawerFilter('')
  }

  const toggleSection = (key: string) => {
    const next = collapsedSections.includes(key)
      ? collapsedSections.filter((k) => k !== key)
      : [...collapsedSections, key]
    setCollapsedSections(next)
    try {
      window.sessionStorage.setItem(DRAWER_COLLAPSED_KEY, JSON.stringify(next))
    } catch {
      // Session storage unavailable — the collapse still applies for
      // this drawer opening.
    }
  }

  const handleNotificationsClick = () => {
    navigate('/notifications')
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
  }, [user])

  useEffect(() => {
    const init = async () => {
      if (!hidden && currentUser) {
        try {
          // H-022 (hardening Wave 4): the backend serves bank details to
          // admin and supplier accounts only (authSupplier). Staff sessions
          // must not fire this request - it returned a 403 console error on
          // every admin page. The menu entry stays hidden for them, exactly
          // as the endpoint's gate intends.
          if (currentUser.type === bookcarsTypes.UserType.Admin || currentUser.type === bookcarsTypes.UserType.Supplier) {
            const _bankDetails = await BankDetailsService.getBankDetails()
            setBankDetails(_bankDetails)
          }
        } catch {
          // Console-network 25 Dec 2026: a brief API restart must not
          // reject uncaught here or wedge isLoaded - the header renders
          // without bank details and the next mount retries.
        } finally {
          setIsSignedIn(true)
          setIsLoaded(true)
        }
      }
    }

    void init()
  }, [hidden, currentUser])

  // B-C1 (B-A-13): navigating from a mobile search hit closes the
  // mobile search row again.
  useEffect(() => {
    setMobileSearchOpen(false)
    setFloatingSearchOpen(false)
  }, [location.pathname])

  // R18 — bottom-nav money badge: WhatsApp claims + pending refunds.
  // Console-network 25 Dec 2026: during a deploy cutover both polls
  // fail at transport level. Keep the last known badge (a failed
  // poll is not "zero money waiting") and back off 60s -> 120s ->
  // 240s instead of hammering a restarting API every minute; the
  // axios layer already retries each GET silently first.
  const moneyBadgePartsRef = useRef({ queue: 0, refunds: 0 })
  useEffect(() => {
    if (!isSignedIn || !showPayments) {
 setMoneyBadge(0); return undefined
}
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const load = async () => {
      const [queue, refunds] = await Promise.all([
        RentalPaymentService.whatsappQueue(1, 1).catch(() => null),
        RentalPaymentService.pendingRefunds().catch(() => null),
      ])
      if (cancelled) {
return
}
      if (queue || refunds) {
        if (queue) {
moneyBadgePartsRef.current.queue = queue.count || 0
}
        if (refunds) {
moneyBadgePartsRef.current.refunds = refunds.count || 0
}
        setMoneyBadge(moneyBadgePartsRef.current.queue + moneyBadgePartsRef.current.refunds)
        failures = 0
      } else {
        failures += 1
      }
      const delay = failures === 0 ? 60000 : Math.min(240000, 60000 * 2 ** failures)
      timer = globalThis.setTimeout(() => {
 void load()
}, delay)
    }
    void load()
    return () => {
 cancelled = true; if (timer) {
globalThis.clearTimeout(timer)
}
}
  }, [isSignedIn, showPayments, location.pathname])

  // R17: mobile bottom navigation is rendered only for signed-in
  // staff; the body class reserves space (+ safe area) for it.
  useEffect(() => {
    document.body.classList.toggle('ga-has-bottom-nav', isSignedIn)
    return () => document.body.classList.remove('ga-has-bottom-nav')
  }, [isSignedIn])

  // Exact shell (29 Dec, Car-Pro-shaped, our own words/code): the
  // drawer top level is exactly Home, Management (expanded, items in
  // operator order), Schedule, Settings, Logout. Every GA-only depth
  // screen (approvals, WhatsApp claims, invoices, reminders, team,
  // locations, imports, setup, trash, audit, help...) folds into one
  // collapsed "More tools" section - routes and permission gates are
  // unchanged, nothing is deleted, the operator just never meets the
  // taxonomy first. Clients left the drawer: it is a floating button
  // (with Search), like the reference shell. Cheques lands on the
  // payments Cheques tab (bank-scope cheque payments; a deposit is
  // still cash/wire only). Vehicle loan instalments live in
  // Expenses (to-pay), which is where Vehicle payments lands.
  const primaryNavBefore: DrawerNavItem[] = [
    { path: '/', label: strings.HOME, icon: <HomeIcon />, visible: true },
  ]
  const primaryNavAfter: DrawerNavItem[] = [
    { path: '/calendar', label: strings.SCHEDULE, icon: <SchedulerIcon />, visible: true },
    { path: '/settings', label: strings.SETTINGS, icon: <SettingsIcon />, visible: true },
    {
      path: '/sign-out',
      label: strings.SIGN_OUT,
      icon: <SignoutIcon />,
      visible: true,
      action: () => {
        void handleSignout()
      },
    },
  ]
  const navSections: DrawerNavSection[] = [
    {
      key: 'management',
      label: strings.MANAGEMENT,
      items: [
        { path: '/cars', label: strings.VEHICLES, icon: <CarsIcon />, visible: true },
        { path: '/agents', label: strings.PARTNERS, icon: <PartnersIcon />, visible: showAgents },
        { path: '/bookings', label: strings.CONTRACTS, icon: <ContractsIcon />, visible: true },
        { path: '/maintenance?tab=to-pay', label: strings.MAINTENANCE_PLAN, icon: <MaintenanceIcon />, visible: showMaintenance },
        { path: '/expenses', label: strings.EXPENSES, icon: <ExpensesIcon />, visible: showMaintenance },
        { path: '/caisse', label: strings.MY_REVENUES, icon: <RevenuesIcon />, visible: showCash },
        { path: '/payments?tab=cautions', label: strings.DEPOSITS, icon: <DepositsIcon />, visible: showPayments, badge: moneyBadge },
        { path: '/payments?tab=cheques', label: strings.CHEQUES, icon: <ChequesIcon />, visible: showPayments },
        { path: '/reports', label: strings.REPORTS, icon: <ReportsIcon />, visible: showReports },
        { path: '/expenses?tab=to-pay', label: strings.VEHICLE_PAYMENTS, icon: <VehiclePaymentsIcon />, visible: showMaintenance },
        { path: '/payments', label: strings.RECOVERY, icon: <RecoveryIcon />, visible: showPayments },
      ],
    },
    {
      key: 'more-tools',
      label: strings.MORE_TOOLS,
      items: [
        { path: '/approbations', label: strings.APPROVALS, icon: <ApprovalsIcon />, visible: showApprovals },
        { path: '/whatsapp-payments', label: strings.WHATSAPP_PAYMENTS, icon: <PaymentsIcon />, visible: showPayments },
        { path: '/invoices', label: strings.INVOICES, icon: <InvoicesIcon />, visible: showInvoices },
        { path: '/reminders', label: strings.REMINDERS, icon: <RemindersIcon />, visible: showReminders },
        { path: '/pricing-catalog', label: strings.PRICING_CATALOG, icon: <PricingIcon />, visible: showPricingCatalog },
        { path: '/team', label: strings.TEAM, icon: <TeamIcon />, visible: showTeam },
        { path: '/reviews', label: strings.REVIEWS, icon: <ReviewsIcon />, visible: showTeam },
        { path: '/locations', label: strings.LOCATIONS, icon: <LocationsIcon />, visible: true },
        { path: '/countries', label: strings.COUNTRIES, icon: <CountriesIcon />, visible: showCommercial },
        { path: '/imports', label: strings.IMPORTS, icon: <ImportsIcon />, visible: showImports },
        { path: '/suppliers', label: strings.COMPANIES, icon: <SuppliersIcon />, visible: showPlatformOnly },
        { path: '/users', label: strings.USERS, icon: <UsersIcon />, visible: showPlatformOnly },
        { path: '/bank-details', label: strings.BANK_DETAILS, icon: <BankDetailsIcon />, visible: !!bankDetails?.showBankDetailsPage },
        { path: '/billing', label: strings.BILLING, icon: <PricingIcon />, visible: showCommercial },
        { path: '/pricing', label: strings.PRICING, icon: <PricingIcon />, visible: !showCommercial },
        { path: '/setup', label: strings.SETUP, icon: <SetupIcon />, visible: showCommercial },
        { path: '/go-live', label: strings.GO_LIVE, icon: <ApprovalsIcon />, visible: showCommercial },
        { path: '/trash', label: strings.TRASH, icon: <TrashIcon />, visible: showTrash },
        { path: '/admin-access-log', label: strings.ADMIN_ACCESS_LOG, icon: <AuditLogIcon />, visible: showAuditLog },
        { path: '/help', label: strings.HELP, icon: <AboutIcon />, visible: true },
      ],
    },
  ]

  const normalizedFilter = normalizeText(drawerFilter.trim())
  const isFiltering = normalizedFilter.length > 0
  const navItemMatches = (label: string) => !isFiltering || normalizeText(label).includes(normalizedFilter)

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
        <Typography>{strings.SETTINGS}</Typography>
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
      <MenuItem onClick={handleLangMenuOpen}>
        <LanguageIcon className="header-action" />
        <p>{strings.LANGUAGE}</p>
      </MenuItem>
      <MenuItem onClick={handleSignout}>
        <SignoutIcon className="header-action" />
        <p>{strings.SIGN_OUT}</p>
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
            {language.label}
          </MenuItem>
        ))
      }
    </Menu>
  )

  return !hidden && (
    <div style={classes.grow} className="header">
      <AppBar position="fixed" sx={{ bgcolor: '#10201a' }} className="ga-appbar">
        <Toolbar className="toolbar">
          {isLoaded && isSignedIn && (
            <IconButton edge="start" sx={classes.menuButton} color="inherit" aria-label={strings.OPEN_MENU} onClick={handleSideMenuOpen}>
              <MenuIcon />
            </IconButton>
          )}
          <>
            <Drawer open={isSideMenuOpen} onClose={handleSideMenuClose} className="menu  side-menu">
              <div className="drawer-panel" style={classes.list}>
                <div className="drawer-header">
                  <span className="drawer-brand">{env.WEBSITE_NAME}</span>
                  <IconButton aria-label={commonStrings.CLOSE} onClick={handleSideMenuClose} size="small" color="inherit">
                    <CloseIcon />
                  </IconButton>
                </div>
                {currentUser && (
                  <div className="drawer-identity">
                    <Avatar record={currentUser} type={currentUser.type} size="small" readonly />
                    <div className="drawer-identity-text">
                      <span className="drawer-identity-name">{currentUser.fullName}</span>
                      <span className="drawer-identity-email">{currentUser.email}</span>
                    </div>
                  </div>
                )}
                <div className="drawer-filter">
                  <TextField
                    size="small"
                    fullWidth
                    value={drawerFilter}
                    onChange={(event) => setDrawerFilter(event.target.value)}
                    placeholder={strings.FILTER_NAV}
                    aria-label={strings.FILTER_NAV}
                    slotProps={{
                      input: {
                        startAdornment: (
                          <InputAdornment position="start">
                            <SearchIcon fontSize="small" />
                          </InputAdornment>
                        ),
                        endAdornment: drawerFilter ? (
                          <InputAdornment position="end">
                            <IconButton size="small" aria-label={commonStrings.CLEAR} onClick={() => setDrawerFilter('')}>
                              <ClearIcon fontSize="small" />
                            </IconButton>
                          </InputAdornment>
                        ) : undefined,
                      },
                    }}
                  />
                </div>
                <Divider />
                <List disablePadding>
                  {primaryNavBefore.filter((item) => item.visible && navItemMatches(item.label)).map((item) => (
                    <ListItem disablePadding key={item.path}>
                      <ListItemButton
                        selected={location.pathname === '/' || location.pathname === '/dashboard'}
                        onClick={() => {
                          navigate(item.path)
                          handleSideMenuClose()
                        }}
                      >
                        <ListItemIcon>{item.icon}</ListItemIcon>
                        <ListItemText primary={item.label} />
                      </ListItemButton>
                    </ListItem>
                  ))}
                  {navSections.map((section) => {
                    const visibleItems = section.items.filter((item) => item.visible && navItemMatches(item.label))
                    if (visibleItems.length === 0) {
                      return null
                    }
                    // While filtering, every section with a match stays
                    // expanded so the match is visible.
                    const expanded = isFiltering || !collapsedSections.includes(section.key)
                    return (
                      <React.Fragment key={section.key}>
                        <ListItem disablePadding>
                          <ListItemButton onClick={() => toggleSection(section.key)} aria-expanded={expanded} className="drawer-section-header">
                            <ListItemText primary={section.label} />
                            {expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                          </ListItemButton>
                        </ListItem>
                        <Collapse in={expanded} timeout="auto" unmountOnExit>
                          <List disablePadding>
                            {visibleItems.map((item) => (
                              <ListItem disablePadding key={item.path}>
                                <ListItemButton
                                  selected={location.pathname === item.path.split('?')[0] && (item.path.includes('?tab=')
                                    ? location.search.includes(item.path.split('?')[1])
                                    : item.path === '/payments'
                                      ? !location.search.includes('tab=cautions') && !location.search.includes('tab=cheques')
                                      : item.path !== '/expenses' || !location.search.includes('tab=to-pay'))}
                                  onClick={() => {
                                    navigate(item.path)
                                    handleSideMenuClose()
                                  }}
                                >
                                  <ListItemIcon>
                                    {item.badge ? (
                                      <Badge badgeContent={item.badge} color="error">
                                        {item.icon}
                                      </Badge>
                                    ) : item.icon}
                                  </ListItemIcon>
                                  <ListItemText primary={item.label} />
                                </ListItemButton>
                              </ListItem>
                            ))}
                          </List>
                        </Collapse>
                        <Divider />
                      </React.Fragment>
                    )
                  })}
                  {primaryNavAfter.filter((item) => item.visible && navItemMatches(item.label)).map((item) => (
                    <ListItem disablePadding key={item.path}>
                      <ListItemButton
                        selected={location.pathname === item.path}
                        onClick={() => {
                          handleSideMenuClose()
                          if (item.action) {
                            item.action()
                          } else {
                            navigate(item.path)
                          }
                        }}
                      >
                        <ListItemIcon>{item.icon}</ListItemIcon>
                        <ListItemText primary={item.label} />
                      </ListItemButton>
                    </ListItem>
                  ))}
                </List>
              </div>
            </Drawer>
          </>
          {isSignedIn && (
            <button type="button" className="header-brand" onClick={() => navigate('/')} aria-label={env.WEBSITE_NAME}>
              <span className="header-brand-mark" aria-hidden="true">GA</span>
              <span className="header-brand-name">{env.WEBSITE_NAME}</span>
            </button>
          )}
          <div style={classes.grow} />
          <div className="header-desktop">
            {isSignedIn && (
              <GlobalSearch />
            )}
            {isSignedIn && (
              <QuickCreate />
            )}
            {isSignedIn && (
              <IconButton aria-label={notificationCount > 0 ? `${strings.NOTIFICATIONS} ${notificationCount}` : strings.NOTIFICATIONS} color="inherit" onClick={handleNotificationsClick}>
                <Badge badgeContent={notificationCount > 0 ? notificationCount : null} color="error">
                  <NotificationsIcon />
                </Badge>
              </IconButton>
            )}
            {isLoaded && (
              <Button variant="contained" startIcon={<LanguageIcon />} onClick={handleLangMenuOpen} disableElevation className="btn-primary">
                {lang?.label}
              </Button>
            )}
            {isSignedIn && user && (
              <IconButton edge="end" aria-label={strings.ACCOUNT} aria-controls={menuId} aria-haspopup="true" onClick={handleAccountMenuOpen} color="inherit">
                <Avatar record={user} type={user.type} size="small" readonly />
              </IconButton>
            )}
          </div>
          <div className="header-mobile">
            {!isSignedIn && (
              <Button variant="contained" startIcon={<LanguageIcon />} onClick={handleLangMenuOpen} disableElevation className="btn-primary">
                {lang?.label}
              </Button>
            )}
            {isSignedIn && (
              <IconButton aria-label={globalSearchStrings.SEARCH_LABEL} aria-expanded={mobileSearchOpen} aria-controls="header-mobile-search" color="inherit" onClick={() => setMobileSearchOpen((prev) => !prev)}>
                <SearchIcon />
              </IconButton>
            )}
            {isSignedIn && (
              <QuickCreate />
            )}
            {isSignedIn && (
              <IconButton aria-label={notificationCount > 0 ? `${strings.NOTIFICATIONS} ${notificationCount}` : strings.NOTIFICATIONS} color="inherit" onClick={handleNotificationsClick}>
                <Badge badgeContent={notificationCount > 0 ? notificationCount : null} color="error">
                  <NotificationsIcon />
                </Badge>
              </IconButton>
            )}
            {isSignedIn && (
              <IconButton aria-label={strings.SHOW_MORE} aria-controls={mobileMenuId} aria-haspopup="true" onClick={handleMobileMenuOpen} color="inherit">
                <MoreIcon />
              </IconButton>
            )}
          </div>
        </Toolbar>
        {isSignedIn && mobileSearchOpen && (
          <div className="header-mobile-search" id="header-mobile-search">
            <GlobalSearch />
          </div>
        )}
      </AppBar>

      {renderMobileMenu}
      {renderMenu}
      {renderLanguageMenu}
      {isSignedIn && (
        <nav className="ga-bottom-nav" aria-label={strings.MAIN_NAVIGATION}>
          <button
            type="button"
            className={`ga-bottom-nav__item${location.pathname === '/' || location.pathname === '/dashboard' ? ' ga-bottom-nav__item--active' : ''}`}
            aria-current={location.pathname === '/' || location.pathname === '/dashboard' ? 'page' : undefined}
            onClick={() => navigate('/')}
          >
            <HomeIcon />
            <span>{strings.HOME}</span>
          </button>
          <button type="button" className="ga-bottom-nav__item" onClick={handleSideMenuOpen} aria-label={strings.MANAGEMENT}>
            {(moneyBadge + notificationCount) > 0 ? (
              <Badge badgeContent={moneyBadge + notificationCount} color="error"><ManagementIcon /></Badge>
            ) : <ManagementIcon />}
            <span>{strings.MANAGEMENT}</span>
          </button>
          <button
            type="button"
            className={`ga-bottom-nav__item${location.pathname.startsWith('/calendar') || location.pathname.startsWith('/scheduler') ? ' ga-bottom-nav__item--active' : ''}`}
            aria-current={location.pathname.startsWith('/calendar') ? 'page' : undefined}
            onClick={() => navigate('/calendar')}
          >
            <SchedulerIcon />
            <span>{strings.SCHEDULE}</span>
          </button>
          <button
            type="button"
            className={`ga-bottom-nav__item${location.pathname.startsWith('/settings') ? ' ga-bottom-nav__item--active' : ''}`}
            aria-current={location.pathname.startsWith('/settings') ? 'page' : undefined}
            onClick={() => navigate('/settings')}
          >
            <SettingsIcon />
            <span>{strings.SETTINGS}</span>
          </button>
        </nav>
      )}
      {isSignedIn && (
        <div className="ga-floating-actions">
          {floatingSearchOpen && (
            <div className="ga-floating-search" id="ga-floating-search">
              <GlobalSearch />
            </div>
          )}
          <button
            type="button"
            className="ga-floating-btn"
            aria-label={globalSearchStrings.SEARCH_LABEL}
            aria-expanded={floatingSearchOpen}
            aria-controls="ga-floating-search"
            onClick={() => setFloatingSearchOpen((prev) => !prev)}
          >
            <SearchIcon />
            <span>{strings.SEARCH}</span>
          </button>
          {showClients && (
            <button
              type="button"
              className="ga-floating-btn ga-floating-btn-clients"
              aria-label={strings.CLIENTS}
              onClick={() => navigate('/clients')}
            >
              <ClientsIcon />
              <span>{strings.CLIENTS}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export default Header
