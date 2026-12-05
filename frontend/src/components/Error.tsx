import React from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@mui/material'
import { strings as commonStrings } from '@/lang/common'

import '@/assets/css/error.css'

interface ErrorProps {
  message: string
  style?: React.CSSProperties
  homeLink?: boolean
  onRetry?: () => void
}

const Error = ({ message, style, homeLink, onRetry }: ErrorProps) => {
  const navigate = useNavigate()

  return (
    <div style={style || {}}>
      <div className="error">
        <span className="message">{message}</span>
      </div>
      {(onRetry || homeLink) && (
        <p>
          {onRetry && (
            <Button variant="contained" onClick={onRetry} className="btn-primary" sx={{ marginInlineEnd: 1 }}>{commonStrings.RETRY}</Button>
          )}
          {homeLink && (
            <Button variant="text" onClick={() => navigate('/')} className="btn-lnk">{commonStrings.GO_TO_HOME}</Button>
          )}
        </p>
      )}
    </div>
  )
}

export default Error
