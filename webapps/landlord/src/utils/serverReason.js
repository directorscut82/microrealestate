// The reason the server gave for a refusal, when it said it wrote it IN GREEK.
//
// Some refusals are written in Greek on the server so that the screen can show
// them as they are (a rented apartment cannot be unlinked from its unit, owner
// occupancy needs a linked apartment, a unit with recorded owner payments cannot
// be removed). The server marks them (`el: true` in the error body, or in a
// per-file result). Everything else — English validation text, English that quotes
// what was typed, a technical sentence that quotes Greek data — is not printed
// on a Greek screen, whatever letters it holds: for those this answers null and
// the caller keeps its own message.
export function greekReasonOf(error, { statuses = [422] } = {}) {
  if (!statuses.includes(error?.response?.status)) {
    return null;
  }
  const data = error.response.data;
  if (data?.el !== true) {
    return null;
  }
  const reason = data.message || data.error;
  return typeof reason === 'string' && reason ? reason : null;
}

// The same for one entry of a per-file result (a failed bill of a batch): its `error`,
// when the server marked it.
export function markedText(entry) {
  return entry?.el === true && typeof entry.error === 'string' && entry.error
    ? entry.error
    : null;
}
