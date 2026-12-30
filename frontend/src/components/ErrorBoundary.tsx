import React, { Component, ErrorInfo, ReactNode } from 'react'
import { strings as commonStrings } from '@/lang/common'
import { captureError } from '@/utils/errorReporting'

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
    // R33 (gap-hunt #5): report to Sentry when a DSN was baked
    // in at build time; dark (no DSN) this is a no-op. The
    // component stack is scrubbed in errorReportingCore.
    captureError(error, errorInfo.componentStack || undefined)
    console.error('Uncaught error:', error, errorInfo)
  }

  public render() {
    if (this.state.hasError) {
      return this.props.fallback || <h2>{commonStrings.GENERIC_ERROR}</h2>
    }

    return this.props.children
  }
}

export default ErrorBoundary
