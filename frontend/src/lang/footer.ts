import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'
import env from '@/config/env.config'

const COPYRIGHT_PART1 = `Copyright © ${new Date().getFullYear()} ${env.WEBSITE_NAME}`

const strings = new LocalizedStrings({
  fr: {
    COPYRIGHT_PART1,
    COPYRIGHT_PART2: '. Tous droits réservés.',
    CORPORATE: 'À Propos',
    ABOUT: 'À propos de Nous',
    TOS: "Conditions d'utilisation",
    RENT: 'Louer une Voiture',
    SUPPLIERS: 'Fournisseurs',
    LOCATIONS: 'Lieux',
    SUPPORT: 'Support',
    CONTACT: 'Contact',
    SECURE_PAYMENT: `Paiement 100% sécurisé avec ${env.WEBSITE_NAME}`,
    PRIVACY_POLICY: 'Politique de Confidentialité',
    FAQ: 'FAQ',
    COOKIE_POLICY: 'Politique de cookies',
    FOR_AGENCIES: 'Pour les agences',
    SAAS_TERMS: 'Conditions SaaS',
  },
  ar: {
    COPYRIGHT_PART1, COPYRIGHT_PART2: '. جميع الحقوق محفوظة.', CORPORATE: 'المؤسسة', ABOUT: 'من نحن', TOS: 'شروط الاستخدام', RENT: 'استئجار سيارة', SUPPLIERS: 'الموردون', LOCATIONS: 'المواقع', SUPPORT: 'الدعم', CONTACT: 'اتصل بنا', SECURE_PAYMENT: `دفع آمن 100% مع ${env.WEBSITE_NAME}`, PRIVACY_POLICY: 'سياسة الخصوصية', FAQ: 'الأسئلة الشائعة', COOKIE_POLICY: 'سياسة ملفات تعريف الارتباط', FOR_AGENCIES: 'للوكالات', SAAS_TERMS: 'شروط SaaS'
  },
  en: {
    COPYRIGHT_PART1,
    COPYRIGHT_PART2: '. All rights reserved.',
    CORPORATE: 'Corporate',
    ABOUT: 'About Us',
    TOS: 'Terms of Service',
    RENT: 'Rent a Car',
    SUPPLIERS: 'Suppliers',
    LOCATIONS: 'Locations',
    SUPPORT: 'Support',
    CONTACT: 'Contact',
    SECURE_PAYMENT: `100% secure payment with ${env.WEBSITE_NAME}`,
    PRIVACY_POLICY: 'Privacy Policy',
    FAQ: 'FAQ',
    COOKIE_POLICY: 'Cookie Policy',
    FOR_AGENCIES: 'For agencies',
    SAAS_TERMS: 'SaaS terms',
  },
  es: {
    COPYRIGHT_PART1,
    COPYRIGHT_PART2: '. Todos los derechos reservados.',
    CORPORATE: 'Corporativo',
    ABOUT: 'Sobre Nosotros',
    TOS: 'Términos de Servicio',
    RENT: 'Alquilar un Coche',
    SUPPLIERS: 'Proveedores',
    LOCATIONS: 'Ubicaciones',
    SUPPORT: 'Soporte',
    CONTACT: 'Contacto',
    SECURE_PAYMENT: `Pago 100% seguro con ${env.WEBSITE_NAME}`,
    PRIVACY_POLICY: 'Política de Privacidad',
    FAQ: 'Preguntas frecuentes',
    COOKIE_POLICY: 'Política de Cookies',
    FOR_AGENCIES: 'Para agencias',
    SAAS_TERMS: 'Condiciones SaaS',
  },
})

langHelper.setLanguage(strings)
export { strings }
