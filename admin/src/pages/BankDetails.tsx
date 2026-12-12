import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, FormControl, Input, InputLabel, Paper, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as helper from '@/utils/helper'
import * as BankDetailsService from '@/services/BankDetailsService'
import { strings } from '@/lang/bank-details-form'
import { strings as commonStrings } from '@/lang/common'
import Layout from '@/components/Layout'
import Backdrop from '@/components/SimpleBackdrop'

import '@/assets/css/bank-details.css'

const BankDetails = () => {
  const navigate = useNavigate()
  const [bankDetails, setBankDetails] = useState<bookcarsTypes.BankDetails | null>(null)
  const [noMatch, setNoMatch] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)

  const onLoad = async (_user?: bookcarsTypes.User) => {
    // QA 12 Dec — bank details serve admin/owner only; staff get the
    // disabled state without a 403 request.
    if (_user && _user.type === bookcarsTypes.UserType.Staff) {
      setNoMatch(true)
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(false)
    try {
      const _bankDetails = await BankDetailsService.getBankDetails()
      setBankDetails(_bankDetails)
      if (!_bankDetails?.showBankDetailsPage) {
        setNoMatch(true)
      }
    } catch (err) {
      setLoadError(true)
      helper.error(err)
    } finally {
      setLoading(false)
    }
  }

  return (
    <Layout onLoad={onLoad} strict>
      <div className="bank-details">

        {loading && <Backdrop progress text={commonStrings.LOADING} />}

        {!loading && loadError && (
          <Paper className="bank-details-form bank-details-form-wrapper" elevation={10} sx={{ textAlign: 'center' }}>
            <h1 className="bank-details-form-title">{strings.BANK_DETAILS}</h1>
            <Typography color="error">{strings.LOAD_ERROR}</Typography>
            <Button variant="contained" className="btn-primary" sx={{ mt: 2 }} onClick={() => void onLoad()}>{strings.RETRY}</Button>
          </Paper>
        )}

        {!loading && !loadError && noMatch && (
          <Paper className="bank-details-form bank-details-form-wrapper" elevation={10} sx={{ textAlign: 'center' }}>
            <h1 className="bank-details-form-title">{strings.BANK_DETAILS}</h1>
            <Typography>{strings.PAGE_DISABLED}</Typography>
            <Button variant="contained" className="btn-primary" sx={{ mt: 2 }} onClick={() => navigate('/settings')}>{strings.OPEN_SETTINGS}</Button>
          </Paper>
        )}

        {bankDetails && !noMatch && (
          <Paper className="bank-details-form bank-details-form-wrapper" elevation={10}>
            <h1 className="bank-details-form-title">{strings.BANK_DETAILS}</h1>

            <FormControl fullWidth margin="dense">
              <InputLabel htmlFor="bankDetails-accountHolder">{strings.ACCOUNT_HOLDER}</InputLabel>
              <Input id="bankDetails-accountHolder" type="text" readOnly autoComplete="off" value={bankDetails.accountHolder} />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <InputLabel htmlFor="bankDetails-bankName">{strings.BANK_NAME}</InputLabel>
              <Input id="bankDetails-bankName" type="text" readOnly autoComplete="off" value={bankDetails.bankName} />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <InputLabel htmlFor="bankDetails-iban">{strings.IBAN}</InputLabel>
              <Input id="bankDetails-iban" type="text" readOnly autoComplete="off" value={bankDetails.iban} />
            </FormControl>

            <FormControl fullWidth margin="dense">
              <InputLabel htmlFor="bankDetails-swiftBic">{strings.SWIFT_BIC}</InputLabel>
              <Input id="bankDetails-swiftBic" type="text" readOnly autoComplete="off" value={bankDetails.swiftBic} />
            </FormControl>

          </Paper>
        )}
      </div>

    </Layout>
  )
}

export default BankDetails
