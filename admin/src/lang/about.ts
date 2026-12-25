import LocalizedStrings from 'localized-strings'
import * as langHelper from '@/utils/langHelper'

// About copy (opfix26-d): {name} is replaced at render with the
// configured agency name, or the platform brand as fallback.
// Truthful service description only - no invented claims.
const strings = new LocalizedStrings({
  fr: {
    TITLE1: "{name} - Location de voitures",
    SUBTITLE1: "Louez une voiture avec des conditions claires, convenues avant de partir",
    CONTENT1: "{name} loue des voitures pour vos déplacements, votre travail et vos trajets du quotidien. Avant la remise du véhicule, le prix de location, la caution remboursable et la franchise d'assurance sont convenus et écrits dans le contrat, et l'état du véhicule est constaté avec vous au départ et au retour.",
    TITLE2: "Pourquoi louer chez {name}",
    SUBTITLE2: "Prix clair, caution claire, retour clair",
    CONTENT2: "Vous connaissez le total de la location avant de confirmer, le montant de la caution retenue et quand elle vous est rendue, et ce que vous paieriez si le véhicule était endommagé. Votre contrat et votre facture restent disponibles auprès de l'agence.",
    FIND_DEAL: "Trouver une offre",
    PRICING: "Tarification",
  },
  en: {
    TITLE1: "{name} - Car rental",
    SUBTITLE1: "Rent a car with clear terms, agreed before you drive",
    CONTENT1: "{name} rents cars for trips, work and everyday travel. Before handover, the rental price, the refundable deposit and the insurance franchise are agreed and written in the contract, and the car condition is recorded with you at pickup and return.",
    TITLE2: "Why rent with {name}",
    SUBTITLE2: "Clear price, clear deposit, clear return",
    CONTENT2: "You know the rental total before you confirm, what deposit is held and when it is returned, and what you would pay if the car is damaged. Your contract and invoice documents stay available from the agency.",
    FIND_DEAL: "Find a car",
    PRICING: "Pricing",
  },
  ar: {
    TITLE1: "{name} - كراء السيارات",
    SUBTITLE1: "اكرِ سيارة بشروط واضحة متفق عليها قبل الانطلاق",
    CONTENT1: "تؤجر {name} السيارات لرحلاتكم وعملكم وتنقلاتكم اليومية. قبل تسليم السيارة، يتم الاتفاق على ثمن الكراء ومبلغ الضمان القابل للاسترجاع ومبلغ التحمل في التأمين وتدوينها في العقد، وتتم معاينة حالة السيارة معكم عند الانطلاق وعند الرجوع.",
    TITLE2: "لماذا تكرون عند {name}",
    SUBTITLE2: "ثمن واضح، ضمان واضح، رجوع واضح",
    CONTENT2: "تعرفون مجموع ثمن الكراء قبل التأكيد، ومبلغ الضمان المحتجَز ومتى يُرجَع إليكم، وما ستدفعونه إذا تعرضت السيارة لأضرار. يبقى عقدكم وفاتورتكم متاحين لدى الوكالة.",
    FIND_DEAL: "ابحث عن سيارة",
    PRICING: "الأسعار",
  },
  es: {
    TITLE1: "{name} - Alquiler de coches",
    SUBTITLE1: "Alquile un coche con condiciones claras, acordadas antes de salir",
    CONTENT1: "{name} alquila coches para sus viajes, su trabajo y sus desplazamientos diarios. Antes de la entrega, el precio del alquiler, la fianza reembolsable y la franquicia del seguro se acuerdan y quedan escritos en el contrato, y el estado del vehículo se comprueba con usted a la salida y a la vuelta.",
    TITLE2: "Por qué alquilar en {name}",
    SUBTITLE2: "Precio claro, fianza clara, devolución clara",
    CONTENT2: "Conoce el total del alquiler antes de confirmar, qué fianza se retiene y cuándo se le devuelve, y qué pagaría si el vehículo resultara dañado. Su contrato y su factura quedan disponibles en la agencia.",
    FIND_DEAL: "Buscar un coche",
    PRICING: "Precios",
  },
})

langHelper.setLanguage(strings)
export { strings }
