// Texts the owner screens show when the server refuses or fails.

// The three refusals of PATCH /owners/:key/contact, in the words the card's own
// checks use; any other message is shown as it comes.
export function ownerContactErrorText(message, t) {
  switch (message) {
    case 'invalid phone':
      return t('This is not a valid phone number');
    case 'invalid email':
      return t('Invalid email');
    case 'invalid IBAN':
      return t('This is not a valid IBAN');
    default:
      return message || t('Something went wrong');
  }
}

const failuresOf = (rows) =>
  Array.isArray(rows) ? rows.filter((s) => s && s.error) : [];

// The sentence of the rents page. The names come from the owners list: an owner
// key holds the tax number.
const namedFailures = (failed, owners, t) => {
  const names = failed
    .map((s) => owners.find((o) => o.ownerKey === s.ownerKey)?.name)
    .filter(Boolean)
    .join(', ');
  return t('Email failed for {{count}} recipient(s): {{names}}', {
    count: failed.length,
    names
  });
};

// POST /emails/owners answers 500 with the list of { ownerKey, error } when every
// e-mail failed; a request that fails without a list says nothing more.
export function ownerSendFailureText(error, owners, t) {
  const failed = failuresOf(error?.response?.data);
  return failed.length
    ? namedFailures(failed, owners, t)
    : t('Something went wrong');
}

// The same list comes back with HTTP 200, or 207 when only some of the e-mails
// failed: name the failures, or say that all were sent.
export function ownerSentToast(rows, owners, t) {
  const failed = failuresOf(rows);
  return failed.length
    ? { type: 'error', text: namedFailures(failed, owners, t) }
    : { type: 'success', text: t('Owner statements sent') };
}
