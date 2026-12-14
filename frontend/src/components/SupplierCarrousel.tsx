import React from 'react'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import SafeImage from '@/components/SafeImage'
import env from '@/config/env.config'
import Slick from '@/components/Slick'

import '@/assets/css/supplier-carrousel.css'

interface SupplierCarrouselProps {
  suppliers: bookcarsTypes.User[]
}

const settings = {
  infinite: true,
  speed: 3 * 1000,
  slidesToShow: env.isMobile ? 2 : 6,
  // R13-FE-02 — autoplay off (WCAG 2.2.2 Pause, Stop, Hide): the logo
  // strip was in near-constant motion with no pause, stop, hide or
  // swipe control. Static, swipeable row instead; no pause/play
  // control built in this wave.
  autoplay: false,
  centerMode: true,
  arrows: false,
  dots: false,
  touchMove: false,
  centerPadding: '64px',
  pauseOnHover: false,
}

const SupplierCarrousel = ({ suppliers }: SupplierCarrouselProps) => (
  <Slick {...settings} className="supplier-carrousel">
    {
      suppliers.map((supplier) => (
        <div key={supplier._id}>
          <div key={supplier._id} className="supplier-container">
            <SafeImage src={bookcarsHelper.joinURL(env.CDN_USERS, supplier.avatar)} alt={supplier.fullName} title={supplier.fullName} />
          </div>
        </div>
      ))
    }
  </Slick>
)

export default SupplierCarrousel
