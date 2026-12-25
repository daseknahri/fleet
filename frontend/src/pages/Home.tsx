import React, { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  // Checkbox,
  Dialog,
  DialogContent,
  // FormControlLabel,
  Tab,
  Tabs
} from '@mui/material'
import {
  RoomService,
  Build,
  Receipt,
  LocationOn,
  DirectionsCar,
  Speed,
  AttachMoney,
  Public,
  FlashOn,
  CheckBox,
} from '@mui/icons-material'
import L from 'leaflet'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import env from '@/config/env.config'
import { strings as commonStrings } from '@/lang/common'
import { strings as carsStrings } from '@/lang/cars'
import { strings } from '@/lang/home'
import * as UserService from '@/services/UserService'
import * as SupplierService from '@/services/SupplierService'
import * as CarService from '@/services/CarService'
import * as CountryService from '@/services/CountryService'
import * as LocationService from '@/services/LocationService'
import Layout from '@/components/Layout'
import SupplierCarrousel from '@/components/SupplierCarrousel'
import TabPanel, { a11yProps } from '@/components/TabPanel'
import LocationCarrousel from '@/components/LocationCarrousel'
import SearchForm from '@/components/SearchForm'
import Map from '@/components/Map'
import Footer from '@/components/Footer'
import FaqList from '@/components/FaqList'

import Mini from '@/assets/img/mini.png'
import Midi from '@/assets/img/midi.png'
import Maxi from '@/assets/img/maxi.png'

import '@/assets/css/home.css'

const Home = () => {
  const navigate = useNavigate()

  const [suppliers, setSuppliers] = useState<bookcarsTypes.User[]>([])
  const [countries, setCountries] = useState<bookcarsTypes.CountryInfo[]>([])
  const [pickupLocation, setPickupLocation] = useState('')
  const [dropOffLocation, setDropOffLocation] = useState('')
  const [sameLocation, setSameLocation] = useState(true)
  const [tabValue, setTabValue] = useState(0)
  const [openLocationSearchFormDialog, setOpenLocationSearchFormDialog] = useState(false)
  const [locations, setLocations] = useState<bookcarsTypes.Location[]>([])
  const [ranges, setRanges] = useState([bookcarsTypes.CarRange.Mini, bookcarsTypes.CarRange.Midi])
  const [openRangeSearchFormDialog, setOpenRangeSearchFormDialog] = useState(false)
  const [videoLoaded, setVideoLoaded] = useState(false)

  // R13-FE-09: honour reduced-motion - the hero video never autoplays
  // (and the IntersectionObserver below never starts it) when the OS
  // asks for reduced motion; the cover.webp poster shows instead.
  const prefersReducedMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // UX-02 / UX-04 — the live fleet summary behind the homepage's
  // fleet-size and mileage claims (one source of truth, never a
  // hardcoded number). Null until the fetch resolves.
  const [fleetSummary, setFleetSummary] = useState<CarService.FrontendFleetSummary | null>(null)

  // R9-17 — the homepage map centres on the locations themselves
  // (mean of the Morocco locations, zoom 6 so all markers are in
  // view), never on the BookCars default / env centre: the deployed
  // env still points at New York (VITE_BC_MAP_LATITUDE 40.7128), and
  // .env.docker is a protected file this wave cannot change. Falls
  // back to Casablanca when no location carries coordinates.
  // Memoised so the Map's setView effect does not re-centre (and wipe
  // the user's pan) on every re-render.
  const mapCentre = useMemo(() => {
    const points = (locations || []).filter((l) => l.latitude && l.longitude)
    if (points.length === 0) {
      return { position: new L.LatLng(33.5731, -7.5898), zoom: 6 }
    }
    const lat = points.reduce((sum, l) => sum + Number(l.latitude), 0) / points.length
    const lng = points.reduce((sum, l) => sum + Number(l.longitude), 0) / points.length
    return { position: new L.LatLng(lat, lng), zoom: 6 }
  }, [locations])

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    setTabValue(newValue)
  }

  const handleIntersection = (entries: IntersectionObserverEntry[]) => {
    entries.forEach((entry) => {
      const video = entry.target as HTMLVideoElement
      // R13-FE-09: reduced-motion users never get the hero video
      // started, not even by scrolling it into view - without this
      // guard the observer would defeat autoPlay={false} below.
      if (prefersReducedMotion) {
        video.pause()
        return
      }
      if (entry.isIntersecting) {
        video.muted = true
        video.play()
      } else {
        video.pause()
      }
    })
  }

  const onLoad = async () => {
    if (!env.HIDE_SUPPLIERS) {
      let _suppliers = await SupplierService.getAllSuppliers()
      _suppliers = _suppliers.filter((supplier) => supplier.avatar && !/no-image/i.test(supplier.avatar))
      bookcarsHelper.shuffle(_suppliers)
      setSuppliers(_suppliers)
    }

    const _countries = await CountryService.getCountriesWithLocations('', true, env.MIN_LOCATIONS)
    setCountries(_countries)
    const _locations = await LocationService.getLocationsWithPosition()
    setLocations(_locations)

    // UX-02 / UX-04 — read the fleet claims from the live fleet: the
    // count flips on its own when the PS-W1 migration retires the
    // Centre Logan, and the mileage claim flips once every car is
    // unlimited. A failed fetch leaves the claims in their loading
    // state ("…") rather than showing a stale hardcoded number.
    try {
      const _fleetSummary = await CarService.getFrontendFleetSummary()
      setFleetSummary(_fleetSummary)
    } catch {
      // Fleet claims stay in their loading state; the page still works.
    }

    const observer = new IntersectionObserver(handleIntersection)
    const video = document.getElementById('cover') as HTMLVideoElement
    if (video) {
      observer.observe(video)
    }
  }

  const language = UserService.getLanguage()

  // UX-02 / UX-04 — derived fleet claims. "{count}" / "{mileage}" are
  // the tokens in the lang strings; while the summary loads the
  // placeholder "…" stands in (the admin's loading-placeholder
  // convention). The mileage box defaults to the limited wording until
  // the live fleet proves every car unlimited — never claim unlimited
  // before the data says so.
  const fleetCount = fleetSummary?.totalCars
  // Launch-tomorrow P1 (17 Dec 2026): TEST seed locations must never
  // become a public claim. Prod listed "TEST - Casablanca ..." in the
  // trust strip and counted them as "6 places in Morocco" before the
  // first business replaced the seed data. Real locations (no TEST
  // prefix) list and count exactly as before; all-TEST falls back to
  // the generic places copy in every language.
  const placeNames = [...new Set((locations || [])
    .map((l) => l.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0 && !/^\s*test\s*([-\u2013\u2014:]|$)/i.test(name)))]
  const places = placeNames.join(', ') || strings.PLACES_FALLBACK
  // R28 - the hero headline must never list the pickup places: six
  // TEST locations in 47px type overflowed the fixed-height hero and
  // the search card clipped the last lines (worse at 390px). The hero
  // now carries only the derived place COUNT; the full list stays in
  // the trust strip / services copy below, in body-size type.
  const fleetText = (template: string) => template.replace('{count}', fleetCount === undefined ? '…' : String(fleetCount)).split('{places}').join(places)
  // Operator test 25 Dec 2026 (gap 14): a 1-car fleet read "1 cars
  // across Morocco" in three places. The singular template is used
  // exactly when the live count is 1; 0 and 2+ keep the plural.
  const fleetTemplate = (plural: string, singular: string) => fleetText(fleetCount === 1 ? singular : plural)
  const coverText = placeNames.length === 0
    ? strings.COVER_FALLBACK
    : placeNames.length === 1
      ? strings.COVER_ONE
      : strings.COVER.replace('{count}', String(placeNames.length))
  const mileageUnlimited = fleetSummary?.allUnlimitedMileage ?? false
  const mileageText = fleetSummary?.minMileage === undefined || fleetSummary?.minMileage === null
    ? '…'
    : bookcarsHelper.formatNumber(fleetSummary.minMileage, language)

  return (
    <Layout onLoad={onLoad} strict={false}>

      <div className="home">
        <div className="home-content">

          <div className="video">
            <video
              id="cover"
              muted={!env.isSafari}
              autoPlay={!env.isSafari && !prefersReducedMotion}
              loop
              playsInline
              disablePictureInPicture
              preload="metadata"
              poster="cover.webp"
              onLoadedData={async () => {
                setVideoLoaded(true)
              }}
            >
              <source src="cover.mp4" type="video/mp4" />
              <track kind="captions" />
            </video>
            {!videoLoaded && (
              <div className="video-background" />
            )}
          </div>

          <h1 className="home-title">{strings.TITLE}</h1>
          <div className="home-cover">{coverText}</div>
          {/* <div className="home-subtitle">{strings.SUBTITLE}</div> */}

        </div>

        <div className="search">
          <div className="home-search">
            <SearchForm />
          </div>
        </div>
        <div className="home-trust">
          <span>{fleetTemplate(strings.TRUST_STRIP, strings.TRUST_STRIP_ONE)}</span>
        </div>

        <div className="why">

          {/* <h1>{strings.WHY_TITLE}</h1> */}

          <div className="why-boxes">

            <div className="why-box">
              <div className="why-icon-wrapper">
                <Build className="why-icon" />
              </div>
              <div className="why-text-wrapper">
                <span className="why-title">{strings.WHY_SERVICE_TITLE}</span>
                <span className="why-text">{strings.WHY_SERVICE}</span>
              </div>
            </div>

            <div className="why-box">
              <div className="why-icon-wrapper">
                <Receipt className="why-icon" />
              </div>
              <div className="why-text-wrapper">
                <span className="why-title">{strings.WHY_CHARGES_TITLE}</span>
                <span className="why-text">{strings.WHY_CHARGES}</span>
              </div>
            </div>

            <div className="why-box">
              <div className="why-icon-wrapper">
                <DirectionsCar className="why-icon" />
              </div>
              <div className="why-text-wrapper">
                <span className="why-title">{strings.WHY_FLEET_TITLE}</span>
                <span className="why-text">{fleetTemplate(strings.WHY_FLEET, strings.WHY_FLEET_ONE)}</span>
              </div>
            </div>

            <div className="why-box">
              <div className="why-icon-wrapper">
                <Speed className="why-icon" />
              </div>
              <div className="why-text-wrapper">
                <span className="why-title">{mileageUnlimited ? strings.WHY_MILEAGE_TITLE : strings.WHY_MILEAGE_LIMITED_TITLE}</span>
                <span className="why-text">{mileageUnlimited ? strings.WHY_MILEAGE : strings.WHY_MILEAGE_LIMITED.replace('{mileage}', mileageText)}</span>
              </div>
            </div>

          </div>
        </div>

        <div className="services">

          <h2>{strings.SERVICES_TITLE}</h2>

          <div className="services-boxes">

            <div className="services-box">
              <div className="services-icon-wrapper">
                <DirectionsCar className="services-icon" />
              </div>
              <div className="services-text-wrapper">
                <span className="services-title">{strings.SERVICES_FLEET_TITLE}</span>
                <span className="services-text">{fleetTemplate(strings.SERVICES_FLEET, strings.SERVICES_FLEET_ONE)}</span>
              </div>
            </div>

            <div className="services-box">
              <div className="services-icon-wrapper">
                <LocationOn className="services-icon" />
              </div>
              <div className="services-text-wrapper">
                <span className="services-title">{strings.SERVICES_FLEXIBLE_TITLE}</span>
                <span className="services-text">{fleetText(strings.SERVICES_FLEXIBLE)}</span>
              </div>
            </div>

            <div className="services-box">
              <div className="services-icon-wrapper">
                <AttachMoney className="services-icon" />
              </div>
              <div className="services-text-wrapper">
                <span className="services-title">{strings.SERVICES_PRICES_TITLE}</span>
                <span className="services-text">{strings.SERVICES_PRICES}</span>
              </div>
            </div>

            <div className="services-box">
              <div className="services-icon-wrapper">
                <Public className="services-icon" />
              </div>
              <div className="services-text-wrapper">
                <span className="services-title">{strings.SERVICES_BOOKING_ONLINE_TITLE}</span>
                <span className="services-text">{strings.SERVICES_BOOKING_ONLINE}</span>
              </div>
            </div>

            <div className="services-box">
              <div className="services-icon-wrapper">
                <FlashOn className="services-icon" />
              </div>
              <div className="services-text-wrapper">
                <span className="services-title">{strings.SERVICE_INSTANT_BOOKING_TITLE}</span>
                <span className="services-text">{strings.SERVICE_INSTANT_BOOKING}</span>
              </div>
            </div>

            <div className="services-box">
              <div className="services-icon-wrapper">
                <RoomService className="services-icon" />
              </div>
              <div className="services-text-wrapper">
                <span className="services-title">{strings.SERVICES_SUPPORT_TITLE}</span>
                <span className="services-text">{strings.SERVICES_SUPPORT}</span>
              </div>
            </div>

          </div>
        </div>

        <div className="home-suppliers" style={suppliers.length < 4 ? { margin: 0 } : undefined}>
          {suppliers.length > 3 && (
            <>
              <h2>{strings.SUPPLIERS_TITLE}</h2>
              <SupplierCarrousel suppliers={suppliers} />
            </>
          )}
        </div>

        {countries.length > 0 && (
          <div className="destinations">
            <h2>{strings.DESTINATIONS_TITLE}</h2>
            <div className="tabs">
              <Tabs
                value={tabValue}
                onChange={handleTabChange}
                aria-label={strings.DESTINATIONS_TITLE}
                TabIndicatorProps={{ sx: { height: 2 } }}
                sx={{
                  '& .MuiTabs-flexContainer': {
                    flexWrap: 'wrap',
                  },
                  '& .MuiTab-root.Mui-selected': {
                    fontWeight: 700,
                    color: '#1a1a1a',
                  },
                }}
              >
                {
                  countries.map((country, index) => (
                    <Tab key={country._id} label={country.name?.toUpperCase()} {...a11yProps(index)} />
                  ))
                }
              </Tabs>

              {
                countries.map((country, index) => (
                  <TabPanel key={country._id} value={tabValue} index={index}>
                    <LocationCarrousel
                      locations={country.locations!}
                      onSelect={(location) => {
                        setPickupLocation(location._id)
                        setOpenLocationSearchFormDialog(true)
                      }}
                    />
                  </TabPanel>
                ))
              }
            </div>
          </div>
        )}

        <div className="car-size">
          <h2>{strings.CAR_SIZE_TITLE}</h2>
          <p>{strings.CAR_SIZE_TEXT}</p>
          <div className="boxes">
            <div className="box">
              <div className="box-img">
                <img alt="Mini" src={Mini} />
              </div>
              <div className="box-content">
                {/* <FormControlLabel
                  control={(
                    <Checkbox
                      defaultChecked
                      onChange={(e) => {
                        const _ranges = bookcarsHelper.cloneArray(ranges) || []
                        if (e.target.checked) {
                          _ranges.push(bookcarsTypes.CarRange.Mini)
                        } else {
                          _ranges.splice(_ranges.findIndex((r) => r === bookcarsTypes.CarRange.Mini), 1)
                        }
                        setRanges(_ranges)
                      }}
                    />
                  )}
                  label={strings.MINI}
                /> */}
                <span>{carsStrings.CAR_RANGE_MINI}</span>
              </div>
              <div className="car-size-action">
                <Button
                  variant="contained"
                  className="btn-primary btn-car-size"
                  aria-label={strings.SEARCH_FOR_CAR}
                  disabled={ranges.length === 0}
                  onClick={() => {
                    setRanges([bookcarsTypes.CarRange.Mini])
                    setOpenRangeSearchFormDialog(true)
                  }}
                >
                  {strings.SEARCH_FOR_CAR}
                </Button>
              </div>
            </div>
            <div className="box">
              <div className="box-img">
                <img alt="Midi" src={Midi} />
              </div>
              <div className="box-content">
                {/* <FormControlLabel
                  control={(
                    <Checkbox
                      defaultChecked
                      onChange={(e) => {
                        const _ranges = bookcarsHelper.cloneArray(ranges) || []
                        if (e.target.checked) {
                          _ranges.push(bookcarsTypes.CarRange.Midi)
                        } else {
                          _ranges.splice(_ranges.findIndex((r) => r === bookcarsTypes.CarRange.Midi), 1)
                        }
                        setRanges(_ranges)
                      }}
                    />
                  )}
                  label={strings.MIDI}
                /> */}
                <span>{carsStrings.CAR_RANGE_MIDI}</span>
              </div>
              <div className="car-size-action">
                <Button
                  variant="contained"
                  className="btn-primary btn-car-size"
                  aria-label={strings.SEARCH_FOR_CAR}
                  disabled={ranges.length === 0}
                  onClick={() => {
                    setRanges([bookcarsTypes.CarRange.Midi])
                    setOpenRangeSearchFormDialog(true)
                  }}
                >
                  {strings.SEARCH_FOR_CAR}
                </Button>
              </div>
            </div>
            <div className="box">
              <div className="box-img">
                <img alt="Maxi" src={Maxi} />
              </div>
              <div className="box-content">
                {/* <FormControlLabel
                  control={(
                    <Checkbox
                      onChange={(e) => {
                        const _ranges = bookcarsHelper.cloneArray(ranges) || []
                        if (e.target.checked) {
                          _ranges.push(bookcarsTypes.CarRange.Maxi)
                        } else {
                          _ranges.splice(_ranges.findIndex((r) => r === bookcarsTypes.CarRange.Maxi), 1)
                        }
                        setRanges(_ranges)
                      }}
                    />
                  )}
                  label={strings.MAXI}
                /> */}
                <span>{carsStrings.CAR_RANGE_MAXI}</span>
              </div>
              <div className="car-size-action">
                <Button
                  variant="contained"
                  className="btn-primary btn-car-size"
                  aria-label={strings.SEARCH_FOR_CAR}
                  disabled={ranges.length === 0}
                  onClick={() => {
                    setRanges([bookcarsTypes.CarRange.Maxi])
                    setOpenRangeSearchFormDialog(true)
                  }}
                >
                  {strings.SEARCH_FOR_CAR}
                </Button>
              </div>
            </div>
          </div>
          {/* <Button
            variant="contained"
            className="btn-primary btn-home"
            disabled={ranges.length === 0}
            onClick={() => {
              setOpenRangeSearchFormDialog(true)
            }}
          >
            {strings.SEARCH_FOR_CAR}
          </Button> */}
        </div>
        <div className="faq">
          <FaqList />
        </div>

        <div className="home-map">
          <Map
            title={strings.MAP_TITLE}
            position={mapCentre.position}
            initialZoom={mapCentre.zoom}
            locations={locations}
            onSelelectPickUpLocation={async (locationId) => {
              setPickupLocation(locationId)
              if (sameLocation) {
                setDropOffLocation(locationId)
              } else {
                setSameLocation(dropOffLocation === locationId)
              }
              setOpenLocationSearchFormDialog(true)
            }}
          // onSelelectDropOffLocation={async (locationId) => {
          //   setDropOffLocation(locationId)
          //   setSameLocation(pickupLocation === locationId)
          //   helper.info(strings.MAP_DROP_OFF_SELECTED)
          // }}
          />
        </div>

        <div className="customer-care">
          <div className="customer-care-wrapper">
            <div className="customer-care-text">
              <h2>{strings.CUSTOMER_CARE_TITLE}</h2>
              <h2>{strings.CUSTOMER_CARE_SUBTITLE}</h2>
              <div className="customer-care-content">{strings.CUSTOMER_CARE_TEXT}</div>
              <div className="customer-care-boxes">
                <div className="customer-care-box">
                  <CheckBox className="customer-care-icon" />
                  <span>{strings.CUSTOMER_CARE_ASSISTANCE}</span>
                </div>
                <div className="customer-care-box">
                  <CheckBox className="customer-care-icon" />
                  <span>{strings.CUSTOMER_CARE_MODIFICATION}</span>
                </div>
                <div className="customer-care-box">
                  <CheckBox className="customer-care-icon" />
                  <span>{strings.CUSTOMER_CARE_GUIDANCE}</span>
                </div>
                <div className="customer-care-box">
                  <CheckBox className="customer-care-icon" />
                  <span>{strings.CUSTOMER_CARE_SUPPORT}</span>
                </div>
              </div>
              <Button
                variant="contained"
                className="btn-primary btn-home"
                onClick={() => navigate('/contact')}
              >
                {strings.CONTACT_US}
              </Button>
            </div>

            <div className="customer-care-img">
              <img src="/customer-care.png" alt="" />
            </div>
          </div>
        </div>
      </div>

      <Dialog
        // fullWidth={env.isMobile}
        maxWidth={false}
        open={openLocationSearchFormDialog}
        onClose={() => {
          setOpenLocationSearchFormDialog(false)
        }}
      >
        <DialogContent className="search-dialog-content">
          <SearchForm
            ranges={bookcarsHelper.getAllRanges()}
            pickupLocation={pickupLocation}
          // onCancel={() => {
          //   setOpenLocationSearchFormDialog(false)
          // }}
          />
        </DialogContent>
      </Dialog>

      <Dialog
        // fullWidth={env.isMobile}
        maxWidth={false}
        open={openRangeSearchFormDialog}
        onClose={() => {
          setOpenRangeSearchFormDialog(false)
        }}
      >
        <DialogContent className="search-dialog-content">
          <SearchForm
            ranges={ranges}
          // onCancel={() => {
          //   setOpenRangeSearchFormDialog(false)
          // }}
          />
        </DialogContent>
      </Dialog>

      <Footer />
    </Layout>
  )
}

export default Home
