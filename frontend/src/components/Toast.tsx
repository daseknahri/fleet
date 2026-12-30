import React, { useState } from 'react'
import {
  CheckCircle as CheckIcon,
  Error as ErrorIcon,
  Close as CloseIcon
} from '@mui/icons-material'

import { strings as commonStrings } from '@/lang/common'

import '@/assets/css/toast.css'

interface ToastProps {
  title?: string,
  text: string
  status: 'success' | 'error'
}

const Toast = ({ title, text, status }: ToastProps) => {
  const [close, setClose] = useState(false)
  return (
    !close && (
      // R35 (gap-hunt #2): live region so the message is
      // announced (assertive for errors), and a real focusable
      // close <button> - the old non-focusable div onClick was
      // unreachable by keyboard.
      <div
        className={`toast toast-${status}`}
        role={status === 'error' ? 'alert' : 'status'}
        aria-live={status === 'error' ? 'assertive' : 'polite'}
      >
        {status === 'success' ? <CheckIcon className="icon" /> : <ErrorIcon className="icon" />}
        <div className="toast-content">
          {title && <span className="title">{title}</span>}
          <span className="text">{text}</span>
        </div>
        <button
          type="button"
          onClick={() => setClose(true)}
          className="close"
          aria-label={commonStrings.CLOSE}
        >
          <CloseIcon className="icon" aria-hidden="true" />
        </button>
      </div>
    )
  )
}

export default Toast
