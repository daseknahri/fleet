import React, { lazy, Suspense, useEffect, useState } from 'react'
import { createBrowserRouter, RouterProvider, Outlet, useLocation } from 'react-router-dom'
import { NotificationProvider } from '@/context/NotificationContext'
import { UserProvider } from '@/context/UserContext'
import { AgencyPermissionProvider } from '@/context/AgencyPermissionContext'
import { RecaptchaProvider } from '@/context/RecaptchaContext'
import ScrollToTop from '@/components/ScrollToTop'
import OfflineBanner from '@/components/OfflineBanner'
import NProgressIndicator from '@/components/NProgressIndicator'
import ErrorBoundary from '@/components/ErrorBoundary'
import PermissionGuard from '@/components/PermissionGuard'
import SkipLink from '@/components/SkipLink'
import { AgencyPermission } from '@/context/AgencyPermissionContext'

const Header = lazy(() => import('@/components/Header'))
const SignIn = lazy(() => import('@/pages/SignIn'))
const Activate = lazy(() => import('@/pages/Activate'))
const ForgotPassword = lazy(() => import('@/pages/ForgotPassword'))
const ResetPassword = lazy(() => import('@/pages/ResetPassword'))
const Suppliers = lazy(() => import('@/pages/Suppliers'))
const Supplier = lazy(() => import('@/pages/Supplier'))
const CreateSupplier = lazy(() => import('@/pages/CreateSupplier'))
const UpdateSupplier = lazy(() => import('@/pages/UpdateSupplier'))
const Locations = lazy(() => import('@/pages/Locations'))
const CreateLocation = lazy(() => import('@/pages/CreateLocation'))
const UpdateLocation = lazy(() => import('@/pages/UpdateLocation'))
const Cars = lazy(() => import('@/pages/Cars'))
const Car = lazy(() => import('@/pages/Car'))
const CreateCar = lazy(() => import('@/pages/CreateCar'))
const UpdateCar = lazy(() => import('@/pages/UpdateCar'))
const Bookings = lazy(() => import('@/pages/Bookings'))
const UpdateBooking = lazy(() => import('@/pages/UpdateBooking'))
const CreateBooking = lazy(() => import('@/pages/CreateBooking'))
const Users = lazy(() => import('@/pages/Users'))
const User = lazy(() => import('@/pages/User'))
const CreateUser = lazy(() => import('@/pages/CreateUser'))
const UpdateUser = lazy(() => import('@/pages/UpdateUser'))
const Settings = lazy(() => import('@/pages/Settings'))
const Notifications = lazy(() => import('@/pages/Notifications'))
const ToS = lazy(() => import('@/pages/ToS'))
const About = lazy(() => import('@/pages/About'))
const ChangePassword = lazy(() => import('@/pages/ChangePassword'))
const Contact = lazy(() => import('@/pages/Contact'))
const NoMatch = lazy(() => import('@/pages/NoMatch'))
const Countries = lazy(() => import('@/pages/Countries'))
const CreateCountry = lazy(() => import('@/pages/CreateCountry'))
const UpdateCountry = lazy(() => import('@/pages/UpdateCountry'))
const Scheduler = lazy(() => import('@/pages/Scheduler'))
const BankDetails = lazy(() => import('@/pages/BankDetails'))
const Pricing = lazy(() => import('@/pages/Pricing'))
const Dashboard = lazy(() => import('@/pages/Dashboard'))
const Clients = lazy(() => import('@/pages/Clients'))
const Maintenance = lazy(() => import('@/pages/Maintenance'))
const Payments = lazy(() => import('@/pages/Payments'))
const CashJournal = lazy(() => import('@/pages/CashJournal'))
const Team = lazy(() => import('@/pages/Team'))
const Reviews = lazy(() => import('@/pages/Reviews'))
const Reports = lazy(() => import('@/pages/Reports'))
const Approbations = lazy(() => import('@/pages/Approbations'))
const Invoices = lazy(() => import('@/pages/Invoices'))
const Agents = lazy(() => import('@/pages/Agents'))
const PricingCatalog = lazy(() => import('@/pages/PricingCatalog'))
const Reminders = lazy(() => import('@/pages/Reminders'))
const Imports = lazy(() => import('@/pages/Imports'))
const Trash = lazy(() => import('@/pages/Trash'))
const CancelRequests = lazy(() => import('@/pages/CancelRequests'))
const WhatsAppPayments = lazy(() => import('@/pages/WhatsAppPayments'))
const AmendRequests = lazy(() => import('@/pages/AmendRequests'))
const AdminAccessLog = lazy(() => import('@/pages/AdminAccessLog'))
const Billing = lazy(() => import('@/pages/Billing'))
const GoLive = lazy(() => import('@/pages/GoLive'))
const Help = lazy(() => import('@/pages/Help'))
const Setup = lazy(() => import('@/pages/Setup'))

const AppLayout = () => {
  const location = useLocation()
  const [refreshKey, setRefreshKey] = useState(0) // refreshKey to check user and notifications when navigating between routes

  useEffect(() => {
    setRefreshKey((prev) => prev + 1)
  }, [location.pathname])

  return (
    <ErrorBoundary>
      <UserProvider refreshKey={refreshKey}>
        <AgencyPermissionProvider>
        <NotificationProvider refreshKey={refreshKey}>
          <RecaptchaProvider>
            <ScrollToTop />
            <div className="app">
              <SkipLink />
              <OfflineBanner />
              <Suspense fallback={<NProgressIndicator />}>
                <Header />
                <div id="main-content" tabIndex={-1} className="skip-target">
                  <Outlet />
                </div>
              </Suspense>
            </div>
          </RecaptchaProvider>
        </NotificationProvider>
        </AgencyPermissionProvider>
      </UserProvider>
    </ErrorBoundary>
  )
}

const router = createBrowserRouter([
  {
    path: '/',
    element: <AppLayout />,
    children: [
      { index: true, element: <Dashboard /> },
      { path: 'dashboard', element: <Dashboard /> },
      { path: 'bookings', element: <Bookings /> },
      { path: 'clients', element: <Clients /> },
      { path: 'calendar', element: <Scheduler /> },
      { path: 'maintenance', element: <Maintenance /> },
    { path: 'expenses', element: <Maintenance /> },
      { path: 'payments', element: <Payments /> },
      { path: 'whatsapp-payments', element: <WhatsAppPayments /> },
      { path: 'caisse', element: <PermissionGuard permission={AgencyPermission.ReadCash}><CashJournal /></PermissionGuard> },
      { path: 'team', element: <Team /> },
      { path: 'reviews', element: <PermissionGuard permission={AgencyPermission.ManageFleet}><Reviews /></PermissionGuard> },
      { path: 'reports', element: <Reports /> },
      { path: 'approbations', element: <Approbations /> },
      { path: 'invoices', element: <Invoices /> },
      { path: 'agents', element: <PermissionGuard permission={AgencyPermission.ReadAgents}><Agents /></PermissionGuard> },
      { path: 'pricing-catalog', element: <PermissionGuard permission={AgencyPermission.ReadFleet}><PricingCatalog /></PermissionGuard> },
      { path: 'reminders', element: <Reminders /> },
      { path: 'imports', element: <Imports /> },
      // GA-PAR-22: one trash page, three tabs (bookings / clients / cars).
      { path: 'trash', element: <Trash /> },
      // F3 / W1 #9: cancel-request queue (approve executes the staff cancel).
      { path: 'cancel-requests', element: <CancelRequests /> },
      // R10-C16: amend-request queue (approve executes the stored
      // request through the amend handler).
      { path: 'amend-requests', element: <AmendRequests /> },
      { path: 'admin-access-log', element: <AdminAccessLog /> },
      { path: 'billing', element: <Billing /> },
      { path: 'go-live', element: <GoLive /> },
      { path: 'help', element: <Help /> },
      { path: 'setup', element: <Setup /> },
      { path: 'sign-in', element: <SignIn /> },
      { path: 'activate', element: <Activate /> },
      { path: 'forgot-password', element: <ForgotPassword /> },
      { path: 'reset-password', element: <ResetPassword /> },
      // { path: 'sign-up', element: <SignUp /> },
      { path: 'suppliers', element: <Suppliers /> },
      { path: 'supplier', element: <Supplier /> },
      { path: 'create-supplier', element: <CreateSupplier /> },
      { path: 'update-supplier', element: <UpdateSupplier /> },
      { path: 'locations', element: <Locations /> },
      { path: 'create-location', element: <CreateLocation /> },
      { path: 'update-location', element: <UpdateLocation /> },
      { path: 'cars', element: <Cars /> },
      { path: 'car', element: <Car /> },
      { path: 'create-car', element: <CreateCar /> },
      { path: 'update-car', element: <UpdateCar /> },
      { path: 'update-booking', element: <UpdateBooking /> },
      { path: 'create-booking', element: <CreateBooking /> },
      { path: 'users', element: <Users /> },
      { path: 'user', element: <User /> },
      { path: 'create-user', element: <CreateUser /> },
      { path: 'update-user', element: <UpdateUser /> },
      { path: 'settings', element: <Settings /> },
      { path: 'notifications', element: <Notifications /> },
      { path: 'change-password', element: <ChangePassword /> },
      { path: 'about', element: <About /> },
      { path: 'tos', element: <ToS /> },
      { path: 'contact', element: <Contact /> },
      { path: 'countries', element: <Countries /> },
      { path: 'create-country', element: <CreateCountry /> },
      { path: 'update-country', element: <UpdateCountry /> },
      { path: 'scheduler', element: <Scheduler /> },
      { path: 'bank-details', element: <BankDetails /> },
      { path: 'pricing', element: <Pricing /> },
      { path: '*', element: <NoMatch /> }
    ]
  }
])

const App = () => <RouterProvider router={router} />

export default App

