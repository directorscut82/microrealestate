import { expect, Locator } from '@playwright/test';

/**
 * Types `text` into a text box key by key, as the landlord does, and does not return before
 * the box HOLDS it.
 *
 * A dropdown that has just closed gives the focus back to its trigger a moment later (Radix).
 * Keys typed in that moment never reach the box, and the form is then saved with the box as it
 * was: on 02/01/2027 spec 140 on the NAS stored an expense of 0 where «1.2.3,45» had been
 * typed right after the allocation was chosen, and failed on «nothing stored» instead of on
 * what had gone wrong. So the box is emptied and typed again until it holds the text; a spec
 * then presses its button knowing what is in the box.
 */
export async function typeInto(box: Locator, text: string): Promise<void> {
  await expect(async () => {
    await box.fill('');
    await box.pressSequentially(text);
    await expect(box).toHaveValue(text, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}
