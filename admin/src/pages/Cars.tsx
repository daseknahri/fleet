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
import { strings as trashStrings } from '@/lang/trash'
import { strings as commonStrings } from '@/lang/common'
import * as SupplierService from '@/services/SupplierService'
import Layout from '@/components/Layout'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import Search from '@/components/Search'
import InfoBox from '@/components/InfoBox'
import SupplierFilter from '@/components/SupplierFilter'
import CarSpecsFilter from '@/components/CarSpecsFilter'
import CarTypeFilter from '@/components/CarTypeFilter'
import GearboxFilter from '@/components/GearboxFilter'
import MileageFilter from '@/components/MileageFilter'
import FuelPolicyFilter from '@/components/FuelPolicyFilter'
import DepositFilter from '@/components/DepositFilter'
import AvailabilityFilter from '@/components/AvailabilityFilter'
import FleetStatusFilter from '@/components/FleetStatusFilter'
import CarList from '@/components/CarList'

import CarRangeFilter from '@/components/CarRangeFilter'
import CarMultimediaFilter from '@/components/CarMultimediaFilter'
import CarRatingFilter from '@/components/CarRatingFilter'
import CarSeatsFilter from '@/components/CarSeatsFilter'

import '@/assets/css/cars.css'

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
  const [carSpecs, setCarSpecs] = useState<bookcarsTypes.CarSpecs>({})
  const [carType, setCarType] = useState<string[]>(bookcarsHelper.getAllCarTypes())
  const [gearbox, setGearbox] = useState<string[]>([bookcarsTypes.GearboxType.Automatic, bookcarsTypes.GearboxType.Manual])
  const [mileage, setMileage] = useState<string[]>([bookcarsTypes.Mileage.Limited, bookcarsTypes.Mileage.Unlimited])
  const [availability, setAvailability] = useState<string[]>([bookcarsTypes.Availablity.Available, bookcarsTypes.Availablity.Unavailable])
  // Fleet statuses (scorecard #15): 'all' means no status filter.
  const [fleetStatus, setFleetStatus] = useState<bookcarsTypes.CarFleetStatus | 'all'>('all')
  const [fuelPolicy, setFuelPolicy] = useState(bookcarsHelper.getAllFuelPolicies())
  const [deposit, setDeposit] = useState(-1)
  const [language, setLanguage] = useState(env.DEFAULT_LANGUAGE)

  const [ranges, setRanges] = useState(bookcarsHelper.getAllRanges())
  const [multimedia, setMultimedia] = useState<bookcarsTypes.CarMultimedia[]>([])
  const [rating, setRating] = useState(-1)
  const [seats, setSeats] = useState(-1)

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

  const handleRatingFilterChange = (value: number) => {
    setRating(value)
  }

  const handleRangeFilterChange = (value: bookcarsTypes.CarRange[]) => {
    setRanges(value)
  }

  const handleMultimediaFilterChange = (value: bookcarsTypes.CarMultimedia[]) => {
    setMultimedia(value)
  }

  const handleSeatsFilterChange = (value: number) => {
    setSeats(value)
  }

  const handleCarSpecsFilterChange = (value: bookcarsTypes.CarSpecs) => {
    setCarSpecs(value)
  }

  const handleCarTypeFilterChange = (values: string[]) => {
    setCarType(values)
  }

  const handleGearboxFilterChange = (values: string[]) => {
    setGearbox(values)
  }

  const handleMileageFilterChange = (values: string[]) => {
    setMileage(values)
  }

  const handleFuelPolicyFilterChange = (values: bookcarsTypes.FuelPolicy[]) => {
    setFuelPolicy(values)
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

              {canManageFleet && (
                <Button variant="text" size="small" onClick={() => navigate('/trash')}>
                  {trashStrings.VIEW_TRASH}
                </Button>
              )}

              {rowCount > 0 && <InfoBox value={`${bookcarsHelper.formatNumber(rowCount, language)} ${rowCount > 1 ? commonStrings.CARS : commonStrings.CAR}`} className="car-count" />}

              {/* Operator test 25 Dec 2026 (gap 13): the filter
                  wall is collapsed by default at every width;
                  search, trash and the car count stay visible. */}
              <div className="cars-filters">
              {admin && (
                loadingSuppliers ? (
                  <div className="filter-progress-wrapper">
                    <CircularProgress className="filter-progress" size="1.3rem" />
                  </div>
                )
                  : <SupplierFilter suppliers={allSuppliers} onChange={handleSupplierFilterChange} className="filter" />
              )}

              {rowCount > -1 && (
                <>
                  <CarRatingFilter className="filter" onChange={handleRatingFilterChange} />
                  <CarRangeFilter className="filter" onChange={handleRangeFilterChange} />
                  <CarMultimediaFilter className="filter" onChange={handleMultimediaFilterChange} />
                  <CarSeatsFilter className="filter" onChange={handleSeatsFilterChange} />
                  <CarSpecsFilter className="filter" onChange={handleCarSpecsFilterChange} />
                  <CarTypeFilter className="car-filter" onChange={handleCarTypeFilterChange} />
                  <GearboxFilter className="car-filter" onChange={handleGearboxFilterChange} />
                  <MileageFilter className="car-filter" onChange={handleMileageFilterChange} />
                  <FuelPolicyFilter className="filter" onChange={handleFuelPolicyFilterChange} />
                  <DepositFilter className="car-filter" onChange={handleDepositFilterChange} />
                  {admin && <AvailabilityFilter className="car-filter" onChange={handleAvailabilityFilterChange} />}
                  <FleetStatusFilter value={fleetStatus} onChange={handleFleetStatusFilterChange} />
                </>
              )}
              </div>
            </div>
          </div>
          <div className="col-2">
            <CarList
              user={user}
              suppliers={suppliers}
              carSpecs={carSpecs}
              carType={carType}
              gearbox={gearbox}
              mileage={mileage}
              fuelPolicy={fuelPolicy}
              deposit={deposit}
              availability={availability}
              fleetStatus={fleetStatus}
              range={ranges}
              multimedia={multimedia}
              rating={rating}
              seats={seats}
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
