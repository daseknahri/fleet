import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, CircularProgress } from '@mui/material'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import TuneRoundedIcon from '@mui/icons-material/TuneRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import * as helper from '@/utils/helper'
import env from '@/config/env.config'
import { strings } from '@/lang/cars'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { strings as commonStrings } from '@/lang/common'
import * as SupplierService from '@/services/SupplierService'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import Search from '@/components/Search'
import SupplierFilter from '@/components/SupplierFilter'
import CarTypeFilter from '@/components/CarTypeFilter'
import GearboxFilter from '@/components/GearboxFilter'
import DepositFilter from '@/components/DepositFilter'
import AvailabilityFilter from '@/components/AvailabilityFilter'
import FleetStatusFilter from '@/components/FleetStatusFilter'
import CarList from '@/components/CarList'


import '@/assets/css/cars.css'


// Trimmed-filter payload defaults (module level: stable identities, so
// CarList never refetches on a fresh array/object identity).
const ALL_CAR_SPECS: bookcarsTypes.CarSpecs = {}
const ALL_MILEAGE: string[] = [bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited]
const ALL_FUEL_POLICIES = bookcarsHelper.getAllFuelPolicies()
const ALL_RANGES = bookcarsHelper.getAllRanges()
const NO_MULTIMEDIA: bookcarsTypes.CarMultimedia[] = []

const Cars = () => {
  const navigate = useNavigate()
  const agencyPermissions = useAgencyPermissions()
  const canManageFleet = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageFleet)

  const [user, setUser] = useState<bookcarsTypes.User>()
  const [admin, setAdmin] = useState(false)
  const [allSuppliers, setAllSuppliers] = useState<bookcarsTypes.User[]>([])
  const [suppliers, setSuppliers] = useState<string[]>()
  const [loadingSuppliers, setLoadingSuppliers] = useState(true)
  const [keyword, setKeyword] = useState('')
  const [rowCount, setRowCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [carType, setCarType] = useState<string[]>(bookcarsHelper.getAllCarTypes())
  const [gearbox, setGearbox] = useState<string[]>([bookcarsTypes.GearboxType.Automatic, bookcarsTypes.GearboxType.Manual])
  const [availability, setAvailability] = useState<string[]>([bookcarsTypes.Availablity.Available, bookcarsTypes.Availablity.Unavailable])
  // Fleet statuses (scorecard #15): 'all' means no status filter.
  const [fleetStatus, setFleetStatus] = useState<bookcarsTypes.CarFleetStatus | 'all'>('all')
  const [deposit, setDeposit] = useState(-1)
  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)


  // useEffect(() => {
  //   const updateSuppliers = async () => {
  //     const payload: bookcarsTypes.GetCarsPayload = {
  //       carSpecs,
  //       carType,
  //       gearbox,
  //       mileage,
  //       fuelPolicy,
  //       deposit,
  //       availability,
  //       ranges,
  //       multimedia,
  //       rating,
  //       seats,
  //     }
  //     const _allSuppliers = await SupplierService.getAdminSuppliers(payload)
  //     setAllSuppliers(_allSuppliers)
  //   }

  //   updateSuppliers()
  // }, [carSpecs, carType, gearbox, mileage, fuelPolicy, deposit, availability, ranges, multimedia, rating, seats])

  const handleSearch = (newKeyword: string) => {
    setKeyword(newKeyword)
  }

  const handleCarListLoad: bookcarsTypes.DataEvent<bookcarsTypes.Car> = (data) => {
    if (data) {
      setRowCount(data.rowCount)
    }
  }

  const handleCarDelete = (_rowCount: number) => {
    setRowCount(_rowCount)
  }

  const handleSupplierFilterChange = (newSuppliers: string[]) => {
    setSuppliers(newSuppliers)
  }


  const handleCarTypeFilterChange = (values: string[]) => {
    setCarType(values)
  }

  const handleGearboxFilterChange = (values: string[]) => {
    setGearbox(values)
  }


  const handleDepositFilterChange = (value: number) => {
    setDeposit(value)
  }

  const handleAvailabilityFilterChange = (values: string[]) => {
    setAvailability(values)
  }

  // Fleet statuses (scorecard #15): single-select status filter.
  const handleFleetStatusFilterChange = (value: bookcarsTypes.CarFleetStatus | 'all') => {
    setFleetStatus(value)
  }

  const onLoad = async (_user?: bookcarsTypes.User) => {
    setUser(_user)
    setLanguage(_user?.language as string)
    const _isAdmin = helper.admin(_user)
    setAdmin(_isAdmin)

    if (_isAdmin) {
      // const payload: bookcarsTypes.GetCarsPayload = {
      //   carSpecs,
      //   carType,
      //   gearbox,
      //   mileage,
      //   fuelPolicy,
      //   deposit,
      //   availability,
      //   ranges,
      //   multimedia,
      //   rating,
      //   seats,
      // }
      // const _allSuppliers = await SupplierService.getAdminSuppliers(payload)
      try {
        const _allSuppliers = await SupplierService.getAllSuppliers()
        const _suppliers = bookcarsHelper.flattenSuppliers(_allSuppliers)
        setAllSuppliers(_allSuppliers)
        setSuppliers(_suppliers)
      } catch (err) {
        helper.error(err)
        setSuppliers([])
      }
    } else {
      const supplierId = (_user && _user._id) as string
      setSuppliers([supplierId])
    }

    setLoadingSuppliers(false)
    setLoading(false)
  }

  return (
    <Layout onLoad={onLoad} strict>
      {user && (
        <div className="cars">
          <div className="cars-head">
            <div className="cars-head__title">
              <h1 className="page-title">{commonStrings.CARS}<HelpIcon text={helpStrings.CAR_C31} /></h1>
              {rowCount > 0 && <span className="bookings-head__count">{rowCount}</span>}
            </div>
            <div className="cars-head__actions">
              <Button variant="outlined" startIcon={<TuneRoundedIcon />} className="cars-filters-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
                {strings.FILTERS}
              </Button>
              {canManageFleet && (
                <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={() => navigate('/create-car')}>
                  {strings.NEW_CAR}
                </Button>
              )}
            </div>
          </div>
          <div className={`cars-body${filtersOpen ? ' cars-body--filters-open' : ''}`}>
          <div className="col-1">
            <div className="col-1-container">
              <Search onSubmit={handleSearch} className="search" />

              {/* Operator test 25 Dec 2026 (gap 13): the filter
                  wall is collapsed by default at every width;
                  search and the car count stay visible (Trash lives in the nav). */}
              <div className="cars-filters">
              {admin && (
                loadingSuppliers ? (
                  <div className="filter-progress-wrapper">
                    <CircularProgress className="filter-progress" size="1.3rem" />
                  </div>
                )
                  : <SupplierFilter suppliers={allSuppliers} onChange={handleSupplierFilterChange} className="filter" />
              )}

              {/* Exact-copy filter set (29 Dec 2026): only the questions
                  an operator asks — status, listed or not, fuel,
                  gearbox, deposit. Rating/range/multimedia/seats/specs/
                  mileage/fuel-policy filters are gone; their payload
                  defaults below stay "all", so results never narrow
                  behind the operator's back. */}
              {rowCount > -1 && (
                <>
                  <FleetStatusFilter value={fleetStatus} onChange={handleFleetStatusFilterChange} />
                  {admin && <AvailabilityFilter className="car-filter" onChange={handleAvailabilityFilterChange} />}
                  <CarTypeFilter className="car-filter" onChange={handleCarTypeFilterChange} />
                  <GearboxFilter className="car-filter" onChange={handleGearboxFilterChange} />
                  <DepositFilter className="car-filter" onChange={handleDepositFilterChange} />
                </>
              )}
              </div>
            </div>
          </div>
          <div className="col-2">
            <CarList
              user={user}
              suppliers={suppliers}
              carSpecs={ALL_CAR_SPECS}
              carType={carType}
              gearbox={gearbox}
              mileage={ALL_MILEAGE}
              fuelPolicy={ALL_FUEL_POLICIES}
              deposit={deposit}
              availability={availability}
              fleetStatus={fleetStatus}
              range={ALL_RANGES}
              multimedia={NO_MULTIMEDIA}
              rating={-1}
              seats={-1}
              keyword={keyword}
              loading={loading}
              language={language}
              onLoad={handleCarListLoad}
              onDelete={handleCarDelete}
            />
          </div>
          </div>
        </div>
      )}
    </Layout>
  )
}

export default Cars
