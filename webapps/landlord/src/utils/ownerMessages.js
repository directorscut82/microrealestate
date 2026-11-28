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

// The answer of POST /emails/owners when every send failed is a list of
// { ownerKey, error }: say who, by name (an owner key holds the tax number).
export function ownerSendFailureText(error, owners, t) {
  const rows = error?.response?.data;
  const failed = Array.isArray(rows) ? rows.filter((s) => s && s.error) : [];
  if (!failed.length) {
    return t('Something went wrong');
  }
  const names = failed
    .map((s) => owners.find((o) => o.ownerKey === s.ownerKey)?.name)
    .filter(Boolean)
    .join(', ');
  return t('Email failed for {{count}} recipient(s): {{names}}', {
    count: failed.length,
    names
  });
}
