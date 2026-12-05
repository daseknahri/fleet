import React, { Component, ErrorInfo, ReactNode } from 'react'
import { Button } from '@mui/material'
import { strings as commonStrings } from '@/lang/common'

interface Props {
  children?: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
}

class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false
  }

  // Update state so the next render shows the fallback UI.
  public static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // You can log the error to an external service here (like Sentry)
    console.error('Uncaught error:', error, errorInfo)
  }

  public render() {
    if (this.state.hasError) {
      return this.props.fallback || (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <h2>{commonStrings.GENERIC_ERROR}</h2>
          <p>
            <Button variant="contained" onClick={() => window.location.reload()} sx={{ marginInlineEnd: 1 }}>{commonStrings.RETRY}</Button>
            <Button variant="text" href="/">{commonStrings.GO_TO_HOME}</Button>
          </p>
        </div>
      )
    }

    return this.props.children
  }
}

export default ErrorBoundary
