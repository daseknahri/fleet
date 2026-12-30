import validator from 'validator'
import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import { isPhoneSaveAllowed, normalizePhone } from '../utils/clientAttention'

export const USER_EXPIRE_AT_INDEX_NAME = 'expireAt'

const userSchema = new Schema<env.User>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    email: {
      type: String,
      lowercase: true,
      // Phone-only walk-in client (ruling 21 Dec 2026): a client record
      // (type=User) with a phone needs no email and none is invented.
      // Every other record type, and a client with no phone, still
      // requires a real email. Absent stays absent (never '' / null),
      // so the partial unique index below only covers string emails.
      required: [
        function (this: { type?: string, phone?: string }) {
          return !(this.type === bookcarsTypes.UserType.User && !!this.phone?.trim())
        },
        "can't be blank",
      ],
      validate: [
        (value: string) => !value || validator.isEmail(value),
        'is not valid',
      ],
      trim: true,
    },
    phone: {
      type: String,
      // R28 #7: Arabic-Indic digits stored as ASCII (see clientAttention).
      set: (value: string) => (typeof value === 'string' ? normalizePhone(value) : value),
      validate: {
        // Opfix27 B - plausible 9-15 digits for new/changed numbers;
        // an untouched legacy implausible value never blocks saving
        // unrelated fields (isPhoneSaveAllowed).
        validator: function (this: unknown, value: string) {
          const doc = this as { isNew?: boolean, isModified?: (path: string) => boolean }
          return isPhoneSaveAllowed(value, doc.isNew ?? false, doc.isModified ? doc.isModified('phone') : true)
        },
        message: 'phone is not valid (9 to 15 digits required)',
      },
      trim: true,
    },
    fullName: {
      type: String,
      required: [true, "can't be blank"],
      index: true,
      trim: true,
    },
    password: {
      type: String,
      minlength: 6,
    },
    birthDate: {
      type: Date,
    },
    verified: {
      type: Boolean,
      default: false,
    },
    verifiedAt: {
      type: Date,
    },
    // How the account was created: 'self' through the public sign-up
    // endpoints, 'admin' through an authenticated create flow. Legacy
    // rows carry no marker and default to 'admin' (exempt), so nobody
    // is locked out retroactively (decision F-SEC-7, GA-P10-DECISIONS-01).
    signupOrigin: {
      type: String,
      enum: ['self', 'admin', 'guest'],
      default: 'admin',
    },
    // Server-side session revocation (H-007): bumped whenever the password
    // changes. JWTs carry the version they were issued with (tv claim) and
    // token verification rejects them once it no longer matches.
    tokenVersion: {
      type: Number,
      default: 0,
    },
    // R34 (gap-hunt #5) - last successful sign-in, stamped by
    // signin/socialSignin only. Lets an owner spot dormant staff
    // credentials worth disabling. Legacy rows read as unset.
    lastLoginAt: {
      type: Date,
    },
    // R35 (gap-hunt #1) - optional TOTP two-factor for Admin /
    // Supplier (Owner) / Staff. Opt-in only: legacy and non-enrolled
    // rows read enabled=false and sign in exactly as before. The
    // secret is an AES-256-GCM envelope (utils/twoFactor), recovery
    // codes are SHA-256 hashes shown once at enrolment. Every
    // secret-bearing field is select:false and stripped on
    // serialise below, so no populate/res.json can leak it.
    twoFactorEnabled: {
      type: Boolean,
      default: false,
    },
    twoFactorSecretEncrypted: {
      type: String,
      select: false,
    },
    twoFactorPendingSecretEncrypted: {
      type: String,
      select: false,
    },
    twoFactorPendingExpiresAt: {
      type: Date,
    },
    twoFactorRecoveryCodeHashes: {
      type: [String],
      default: [],
      select: false,
    },
    twoFactorEnabledAt: {
      type: Date,
    },
    // Per-account TOTP throttling, same shape as the password
    // throttle below: 5 wrong codes lock the second factor 15 min
    // (the password path and recovery codes stay distinguishable
    // only to a caller who already proved the password).
    twoFactorFailedAttempts: {
      type: Number,
      default: 0,
    },
    twoFactorLockedUntil: {
      type: Date,
    },
    // Last TOTP counter accepted, so the same 30s code cannot be
    // replayed inside its validity window.
    twoFactorLastUsedCounter: {
      type: Number,
    },
    // R35 (gap-hunt #11) - coarse device labels (browser + OS
    // family) already seen for this account. A sign-in from a new
    // label notifies the holder once; the first-ever sign-in seeds
    // the list silently. No fingerprinting.
    knownDeviceLabels: [{
      label: { type: String, required: true, maxlength: 80 },
      firstSeenAt: { type: Date },
      lastSeenAt: { type: Date },
      _id: false,
    }],
    // R13-INF-02 — forced password change on first login. Set for the
    // seeded admin (setup.ts); signin refuses the account while it is
    // set and changePassword, activate, or changePasswordForced clears
    // it. Legacy rows read as false.
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    // R13-SEC-03 — per-account sign-in throttling: consecutive failed
    // password attempts, and the lockout deadline once the threshold is
    // reached (5 failures / 15 min). Stored in Mongo, not Redis, so the
    // counter holds even when the IP limiter fails open. Legacy rows
    // read as 0 / unset (never locked).
    failedSignInAttempts: {
      type: Number,
      default: 0,
    },
    signInLockedUntil: {
      type: Date,
    },
    active: {
      type: Boolean,
      default: false,
    },
    // R15 gate repair — explicit deactivation instant. `active`
    // defaults false, so legacy rows (customer/supplier/admin) can
    // carry active:false without ever having been deactivated;
    // rejecting on active alone would lock them out. Only an
    // admin/owner deactivation stamps deactivatedAt (user update
    // active toggle, membership suspend/remove), and only that
    // stamp (plus active:false for Staff, as before) walls an
    // account. Cleared on reactivation / activate.
    deactivatedAt: {
      type: Date,
    },
    language: {
      // ISO 639-1 (alpha-2 code)
      type: String,
      default: env.DEFAULT_LANGUAGE,
      lowercase: true,
      minlength: 2,
      maxlength: 2,
    },
    enableEmailNotifications: {
      type: Boolean,
      default: true,
    },
    // GA-PAR-13: per-category email toggles (scorecard #43). Nested paths
    // (not a subdocument) so legacy rows read as undefined and every
    // consumer treats undefined as true; new rows default all true.
    emailNotificationCategories: {
      returnsDue: { type: Boolean, default: true },
      carDueDates: { type: Boolean, default: true },
      signedContracts: { type: Boolean, default: true },
      weeklyRecap: { type: Boolean, default: true },
      tips: { type: Boolean, default: true },
      news: { type: Boolean, default: true },
    },
    avatar: {
      type: String,
    },
    bio: {
      type: String,
      trim: true,
    },
    location: {
      type: String,
      trim: true,
    },
    type: {
      type: String,
      enum: [
        bookcarsTypes.UserType.Admin,
        bookcarsTypes.UserType.Supplier,
        bookcarsTypes.UserType.User,
        bookcarsTypes.UserType.Staff,
      ],
      default: bookcarsTypes.UserType.User,
    },
    blacklisted: {
      type: Boolean,
      default: false,
    },
    payLater: {
      type: Boolean,
      default: true,
    },
    // WhatsApp number. On a supplier record: the agency number
    // customers send bank transfer proof to (empty/absent = feature
    // hidden, never an invented number). On a client record: the
    // client's own WhatsApp, defaulted to their phone at create/update
    // when not given separately (ruling 21 Dec 2026).
    whatsappNumber: {
      type: String,
      trim: true,
      maxlength: 32,
      default: '',
    },
    customerId: {
      type: String,
    },
    contracts: [{
      language: {
        type: String,
        required: [true, "can't be blank"],
        trim: true,
        lowercase: true,
        minLength: 2,
        maxLength: 2,
      },
      file: String,
    }],
    licenseRequired: {
      type: Boolean,
      default: false,
    },
    license: {
      type: String,
    },
    minimumRentalDays: {
      type: Number,
    },
    priceChangeRate: {
      type: Number,
    },
    supplierCarLimit: {
      type: Number,
    },
    // R30: public storefront visibility (supplier records only).
    // Absent = listed, except the named seed/test supplier whose
    // identity is hidden while its cars stay bookable; false = fully
    // hidden (identity + cars leave public search); true = listed.
    // See utils/publicSupplier.ts.
    publiclyListed: {
      type: Boolean,
    },
    notifyAdminOnNewCar: {
      type: Boolean,
    },
    expireAt: {
      //
      // Non verified and active users created from checkout with Stripe are temporary and
      // are automatically deleted if the payment checkout session expires.
      //
      type: Date,
      index: { name: USER_EXPIRE_AT_INDEX_NAME, expireAfterSeconds: env.USER_EXPIRE_AT, background: true },
    },
    isSocial: {
      //
      // Indicates whether the user account was created via social login
      // (e.g., Google, Facebook, Apple OAuth) rather than password credentials.
      //
      type: Boolean,
      default: false,
    },
    // GA-PAR-01: agency fiscal identity (supplier records only). All fields
    // are optional; records that never set them behave exactly as before.
    // `location` above is a free-text display location and is NOT reused
    // here: `fiscalAddress` is the address printed for fiscal purposes.
    ice: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    registreCommerce: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    identifiantFiscal: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    patente: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    rib: {
      type: String,
      trim: true,
      maxlength: 34,
    },
    fiscalAddress: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    city: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    vatEnabled: {
      type: Boolean,
      default: false,
    },
    vatRate: {
      // Percent (e.g. 20 means 20%). Stored explicitly; invoice creation
      // falls back to 20 when VAT is enabled and no rate was stored.
      type: Number,
      min: 0,
      max: 100,
    },
    // GA-PAR-14: agency stamp image for the contract snapshot PDF.
    // Stored filename inside the private contracts store
    // (CDN_CONTRACTS); set only by the dedicated stamp upload
    // endpoint, never by the generic supplier update. Optional —
    // a stamp-less agency renders the snapshot without a stamp.
    stampFile: {
      type: String,
      trim: true,
      maxlength: 240,
    },
    // GA-Q4-1: per-agency editable contract terms (FR + AR) for the
    // contract snapshot PDF. Set only through the supplier update
    // (validated + length-capped in utils/contractTerms). Optional —
    // an agency with no terms renders snapshots with no terms section.
    contractTermsFr: {
      type: String,
      trim: true,
      maxlength: 20000,
    },
    contractTermsAr: {
      type: String,
      trim: true,
      maxlength: 20000,
    },
    // GA-PAR-04: client identity pack (records with type=User only; the
    // controller validates/strips these fields for every other type, so
    // staff/supplier creation cannot regress). All optional. `license`
    // above remains the licence FILE; `licenseNumber` is the number.
    cinNumber: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    cinExpiry: {
      type: Date,
    },
    passportNumber: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    passportExpiry: {
      type: Date,
    },
    licenseNumber: {
      type: String,
      trim: true,
      maxlength: 50,
    },
    licenseExpiry: {
      type: Date,
    },
    clientType: {
      type: String,
      enum: [bookcarsTypes.ClientType.Individual, bookcarsTypes.ClientType.Company],
    },
    clientStatus: {
      // NEW separate workflow status (coordinator decision N5): never
      // writes or derives from `blacklisted` / `active`; auth unchanged.
      type: String,
      enum: [
        bookcarsTypes.ClientStatus.Active,
        bookcarsTypes.ClientStatus.UnderReview,
        bookcarsTypes.ClientStatus.Blocked,
      ],
    },
    // F5b (W2-18): company-client fields — only meaningful when
    // `clientType` is Company; `companyName` is required for company
    // clients (enforced in the controller, where the merged type is
    // known). Kept on the record if the type later flips back to
    // Individual (partial-PUT preservation), and simply not shown.
    companyName: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    companyRegistration: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    companyContactName: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    // Car-Pro R2 (P1.6): company client's ICE (15 digits, validated in
    // utils/clientIdentity). Distinct from the supplier fiscal `ice`
    // above: this is the CLIENT company's identifier, snapshotted onto
    // invoices at issue and printed as "ICE client". Optional - leave
    // blank rather than invent a number.
    companyIce: {
      type: String,
      trim: true,
      maxlength: 20,
    },
    // Car-Pro R2 (P1.12): document print settings (supplier records
    // only; validated in utils/printSettings). Presentation only.
    printSettings: {
      maskPrices: { type: Boolean },
      copies: { type: Number, enum: [1, 2] },
      reviewLink: { type: String, trim: true, maxlength: 500 },
      footerCode: { type: String, trim: true, maxlength: 40 },
    },
    // F5b (W2-05): consent. `consentAt` is server-derived only — the
    // controller stamps it on the false→true transition and clears it
    // when consent is withdrawn; a payload value is ignored. No
    // retention/deletion policy field: that is a policy decision, not
    // a data field (see F5B-REPORT.md).
    consentGiven: {
      type: Boolean,
      default: false,
    },
    consentAt: {
      type: Date,
    },
    consentScope: {
      type: [String],
      default: [],
    },

    // GA-PAR-22: trash / restore (scorecard #47). Applies to client
    // rows (`type=User`) only — Staff/Supplier rows keep today's
    // hard-delete path. See Booking.ts for the shared semantics
    // (timestamp, not status; exact-reversal invariant D-22.2).
    deletedAt: {
      type: Date,
    },
    deletedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    deleteReason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    trashHistory: [{
      at: { type: Date },
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      action: { type: String, enum: ['trashed', 'restored'] },
      reason: { type: String, maxlength: 1000 },
    }],
    clientDocuments: [{
      kind: {
        type: String,
        required: [true, "can't be blank"],
        trim: true,
        maxlength: 30,
      },
      file: {
        type: String,
        required: [true, "can't be blank"],
        trim: true,
      },
      originalName: {
        type: String,
        trim: true,
        maxlength: 255,
      },
      uploadedAt: {
        type: Date,
        default: Date.now,
      },
      // F5b (W2-06): verification state (default pending) + who decided
      // it and when (`verifiedAt` is the decision instant for both
      // verified and rejected). No "expired" state: expiry is derived
      // in the UI from the linked identity date (kind → expiry field).
      status: {
        type: String,
        enum: [
          bookcarsTypes.ClientDocumentStatus.Pending,
          bookcarsTypes.ClientDocumentStatus.Verified,
          bookcarsTypes.ClientDocumentStatus.Rejected,
        ],
        default: bookcarsTypes.ClientDocumentStatus.Pending,
      },
      verifiedBy: {
        type: Schema.Types.ObjectId,
        ref: 'User',
      },
      verifiedAt: {
        type: Date,
      },
    }],
  },
  {
    timestamps: true,
    strict: true,
    collection: 'User',
  },
)

// NEW-01 (W7) - the bcrypt hash must never serialise on a User
// document: the transform deletes `password` from every serialised
// User, so any populate or res.json(user) that forgets its select
// cannot leak the hash. lean() queries bypass transforms, so
// populated lean paths still need their own select (see
// populateBookingForDetail).
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    const record = ret as unknown as Record<string, unknown>
    delete record.password
    // R35: two-factor secrets/hashes and the known-device list
    // never serialise, whatever the query selected.
    delete record.twoFactorSecretEncrypted
    delete record.twoFactorPendingSecretEncrypted
    delete record.twoFactorRecoveryCodeHashes
    delete record.knownDeviceLabels
    return ret
  },
})
userSchema.set('toObject', {
  transform: (_doc, ret) => {
    const record = ret as unknown as Record<string, unknown>
    delete record.password
    // R35: two-factor secrets/hashes and the known-device list
    // never serialise, whatever the query selected.
    delete record.twoFactorSecretEncrypted
    delete record.twoFactorPendingSecretEncrypted
    delete record.twoFactorRecoveryCodeHashes
    delete record.knownDeviceLabels
    return ret
  },
})

// Add custom indexes
userSchema.index({ type: 1, expireAt: 1, fullName: 1 })
// GA-PAR-22: serves both the live lists (`deletedAt: null`) and the
// trash view (`deletedAt: { $ne: null }`) per agency.
userSchema.index({ supplier: 1, deletedAt: 1 })
userSchema.index({ type: 1, expireAt: 1, email: 1 })
userSchema.index({ type: 1, expireAt: 1, fullName: 1, _id: 1 })
userSchema.index({ type: 1, expireAt: 1, email: 1, _id: 1 })
// R13-DATA-06: the email unique index is partial on live rows only
// (deletedAt: null), so a trashed client's email is reusable -
// re-registration no longer 409s on a trashed row, and the only
// release is no longer purge (itself blocked while bookings exist).
// Same shape as the Car plate index (Car.ts). The pre-fix global
// unique index (same name, `email_1`) is dropped at boot by
// prepareUserEmailIndex() in databaseHelper.ts BEFORE createIndexes()
// runs - a schema-only edit would hit an IndexOptionsConflict on the
// old index and change nothing.
userSchema.index(
  { email: 1 },
  {
    unique: true,
    name: 'email_1',
    // Phone-only clients carry no email at all: without the $type
    // clause Mongo would index the missing field as null and the
    // second phone-only client would 11000 against the first.
    partialFilterExpression: { deletedAt: null, email: { $type: 'string' } },
  },
)

const User = model<env.User>('User', userSchema)

export default User
