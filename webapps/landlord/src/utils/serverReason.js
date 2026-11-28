// The reason the server gave for a refusal, when it gave one IN GREEK.
//
// Some refusals are written in Greek on the server so that the screen can show
// them as they are (a rented apartment cannot be unlinked from its unit, owner
// occupancy needs a linked apartment, a unit with recorded owner payments cannot
// be removed). Most of the others are English validation text, which must not be
// printed on a Greek screen: for those this answers null and the caller keeps its
// own message.
const GREEK = /[\u0370-\u03FF]/;

export function greekReasonOf(error, { statuses = [422] } = {}) {
  if (!statuses.includes(error?.response?.status)) {
    return null;
  }
  const data = error.response.data;
  const reason = typeof data === 'string' ? data : data?.message || data?.error;
  return typeof reason === 'string' && GREEK.test(reason) ? reason : null;
}
