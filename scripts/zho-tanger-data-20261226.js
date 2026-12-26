// ZHO Luxury Car - Tanger (Salima) agency/location data update.
// 26 Dec 2026, Lane A. INTEGRATOR RUNS THIS at deploy time - NOT run
// by the brand lane (no deploy / no prod mutation in that lane).
//
// Live state before: supplier STE ZHO LUXURY CARS SARL with Fes
// address (Route Ain Chkef), 1 Location named Fes, cars 0.
// Kit truth: 16 Rue 22 Salima, Lot Salima LT.299 RDC MA.22,
// 90000 Tanger; phone/WhatsApp +212665671263;
// email zholuxurycar86@gmail.com (public contact email only - the
// supplier login email is NOT changed here).
//
// Usage (mongosh, bookcars db):
//   dry-run (default):  mongosh ... --file zho-tanger-data.js
//   apply:              mongosh ... --eval "var APPLY=true" --file zho-tanger-data.js
// Idempotent: re-running after apply reports already-Tanger and
// writes nothing. Coordinates are NOT set (exact Salima pin still
// unconfirmed - see zho-luxury-car README); old Fes coordinates, if
// any, are cleared so the map never pins the wrong city.
const APPLY = typeof globalThis.APPLY !== 'undefined' ? globalThis.APPLY === true : false;
const ADDRESS = '16 Rue 22 Salima, Lot Salima LT.299 RDC MA.22, 90000 Tanger, Maroc';
const PHONE = '+212665671263';
const BIO = 'ZHO Luxury Car — Location de voitures de luxe à Tanger, Maroc. Découvrez nos véhicules premium, nos nouveautés et nos offres.';
const LOC_NAMES = { fr: 'Tanger – Salima', en: 'Tangier – Salima', ar: 'طنجة – سليمة', es: 'Tánger – Salima' };

print('MODE=' + (APPLY ? 'APPLY' : 'DRY-RUN'));
const sup = db.User.findOne({ type: 'supplier' });
print('SUPPLIER found=' + !!sup + (sup ? ' name=' + sup.fullName : ''));
if (sup) {
  const set = {
    location: ADDRESS,
    fiscalAddress: ADDRESS,
    city: 'Tanger',
    phone: PHONE,
    whatsappNumber: PHONE,
    bio: BIO,
  };
  Object.keys(set).forEach((k) => print('supplier.' + k + ': ' + JSON.stringify(sup[k]) + ' -> ' + JSON.stringify(set[k])));
  if (APPLY) {
    const r = db.User.updateOne({ _id: sup._id }, { $set: set });
    print('supplier update matched=' + r.matchedCount + ' modified=' + r.modifiedCount);
  }
}
const locs = db.Location.find().toArray();
print('LOCATIONS=' + locs.length);
locs.forEach((loc) => {
  const values = db.LocationValue.find({ _id: { $in: loc.values || [] } }).toArray();
  values.forEach((v) => {
    const next = LOC_NAMES[v.language] || LOC_NAMES.fr;
    print('locationValue ' + v.language + ': ' + JSON.stringify(v.value) + ' -> ' + JSON.stringify(next));
    if (APPLY && v.value !== next) {
      db.LocationValue.updateOne({ _id: v._id }, { $set: { value: next } });
    }
  });
  print('location coords: lat=' + loc.latitude + ' lng=' + loc.longitude + ' -> cleared (pin unconfirmed)');
  if (APPLY && (loc.latitude !== undefined || loc.longitude !== undefined)) {
    db.Location.updateOne({ _id: loc._id }, { $unset: { latitude: '', longitude: '' } });
  }
});
// Verification scan: no Fes/Ain Chkef left in supplier/location data.
const RX = /fès|fes|ain chkef|chkef/i;
let hits = 0;
['User', 'Location', 'LocationValue'].forEach((c) => {
  db[c].find().forEach((doc) => {
    Object.keys(doc).forEach((k) => {
      if (typeof doc[k] === 'string' && RX.test(doc[k])) { hits += 1; print('REMAINING ' + c + '.' + k + '=' + JSON.stringify(doc[k])); }
    });
  });
});
print('FES-REMAINING=' + hits + (APPLY ? '' : ' (dry-run: expected >0 before apply)'));
print('ZHO-TANGER-DATA-DONE');
