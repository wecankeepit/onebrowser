/**
 * The one function of the shared page's cloud (docs/new-users-cloud.md): a visit to the explaining page. Deployed only by a publisher who
 * switched visits on, with firebase.visits.json. One copy at most, so that the limit on parts a day (wikiware/visits.js) holds.
 */
const { onRequest } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const visits = require("./wikiware/visits.js");
const { take } = require("./take.js");

initializeApp();

exports.visit = onRequest({ maxInstances: 1, memory: "256MiB", timeoutSeconds: 30 }, (request, response) =>
  take(request, response, { visits, db: () => getFirestore(), values: { FieldValue, Timestamp } }),
);
