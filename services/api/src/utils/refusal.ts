import { ServiceError } from '@microrealestate/common';

/**
 * A refusal whose text the api wrote IN GREEK for the landlord to read. The shared error
 * handler puts `el: true` in the body of an error that carries it, and the screens print
 * a server's text only then — what the text is made of cannot tell approved Greek from
 * English that quotes Greek. Not for English sentences, even ones that quote Greek.
 */
export function refusal(text: string, status: number): ServiceError {
  return Object.assign(new ServiceError(text, status), { el: true as const });
}
