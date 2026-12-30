/**
 * R35 (gap-hunt #2) - shared field-error ARIA wiring, pure core.
 *
 * Before this, helper/error text in both SPAs was visual only:
 * `aria-describedby` / `aria-invalid` / `aria-errormessage`
 * appeared in zero files, so a screen-reader user who mistyped a
 * checkout date or password heard a transient toast and no field
 * association. Shared inputs (PasswordInput, DatePicker,
 * DateTimePicker, MultipleSelect in both SPAs) now derive their
 * ids/attributes from here so the wiring cannot drift per field:
 *
 * - the helper/error element id is `<inputId>-helper-text`
 *   (the id MUI's TextField/FormHelperText convention uses, so
 *   MUI-rendered helper text and hand-rendered FormHelperText
 *   agree on the same id);
 * - `aria-describedby` points at it only when helper text is
 *   actually rendered (a dangling id reference is worse than
 *   none), merged with any caller-supplied describedby tokens;
 * - `aria-invalid` is set only in the error state;
 * - `aria-errormessage` points at the helper element only when
 *   that element carries the error message.
 *
 * Pure and dependency-free so backend Jest pins it directly
 * (same shape as errorReportingCore / seoCore). The admin copy
 * of this file is identical - keep them in sync.
 */

export interface FieldA11yInput {
  /** True when the field is in its error state. */
  error?: boolean
  /** Helper or error text; empty/undefined = nothing rendered. */
  helperText?: unknown
  /** Caller-supplied aria-describedby tokens to preserve. */
  describedBy?: string
}

export interface FieldA11y {
  /** Id for the helper/error element. */
  helperId: string
  /** Attributes to spread on the native <input>. */
  inputProps: {
    'aria-describedby'?: string
    'aria-invalid'?: true
    'aria-errormessage'?: string
  }
}

const hasHelperText = (helperText: unknown): boolean => (
  helperText !== undefined
  && helperText !== null
  && helperText !== false
  && String(helperText).trim() !== ''
)

export const fieldHelperId = (inputId: string): string => `${inputId}-helper-text`

export const fieldA11yProps = (inputId: string, input: FieldA11yInput = {}): FieldA11y => {
  const helperId = fieldHelperId(inputId)
  const described = hasHelperText(input.helperText)
  const tokens = new Set<string>()
  for (const token of String(input.describedBy || '').split(/\s+/)) {
    if (token) {
      tokens.add(token)
    }
  }
  if (described) {
    tokens.add(helperId)
  }
  const inputProps: FieldA11y['inputProps'] = {}
  if (tokens.size > 0) {
    inputProps['aria-describedby'] = [...tokens].join(' ')
  }
  if (input.error) {
    inputProps['aria-invalid'] = true
    if (described) {
      inputProps['aria-errormessage'] = helperId
    }
  }
  return { helperId, inputProps }
}
