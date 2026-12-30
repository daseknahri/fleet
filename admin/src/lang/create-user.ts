import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

const strings = new LocalizedStrings({
  fr: {
    CREATE_USER_HEADING: 'Nouvelle utilisateur',
    CREATE_CLIENT_HEADING: 'Nouveau client',
    MORE_OPTIONAL: 'Plus (optionnel)',
    IDENTITY_HEADING: 'Identité du client',
    BIRTH_DATE: 'Date de naissance',
    EMAIL_ALREADY_EXISTS: 'Cet e-mail existe déjà — ouvrez le client existant ou utilisez un autre e-mail.',
    CIN_ALREADY_EXISTS: 'Ce numéro de CIN existe déjà pour cette agence — ouvrez le client existant ou vérifiez le numéro.',
    PASSPORT_ALREADY_EXISTS: 'Ce numéro de passeport existe déjà pour cette agence — ouvrez le client existant ou vérifiez le numéro.',
    OPEN_EXISTING_RECORD: 'Ouvrir la fiche existante',
    PLATFORM_CLIENT: 'Client plateforme (sans agence)',
    COMPANY_ICE: 'ICE de la société (15 chiffres)',
    COMPANY_ICE_HELP: 'Copié exactement depuis les papiers de la société ; il est imprimé sur les factures et devis. Laissez vide plutôt qu’inventer un numéro.',
  },
  en: {
    CREATE_USER_HEADING: 'New user',
    CREATE_CLIENT_HEADING: 'New customer',
    MORE_OPTIONAL: 'More (optional)',
    IDENTITY_HEADING: 'Client identity',
    BIRTH_DATE: 'Birth date',
    EMAIL_ALREADY_EXISTS: 'This email already exists — open the existing client or use another email.',
    CIN_ALREADY_EXISTS: 'This CIN number already exists for this agency — open the existing client or check the number.',
    PASSPORT_ALREADY_EXISTS: 'This passport number already exists for this agency — open the existing client or check the number.',
    OPEN_EXISTING_RECORD: 'Open existing record',
    PLATFORM_CLIENT: 'Platform client (no agency)',
    COMPANY_ICE: 'Company ICE (15 digits)',
    COMPANY_ICE_HELP: 'Copied exactly from the company papers; it prints on invoices and quotes. Leave blank rather than invent a number.',
  },
  ar: {
    CREATE_USER_HEADING: 'مستخدم جديد',
    CREATE_CLIENT_HEADING: 'عميل جديد',
    MORE_OPTIONAL: 'المزيد (اختياري)',
    IDENTITY_HEADING: 'هوية العميل',
    BIRTH_DATE: 'تاريخ الميلاد',
    EMAIL_ALREADY_EXISTS: 'هذا البريد موجود مسبقا — افتح العميل الموجود أو استخدم بريدا آخر.',
    CIN_ALREADY_EXISTS: 'رقم البطاقة الوطنية هذا موجود مسبقا لدى هذه الوكالة — افتح العميل الموجود أو تحقق من الرقم.',
    PASSPORT_ALREADY_EXISTS: 'رقم جواز السفر هذا موجود مسبقا لدى هذه الوكالة — افتح العميل الموجود أو تحقق من الرقم.',
    OPEN_EXISTING_RECORD: 'فتح الملف الموجود',
    PLATFORM_CLIENT: 'عميل المنصة (بدون وكالة)',
    COMPANY_ICE: 'ICE الشركة (15 رقمًا)',
    COMPANY_ICE_HELP: 'يُنسخ بدقة من أوراق الشركة ويُطبع على الفواتير وعروض الأسعار. اتركه فارغًا بدل اختراع رقم.',
  },
  es: {
    CREATE_USER_HEADING: 'Nuevo usuario',
    CREATE_CLIENT_HEADING: 'Nuevo cliente',
    MORE_OPTIONAL: 'Más (opcional)',
    IDENTITY_HEADING: 'Identidad del cliente',
    BIRTH_DATE: 'Fecha de nacimiento',
    EMAIL_ALREADY_EXISTS: 'Este correo ya existe: abre el cliente existente o usa otro correo.',
    CIN_ALREADY_EXISTS: 'Este número de CIN ya existe para esta agencia: abre el cliente existente o comprueba el número.',
    PASSPORT_ALREADY_EXISTS: 'Este número de pasaporte ya existe para esta agencia: abre el cliente existente o comprueba el número.',
    OPEN_EXISTING_RECORD: 'Abrir la ficha existente',
    PLATFORM_CLIENT: 'Cliente de plataforma (sin agencia)',
    COMPANY_ICE: 'ICE de la empresa (15 dígitos)',
    COMPANY_ICE_HELP: 'Copiado exactamente de los papeles de la empresa; se imprime en facturas y presupuestos. Déjelo vacío antes que inventar un número.',
  },
})

langHelper.setLanguage(strings)
export { strings }
