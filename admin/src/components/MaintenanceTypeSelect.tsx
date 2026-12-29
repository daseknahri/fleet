import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  ListSubheader,
  MenuItem,
  TextField,
} from '@mui/material'
import EditRoundedIcon from '@mui/icons-material/EditRounded'
import * as bookcarsTypes from ':bookcars-types'
import * as MaintenanceCategoryService from '@/services/MaintenanceCategoryService'
import {
  categoryDisplayLabel,
  findDuplicateType,
  normalizeTypeName,
  type TypeSystemLabel,
} from '@/utils/maintenanceTypes'
import { strings } from '@/lang/maintenance'
import * as helper from '@/utils/helper'

/**
 * 26 Dec 2026 (recurrent types) - ONE owner type list, one picker.
 *
 * Bills, recurrent work and recurrent payments all pick from the
 * same MaintenanceCategory list. The picker groups it the way the
 * owner thinks: exactly three supercategories — Paper, Credit,
 * Others — with subcategories under each, then "+ Add new type" last
 * (Owner/Manager only - hidden, not disabled, for staff who pick
 * from the list). Adding a type stacks a one-field dialog over the
 * half-filled form and returns with the new type selected; a
 * duplicate name offers the existing type instead of a twin.
 * Manage types (rename/archive) is reachable from the same field.
 */

interface SelectProps {
  categories: bookcarsTypes.MaintenanceCategory[]
  /** Encoded value: 'cat:<id>' | a special value | '' (not chosen). */
  value: string
  onSelect: (value: string) => void
  /** System defaults offered for this door, in display order. */
  usualSystemKeys: bookcarsTypes.MaintenanceExpenseType[]
  /** Door-specific non-category entries (tax, legacy other...),
   * shown inside the usual group. */
  specials?: Array<{ value: string, label: string }>
  systemLabel: TypeSystemLabel
  label: string
  helperText?: string
  required?: boolean
  /** Owner/Manager only: shows "+ Add new type" + Manage types. */
  canManageTypes: boolean
  onAddType: () => void
  onManageTypes?: () => void
}

export const superCategoryOfCategory = (
  category: bookcarsTypes.MaintenanceCategory,
): bookcarsTypes.CarExpenseSuperCategory => {
  if (category.superCategory) {
return category.superCategory
}
  switch (category.systemKey) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance:
    case bookcarsTypes.MaintenanceExpenseType.Vignette:
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique:
      return bookcarsTypes.CarExpenseSuperCategory.Paper
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment:
      return bookcarsTypes.CarExpenseSuperCategory.Credit
    default:
      return bookcarsTypes.CarExpenseSuperCategory.Others
  }
}

export const SUPER_CATEGORIES = [
  bookcarsTypes.CarExpenseSuperCategory.Paper,
  bookcarsTypes.CarExpenseSuperCategory.Credit,
  bookcarsTypes.CarExpenseSuperCategory.Others,
]

export const superCategoryLabel = (
  superCategory: bookcarsTypes.CarExpenseSuperCategory,
): string => {
  switch (superCategory) {
    case bookcarsTypes.CarExpenseSuperCategory.Paper: return strings.SUPER_PAPER
    case bookcarsTypes.CarExpenseSuperCategory.Credit: return strings.SUPER_CREDIT
    default: return strings.SUPER_OTHERS
  }
}


export const MaintenanceTypeSelect = ({
  categories,
  value,
  onSelect,
  usualSystemKeys,
  specials,
  systemLabel,
  label,
  helperText,
  required,
  canManageTypes,
  onAddType,
  onManageTypes,
}: SelectProps) => {
  const currentId = value.startsWith('cat:') ? value.slice(4) : ''
  const visible = (category: bookcarsTypes.MaintenanceCategory) => (
    category.active || category._id === currentId
  )
  const myTypes = categories
    .filter((category) => !category.systemKey && visible(category))
    .sort((a, b) => categoryDisplayLabel(a, systemLabel)
      .localeCompare(categoryDisplayLabel(b, systemLabel)))
  const usualTypes = usualSystemKeys
    .map((key) => categories.find((category) => category.systemKey === key))
    .filter((category): category is bookcarsTypes.MaintenanceCategory => (
      !!category && visible(category)
    ))
  // The current value must always render, even when it is a system
  // type this door does not usually offer (legacy rows stay editable).
  const current = categories.find((category) => category._id === currentId)
  const currentOutsideUsual = current?.systemKey
    && !usualTypes.some((category) => category._id === current._id)
    ? current
    : undefined

  // 28 Dec 2026 (jyoti console) - a value whose category is not in
  // this door's list (Oil work type in an expense door, a deleted /
  // other-agency id, a special this door does not offer) made MUI
  // warn "out-of-range value" on every render. Render that one
  // value as a disabled fallback row so the select always matches
  // an option; picking a real type replaces it.
  const renderedValues = new Set([
    '',
    ...myTypes.map((category) => `cat:${category._id}`),
    ...usualTypes.map((category) => `cat:${category._id}`),
    ...(currentOutsideUsual ? [`cat:${currentOutsideUsual._id}`] : []),
    ...(specials || []).map((special) => special.value),
    ...(canManageTypes ? ['__add_type__'] : []),
  ])
  const missingValue = value && !renderedValues.has(value) ? value : ''

  const item = (category: bookcarsTypes.MaintenanceCategory) => (
    <MenuItem
      key={category._id}
      value={`cat:${category._id}`}
      className="agency-maintenance__type-menu-item"
    >
      {categoryDisplayLabel(category, systemLabel)}
      {category.active ? '' : ` — ${strings.CATEGORY_ARCHIVED}`}
    </MenuItem>
  )

  return (
    <div className="agency-maintenance__type-field">
      <TextField
        select
        fullWidth
        required={required}
        label={label}
        value={value}
        helperText={helperText}
        onChange={(event) => {
          if (event.target.value === '__add_type__') {
            onAddType()
            return
          }
          onSelect(event.target.value)
        }}
      >
        <MenuItem value="" disabled className="agency-maintenance__type-menu-item">
          {strings.CHOOSE_CATEGORY}
        </MenuItem>
        {missingValue && (
          <MenuItem value={missingValue} disabled className="agency-maintenance__type-menu-item">
            {current ? categoryDisplayLabel(current, systemLabel) : strings.CHOOSE_CATEGORY}
          </MenuItem>
        )}
        {SUPER_CATEGORIES.map((superCategory) => {
          const rows = [
            ...myTypes.filter((category) => superCategoryOfCategory(category) === superCategory),
            ...usualTypes.filter((category) => superCategoryOfCategory(category) === superCategory),
            ...(currentOutsideUsual && superCategoryOfCategory(currentOutsideUsual) === superCategory
              ? [currentOutsideUsual]
              : []),
          ]
          const groupSpecials = (specials || []).filter((special) => (
            superCategory === bookcarsTypes.CarExpenseSuperCategory.Paper
              ? special.value === 'kind:tax'
              : superCategory === bookcarsTypes.CarExpenseSuperCategory.Others
                && special.value !== 'kind:tax'
          ))
          if (rows.length === 0 && groupSpecials.length === 0) {
return null
}
          return [
            <ListSubheader key={`super-${superCategory}`} className="agency-maintenance__type-group">
              {superCategoryLabel(superCategory)}
            </ListSubheader>,
            ...rows.map(item),
            ...groupSpecials.map((special) => (
              <MenuItem key={special.value} value={special.value} className="agency-maintenance__type-menu-item">
                {special.label}
              </MenuItem>
            )),
          ]
        })}
        {canManageTypes && (
          <MenuItem value="__add_type__" className="agency-maintenance__type-menu-item agency-maintenance__type-menu-item--add">
            + {strings.ADD_TYPE}
          </MenuItem>
        )}
      </TextField>
      {canManageTypes && onManageTypes && (
        <Button
          size="small"
          className="agency-maintenance__manage-types"
          onClick={onManageTypes}
        >
          {strings.MANAGE_TYPES}
        </Button>
      )}
    </div>
  )
}

interface AddDialogProps {
  open: boolean
  categories: bookcarsTypes.MaintenanceCategory[]
  systemLabel: TypeSystemLabel
  /** Example placeholder, e.g. GPS for a payment type. */
  namePlaceholder?: string
  /** Platform admin only: agency the new type belongs to. */
  supplier?: string
  defaultSuperCategory?: bookcarsTypes.CarExpenseSuperCategory
  /** Where the new custom type belongs; absent = both scopes. */
  scope?: bookcarsTypes.ExpenseScope
  /** Simple expense wizard: the group is inferred from the kind
   * chip, so the operator is never asked the supercategory. */
  hideSuperCategory?: boolean
  onClose: () => void
  onCreated: (category: bookcarsTypes.MaintenanceCategory) => void
  /** Duplicate name: select the existing type instead of a twin. */
  onUseExisting: (category: bookcarsTypes.MaintenanceCategory) => void
}

/** One-field add-type dialog, stacked over the form that asked. */
export const AddMaintenanceTypeDialog = ({
  open,
  categories,
  systemLabel,
  namePlaceholder,
  supplier,
  defaultSuperCategory,
  hideSuperCategory,
  scope,
  onClose,
  onCreated,
  onUseExisting,
}: AddDialogProps) => {
  const [name, setName] = useState('')
  const [superCategory, setSuperCategory] = useState<bookcarsTypes.CarExpenseSuperCategory>(
    defaultSuperCategory || bookcarsTypes.CarExpenseSuperCategory.Others,
  )
  // The dialog stays mounted: each open starts from the group the
  // operator asked from, not the previous add's group.
  useEffect(() => {
    if (open) {
      setSuperCategory(defaultSuperCategory || bookcarsTypes.CarExpenseSuperCategory.Others)
    }
  }, [open, defaultSuperCategory])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const savingRef = useRef(false)
  const duplicate = useMemo(
    () => findDuplicateType(categories, name, systemLabel),
    [categories, name, systemLabel],
  )

  const close = () => {
    if (savingRef.current) {
      return
    }
    setName('')
    setError('')
    onClose()
  }

  // 26 Dec audit - an archived duplicate cannot be selected as-is
  // (the server refuses archived types for new assignment): Use
  // reactivates it first, then selects it. This dialog only opens
  // for Owner/Manager, who may manage types.
  const useDuplicate = async () => {
    if (!duplicate || savingRef.current) {
      return
    }
    if (duplicate.active || !duplicate._id) {
      setName('')
      onUseExisting(duplicate)
      return
    }
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const updated = await MaintenanceCategoryService.update(duplicate._id, {
        name: duplicate.name,
        active: true,
      })
      setName('')
      onUseExisting(updated)
    } catch (err) {
      setError(helper.getErrorMessage(err, strings.CATEGORY_SAVE_ERROR))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const save = async () => {
    if (savingRef.current || !name.trim() || duplicate) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const created = await MaintenanceCategoryService.create({
        name: name.trim(),
        superCategory,
        ...(scope ? { scope } : {}),
        ...(supplier ? { supplier } : {}),
      })
      setName('')
      onCreated(created)
    } catch (err) {
      setError(helper.getErrorMessage(err, strings.CATEGORY_SAVE_ERROR))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="xs">
      <DialogTitle>{strings.ADD_TYPE}</DialogTitle>
      <DialogContent className="agency-maintenance__form">
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          fullWidth
          required
          autoFocus
          label={strings.CATEGORY_NAME}
          placeholder={namePlaceholder}
          value={name}
          onChange={(event) => setName(event.target.value)}
          inputProps={{ maxLength: 100 }}
        />
        {!hideSuperCategory && (
        <TextField
          select
          fullWidth
          required
          label={strings.SUPER_CATEGORY}
          value={superCategory}
          onChange={(event) => setSuperCategory(event.target.value as bookcarsTypes.CarExpenseSuperCategory)}
        >
          {SUPER_CATEGORIES.map((value) => (
            <MenuItem key={value} value={value}>{superCategoryLabel(value)}</MenuItem>
          ))}
        </TextField>
        )}
        {duplicate && (
          <Alert
            severity="info"
            action={(
              <Button
                color="inherit"
                size="small"
                className="agency-maintenance__recurring-action"
                onClick={() => void useDuplicate()}
              >
                {strings.USE_EXISTING_TYPE.replace(
                  '{name}',
                  categoryDisplayLabel(duplicate, systemLabel),
                )}
              </Button>
            )}
          >
            {strings.TYPE_EXISTS.replace(
              '{name}',
              categoryDisplayLabel(duplicate, systemLabel),
            )}{duplicate.active ? '' : ` — ${strings.CATEGORY_ARCHIVED}`}
          </Alert>
        )}
      </DialogContent>
      <DialogActions className="agency-maintenance__dialog-actions">
        <Button onClick={close} disabled={saving}>{strings.CANCEL}</Button>
        <Button
          variant="contained"
          onClick={() => void save()}
          disabled={saving || !name.trim() || !!duplicate}
        >
          {strings.SAVE_SCHEDULE}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

interface ManageDialogProps {
  open: boolean
  categories: bookcarsTypes.MaintenanceCategory[]
  systemLabel: TypeSystemLabel
  onClose: () => void
  /** A type was renamed/archived: parent reloads its list. */
  onChanged: () => void
}

/**
 * Manage types from inside a form: my types first, usual types,
 * archived last; search filters; rename/archive in place. The
 * half-filled form underneath is untouched.
 */
export const ManageMaintenanceTypesDialog = ({
  open,
  categories,
  systemLabel,
  onClose,
  onChanged,
}: ManageDialogProps) => {
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<bookcarsTypes.MaintenanceCategory | null>(null)
  const [editName, setEditName] = useState('')
  const [editSuperCategory, setEditSuperCategory] = useState<bookcarsTypes.CarExpenseSuperCategory>(
    bookcarsTypes.CarExpenseSuperCategory.Others,
  )
  const [editActive, setEditActive] = useState(true)
  const [editScope, setEditScope] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const savingRef = useRef(false)

  const matches = (category: bookcarsTypes.MaintenanceCategory) => (
    !query.trim()
    || normalizeTypeName(categoryDisplayLabel(category, systemLabel))
      .includes(normalizeTypeName(query))
  )
  const byLabel = (
    a: bookcarsTypes.MaintenanceCategory,
    b: bookcarsTypes.MaintenanceCategory,
  ) => categoryDisplayLabel(a, systemLabel).localeCompare(categoryDisplayLabel(b, systemLabel))
  const activeTypes = categories.filter((c) => c.active && matches(c)).sort(byLabel)
  const archived = categories.filter((c) => !c.active && matches(c)).sort(byLabel)

  const openEdit = (category: bookcarsTypes.MaintenanceCategory) => {
    setEditing(category)
    setEditName(categoryDisplayLabel(category, systemLabel))
    setEditSuperCategory(superCategoryOfCategory(category))
    setEditActive(category.active)
    setEditScope(category.scope || '')
    setError('')
  }

  const saveEdit = async () => {
    if (savingRef.current || !editing?._id || !editName.trim()) {
      return
    }
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      // 26 Dec audit - saving an unrenamed system type (e.g. only
      // toggling Active) must not store the localised label as its
      // name: that freezes the language for every other reader.
      const unchangedSystemLabel = editing.systemKey
        && editing.name === editing.systemKey
        && editName.trim() === categoryDisplayLabel(editing, systemLabel)
      await MaintenanceCategoryService.update(editing._id, {
        name: unchangedSystemLabel ? editing.name : editName.trim(),
        active: editActive,
        // System subcategory group is fixed by systemKey server-side.
        ...(editing.systemKey ? {} : {
          superCategory: editSuperCategory,
          scope: (editScope || null) as bookcarsTypes.ExpenseScope | null,
        }),
      })
      setEditing(null)
      onChanged()
    } catch (err) {
      setError(helper.getErrorMessage(err, strings.CATEGORY_SAVE_ERROR))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const row = (category: bookcarsTypes.MaintenanceCategory) => (
    <div className="agency-maintenance__type-row" key={category._id}>
      <span className="agency-maintenance__type-row-name">
        {categoryDisplayLabel(category, systemLabel)}
        {category.active ? '' : ` — ${strings.CATEGORY_ARCHIVED}`}
      </span>
      <Button
        size="small"
        aria-label={strings.EDIT}
        className="agency-maintenance__recurring-action"
        onClick={() => openEdit(category)}
      >
        <EditRoundedIcon />
      </Button>
    </div>
  )

  return (
    <Dialog open={open} onClose={() => !saving && onClose()} fullWidth maxWidth="sm">
      <DialogTitle>{strings.MANAGE_TYPES}</DialogTitle>
      <DialogContent className="agency-maintenance__form">
        {error && <Alert severity="error">{error}</Alert>}
        {editing ? (
          <>
            <TextField
              fullWidth
              required
              autoFocus
              label={strings.CATEGORY_NAME}
              value={editName}
              onChange={(event) => setEditName(event.target.value)}
              inputProps={{ maxLength: 100 }}
            />
            <TextField
              select
              fullWidth
              required
              disabled={!!editing.systemKey}
              label={strings.SUPER_CATEGORY}
              value={editSuperCategory}
              onChange={(event) => setEditSuperCategory(event.target.value as bookcarsTypes.CarExpenseSuperCategory)}
            >
              {SUPER_CATEGORIES.map((value) => (
                <MenuItem key={value} value={value}>{superCategoryLabel(value)}</MenuItem>
              ))}
            </TextField>
            {!editing.systemKey && (
            <TextField
              select
              fullWidth
              label={strings.TYPE_SCOPE}
              value={editScope}
              onChange={(event) => setEditScope(event.target.value)}
            >
              <MenuItem value="">{strings.SCOPE_BOTH}</MenuItem>
              <MenuItem value={bookcarsTypes.ExpenseScope.Car}>{strings.SCOPE_CAR}</MenuItem>
              <MenuItem value={bookcarsTypes.ExpenseScope.Agency}>{strings.SCOPE_AGENCY}</MenuItem>
            </TextField>
            )}
            {editing.systemKey && <Alert severity="info">{strings.CATEGORY_SYSTEM_HINT}</Alert>}
            <FormControlLabel
              control={(
                <Checkbox
                  checked={editActive}
                  onChange={(event) => setEditActive(event.target.checked)}
                />
              )}
              label={strings.ACTIVE}
            />
          </>
        ) : (
          <>
            <TextField
              fullWidth
              label={strings.SEARCH_TYPES}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {SUPER_CATEGORIES.map((superCategory) => {
              const rows = activeTypes.filter((category) => superCategoryOfCategory(category) === superCategory)
              if (rows.length === 0) {
return null
}
              return (
                <React.Fragment key={superCategory}>
                  <div className="agency-maintenance__type-group-label">{superCategoryLabel(superCategory)}</div>
                  {rows.map(row)}
                </React.Fragment>
              )
            })}
            {archived.length > 0 && (
              <>
                <div className="agency-maintenance__type-group-label">{strings.CATEGORY_ARCHIVED}</div>
                {archived.map(row)}
              </>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions className="agency-maintenance__dialog-actions">
        {editing ? (
          <>
            <Button onClick={() => setEditing(null)} disabled={saving}>{strings.CANCEL}</Button>
            <Button
              variant="contained"
              onClick={() => void saveEdit()}
              disabled={saving || !editName.trim()}
            >
              {strings.SAVE_SCHEDULE}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{strings.CANCEL}</Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
