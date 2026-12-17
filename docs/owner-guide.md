# Gestion Auto — owner guide: what each section is for

Requested by the owner 17 Dec 2026: *"add descriptions for each so we know how to deal with it."*

The same descriptions live **inside the admin**: a dismissible banner at the top of every
section page, and a full directory on the **Help** page (`/help`), in French, Arabic,
English and Spanish (language switcher in the header). Hiding a banner on a device never
removes it from Help. Source of truth in code: `admin/src/lang/section-help.ts` +
`admin/src/components/sectionHelpData.ts`; this file is the readable copy — update both together.

## Daily routine (the short version)

1. **Dashboard** first: pickups, returns, money waiting, alerts.
2. Clear queues: **Approvals**, **Cancellation/Amendment requests**, **WhatsApp payments**, **Reminders**, **Notifications**.
3. **Contracts** for the day's pickups/returns (deposit, licence, condition, charges).
4. Money: confirm only what was received (**Payments**); count the till (**Cash journal**) at close.
5. Weekly: **Reports**; before real customers: **Go-live check** at zero blockers.

Standing cautions: money confirmation is **Manager+Accountant only**; **TEST WhatsApp/RIB**
must be replaced by the owner before real customers; online payment (Stripe/PayPal) is
disabled until real credentials exist; email is catcher-only until real SMTP; subscription
enforcement is **warn-only** (pilot never locked out automatically) and the founding price
(149 MAD/mo + 1,000 setup) is proposed, not yet ruled. Passwords never go through chat.

## Operations / Opérations

### Dashboard / Tableau de bord — `/`

Today at a glance: pickups, returns, money waiting and alerts. Start every morning here, then clear the waiting queues before opening contracts. Figures are a summary, not accounting: always verify in Payments/Cash journal.

*Vue du jour : départs, retours, argent en attente et alertes. Commencez chaque matin ici, puis traitez les files en attente avant d'ouvrir les contrats. Les chiffres sont un résumé, pas la comptabilité : vérifiez toujours dans Paiements/Caisse.*

### Scheduler / Planning — `/calendar`

Car calendar: who leaves, who returns, which car is free. Check it before promising a car on the phone. A busy slot does not move by itself: edit the contract, not just the calendar.

*Calendrier des voitures : qui part, qui revient, quelle voiture est libre. Consultez-le avant de promettre une voiture au téléphone. Un créneau occupé ne se déplace pas tout seul : modifiez le contrat, pas seulement le planning.*

### Contracts / Contrats — `/bookings`

The heart of the business: every rental, from booking to return. Daily work: confirm, prepare pickup (deposit, licence, condition), record return and charges. Never delete a contract to fix a mistake: cancel or amend — history protects the agency.

*Le cœur du métier : chaque location, de la réservation au retour. Travail quotidien : confirmer, préparer le départ (caution, permis, état), enregistrer le retour et les frais. Ne supprimez jamais un contrat pour corriger une erreur : annulez ou modifiez, l'historique protège l'agence.*

### Approvals / Approbations — `/approbations`

Queue of sensitive decisions requested by staff (discounts, charges, money corrections). Only Manager and Accountant confirm money. Approve only with proof in front of you; a refusal should say why, so the team learns.

*File des décisions sensibles demandées par l'équipe (remises, frais, corrections d'argent). Seuls Manager et Comptable confirment l'argent. Approuvez seulement avec la preuve sous les yeux ; un refus doit dire pourquoi, pour que l'équipe apprenne.*

### Cancellation requests / Demandes d’annulation — `/cancel-requests`

Customer cancellation requests waiting for a decision. Check the rule: free cancellation until 24h before pickup, otherwise the first day is kept. Approving executes the cancellation immediately — re-read the contract before clicking.

*Demandes d'annulation des clients en attente de décision. Vérifiez la règle : annulation gratuite jusqu'à 24 h avant le départ, sinon le premier jour est gardé. Approuver exécute l'annulation tout de suite — relisez le contrat avant de cliquer.*

### Amendment requests / Demandes de modification — `/amend-requests`

Changes requested on an existing contract (dates, car, extras). Compare before/after and the price impact before approving: approval applies the change as-is. When in doubt, call the customer first.

*Changements demandés sur un contrat existant (dates, voiture, extras). Comparez avant/après et l'impact sur le prix avant d'approuver : l'approbation applique le changement tel quel. En cas de doute, appelez le client d'abord.*

### Reports / Rapports — `/reports`

Business figures: revenue, car utilisation, unpaid amounts. Read weekly to decide (prices, cars to buy/sell). A report fixes nothing: if a figure looks wrong, find the source contract or payment.

*Chiffres de l'activité : revenus, utilisation des voitures, impayés. À lire chaque semaine pour décider (prix, voitures à acheter/vendre). Un rapport ne corrige rien : si un chiffre semble faux, cherchez le contrat ou le paiement source.*

## Finance / Finances

### Payments / Paiements — `/payments`

All rental payments and their state. Daily work: confirm what was actually received, never what was promised. Money confirmation is Manager+Accountant only; online payment stays disabled until a real provider is configured.

*Tous les paiements des locations et leur état. Travail quotidien : confirmer ce qui est réellement reçu, jamais ce qui est promis. Confirmation d'argent réservée Manager+Comptable ; le paiement en ligne reste désactivé tant qu'aucun fournisseur réel n'est configuré.*

### WhatsApp payments / Paiements WhatsApp — `/whatsapp-payments`

Transfers declared by customers via WhatsApp, waiting for verification. Confirm only after seeing the money in the account or the receipt, and only as Manager/Accountant. Warning: the TEST WhatsApp number must be replaced with the real one before real customers.

*Virements déclarés par les clients via WhatsApp, en attente de vérification. Ne confirmez qu'après avoir vu l'argent sur le compte ou le reçu, et seulement en rôle Manager/Comptable. Attention : le numéro WhatsApp TEST doit être remplacé par le vrai avant de vrais clients.*

### Invoices / Factures — `/invoices`

Rental invoices, to issue and follow until paid. Check fiscal identity, VAT (excl./incl. tax) and amount before sending: a sent invoice is not rewritten, it is corrected with a corrective document. Never promise an invented fiscal number.

*Factures des locations, à émettre et suivre jusqu'au paiement. Vérifiez identité fiscale, TVA (HT/TTC) et montant avant envoi : une facture envoyée ne se réécrit pas, elle se corrige par un document correctif. Ne promettez aucun numéro fiscal inventé.*

### Cash journal / Journal de caisse — `/caisse`

Cash in and out, session by session. Open/close the till daily and count the real money: a difference is noted, never hidden by editing a line. Every cash-out needs a reason and a receipt.

*Espèces entrées et sorties, session par session. Ouvrez/fermez la caisse chaque jour et comptez le réel : l'écart se note, il ne se cache pas en modifiant une ligne. Toute sortie doit avoir un motif et un justificatif.*

### Bank details / Détails bancaires — `/bank-details`

Bank details (RIB) shown to customers for transfer payment. Only the owner enters the real RIB, by hand, and re-reads it digit by digit. While a TEST RIB is displayed, no real customer must see it.

*RIB/coordonnées montrés aux clients pour payer par virement. Seul le propriétaire saisit le vrai RIB, de sa main, et le relit chiffre par chiffre. Tant qu'un RIB TEST est affiché, aucun vrai client ne doit le voir.*

### Subscription / Abonnement — `/billing`

This platform's licence: trial, SaaS invoices, manual cash/transfer payments. Record every payment the same day; warn enforcement never locks the pilot out automatically. Founding price is proposed, not yet ruled: do not present it as final.

*Licence de cette plateforme : essai, factures SaaS, paiements manuels espèces/virement. Enregistrez chaque paiement le jour même ; le mode avertissement (warn) ne bloque jamais le pilote automatiquement. Prix fondateur proposé, pas encore décidé : ne le présentez pas comme définitif.*

## Fleet / Flotte

### Cars / Voitures — `/cars`

The fleet: records, photos, prices, availability. A car is rentable only if its record, real photos and tax-included price are correct. Take any broken/in-maintenance car out of service instead of leaving it bookable.

*La flotte : fiches, photos, prix, disponibilité. Une voiture n'est louable que si fiche, photos réelles et prix TTC sont corrects. Mettez hors service toute voiture en panne/entretien au lieu de la laisser réservable.*

### Suppliers / Fournisseurs — `/suppliers`

Platform agencies/suppliers (platform-admin view). Never delete the main agency or the Morocco country: contracts are attached to them. A test supplier must not stay publicly visible.

*Agences/fournisseurs de la plateforme (vue administrateur plateforme). Ne supprimez jamais l'agence principale ni le pays Maroc : des contrats y sont rattachés. Un fournisseur de test ne doit pas rester visible publiquement.*

### Countries / Pays — `/countries`

Countries used by locations and customers. Rarely touched: add only a country actually served. Do not delete Morocco — all history depends on it.

*Pays utilisés par les lieux et les clients. On y touche rarement : ajoutez seulement un pays réellement servi. Ne supprimez pas le Maroc, tout l'historique en dépend.*

### Locations / Lieux — `/locations`

Pickup/return points (agency, airport, city). Every public location must really exist, with the right name: remove TEST locations before opening to real customers. Deleting a location breaks old contracts that reference it.

*Points de départ/retour (agence, aéroport, ville). Chaque lieu public doit exister vraiment, avec le bon nom : retirez les lieux TEST avant l'ouverture aux vrais clients. Un lieu supprimé casse les anciens contrats qui le citent.*

### Maintenance / Entretien — `/maintenance`

Servicing, repairs and car expenses, with due dates. Record every job the same day (km, cost, garage): it is proof in a dispute and the signal to sell an expensive car. A car in maintenance must not be rented out.

*Entretiens, réparations et dépenses des voitures, avec échéances. Notez chaque intervention le jour même (km, coût, garage) : c'est la preuve en cas de litige et le signal pour vendre une voiture coûteuse. Une voiture en entretien ne doit pas être louée.*

### Excel imports / Imports Excel — `/imports`

Bulk import of cars/customers/contracts from Excel. Always work on a copy, check the error report line by line, and import a small test file first. A failed import is fixed at the source, not by hand in every record.

*Import en masse de voitures/clients/contrats depuis Excel. Travaillez toujours sur une copie, vérifiez le rapport d'erreurs ligne par ligne, et importez d'abord un petit fichier test. Un import raté se corrige à la source, pas à la main dans chaque fiche.*

## People / Personnes

### Users / Utilisateurs — `/users`

Platform accounts (admin view). Create one account per person, never a shared account: history must say who did what. Disable a departed employee's account the same day.

*Comptes de la plateforme (vue administrateur). Créez un compte par personne, jamais un compte partagé : l'historique doit dire qui a fait quoi. Désactivez le compte d'un employé parti le jour même.*

### Customers / Clients — `/clients`

Customer records: identity, licence, rental history. Check licence and ID at first pickup, then reuse the record instead of creating a second one. Customer data is never shared outside the agency.

*Fiches clients : identité, permis, historique de location. Vérifiez permis et pièce d'identité au premier départ, puis réutilisez la fiche au lieu d'en créer une deuxième. Les données clients ne se partagent pas hors de l'agence.*

### Agents / Apporteurs — `/agents`

Business introducers and their commissions. Agree the rate in writing before the first introduced rental, and pay on rentals actually collected, not promised. Every commission must point to its contract.

*Apporteurs d'affaires et leurs commissions. Convenez du taux par écrit avant la première location apportée, et payez sur les locations réellement encaissées, pas promises. Chaque commission doit pointer vers son contrat.*

### Team / Équipe — `/team`

Agency staff and their roles. Give each person the minimum useful role: money confirmation is Manager+Accountant only. Test every login by typing it on a phone before the first working day.

*Employés de l'agence et leurs rôles. Donnez à chacun le rôle minimum utile : confirmation d'argent Manager+Comptable seulement. Testez chaque connexion au clavier sur téléphone avant le premier jour de travail.*

### Reminders / Rappels — `/reminders`

Reminders to handle: late returns, payments due, expiring documents. Clear the list every morning; a postponed reminder without a note will cost you later. Real email is not active yet, so do not count on automatic sending.

*Rappels à traiter : retours en retard, paiements dus, documents qui expirent. Videz la liste chaque matin ; un rappel repoussé sans note revient vous coûter. L'e-mail réel n'étant pas encore actif, ne comptez pas sur un envoi automatique.*

## System / Système

### Notifications / Notifications — `/notifications`

In-app alerts for the team (new bookings, declarations, deadlines). Read them as they arrive and mark read only after handling. A notification is not proof of payment.

*Alertes de l'application pour l'équipe (nouvelles réservations, déclarations, échéances). Lisez-les au fil de l'eau et marquez comme lu seulement après traitement. Une notification n'est pas une preuve de paiement.*

### Trash / Corbeille — `/trash`

Deleted items (contracts, customers, cars) with reason and author. For restoring a mistake, not hiding a fault: restore only with a clear reason. Access is limited to management roles.

*Éléments supprimés (contrats, clients, voitures) avec motif et auteur. Sert à restaurer une erreur, pas à cacher une faute : restaurez seulement avec une raison claire. L'accès est réservé aux rôles de gestion.*

### Admin access log / Journal des accès admin — `/admin-access-log`

Platform-admin access log: who signed in, when. Consult it on doubt or incident, never edit it. An unknown access is reported to the owner immediately.

*Journal des accès administrateur plateforme : qui s'est connecté, quand. À consulter en cas de doute ou d'incident, jamais à modifier. Un accès inconnu se signale immédiatement au propriétaire.*

### Settings / Paramètres — `/settings`

Agency settings: identity, WhatsApp, rules (cancellation, deposit, mileage), insurance extras actually sold. Replace every TEST value before real customers, and change one rule at a time noting the date. Extras not sold must not be offered.

*Réglages de l'agence : identité, WhatsApp, règles (annulation, caution, km), extras assurance réellement vendus. Remplacez toute valeur TEST avant de vrais clients, et ne changez qu'une règle à la fois en notant la date. Les extras non vendus ne doivent pas être proposés.*

### Pricing / Tarification — `/pricing`

Prices per car/period and pricing rules. Show the tax-included price the customer will really pay; confirm excl./incl. tax with the owner before changing a price. A changed price applies to new bookings, not signed contracts.

*Prix par voiture/période et règles tarifaires. Affichez le prix TTC que le client paiera vraiment ; vérifiez HT/TTC avec le propriétaire avant de changer un prix. Un prix modifié s'applique aux nouvelles réservations, pas aux contrats signés.*

### Go-live check / Avant lancement — `/go-live`

Pre-launch check before real customers: blocking items (TEST data, real WhatsApp/RIB, email, backup) and warnings. Goal: zero blockers, or an owner-signed exception. Never launch by silently bypassing a blocker.

*Contrôle avant vrais clients : éléments bloquants (TEST, WhatsApp/RIB réels, e-mail, sauvegarde) et avertissements. Objectif : zéro bloquant, ou exception signée par le propriétaire. Ne lancez pas en contournant un bloquant en silence.*

### Help / Aide — `/help`

Getting-started guide and a description of every section: what it is for and how to handle it daily. Tick the steps on this device, and come back here before asking: the answer is often here. The Go-live check remains the official gate.

*Guide de démarrage et description de chaque section : à quoi elle sert et comment la traiter au quotidien. Cochez les étapes sur cet appareil, et revenez ici avant de demander : la réponse y est souvent. Le contrôle Avant lancement reste la porte officielle.*

### About / À propos — `/about`

Platform presentation and general information. Read-only: nothing to handle daily. If a text there is wrong or outdated, report it to the owner instead of leaving it public.

*Présentation de la plateforme et informations générales. Lecture seulement : rien à y traiter au quotidien. Si un texte y est faux ou périmé, signalez-le au propriétaire au lieu de le laisser public.*

### Terms of use / Conditions d'utilisation — `/tos`

Platform terms of use. Read before promising anything to a customer; legal texts still await legal review. Do not change a legal text without the owner's agreement.

*Conditions d'utilisation de la plateforme. À lire avant de promettre quoi que ce soit à un client ; les textes légaux attendent encore une relecture juridique. Ne modifiez pas un texte légal sans l'accord du propriétaire.*

### Contact / Contact — `/contact`

Contact support/the platform. Describe the problem with the screen, time and contract involved: a precise message gets solved fast. Never send a password through this form or by chat.

*Contacter le support/la plateforme. Décrivez le problème avec l'écran, l'heure et le contrat concerné : un message précis se résout vite. N'envoyez jamais de mot de passe par ce formulaire ni par chat.*

### Change password / Changer le mot de passe — `/change-password`

Change your sign-in password. Choose a long one, unique to this platform, and share it with nobody — not even by chat. After an employee leaves, also change passwords they knew.

*Changer votre mot de passe de connexion. Choisissez-en un long, unique à cette plateforme, et ne le partagez avec personne — pas même par chat. Après un départ d'employé, changez aussi les mots de passe qu'il connaissait.*

## How to send the update list after testing

Test on prod admin (your own signed-in session) or local test accounts, then send one list:
screen/section, what you expected, what happened, KEEP/REMOVE/CHANGE/ADD, pain 1–5,
photo if visual. One voice note per item is fine — each becomes its own fix.
