# Test script for the pilot: one clinic day / Script de test du pilote : une journée de clinique

Epic 10 (10.01, 10.04, 10.05). The same day as the automated test `tests/db/clinic-day.test.ts`, done by hand by
Kintsugi staff on the pilot, each person on their own account and device.

**Rules / Règles**
- **Made-up data only. Never a real patient.** / **Données inventées uniquement. Jamais un vrai patient.**
  Patient: *Ngono Synthia Test*, born 14/05/1990, phone +237 699 000 123.
- Write down anything that differs from "Expected" with the step number, the time and a screenshot.
  / Notez tout écart avec « Attendu » : numéro de l'étape, heure, capture d'écran.
- Do the steps in order. One person per role. / Faites les étapes dans l'ordre. Une personne par rôle.

| Role / Rôle | Account / Compte |
|---|---|
| Owner / Propriétaire | the clinic owner / le propriétaire |
| Reception / Réceptionniste | Aline |
| Nurse / Infirmier | Nadia |
| Cashier / Caissier | Carine |
| Doctor / Médecin | Dr Daniel |
| Lab / Technicien de laboratoire | Luc |
| Storekeeper / Magasinier | Ivan |

Amounts in XAF. / Montants en XAF.

---

## 0. Set-up (owner, once) / Préparation (propriétaire, une fois)

| # | Who / Qui | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 0.1 | Owner | **Paramètres → Personnel**: invite the six staff above with their role. / Invitez les six personnes avec leur rôle. | Each person receives an email, chooses a password and lands on **Tableau de bord**. / Chacun reçoit un e-mail, choisit un mot de passe et arrive sur le tableau de bord. |
| 0.2 | Owner | **Paramètres → Services et tarifs**: *Consultation générale* 5 000 (consultation); *Goutte épaisse* 2 000 (laboratoire). | Both prices are listed. / Les deux tarifs sont listés. |
| 0.3 | Lab | **Paramètres → Examens de laboratoire → Nouveau**: *Goutte épaisse*, parasitology, blood; parameters *Résultat* (Négatif / Positif, abnormal: Positif) and *Densité parasitaire* (number, /µL); linked to the price *Goutte épaisse*. | The test shows its price, 2 000. / L'examen affiche son tarif, 2 000. |
| 0.4 | Reception | **Rendez-vous**: set Dr Daniel's hours for today, 20-minute slots. / Horaires du Dr Daniel pour aujourd'hui, créneaux de 20 min. | Free slots appear. / Des créneaux libres apparaissent. |
| 0.5 | Storekeeper | **Stock → Plus → Catalogue**: category *Antipaludiques*, item *Artéméther-luméfantrine 20/120* (boîte, minimum 5), location *Pharmacie*. Then **Stock → Entrées et sorties**: receive 100 boxes at 1 500, delivery note BL-2026-001. | **Stock**: 100 in Pharmacie. **Stock → Valeur**: 150 000. |

## 1. Reception / Accueil

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 1.1 | Reception | **Patients → Nouveau**: register the test patient. / Enregistrez la patiente de test. | A patient number is given. Searching "Ngono" finds her. / Un numéro patient est attribué ; la recherche la trouve. |
| 1.2 | Reception | **Rendez-vous**: book the next free slot with Dr Daniel, consultation. | The appointment shows in the day. / Le rendez-vous apparaît dans la journée. |
| 1.3 | Reception | When she arrives, check her in: priority normal, waiting for triage. / À son arrivée, enregistrez-la : priorité normale, en attente de triage. | **Aujourd'hui**: she has a ticket number and waits for triage. / Elle a un ticket et attend le triage. |

## 2. Nurse / Infirmier

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 2.1 | Nurse | **Aujourd'hui**: call her. Record T 39.2 °C, pulse 104, BP 118/76, weight 62 kg, height 165 cm. | The measures are saved and shown on her visit. / Les mesures sont enregistrées et visibles sur sa visite. |
| 2.2 | Nurse | Send her to the doctor. / Envoyez-la au médecin. | She waits for the doctor. / Elle attend le médecin. |
| 2.3 | Doctor | Try to call her now. / Essayez de l'appeler maintenant. | **Refused: the consultation is not paid.** (Urgent patients are never blocked.) / **Refusé : consultation non payée.** (Les urgences ne sont jamais bloquées.) |

## 3. Cashier / Caisse

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 3.1 | Cashier | **Finances → Caisse → Ma caisse**: open the register with a float of 10 000. / Ouvrez la caisse avec un fonds de 10 000. | The register is open. / La caisse est ouverte. |
| 3.2 | Cashier | **Finances → Factures et soldes**: bill *Consultation générale* on her visit, issue it, take 5 000 cash. | A receipt is printed. Paid 5 000, due 0. / Reçu imprimé. Payé 5 000, reste 0. |
| 3.3 | Cashier | On the receipt, **Envoyer sur WhatsApp**, check the number (a test phone), **Ouvrir WhatsApp**, press Send in WhatsApp. | The test phone gets "Bonjour, ici … Reçu … 5 000 FCFA reçus. Facture réglée. Merci." with no service named; **Journal d'audit** shows *receipt.shared*. / Le téléphone de test reçoit le message, sans nom d'acte. |

## 4. Doctor / Médecin

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 4.1 | Doctor | Call her. Write the note: complaint *fièvre depuis trois jours*, examination, diagnosis *Paludisme* (B54, confirmed), prescription *Artéméther-luméfantrine 20/120*, 4 tablets twice a day for 3 days, and request *Goutte épaisse*, urgent. | The draft saves as you type. / Le brouillon s'enregistre. |
| 4.2 | Doctor | Sign the note. / Signez la note. | Version 1, signed. The lab request goes to the lab and its bill (2 000) appears for the cashier. The prescription can be printed. / Version 1 signée ; la demande part au labo et sa facture (2 000) apparaît à la caisse ; l'ordonnance s'imprime. |
| 4.3 | Doctor | Try to change the signed note. / Essayez de modifier la note signée. | Not possible: only an amendment with a reason. / Impossible : seulement un amendement motivé. |

## 5. Laboratory / Laboratoire

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 5.1 | Lab | **Laboratoire**: the request is on the worklist, marked urgent. Collect the sample. | Status: waiting for result. / Statut : résultat attendu. |
| 5.2 | Lab | Enter *Positif*, density 12 000. | Waiting for validation. / En attente de validation. |
| 5.3 | Doctor | Open her lab results. / Ouvrez ses résultats. | **No value shown yet.** / **Aucune valeur visible.** |
| 5.4 | Lab | Validate. / Validez. | The doctor now sees *Positif*, flagged abnormal. / Le médecin voit *Positif*, signalé anormal. |

## 6. Discount and payment / Remise et paiement

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 6.1 | Cashier | On the lab bill (2 000), ask for a 500 discount, reason *Patient en difficulté*. | Above the limit (10 %): it waits for approval; the cashier cannot approve it. / Au-dessus du seuil : en attente d'approbation ; le caissier ne peut pas l'approuver. |
| 6.2 | Owner | **Aujourd'hui → the bell** (count 1): open it; discounts show 1. Approve it. | The bill is now 1 500. / La facture passe à 1 500. |
| 6.3 | Cashier | Issue it; she pays 1 500 by MTN MoMo, reference MP2612070042. | Receipt with the reference. Due 0. / Reçu avec la référence. Reste 0. |

## 7. Refund, end of visit, medicine / Remboursement, fin de visite, médicament

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 7.1 | Cashier | On the consultation, ask for a 1 000 cash refund, reason *Consultation de contrôle offerte*. | Waits for approval. / En attente d'approbation. |
| 7.2 | Owner | Approve it. | 1 000 leaves the register. / 1 000 sortent de la caisse. |
| 7.3 | Doctor | End the visit: outcome home, follow-up in 14 days with Dr Daniel, note *Contrôle goutte épaisse*. | The visit is closed; the follow-up is in the list. / Visite clôturée ; le suivi est listé. |
| 7.4 | Pharmacist | **Pharmacie**: on the patient's ticket press **Donner les médicaments** (**Préparer** if it waits for payment), *Artéméther-luméfantrine*: **Tout donner**, item *Artéméther-luméfantrine 20/120*, 1 box, **Donner les médicaments**. | Stock: 99 boxes; the ticket is at *Terminé*; in the patient file, Ordonnances shows *Donné*. / Stock : 99 boîtes ; le ticket est à « Terminé » ; dans le dossier, Ordonnances indique « Donné ». |

## 8. Expense and closing the register / Dépense et clôture de caisse

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 8.1 | Cashier | **Finances → Dépenses et factures → Dépenses**: *Carburant du groupe électrogène*, 3 000, payee *Station Total*. | Waits for approval. / En attente d'approbation. |
| 8.2 | Owner | Approve it. Cashier: pay it in cash. / Approuvez. Caissier : payez en espèces. | Status paid. / Statut payé. |
| 8.3 | Cashier | Count the cash and close the register with **11 000**. | Expected 11 000, counted 11 000, **difference 0**. / Attendu 11 000, compté 11 000, **écart 0**. |
| 8.4 | Owner | **Finances → Caisse → Caisses**: reconcile the register. / Rapprochez la caisse. | Reconciled; no approval waiting on the dashboard. / Rapprochée ; aucune approbation en attente. |

**Why 11 000 / Pourquoi 11 000**: float 10 000 + consultation 5 000 − refund 1 000 − fuel 3 000. The MoMo payment is not cash.
/ Fonds 10 000 + consultation 5 000 − remboursement 1 000 − carburant 3 000. Le paiement MoMo n'est pas en espèces.

## 9. Figures at the end of the day (owner) / Chiffres de fin de journée (propriétaire)

| # | Where / Où | Expected / Attendu |
|---|---|---|
| 9.1 | **Finances → Recettes → Rapports**, today | Received 6 500 · refunded 1 000 · net 5 500 · expenses 3 000 · result 2 500 · discounts 500. / Encaissé 6 500 · remboursé 1 000 · net 5 500 · dépenses 3 000 · résultat 2 500 · remises 500. |
| 9.2 | **Rapports → Recettes** | 2 invoices, billed 7 000, discounts 500. / 2 factures, facturé 7 000, remises 500. |
| 9.3 | **Rapports → Soldes dus** | Patients owe 0. / Les patients doivent 0. |
| 9.4 | **Finances → Recettes → Transactions** | 4 entries: 2 payments, 1 refund, 1 expense. / 4 écritures : 2 paiements, 1 remboursement, 1 dépense. |
| 9.5 | **Rapports → Stock** | Artéméther-luméfantrine: received 100, used 1, end 99, value received 150 000. |
| 9.6 | **Rapports → Consultations** | 1 consultation; diagnosis B54 *Paludisme*, 1 time, with no patient name. / 1 consultation ; B54, 1 fois, sans nom de patient. |
| 9.7 | **Aujourd'hui** | 1 visit, 1 new patient, received 5 500 today. / 1 visite, 1 nouveau patient, 5 500 encaissés aujourd'hui. |
| 9.8 | **Rapports**: export one report to Excel and print one to PDF. | The figures in the files match the screen. / Les chiffres des fichiers correspondent à l'écran. |

## 9b. Counter sale, after section 9 (optional) / Vente au comptoir, après la section 9 (facultatif)

Done after the end-of-day figures so they stay as above. Open a new register first (section 8 closed it).
/ À faire après les chiffres de fin de journée pour qu'ils restent comme ci-dessus. Ouvrez d'abord une nouvelle caisse.

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 9b.1 | Owner | **Paramètres → Services et prix**: add *Artéméther-luméfantrine boîte*, medication, 2 500. Then **Stock**: its selling price. | The price shows on the Stock page. / Le prix s'affiche sur la page Stock. |
| 9b.2 | Pharmacist | **Pharmacie → Nouvelle vente**: *Artéméther-luméfantrine 20/120*, 1 box, buyer *Client Passant*, **Créer la facture**. | A bill number is shown; its ticket is at *À payer*, *En attente de paiement*; still 99 boxes. / Un numéro de facture s'affiche ; son ticket est à « À payer », « En attente de paiement » ; toujours 99 boîtes. |
| 9b.3 | Cashier | **Finances → Factures → Ventes au comptoir**: open the sale, take 2 500 in cash. | The receipt says *Vente au comptoir* and *Client Passant*, no patient. / Le reçu indique « Vente au comptoir » et « Client Passant », sans patient. |
| 9b.4 | Pharmacist | **Pharmacie → À donner**: **Donner les médicaments**, twice (the ticket, then its page). | *Remise*; Stock: 98 boxes. **Rapports → Recettes** by department shows *Comptoir de la pharmacie* 2 500. / « Remise » ; 98 boîtes ; Recettes : « Comptoir de la pharmacie » 2 500. |
| 9b.5 | Pharmacist | Sell 1 more box, then **Annuler la vente**, reason *Client parti*. | *Annulée*; the cashier's list shows nothing to pay. / « Annulée » ; rien à payer côté caisse. |

## 9c. Patient messages (optional) / Messages au patient (facultatif)

Nothing is sent yet (11.03 parts 1 and 2): this checks that consent and settings are recorded and reminders planned. / Rien n'est encore envoyé : on vérifie l'accord, les réglages et les rappels prévus.

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 9c.1 | Receptionist | **Patients → Nouveau**: a test patient, phone *699 00 00 07*; under **Messages au patient**, read the text, choose **Oui, il accepte**. | The WhatsApp number is filled in from the phone; the text names the clinic and QlinicPal. / Le numéro WhatsApp reprend le téléphone ; le texte nomme la clinique et QlinicPal. |
| 9c.2 | Receptionist | Change the WhatsApp number to *222 00 00 00* and save. | Refused: a Cameroon mobile is needed. With *677 00 00 07*, the patient is registered. / Refusé ; avec 677…, le patient est enregistré. |
| 9c.3 | Receptionist | Open the file: **Messages au patient → Modifier**, **Non**, save. | *Ne veut pas de messages*; the owner sees the change in the access log. / « Ne veut pas de messages » ; visible dans l'historique d'accès. |
| 9c.4 | Owner | **Paramètres → Messages aux patients**: untick *Rappel 1 heure avant*, evening time 19:00, save. | Saved; **Votre propre nom WhatsApp** shows *QlinicPal pour <clinique>*. / Enregistré ; l'expéditeur est « QlinicPal pour <clinique> ». |
| 9c.5 | Receptionist | Set the test patient back to **Oui, il accepte** (WhatsApp); book them an appointment in 3 days at 09:00; open the file. | **Rappels**: *Confirmation du rendez-vous* (now) and *Rappel la veille* (19:00 the day before) planned; no *Rappel 1 heure avant* (switched off in 9c.4). / Confirmation et rappel la veille (19:00) prévus ; pas de rappel 1 heure avant. |
| 9c.6 | Receptionist | Move the appointment to the next day, then cancel it. | The old reminders show *Annulé · rendez-vous déplacé*, then *rendez-vous annulé*. / Les anciens rappels sont annulés avec la raison. |
| 9c.7 | Doctor | End a visit of the test patient with **Suivi à prévoir → Dans 6 mois**. | The follow-up date is 6 months ahead; the file shows *Rappel de suivi* planned 7 days before at 09:00. / Rappel de suivi prévu 7 jours avant, à 09:00. |
| 9c.8 | Receptionist | Book the test patient (WhatsApp, agrees) an appointment in 3 days. **Rendez-vous → Rappels à envoyer**. | *Confirmation du rendez-vous* is listed, with the message: *Bonjour, ici <clinique>. Le rendez-vous de <prénom> est fixé au …*; first name only, nothing medical. / Le message ne contient que le prénom, la date et l'heure. |
| 9c.9 | Receptionist | Press **Envoyer sur WhatsApp** on a phone with the clinic's WhatsApp. | WhatsApp opens on the patient's number with the text written; send it. Back in QlinicPal it is under **Fait aujourd'hui · Envoyé par <vous>**; **Annuler** puts it back. / WhatsApp s'ouvre avec le texte ; Annuler le remet dans la liste. |
| 9c.10 | Owner | **Paramètres → Journal d'envoi**. | Today: 1 WhatsApp sent; this month: 1 sent by staff; delivery rate *—*. / Aujourd'hui : 1 envoyé ; taux de réception « — ». |

## 9d. Patients from the paper register (optional) / Patients du registre papier (facultatif)

Made-up register lines only. / Lignes de registre inventées uniquement.

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 9d.1 | Reception | **Patients → Ajouter depuis le registre**: *Ewane Registre Test*, female, 45 years, old register number *TEST-001*, book *2019-A*, page *12*; **Vérifier et enregistrer**. | A patient number is given. Searching *TEST-001* (or *test 001*) finds her. / Un numéro est attribué ; la recherche par l'ancien numéro la trouve. |
| 9d.2 | Reception | Add *Ewane Registre Test* again, same details. | QlinicPal shows her as a possible duplicate before saving: use the existing record. / Doublon possible signalé avant l'enregistrement : utilisez la fiche existante. |
| 9d.3 | Doctor | Open her file. **Historique du registre (importé)**: add a short history and the other condition *Goitre*; save. | Shown apart from the notes, marked "to confirm". / Affiché à part des notes, « à confirmer ». |
| 9d.4 | Owner | **Paramètres → Importer des patients → Modèle (CSV)**, fill in 2 made-up lines, send the file. | The lines are checked before anything is saved; import them, then **Annuler l'import** with a reason. / Lignes vérifiées avant tout enregistrement ; importez-les, puis annulez l'import avec un motif. |
| 9d.5 | Owner | Send the same file again, then **Abandonner le lot** before importing. | The batch leaves the list; no patient is created. / Le lot quitte la liste ; aucun patient créé. |

## 9e. Government report (optional, owner) / Rapport au ministère (facultatif, propriétaire)

| # | Who | Do / Faire | Expected / Attendu |
|---|---|---|---|
| 9e.1 | Owner | **Rapports → Rapports au ministère**: prepare last month's report. | A draft with figures. If patients were imported from the register that month, a note gives their number: they are not counted as new. / Un brouillon ; si des patients ont été importés ce mois-là, une note en donne le nombre : ils ne sont pas comptés comme nouveaux. |
| 9e.2 | Owner | Correct one figure with a reason, then approve and download the file. | The correction shows who made it and why; the file is offered only once approved. / La correction montre qui et pourquoi ; le fichier n'est proposé qu'une fois approuvé. |

## 10. After the test / Après le test

- Send the list of differences to the product owner. / Envoyez la liste des écarts au responsable produit.
- The test patient and records stay in the pilot clinic; they are marked by the name *Synthia Test*.
  Posted payments are never deleted (by design); use a separate test clinic if the pilot figures must stay clean.
  / Les paiements enregistrés ne sont jamais supprimés (voulu) ; utilisez une clinique de test séparée si les chiffres
  du pilote doivent rester propres.
