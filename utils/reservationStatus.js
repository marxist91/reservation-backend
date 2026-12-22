const RESERVATION_STATUSES = Object.freeze([
  "en_attente",
  "validee",
  "rejetee",
  "annulee",
  "terminee"
]);

const RESERVATION_TRANSITIONS = Object.freeze({
  en_attente: Object.freeze(["validee", "rejetee", "annulee"]),
  validee: Object.freeze(["annulee", "terminee"]),
  rejetee: Object.freeze([]),
  annulee: Object.freeze([]),
  terminee: Object.freeze([])
});

class ReservationTransitionError extends Error {
  constructor(currentStatus, targetStatus) {
    super(`Transition de statut interdite : ${currentStatus} vers ${targetStatus}`);
    this.name = "ReservationTransitionError";
    this.statusCode = 409;
    this.currentStatus = currentStatus;
    this.targetStatus = targetStatus;
  }
}

const canTransitionReservation = (currentStatus, targetStatus) => (
  RESERVATION_STATUSES.includes(currentStatus) &&
  RESERVATION_STATUSES.includes(targetStatus) &&
  RESERVATION_TRANSITIONS[currentStatus].includes(targetStatus)
);

const assertReservationTransition = (currentStatus, targetStatus) => {
  if (!canTransitionReservation(currentStatus, targetStatus)) {
    throw new ReservationTransitionError(currentStatus, targetStatus);
  }
};

module.exports = {
  RESERVATION_STATUSES,
  RESERVATION_TRANSITIONS,
  ReservationTransitionError,
  canTransitionReservation,
  assertReservationTransition
};
